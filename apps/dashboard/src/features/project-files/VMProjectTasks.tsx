import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { StatusBar } from '@cofy-x/axv-nextstep';
import type { VMProjectTaskProps } from './VMProjectWindows';
import { vmProjectsAPI } from './vm-api';
import type { VMProject, VMProjectBinding } from './vm-api';
import {
  currentTaskAttempt,
  readVMTaskLog,
  taskFinished,
  vmTaskLogPageBytes,
  vmTasksAPI,
} from './vm-task-api';
import type { VMTaskAttempt, VMTaskResult } from './vm-task-api';
import { createVMTaskRequests } from './vm-task-requests';
import { VMTaskComposeForm } from './VMTaskComposeForm';
import { VMTaskDetailPane } from './VMTaskDetailPane';
import { VMTaskHistoryNav } from './VMTaskHistoryNav';
import { VMTaskNotices } from './VMTaskNotices';
import { VMTaskToolbar } from './VMTaskToolbar';

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const shellLabel = (argv: string[]) =>
  argv[0] === '/bin/sh' && argv[1] === '-lc' && argv[2] !== undefined
    ? argv[2]
    : argv.join(' ');
const commandLabel = (result: VMTaskResult) =>
  result.task.spec.initialization
    ? `${result.task.spec.initialization.repository ? 'Clone Repository' : 'Create Project'} · ${result.task.spec.initialization.directory}`
    : shellLabel(result.task.spec.argv);

function replaceTask(items: VMTaskResult[], result: VMTaskResult) {
  return items.some((item) => item.task.id === result.task.id)
    ? items.map((item) => (item.task.id === result.task.id ? result : item))
    : [...items, result];
}

