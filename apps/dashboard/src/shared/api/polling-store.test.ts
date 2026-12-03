import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PollingStore } from './polling-store';

interface SampleSnapshot {
  value?: string;
  loading: boolean;
  error?: string;
}

const cleanup: (() => void)[] = [];

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  for (const unsubscribe of cleanup.splice(0)) unsubscribe();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('PollingStore', () => {
  it('starts on the first subscriber and stops when the last detaches', async () => {
    const read = vi.fn<(_signal: AbortSignal) => Promise<string>>(
      async () => 'ready',
    );
    const store = new PollingStore<SampleSnapshot, string>({
      initial: { loading: true },
      read,
      toSnapshot: (value) => ({ value }),
      formatError: (error) => String(error),
      intervalMs: 5000,
    });

    await vi.advanceTimersByTimeAsync(10000);
    expect(read).not.toHaveBeenCalled();

    const firstListener = vi.fn();
    const secondListener = vi.fn();
    const unsubFirst = store.subscribe(firstListener);
    const unsubSecond = store.subscribe(secondListener);
    cleanup.push(unsubFirst, unsubSecond);

    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot()).toEqual({
      value: 'ready',
      loading: false,
      error: undefined,
    });
    expect(firstListener).toHaveBeenCalled();
    expect(secondListener).toHaveBeenCalled();

    unsubFirst();
    await vi.advanceTimersByTimeAsync(5000);
    expect(read).toHaveBeenCalledTimes(2);

    unsubSecond();
    await vi.advanceTimersByTimeAsync(10000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('ignores refresh without subscribers and clears stale error after recovery', async () => {
    const read = vi.fn<(_signal: AbortSignal) => Promise<string>>(
      async () => 'ok',
    );
    const store = new PollingStore<SampleSnapshot, string>({
      initial: { loading: true },
      read,
      toSnapshot: (value) => ({ value }),
      formatError: (error, signal) =>
        signal.aborted
          ? 'Timed out.'
          : error instanceof Error
            ? error.message
            : 'Failed.',
    });

    store.refresh();
    expect(read).not.toHaveBeenCalled();

    cleanup.push(store.subscribe(() => undefined));
    await vi.advanceTimersByTimeAsync(0);
    read.mockRejectedValueOnce(new Error('Network down'));
    store.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getSnapshot()).toEqual({
      value: 'ok',
      loading: false,
      error: 'Network down',
    });

    store.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getSnapshot()).toEqual({
      value: 'ok',
      loading: false,
      error: undefined,
    });
  });
});
