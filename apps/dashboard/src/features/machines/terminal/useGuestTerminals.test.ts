import { afterEach, expect, it, vi } from 'vitest';
import { machinesApi } from '../../../shared/domains/machines/api';
import type { GuestTerminal } from '../../../shared/domains/machines/api';
import { startGuestTerminalPolling } from './useGuestTerminals';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('sorts the original VM roster, clears it on failure and retries five seconds after settlement', async () => {
  vi.useFakeTimers();
  const terminals = [
    { id: 'b', sequence: 2, bootId: 'boot', status: 'running' },
    { id: 'first', bootId: 'boot', status: 'ended' },
    { id: 'a', sequence: 2, bootId: 'boot', status: 'running' },
  ];
  const read = vi
    .spyOn(machinesApi, 'terminals')
    .mockResolvedValue({ terminals })
    .mockRejectedValueOnce(new Error('Guest offline'));
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  const publish = vi.fn();
  const stop = startGuestTerminalPolling('vm', 'host', 'generation-1', publish);
  await vi.advanceTimersByTimeAsync(4999);
  expect(timeout).toHaveBeenCalledWith(15000);
  expect(read).toHaveBeenCalledExactlyOnceWith(
    'vm',
    'host',
    expect.any(AbortSignal),
  );
  expect(publish).toHaveBeenCalledWith({
    scope: 'generation-1',
    terminals: [],
    error: 'Guest offline',
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(publish).toHaveBeenLastCalledWith({
    scope: 'generation-1',
    terminals: [terminals[1], terminals[2], terminals[0]],
  });
  stop();
  await vi.advanceTimersByTimeAsync(5000);
  expect(read).toHaveBeenCalledTimes(2);
});

it('retires an outstanding read before publishing the replacement runtime', async () => {
  vi.useFakeTimers();
  let resolve!: (value: { terminals: GuestTerminal[] }) => void;
  const read = vi
    .spyOn(machinesApi, 'terminals')
    .mockImplementationOnce(
      () =>
        new Promise((yes) => {
          resolve = yes;
        }),
    )
    .mockResolvedValue({ terminals: [] });
  const publish = vi.fn();
  const stop = startGuestTerminalPolling('vm', 'host', 'generation-1', publish);
  const signal = read.mock.calls[0][2];
  await vi.advanceTimersByTimeAsync(10000);
  expect(read).toHaveBeenCalledOnce();
  stop();
  expect(signal?.aborted).toBe(true);
  const stopReplacement = startGuestTerminalPolling(
    'vm',
    'host',
    'generation-2',
    publish,
  );
  resolve({
    terminals: [{ id: 'old', bootId: 'old-boot', status: 'running' }],
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(publish).toHaveBeenCalledExactlyOnceWith({
    scope: 'generation-2',
    terminals: [],
  });
  stopReplacement();
});