export function VMProjectTasks({
  window,
  desktop,
  interactive,
  recoveryKey,
}: VMProjectTaskProps) {
  const projectId = window.params.vmTasksProjectId!;
  const hostId = window.params.hostId || '';
  const mounted = useRef(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [requests] = useState(() =>
    createVMTaskRequests({
      hostId,
      projectId,
      recoveryKey,
      isOpen: () => mounted.current,
      onSend: () => {
        setError('');
        setFeedback('');
      },
      onError: setError,
    }),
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
  const [project, setProject] = useState<VMProject | null>(null);
  const [binding, setBinding] = useState<VMProjectBinding | null>(null);
  const [connectionError, setConnectionError] = useState('');
  const [results, setResults] = useState<VMTaskResult[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [stale, setStale] = useState(false);
  const [pollError, setPollError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [focusRequest, setFocusRequest] = useState(0);
  const [logs, setLogs] = useState<
    Record<string, Awaited<ReturnType<typeof readVMTaskLog>>>
  >({});
  const activePoll = useRef<AbortController | null>(null);
  const connectionGeneration = useRef(0);
  const resultSurface = useRef<HTMLElement>(null);
  const focusedTask = useRef('');
  const selectedId =
    typeof window.viewState.taskId === 'string' ? window.viewState.taskId : '';
  const [composing, setComposing] = useState(!selectedId);
  const [browsing, setBrowsing] = useState(false);
  const focusState = useRef({ interactive, composing, browsing });
  focusState.current = { interactive, composing, browsing };
  const [logView, setLogView] = useState({ key: '', offset: 0, follow: false });
  const composer = useRef<HTMLFormElement>(null);
  const executionOptions = useRef<HTMLDetailsElement>(null);
  const taskList = useRef<HTMLElement>(null);
  const output = useRef<HTMLPreElement>(null);
  const displayedPage = useRef('');
  const selected = results.find((result) => result.task.id === selectedId);
  const hasSelectedResult = !!selected;
  const attemptId =
    typeof window.viewState.attemptId === 'string'
      ? window.viewState.attemptId
      : '';
  const attempt = selected
    ? attemptId
      ? selected.attempts.find((item) => item.id === attemptId)
      : currentTaskAttempt(selected)
    : undefined;
  const logKey = `${selectedId}:${attempt?.id || ''}`;
  const logOffset = logView.key === logKey ? logView.offset : 0;
  const followLatest = logView.key === logKey && logView.follow;
  const log = logs[logKey];
  const pagePending =
    !!log && !followLatest && log.requestedOffset !== logOffset;
  const paginated =
    !!log &&
    (log.logBytes > vmTaskLogPageBytes || log.offset > 0 || logOffset > 0);
  const showLatest =
    !!attempt && (!taskFinished(attempt.status) || paginated || followLatest);
  const customOptions =
    !!directory ||
    timeout !== 900 ||
    cpus !== 1 ||
    memoryMiB !== 512 ||
    maxProcesses !== 64 ||
    logKiB !== 1024;

  function browse() {
    setComposing(false);
    setBrowsing(true);
    setFocusRequest(0);
    requestAnimationFrame(() => {
      if (
        mounted.current &&
        focusState.current.interactive &&
        focusState.current.browsing &&
        !focusState.current.composing
      )
        taskList.current?.focus({ preventScroll: true });
    });
  }

  function openFiles() {
    if (mounted.current)
      desktop.openApp(
        'project-files',
        { hostId, vmProjectId: projectId },
        { title: `VM · ${project?.name || 'Project'}` },
      );
  }

  useEffect(() => {
    if (!log) return;
    const page = `${logKey}:${log.offset}:${followLatest}`;
    if (followLatest) output.current?.scrollTo(0, output.current.scrollHeight);
    else if (displayedPage.current !== page) output.current?.scrollTo(0, 0);
    displayedPage.current = page;
  }, [followLatest, log, logKey]);

  useEffect(() => {
    const key = `${selectedId}:${focusRequest}`;
    if (
      interactive &&
      focusRequest > 0 &&
      selectedId &&
      hasSelectedResult &&
      !composing &&
      !browsing &&
      focusedTask.current !== key
    ) {
      focusedTask.current = key;
      resultSurface.current?.focus({ preventScroll: true });
    }
  }, [
    interactive,
    selectedId,
    focusRequest,
    hasSelectedResult,
    composing,
    browsing,
  ]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function connect() {
    const current = requests.getSnapshot();
    if (
      !mounted.current ||
      current.command.phase !== 'idle' ||
      current.recovery.kind !== 'empty'
    )
      return;
    const generation = ++connectionGeneration.current;
    setConnectionError('');
    setBinding(null);
    try {
      if (!hostId)
        throw new Error(
          'This project has no recorded host. Reopen it from Projects.',
        );
      const value = await vmProjectsAPI.binding(projectId, hostId);
      if (mounted.current && generation === connectionGeneration.current) {
        setProject(value.project);
        setBinding(value.binding);
        setFeedback('VM binding updated. Review the target before running.');
      }
    } catch (error) {
      if (mounted.current && generation === connectionGeneration.current) {
        setBinding(null);
        setConnectionError(describe(error));
      }
    }
  }

  useEffect(() => {
    let current = true;
    const generation = ++connectionGeneration.current;
    void (async () => {
      try {
        if (!hostId)
          throw new Error(
            'This project has no recorded host. Reopen it from Projects.',
          );
        const value = await vmProjectsAPI.binding(projectId, hostId);
        if (current && generation === connectionGeneration.current) {
          setProject(value.project);
          setBinding(value.binding);
        }
      } catch (error) {
        if (current && generation === connectionGeneration.current)
          setConnectionError(describe(error));
      }
    })();
    return () => {
      current = false;
    };
  }, [projectId, hostId]);

  useEffect(() => {
    if (!interactive || !hostId) return;
    const controller = new AbortController();
    activePoll.current = controller;
    let timer: ReturnType<typeof globalThis.setTimeout>;

    async function poll() {
      try {
        const value = await vmTasksAPI.list(
          projectId,
          hostId,
          controller.signal,
        );
        let items = value.tasks;
        let detail: VMTaskResult | undefined;
        if (selectedId) {
          detail = await vmTasksAPI.get(
            projectId,
            hostId,
            selectedId,
            controller.signal,
          );
          items = replaceTask(items, detail);
        }
        if (controller.signal.aborted) return;
        setResults(items);
        setLoaded(true);
        if (detail) {
          const target = attemptId
            ? detail.attempts.find((item) => item.id === attemptId)
            : currentTaskAttempt(detail);
          if (target) {
            const value = await readVMTaskLog(
              projectId,
              hostId,
              selectedId,
              target.id,
              controller.signal,
              followLatest
                ? Math.max(0, target.cachedBytes - vmTaskLogPageBytes)
                : logOffset,
            );
            if (controller.signal.aborted) return;
            setLogs((current) => ({
              ...current,
              [`${selectedId}:${target.id}`]: value,
            }));
          }
        }
        setPollError('');
        setStale(false);
      } catch (error) {
        if (!controller.signal.aborted) {
          setPollError(describe(error));
          setStale(true);
        }
      } finally {
        if (!controller.signal.aborted)
          timer = globalThis.setTimeout(() => void poll(), 2000);
      }
    }

    void poll();
    return () => {
      if (activePoll.current === controller) activePoll.current = null;
      controller.abort();
      globalThis.clearTimeout(timer);
    };
  }, [
    projectId,
    hostId,
    selectedId,
    attemptId,
    interactive,
    refresh,
    logOffset,
    followLatest,
  ]);

  function recordResult(result: VMTaskResult) {
    activePoll.current?.abort();
    setResults((current) => replaceTask(current, result));
    setRefresh((value) => value + 1);
  }

  function show(result: VMTaskResult) {
    setFocusRequest((value) => value + 1);
    setComposing(false);
    setBrowsing(false);
    recordResult(result);
    desktop.updateWindowState(window.id, {
      taskId: result.task.id,
      attemptId: result.attempt.id,
    });
  }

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

  return (
    <div className="vm-project-tasks">
      <VMTaskToolbar
        desktop={desktop}
        mounted={mounted}
        interactive={!!interactive}
        composing={composing}
        selectedId={selectedId}
        browsing={browsing}
        busy={busy}
        hasPending={!!pending}
        hasRecoveryError={!!recoveryError}
        onBrowse={browse}
        onToggleCompose={() => {
          setFocusRequest(0);
          setComposing((value) => !value);
          if (!composing)
            requestAnimationFrame(() => {
              if (
                mounted.current &&
                focusState.current.interactive &&
                focusState.current.composing
              )
                composer.current?.querySelector('textarea')?.focus();
            });
        }}
        onRefresh={() => setRefresh((value) => value + 1)}
        onOpenFiles={openFiles}
        onReconnect={() => void connect()}
      />
      <VMTaskNotices
        interactive={!!interactive}
        busy={busy}
        action={action}
        hasPending={!!pending}
        error={error}
        pollError={pollError}
        connectionError={connectionError}
        recoveryError={recoveryError}
        stale={stale}
        recovery={recovery}
        onReconnect={() => void connect()}
        onReadRecovery={requests.readRecovery}
        onDismissRecovery={dismissRecovery}
        onRecoverPending={(pendingRecovery) => {
          void requests.recover(pendingRecovery, (result) => {
            show(result);
            setFeedback(
              `Recovered attempt ${result.attempt.number} · ${result.attempt.status}`,
            );
          });
        }}
      />
      <div
        className={`vm-task-workspace${composing ? ' is-composing' : ''}${selectedId && !browsing ? ' is-reading' : ''}`}
      >
        <VMTaskHistoryNav
          taskListRef={taskList}
          loaded={loaded}
          pollError={pollError}
          results={results}
          selectedId={selectedId}
          interactive={!!interactive}
          commandLabel={commandLabel}
          onSelectTask={(result) => {
            setFocusRequest((value) => value + 1);
            setComposing(false);
            setBrowsing(false);
            desktop.updateWindowState(window.id, {
              taskId: result.task.id,
              attemptId: result.task.currentAttemptId,
            });
          }}
        />
        <VMTaskComposeForm
          composerRef={composer}
          executionOptionsRef={executionOptions}
          composing={composing}
          interactive={!!interactive}
          busy={busy}
          hasPending={!!pending}
          hasRecoveryError={!!recoveryError}
          submitting={action === 'submit'}
          binding={binding}
          hostId={hostId}
          projectId={projectId}
          command={command}
          directory={directory}
          timeout={timeout}
          cpus={cpus}
          memoryMiB={memoryMiB}
          maxProcesses={maxProcesses}
          logKiB={logKiB}
          customOptions={customOptions}
          onFocusCapture={() => setFocusRequest(0)}
          onSubmit={submit}
          onCommandChange={setCommand}
          onDirectoryChange={setDirectory}
          onTimeoutChange={setTimeoutSeconds}
          onCPUsChange={setCPUs}
          onMemoryMiBChange={setMemoryMiB}
          onMaxProcessesChange={setMaxProcesses}
          onLogKiBChange={setLogKiB}
        />
        <VMTaskDetailPane
          resultSurfaceRef={resultSurface}
          outputRef={output}
          composing={composing}
          interactive={!!interactive}
          busy={busy}
          hasPending={!!pending}
          hasRecoveryError={!!recoveryError}
          binding={binding}
          hostId={hostId}
          projectId={projectId}
          selected={selected}
          attempt={attempt}
          commandLabel={commandLabel}
          log={log}
          logKey={logKey}
          logOffset={logOffset}
          followLatest={followLatest}
          pagePending={pagePending}
          paginated={paginated}
          showLatest={showLatest}
          pollError={pollError}
          onSelectAttempt={(nextAttemptId) =>
            desktop.updateWindowState(window.id, { attemptId: nextAttemptId })
          }
          onCancel={cancel}
          onRetry={retry}
          onLogViewChange={setLogView}
        />
      </div>
      <StatusBar>
        <span title={stale ? pollError : feedback}>
          {stale
            ? 'Task state unavailable'
            : feedback ||
              (loaded
                ? `${results.length} project ${results.length === 1 ? 'task' : 'tasks'}`
                : 'Loading tasks…')}
        </span>
      </StatusBar>
    </div>
  );
}
