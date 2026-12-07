import { SerialPoller } from './serial-poller';
import type { PollContext } from './serial-poller';

export interface PollingTaskOptions {
  read: (context: PollContext) => Promise<void>;
  onStart?: () => void;
  onError: (error: unknown, context: PollContext) => void;
  onSettled?: () => void;
  intervalMs?: number | (() => number);
  timeoutMs: number;
}

export interface PollingTaskHandle {
  start: () => void;
  stop: () => void;
  refresh: () => void;
  reschedule: () => void;
}

/** Creates an imperative polling task handle backed by SerialPoller. */
export function createPollingTask(
  options: PollingTaskOptions,
): PollingTaskHandle {
  const poller = new SerialPoller(options);
  return {
    start: () => poller.start(),
    stop: () => poller.stop(),
    refresh: () => poller.refresh(),
    reschedule: () => poller.reschedule(),
  };
}

/** Starts an imperative polling task immediately and returns a stop cleanup callback. */
export function startPollingTask(options: PollingTaskOptions): () => void {
  const task = createPollingTask(options);
  task.start();
  return () => task.stop();
}
