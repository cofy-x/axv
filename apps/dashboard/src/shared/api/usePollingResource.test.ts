import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  acceptPollingResourceValue,
  createPollingResourceController,
} from './usePollingResource';
import type { PollingResourceState } from './usePollingResource';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('createPollingResourceController', () => {
  it('ignores stale in-flight reads after accept() supersedes generation', async () => {
    let state: PollingResourceState<string> = { loading: true };
    let resolveFirst!: (value: string) => void;
    const controller = createPollingResourceController<string>({
      read: () =>
        new Promise<string>((resolve) => {
          resolveFirst = resolve;
        }),
      onUpdate: (updater) => {
        state = updater(state);
      },
    });

    controller.start();
    expect(state).toEqual({ loading: true });

    controller.accept('accepted-value');
    expect(state).toEqual({
      value: 'accepted-value',
      loading: false,
      error: undefined,
    });

    resolveFirst('stale-value');
    await vi.advanceTimersByTimeAsync(0);
    expect(state.value).toBe('accepted-value');
  });

  it('polls serially and formats errors cleanly while retaining prior value', async () => {
    let state: PollingResourceState<number> = { loading: true };
    const read = vi
      .fn<(_signal: AbortSignal) => Promise<number>>()
      .mockResolvedValueOnce(1)
      .mockRejectedValueOnce(new Error('temporary glitch'))
      .mockResolvedValueOnce(2);

    const controller = createPollingResourceController<number>({
      read,
      pollMs: 5000,
      formatError: (error) =>
        error instanceof Error ? `custom: ${error.message}` : 'unknown',
      onUpdate: (updater) => {
        state = updater(state);
      },
    });

    controller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(state).toEqual({ value: 1, loading: false, error: undefined });

    await vi.advanceTimersByTimeAsync(5000);
    expect(state).toEqual({
      value: 1,
      loading: false,
      error: 'custom: temporary glitch',
    });

    await vi.advanceTimersByTimeAsync(5000);
    expect(state).toEqual({ value: 2, loading: false, error: undefined });

    controller.stop();
    await vi.advanceTimersByTimeAsync(10000);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('updates state directly when accept() runs while polling is inactive', () => {
    const onUpdate = vi.fn();
    const onRestart = vi.fn();

    acceptPollingResourceValue(null, 'sse-update', onUpdate, onRestart);

    expect(onUpdate).toHaveBeenCalledWith({
      value: 'sse-update',
      loading: false,
      error: undefined,
    });
    expect(onRestart).not.toHaveBeenCalled();

    const activeController = {
      start: vi.fn(),
      stop: vi.fn(),
      accept: vi.fn(),
    };
    acceptPollingResourceValue(activeController, 'manual', onUpdate, onRestart);

    expect(activeController.accept).toHaveBeenCalledWith('manual');
    expect(onRestart).toHaveBeenCalledTimes(1);
  });
});
