export interface PollContext {
  signal: AbortSignal;
  isCurrent: () => boolean;
}

interface PollingTaskOptions {
  read: (context: PollContext) => Promise<void>;
  onStart?: () => void;
  onError: (error: unknown, context: PollContext) => void;
  onSettled?: () => void;
  intervalMs?: number | (() => number);
  timeoutMs: number;
}

type PollState =
  | { phase: 'stopped' | 'idle' }
  | { phase: 'waiting'; timer: ReturnType<typeof setTimeout> }
  | {
      phase: 'reading';
      controller: AbortController;
      refreshQueued: boolean;
    };

export interface PollingTaskHandle {
  start: () => void;
  stop: () => void;
  refresh: () => void;
  reschedule: () => void;
}

/** Owns read scheduling only; features retain data, identities and mutations. */
export function createPollingTask(
  options: PollingTaskOptions,
): PollingTaskHandle {
  let state: PollState = { phase: 'stopped' };

  function start() {
    if (state.phase !== 'stopped') return;
    state = { phase: 'idle' };
    void run();
  }

  function stop() {
    const previous = state;
    // Retire before aborting: abort listeners may immediately start new work.
    state = { phase: 'stopped' };
    if (previous.phase === 'waiting') clearTimeout(previous.timer);
    if (previous.phase === 'reading') previous.controller.abort();
  }

  function refresh() {
    const previous = state;
    if (previous.phase === 'stopped') return;
    if (previous.phase === 'reading') {
      previous.refreshQueued = true;
      return;
    }
    if (previous.phase === 'waiting') clearTimeout(previous.timer);
    state = { phase: 'idle' };
    void run();
  }

  function reschedule() {
    if (state.phase !== 'waiting') return;
    clearTimeout(state.timer);
    wait();
  }

  function wait() {
    const interval =
      typeof options.intervalMs === 'function'
        ? options.intervalMs()
        : options.intervalMs;
    if (!interval) {
      state = { phase: 'idle' };
      return;
    }
    const timer = setTimeout(() => {
      if (state.phase !== 'waiting' || state.timer !== timer) return;
      state = { phase: 'idle' };
      void run();
    }, interval);
    state = { phase: 'waiting', timer };
  }

  async function run() {
    if (state.phase !== 'idle') return;
    const reading = {
      phase: 'reading' as const,
      controller: new AbortController(),
      refreshQueued: false,
    };
    state = reading;
    const context: PollContext = {
      signal: AbortSignal.any([
        reading.controller.signal,
        AbortSignal.timeout(options.timeoutMs),
      ]),
      isCurrent: () => state === reading && !reading.controller.signal.aborted,
    };
    try {
      options.onStart?.();
      if (!context.isCurrent()) return;
      await options.read(context);
      context.signal.throwIfAborted();
    } catch (error) {
      if (context.isCurrent()) options.onError(error, context);
    } finally {
      if (state === reading) {
        const idle: PollState = { phase: 'idle' };
        state = idle;
        reading.controller.abort();
        if (state === idle) options.onSettled?.();
        // Notifications can synchronously stop, restart or refresh this owner.
        // Only this exact idle transition may schedule its next read.
        if (state === idle) {
          if (reading.refreshQueued) void run();
          else wait();
        }
      }
    }
  }

  return { start, stop, refresh, reschedule };
}

/** Starts an imperative polling task immediately and returns a stop cleanup callback. */
export function startPollingTask(options: PollingTaskOptions): () => void {
  const task = createPollingTask(options);
  task.start();
  return task.stop;
}
