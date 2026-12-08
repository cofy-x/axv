import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { desktopDatabase } from '../../../shared/api/desktop';
import { machinesApi } from '../../../shared/domains/machines/api';
import type { Machine, HostInfo } from '../../../shared/domains/machines/types';
import { vmProjectsAPI } from '../../../shared/domains/projects/vm-api';
import { createVMProjectPoller } from './VMProjectLauncher';

const scope = { hostId: 'host', machineId: 'machine', volumeId: 'volume' };
const booting = {
  id: 'machine',
  desired: 'running',
  status: 'starting',
  ready: false,
} as Machine;
const ready = { ...booting, status: 'running', ready: true };

function setup() {
  const info = vi
    .spyOn(machinesApi, 'info')
    .mockResolvedValue({ configured: true, hostId: 'host' } as HostInfo);
  const machines = vi
    .spyOn(machinesApi, 'machines')
    .mockResolvedValue({ machines: [booting] });
  const volumes = vi
    .spyOn(machinesApi, 'volumes')
    .mockResolvedValue({ volumes: [] });
  vi.spyOn(vmProjectsAPI, 'list').mockResolvedValue({ projects: [] });
  vi.spyOn(desktopDatabase, 'assertActive').mockReturnValue('database');
  const callbacks = { onStart: vi.fn(), onData: vi.fn(), onError: vi.fn() };
  const poller = createVMProjectPoller(scope, callbacks);
  return { poller, callbacks, info, machines, volumes };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('waits for each boot inventory, stops polling once ready, and supports explicit refresh', async () => {
  const { poller, callbacks, machines } = setup();
  poller.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(callbacks.onData).toHaveBeenCalledOnce();
  let finish!: (value: { machines: Machine[] }) => void;
  machines.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await vi.advanceTimersByTimeAsync(6000);
  expect(machines).toHaveBeenCalledTimes(2);
  expect(machines.mock.calls[1][0]?.aborted).toBe(false);
  finish({ machines: [ready] });
  await vi.advanceTimersByTimeAsync(6000);
  expect(machines).toHaveBeenCalledTimes(2);
  expect(callbacks.onData).toHaveBeenLastCalledWith(
    expect.objectContaining({ machines: [ready] }),
  );
  poller.refresh();
  await vi.advanceTimersByTimeAsync(0);
  expect(machines).toHaveBeenCalledTimes(3);
  poller.stop();
});

it('aborts a hidden launcher read and ignores late data', async () => {
  const { poller, machines, callbacks } = setup();
  let finish!: (value: { machines: Machine[] }) => void;
  machines.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  poller.start();
  await vi.advanceTimersByTimeAsync(0);
  poller.stop();
  expect(machines.mock.calls[0][0]?.aborted).toBe(true);
  finish({ machines: [booting] });
  await vi.advanceTimersByTimeAsync(6000);
  expect(callbacks.onData).not.toHaveBeenCalled();
  expect(callbacks.onError).not.toHaveBeenCalled();
  expect(machines).toHaveBeenCalledOnce();
});

it('rejects a different host before reading its inventory', async () => {
  const { poller, info, volumes, callbacks } = setup();
  info.mockResolvedValueOnce({ configured: true, hostId: 'other' } as HostInfo);
  poller.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(info).toHaveBeenCalledWith(expect.any(AbortSignal), {
    hostId: 'host',
  });
  expect(volumes).not.toHaveBeenCalled();
  expect(callbacks.onData).not.toHaveBeenCalled();
  expect(callbacks.onError).toHaveBeenCalledWith(
    'Reconnect to the original VM host to open these project files.',
  );
  poller.stop();
});
