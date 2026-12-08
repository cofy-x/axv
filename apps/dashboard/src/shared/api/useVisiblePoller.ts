import { useCallback, useEffect, useRef } from 'react';
import { SerialPoller } from './serial-poller';
import type { PollContext } from './serial-poller';

export interface VisibilitySource {
  readonly visibilityState: DocumentVisibilityState | string;
  addEventListener: (type: 'visibilitychange', listener: () => void) => void;
  removeEventListener: (type: 'visibilitychange', listener: () => void) => void;
}

export interface FocusSource {
  addEventListener: (type: 'focus', listener: () => void) => void;
  removeEventListener: (type: 'focus', listener: () => void) => void;
}

export interface VisiblePollControllerOptions {
  enabled: boolean;
  intervalMs: number;
  timeoutMs: number;
  read: (context: PollContext) => Promise<void>;
  onError: (error: unknown, context: PollContext) => void;
  canPoll?: () => boolean;
  visibility?: VisibilitySource;
  focus?: FocusSource;
}

/** Coordinates SerialPoller with page visibility and window focus events. */
export function startVisiblePoller({
  enabled,
  intervalMs,
  timeoutMs,
  read,
  onError,
  canPoll,
  visibility = document,
  focus = globalThis,
}: VisiblePollControllerOptions): {
  start: () => void;
  pause: () => void;
  refresh: () => void;
  stop: () => void;
} {
  const poller = new SerialPoller({
    intervalMs,
    timeoutMs,
    read: async (context) => {
      if (canPoll && !canPoll()) return;
      await read(context);
    },
    onError,
  });
  let disposed = false;
  let paused = false;

  const isVisible = () =>
    !disposed && !paused && enabled && visibility.visibilityState === 'visible';

  const sync = () => {
    if (isVisible()) {
      poller.start();
    } else {
      poller.stop();
    }
  };

  const onVisibilityChange = () => {
    if (isVisible()) {
      poller.start();
      poller.refresh();
    } else {
      poller.stop();
    }
  };

  const onFocus = () => {
    if (!isVisible()) return;
    poller.start();
    poller.refresh();
  };

  sync();
  visibility.addEventListener('visibilitychange', onVisibilityChange);
  focus.addEventListener('focus', onFocus);

  return {
    start: () => {
      paused = false;
      sync();
    },
    pause: () => {
      paused = true;
      poller.stop();
    },
    refresh: () => {
      if (isVisible()) poller.refresh();
    },
    stop: () => {
      disposed = true;
      visibility.removeEventListener('visibilitychange', onVisibilityChange);
      focus.removeEventListener('focus', onFocus);
      poller.stop();
    },
  };
}

export interface UseVisiblePollerOptions {
  enabled: boolean;
  resetKey?: unknown;
  intervalMs?: number;
  timeoutMs?: number;
  read: (context: PollContext) => Promise<void>;
  onError: (error: unknown, context: PollContext) => void;
  canPoll?: () => boolean;
}

/** Polls only while enabled and the document is visible, aborting immediately on hide or unmount. */
export function useVisiblePoller({
  enabled,
  resetKey,
  intervalMs = 4000,
  timeoutMs = 15000,
  read,
  onError,
  canPoll,
}: UseVisiblePollerOptions): { refresh: () => void } {
  const callbacks = useRef({ read, onError, canPoll });
  callbacks.current = { read, onError, canPoll };
  const controllerRef = useRef<ReturnType<typeof startVisiblePoller> | null>(
    null,
  );

  useEffect(() => {
    if (!enabled) {
      controllerRef.current = null;
      return;
    }
    const controller = startVisiblePoller({
      enabled,
      intervalMs,
      timeoutMs,
      read: (context) => callbacks.current.read(context),
      onError: (error, context) => callbacks.current.onError(error, context),
      canPoll: () =>
        callbacks.current.canPoll ? callbacks.current.canPoll() : true,
    });
    controllerRef.current = controller;
    return () => {
      controllerRef.current = null;
      controller.stop();
    };
  }, [enabled, resetKey, intervalMs, timeoutMs]);

  const refresh = useCallback(() => {
    controllerRef.current?.refresh();
  }, []);

  return { refresh };
}
