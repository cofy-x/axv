import { useCallback, useEffect, useRef, useState } from 'react';
import { createPollingTask } from './polling-task';
import type { PollingTaskHandle } from './polling-task';

export interface PollingResourceState<T> {
  value?: T;
  loading: boolean;
  error?: string;
}

export interface UsePollingResourceOptions {
  pollMs?: number;
  timeoutMs?: number;
  formatError?: (error: unknown) => string;
}

export interface PollingResourceController<T> {
  start: () => void;
  stop: () => void;
  accept: (value: T) => void;
}

const defaultFormatError = (error: unknown) =>
  error instanceof Error ? error.message : 'Could not load this view.';

/** Creates a serial polling controller whose generation guard supersedes stale reads on accept. */
export function createPollingResourceController<T>({
  read,
  pollMs,
  timeoutMs = 15000,
  formatError = defaultFormatError,
  onUpdate,
}: {
  read: (signal: AbortSignal) => Promise<T>;
  pollMs?: number;
  timeoutMs?: number;
  formatError?: (error: unknown) => string;
  onUpdate: (
    updater: (previous: PollingResourceState<T>) => PollingResourceState<T>,
  ) => void;
}): PollingResourceController<T> {
  let generation = 0;
  let poller: PollingTaskHandle | null = null;

  const start = () => {
    poller?.stop();
    const current = ++generation;
    const next = createPollingTask({
      timeoutMs,
      intervalMs: pollMs,
      onStart: () => {
        if (generation === current) {
          onUpdate((previous) => ({ ...previous, loading: true }));
        }
      },
      read: async ({ signal, isCurrent }) => {
        const value = await read(signal);
        if (!isCurrent()) return;
        signal.throwIfAborted();
        if (generation === current) {
          onUpdate(() => ({ value, loading: false, error: undefined }));
        }
      },
      onError: (error) => {
        if (generation === current) {
          onUpdate((previous) => ({
            ...previous,
            loading: false,
            error: formatError(error),
          }));
        }
      },
    });
    poller = next;
    next.start();
  };

  const stop = () => {
    generation++;
    poller?.stop();
    poller = null;
  };

  const accept = (value: T) => {
    generation++;
    poller?.stop();
    poller = null;
    onUpdate(() => ({ value, loading: false, error: undefined }));
  };

  return { start, stop, accept };
}

/** Applies an accepted value whether polling is currently active or paused. */
export function acceptPollingResourceValue<T>(
  controller: PollingResourceController<T> | null,
  value: T,
  onUpdate: (state: PollingResourceState<T>) => void,
  onRestart: () => void,
) {
  if (controller) {
    controller.accept(value);
    onRestart();
  } else {
    onUpdate({ value, loading: false, error: undefined });
  }
}

/** Owns serial read + optional interval polling for active feature views. */
export function usePollingResource<T>(
  read: (signal: AbortSignal) => Promise<T>,
  active: boolean,
  { pollMs, timeoutMs = 15000, formatError }: UsePollingResourceOptions = {},
) {
  const [state, setState] = useState<PollingResourceState<T>>({
    loading: true,
  });
  const [revision, setRevision] = useState(0);
  const latestFormatError = useRef(formatError);
  latestFormatError.current = formatError;
  const controller = useRef<PollingResourceController<T> | null>(null);

  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const accept = useCallback((value: T) => {
    acceptPollingResourceValue(controller.current, value, setState, () =>
      setRevision((current) => current + 1),
    );
  }, []);

  useEffect(() => {
    if (!active) return;
    const current = createPollingResourceController({
      read,
      pollMs,
      timeoutMs,
      formatError: (error) =>
        (latestFormatError.current ?? defaultFormatError)(error),
      onUpdate: setState,
    });
    controller.current = current;
    current.start();
    return () => {
      current.stop();
      if (controller.current === current) controller.current = null;
    };
  }, [active, pollMs, read, revision, timeoutMs]);

  return { ...state, refresh, accept };
}
