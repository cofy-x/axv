import {
  projectBindingKey,
  sameProjectBinding,
} from '../../../shared/domains/projects/vm-project-binding';
import { createPollingTask } from '../../../shared/api/polling-task';
import type {
  VMProjectBinding,
  VMProjectContent,
} from '../../../shared/domains/projects/vm-api';

export interface VMFileObservation {
  projectId: string;
  binding: VMProjectBinding;
  path: string;
  navigation: number;
  input: number;
  save: number;
  sha256: string;
  dirty: boolean;
  acceptBlocked: boolean;
}

export function vmFileTargetKey(
  projectId: string,
  binding: VMProjectBinding,
  path: string,
) {
  return JSON.stringify([projectId, projectBindingKey(binding), path]);
}

export function sameVMFileObservation(
  captured: VMFileObservation,
  current: VMFileObservation | null,
) {
  return (
    !!current &&
    captured.projectId === current.projectId &&
    captured.path === current.path &&
    sameProjectBinding(captured.binding, current.binding) &&
    captured.navigation === current.navigation &&
    captured.input === current.input &&
    captured.save === current.save &&
    captured.sha256 === current.sha256
  );
}

export function vmFileObservationDecision(
  captured: VMFileObservation,
  current: VMFileObservation | null,
  value: VMProjectContent,
): 'ignore' | 'same' | 'changed' | 'accept' {
  if (!sameVMFileObservation(captured, current)) return 'ignore';
  if (
    value.path !== captured.path ||
    value.project.id !== captured.projectId ||
    !sameProjectBinding(value.binding, captured.binding)
  )
    throw new Error('The file check returned another file or VM environment.');
  if (value.unchanged) {
    if (value.sha256 !== current!.sha256)
      throw new Error(
        'The file check returned an inconsistent unchanged response.',
      );
    return 'same';
  }
  if (value.sha256 === current!.sha256) return 'same';
  if (value.content === undefined)
    throw new Error('The file check returned incomplete file content.');
  return current!.dirty || current!.acceptBlocked ? 'changed' : 'accept';
}

interface ObserverOptions {
  snapshot: () => VMFileObservation | null;
  read: (
    captured: VMFileObservation,
    signal: AbortSignal,
  ) => Promise<VMProjectContent>;
  receive: (
    value: VMProjectContent,
    decision: 'same' | 'changed' | 'accept',
    captured: VMFileObservation,
  ) => void;
  fail: (error: unknown, captured: VMFileObservation) => void;
}

// One in-flight read per mounted observer. Visibility/input transitions can
// abort a read; epochs still reject replies from transports ignoring abort.
export function createVMFileObserver(options: ObserverOptions) {
  let closed = false;
  let visible = true;
  let started = false;
  let inFlight: VMFileObservation | null = null;
  let sample: VMFileObservation | null = null;
  const poller = createPollingTask({
    intervalMs: 2000,
    timeoutMs: 30000,
    async read({ signal, isCurrent }) {
      const captured = options.snapshot();
      sample = captured;
      if (!captured) return;
      inFlight = captured;
      try {
        const value = await options.read(captured, signal);
        signal.throwIfAborted();
        const decision = vmFileObservationDecision(
          captured,
          options.snapshot(),
          value,
        );
        if (decision !== 'ignore') options.receive(value, decision, captured);
      } finally {
        // A stopped transport can ignore abort. Resume only after it settles.
        inFlight = null;
        if (!isCurrent() && visible && !closed) start();
      }
    },
    onError(error) {
      if (sample && sameVMFileObservation(sample, options.snapshot()))
        options.fail(error, sample);
    },
  });

  function start() {
    started = true;
    poller.start();
  }

  function suspend() {
    started = false;
    poller.stop();
  }

  function check() {
    if (closed || !visible) return;
    if (inFlight) {
      const next = options.snapshot();
      if (!next) suspend();
      else if (!sameVMFileObservation(inFlight, next)) poller.refresh();
    } else if (started) poller.refresh();
    else start();
  }

  return {
    check,
    setVisible(next: boolean) {
      if (closed || visible === next) return;
      visible = next;
      if (!visible) suspend();
      else if (!inFlight) start();
    },
    stop() {
      closed = true;
      suspend();
    },
  };
}

export function vmFileBindingError(code?: string) {
  return (
    !!code &&
    [
      'binding_changed',
      'boot_changed',
      'instance_changed',
      'guest_identity_mismatch',
      'project_changed',
    ].includes(code)
  );
}
