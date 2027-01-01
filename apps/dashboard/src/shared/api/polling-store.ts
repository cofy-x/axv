import { createPollingTask } from './polling-task';
import type { PollingTaskHandle } from './polling-task';

export interface PollingSnapshot {
  loading: boolean;
  error?: string;
}

export interface PollingStoreOptions<
  TSnapshot extends PollingSnapshot,
  TResult,
> {
  initial: TSnapshot;
  read: (signal: AbortSignal) => Promise<TResult>;
  toSnapshot: (value: TResult) => Partial<TSnapshot>;
  formatError: (error: unknown, signal: AbortSignal) => string;
  intervalMs?: number;
  timeoutMs?: number;
}

/** Coordinates reference-counted read-only polling across view subscribers. */
export class PollingStore<TSnapshot extends PollingSnapshot, TResult> {
  private snapshot: TSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly poller: PollingTaskHandle;

  constructor(
    private readonly options: PollingStoreOptions<TSnapshot, TResult>,
  ) {
    this.snapshot = options.initial;
    this.poller = createPollingTask({
      timeoutMs: options.timeoutMs ?? 8000,
      intervalMs: options.intervalMs ?? 5000,
      onStart: () =>
        this.publish({ loading: true } as unknown as Partial<TSnapshot>),
      read: async ({ signal, isCurrent }) => {
        const result = await this.options.read(signal);
        if (!isCurrent()) return;
        signal.throwIfAborted();
        this.publish({
          ...this.options.toSnapshot(result),
          error: undefined,
        } as Partial<TSnapshot>);
      },
      onError: (error, { signal }) =>
        this.publish({
          error: this.options.formatError(error, signal),
        } as unknown as Partial<TSnapshot>),
      onSettled: () =>
        this.publish({ loading: false } as unknown as Partial<TSnapshot>),
    });
  }

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.poller.start();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size) return;
      this.poller.stop();
    };
  };

  refresh = () => {
    if (!this.listeners.size) return;
    this.poller.refresh();
  };

  accept = (value: TResult) => {
    this.publish({
      ...this.options.toSnapshot(value),
      error: undefined,
      loading: false,
    } as Partial<TSnapshot>);
  };

  private publish(update: Partial<TSnapshot>) {
    this.snapshot = { ...this.snapshot, ...update };
    for (const listener of this.listeners) listener();
  }
}
