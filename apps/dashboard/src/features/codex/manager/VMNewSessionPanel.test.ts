import { afterEach, expect, it, vi } from 'vitest';
import { startVMInstallPoller } from './VMNewSessionPanel';
import { vmCodexAPI } from '../../../shared/domains/codex/vm-api';
import type { GuestCodexInstallStatus } from '../../../shared/domains/codex/vm-api';

const target = { hostId: 'host', machineId: 'a', machineName: 'A' };

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('isolates a slow installation read across VM selection and unmount', async () => {
  vi.useFakeTimers();
  let finish!: (status: GuestCodexInstallStatus) => void;
  const read = vi
    .spyOn(vmCodexAPI, 'installStatus')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue({ state: 'running' });
  const onStatus = vi.fn();
  const onError = vi.fn();
  const stop = startVMInstallPoller(target, () => true, onStatus, onError);
  const signal = read.mock.calls[0][1]!;
  await vi.advanceTimersByTimeAsync(6000);
  expect(read).toHaveBeenCalledOnce();
  expect(signal.aborted).toBe(false);
  stop();
  expect(signal.aborted).toBe(true);

  const next = { ...target, machineId: 'b' };
  const stopNext = startVMInstallPoller(next, () => true, onStatus, onError);
  finish({ state: 'succeeded' });
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenLastCalledWith(next, expect.any(AbortSignal));
  expect(onStatus).toHaveBeenCalledExactlyOnceWith({ state: 'running' });
  expect(onError).not.toHaveBeenCalled();
  stopNext();
  await vi.advanceTimersByTimeAsync(2000);
  expect(read).toHaveBeenCalledTimes(2);
});

it('suppresses late status and errors once the target identity has changed', async () => {
  vi.useFakeTimers();
  const read = vi
    .spyOn(vmCodexAPI, 'installStatus')
    .mockResolvedValueOnce({ state: 'failed', message: 'Old VM' })
    .mockRejectedValueOnce(new Error('Unavailable'));
  let selected = true;
  const onStatus = vi.fn();
  const onError = vi.fn();
  const stop = startVMInstallPoller(target, () => selected, onStatus, onError);
  selected = false;
  await vi.advanceTimersByTimeAsync(2000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(onStatus).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
  stop();
});

it('reports a current polling failure to the panel and retries after an aborted read', async () => {
  vi.useFakeTimers();
  vi.spyOn(vmCodexAPI, 'installStatus')
    .mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'))
    .mockRejectedValueOnce(new Error('Guest agent unavailable'))
    .mockResolvedValueOnce({ state: 'succeeded' });
  const setPanelError = vi.fn();
  const onStatus = vi.fn();
  const stop = startVMInstallPoller(
    target,
    () => true,
    onStatus,
    setPanelError,
  );
  await vi.advanceTimersByTimeAsync(2000);
  expect(setPanelError).toHaveBeenCalledExactlyOnceWith(
    'Guest agent unavailable',
  );
  await vi.advanceTimersByTimeAsync(2000);
  expect(onStatus).toHaveBeenCalledExactlyOnceWith({ state: 'succeeded' });
  stop();
});

it('shows a read deadline on the current VM without accepting its late status', async () => {
  vi.useFakeTimers();
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  vi.spyOn(vmCodexAPI, 'installStatus').mockResolvedValue({
    state: 'succeeded',
  });
  const onStatus = vi.fn();
  const onError = vi.fn();
  const stop = startVMInstallPoller(target, () => true, onStatus, onError);
  deadline.abort(new DOMException('Install status timed out', 'TimeoutError'));
  await vi.advanceTimersByTimeAsync(0);
  expect(onStatus).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledExactlyOnceWith('Install status timed out');
  stop();
});
