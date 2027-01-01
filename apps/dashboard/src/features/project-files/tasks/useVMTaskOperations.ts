import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { VMProjectBinding } from '../../../shared/domains/projects/vm-api';
import {
  currentTaskAttempt,
  taskFinished,
} from '../../../shared/domains/projects/vm-task-api';
import type {
  VMTaskAttempt,
  VMTaskResult,
} from '../../../shared/domains/projects/vm-task-api';
import { createVMTaskRequests } from './vm-task-requests';
import type { RecoveryRecord } from './vm-task-requests';

const shellLabel = (argv: string[]) =>
  argv[0] === '/bin/sh' && argv[1] === '-lc' && argv[2] !== undefined
    ? argv[2]
    : argv.join(' ');

export const commandLabel = (result: VMTaskResult) =>
  result.task.spec.initialization
    ? `${result.task.spec.initialization.repository ? 'Clone Repository' : 'Create Project'} · ${result.task.spec.initialization.directory}`
    : shellLabel(result.task.spec.argv);

export function useVMTaskOperations({
  hostId,
  projectId,
  recoveryKey,
  mounted,
  binding,
  desktop,
  interactive,
  show,
  recordResult,
  setFeedback,
}: {
  hostId: string;
  projectId: string;
  recoveryKey: string;
  mounted: RefObject<boolean>;
  binding: VMProjectBinding | null;
  desktop: DesktopAPI;
  interactive: boolean;
  show: (result: VMTaskResult) => void;
  recordResult: (result: VMTaskResult) => void;
  setFeedback: (message: string) => void;
}) {
  const [error, setError] = useState('');
  const callbacks = useRef({ mounted, setError, setFeedback });
  callbacks.current = { mounted, setError, setFeedback };
  const requests = useMemo(
    () =>
      createVMTaskRequests({
        hostId,
        projectId,
        recoveryKey,
        isOpen: () => callbacks.current.mounted.current,
        onSend: () => {
          callbacks.current.setError('');
          callbacks.current.setFeedback('');
        },
        onError: (message) => callbacks.current.setError(message),
      }),
    [hostId, projectId, recoveryKey],
  );
  const { command: taskCommand, recovery } = useSyncExternalStore(
    requests.subscribe,
    requests.getSnapshot,
  );
  const pending = recovery.kind === 'pending' ? recovery.submission : null;
  const recoveryError = 'error' in recovery ? recovery.error : '';
  const action = taskCommand.phase === 'sending' ? taskCommand.kind : '';
  const busy = taskCommand.phase !== 'idle';
  const [command, setCommand] = useState(pending?.spec?.argv[2] || '');
  const [directory, setDirectory] = useState(pending?.spec?.directory || '');
  const [timeout, setTimeoutSeconds] = useState(
    pending?.spec?.limits.timeoutSeconds || 900,
  );
  const [cpus, setCPUs] = useState(pending?.spec?.limits.cpus || 1);
  const [memoryMiB, setMemoryMiB] = useState(
    pending?.spec?.limits.memoryMiB || 512,
  );
  const [maxProcesses, setMaxProcesses] = useState(
    pending?.spec?.limits.maxProcesses || 64,
  );
  const [logKiB, setLogKiB] = useState(
    (pending?.spec?.limits.maxLogBytes || 1 << 20) / 1024,
  );
  const executionOptions = useRef<HTMLDetailsElement>(null);
  const customOptions =
    !!directory ||
    timeout !== 900 ||
    cpus !== 1 ||
    memoryMiB !== 512 ||
    maxProcesses !== 64 ||
    logKiB !== 1024;

  function accepted(result: VMTaskResult) {
    show(result);
    setFeedback(
      taskFinished(result.attempt.status)
        ? `Attempt ${result.attempt.number} · ${result.attempt.status}`
        : 'Task accepted.',
    );
  }

  function submit() {
    if (
      !binding ||
      !command.trim() ||
      pending ||
      recoveryError ||
      busy ||
      !interactive
    )
      return;
    if (
      !Number.isInteger(timeout) ||
      timeout < 1 ||
      timeout > 86400 ||
      !Number.isInteger(cpus) ||
      cpus < 1 ||
      cpus > 128 ||
      !Number.isInteger(memoryMiB) ||
      memoryMiB < 64 ||
      memoryMiB > 1048576 ||
      !Number.isInteger(maxProcesses) ||
      maxProcesses < 2 ||
      maxProcesses > 256 ||
      !Number.isInteger(logKiB) ||
      logKiB < 1 ||
      logKiB > 8192
    ) {
      if (executionOptions.current) executionOptions.current.open = true;
      setError(
        'Check task limits: timeout 1–86400 seconds, CPU 1–128, memory 64–1048576 MiB, processes 2–256, and logs 1–8192 KiB.',
      );
      return;
    }
    const spec = {
      argv: ['/bin/sh', '-lc', command],
      directory,
      limits: {
        timeoutSeconds: timeout,
        cpus,
        memoryMiB,
        maxProcesses,
        maxLogBytes: logKiB * 1024,
      },
    };
    void requests.submit({ binding: { ...binding }, spec }, accepted);
  }

  function retry(result: VMTaskResult) {
    const target = binding;
    if (
      !target ||
      pending ||
      recoveryError ||
      busy ||
      !interactive ||
      !taskFinished(currentTaskAttempt(result)?.status || '')
    )
      return;
    const label = commandLabel(result);
    void requests.retry(
      { taskId: result.task.id, binding: { ...target } },
      async () => {
        const answer = await desktop.dialog({
          title: 'Retry task?',
          message: `Run “${label}” again in VM “${target.machineId}”? This creates a new attempt and preserves previous results.`,
          buttons: [
            { label: 'Cancel', value: 'cancel', cancel: true },
            { label: 'Retry', value: 'retry', default: true },
          ],
        });
        return answer?.button === 'retry';
      },
      accepted,
    );
  }

  function cancel(target: VMTaskAttempt, label: string) {
    if (!interactive || target.cancelRequested || taskFinished(target.status))
      return;
    void requests.cancel(
      { ...target, binding: { ...target.binding } },
      async () => {
        const answer = await desktop.dialog({
          title: `Cancel attempt ${target.number}?`,
          message: `Stop “${label}” (attempt ${target.number}) and its child processes in its original VM (${target.binding.machineId})? Other tasks continue.`,
          buttons: [
            { label: 'Keep Running', value: 'keep', cancel: true },
            { label: 'Cancel Attempt', value: 'cancel', default: true },
          ],
        });
        return answer?.button === 'cancel';
      },
      (result) => {
        recordResult(result);
        setFeedback(
          taskFinished(result.attempt.status)
            ? `Attempt ${target.number} · ${result.attempt.status}`
            : `Cancellation requested for “${label}” (attempt ${target.number}).`,
        );
      },
    );
  }

  function dismissRecovery(raw: string, corrupt: boolean) {
    if (!interactive) return;
    void requests.dismiss(
      raw,
      async () => {
        const answer = await desktop.dialog({
          title: corrupt
            ? 'Discard submission recovery?'
            : 'Dismiss submission recovery?',
          message: corrupt
            ? 'Preserve the browser record first. A task may already have been accepted. Review task history before starting it again.'
            : 'A task may already have been accepted. Dismissing this prompt keeps any running work active. Review task history before changing the command or VM.',
          buttons: [
            {
              label: corrupt ? 'Cancel' : 'Keep Recovery',
              value: 'keep',
              cancel: true,
            },
            { label: corrupt ? 'Discard' : 'Dismiss', value: 'dismiss' },
          ],
        });
        return answer?.button === 'dismiss';
      },
      () => setError(''),
    );
  }

  function recover(
    pendingRecovery: Extract<RecoveryRecord, { kind: 'pending' }>,
  ) {
    void requests.recover(pendingRecovery, (result) => {
      show(result);
      setFeedback(
        `Recovered attempt ${result.attempt.number} · ${result.attempt.status}`,
      );
    });
  }

  return {
    requests,
    busy,
    action,
    error,
    pending,
    recoveryError,
    recovery,
    recover,
    retry,
    cancel,
    dismissRecovery,
    form: {
      executionOptionsRef: executionOptions,
      command,
      directory,
      timeout,
      cpus,
      memoryMiB,
      maxProcesses,
      logKiB,
      customOptions,
      onSubmit: submit,
      onCommandChange: setCommand,
      onDirectoryChange: setDirectory,
      onTimeoutChange: setTimeoutSeconds,
      onCPUsChange: setCPUs,
      onMemoryMiBChange: setMemoryMiB,
      onMaxProcessesChange: setMaxProcesses,
      onLogKiBChange: setLogKiB,
    },
  };
}
