import { hostCodexSessions } from '../../../shared/domains/codex/session-api';
import { afterEach, expect, it, vi } from 'vitest';
import { desktopDatabase } from '../../../shared/api/desktop';
import { machinesApi } from '../../../shared/domains/machines/api';
import type { Machine } from '../../../shared/domains/machines/types';
import type { CodexSessionRecord } from '../../../shared/domains/codex/api';
import {
  loadSessionSources,
  mergeSessionList,
  sessionsByCreationTime,
} from './session-list';
import { tagVMSession } from '../../../shared/domains/codex/session-api';

const host: CodexSessionRecord = {
  id: 'conversation',
  runId: 'run',
  target: 'host',
  projectPath: '/project',
  title: 'Host',
  metadataRevision: 1,
  tmuxSession: 'owned',
  tmuxSocket: '',
  attachCommand: '',
  status: 'running',
  createdAt: '2026-11-01T12:00:00Z',
  connections: 0,
  continuation: { state: 'active', activeRunId: 'run' },
};

const machine: Machine = {
  id: 'first',
  hostId: 'host',
  spec: {
    name: 'First VM',
    provider: 'lima',
    imageId: 'image',
    kind: 'development',
    resources: { cpus: 2, memoryMiB: 1024, diskGiB: 8 },
    projectGiB: 4,
    retainVolume: true,
  },
  revision: 1,
  desired: 'running',
  status: 'running',
  ready: true,
  guestState: 'ready',
  guestCapabilities: ['codex'],
  reserved: false,
  createdAt: '',
  updatedAt: '',
};
const target = {
  hostId: machine.hostId,
  machineId: machine.id,
  machineName: machine.spec.name,
};

afterEach(() => vi.restoreAllMocks());

it('loads eligible VMs concurrently and keeps source order for tied timestamps', async () => {
  const second = { ...target, machineId: 'second', machineName: 'second' };
  const machines = [
    machine,
    { ...machine, id: 'stopped', status: 'stopped' },
    { ...machine, id: 'unready', ready: false },
    { ...machine, id: 'unsupported', guestCapabilities: ['exec'] },
    { ...machine, id: 'unreachable' },
    { ...machine, id: 'second', spec: { ...machine.spec, name: '' } },
  ];
  const firstVM = tagVMSession(host, target);
  const secondVM = tagVMSession(host, second);
  const newest = {
    ...secondVM,
    id: 'newest',
    createdAt: '2026-11-02T12:00:00Z',
  };
  const hostList = vi
    .spyOn(hostCodexSessions, 'list')
    .mockResolvedValue({ sessions: [host] });
  const inventory = vi
    .spyOn(machinesApi, 'machines')
    .mockResolvedValue({ machines });
  let finishFirst!: (result: Response) => void;
  const vmList = vi
    .spyOn(globalThis, 'fetch')
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finishFirst = resolve;
      }),
    )
    .mockRejectedValueOnce(new Error('Guest offline'))
    .mockResolvedValueOnce(Response.json({ sessions: [host, newest] }));

  const signal = new AbortController().signal;
  const pending = loadSessionSources(signal);
  await vi.waitFor(() => expect(vmList).toHaveBeenCalledTimes(3));
  expect(hostList).toHaveBeenCalledWith(signal);
  expect(inventory).toHaveBeenCalledWith(signal);
  expect(vmList.mock.calls.map(([url]) => url)).toEqual(
    ['first', 'unreachable', 'second'].map(
      (id) => `/api/compute/machines/${id}/guest/codex/sessions`,
    ),
  );
  finishFirst(Response.json({ sessions: [host] }));
  const loaded = await pending;
  expect(loaded.machines).toBe(machines);
  expect(
    sessionsByCreationTime(loaded.host.sessions, loaded.vmSessions),
  ).toEqual([newest, host, firstVM, secondVM]);
});

it('keeps host sessions when inventory fails and propagates a failed host read', async () => {
  const error = new Error('Host unavailable');
  vi.spyOn(hostCodexSessions, 'list')
    .mockResolvedValueOnce({ sessions: [host] })
    .mockRejectedValueOnce(error);
  vi.spyOn(machinesApi, 'machines')
    .mockRejectedValueOnce(new Error('Inventory unavailable'))
    .mockResolvedValueOnce({ machines: [machine] });
  const vmList = vi.spyOn(globalThis, 'fetch');
  const signal = new AbortController().signal;
  await expect(loadSessionSources(signal)).resolves.toEqual({
    machines: [],
    host: { sessions: [host] },
    vmSessions: [],
  });
  await expect(loadSessionSources(signal)).rejects.toBe(error);
  expect(vmList).not.toHaveBeenCalled();
});

it('checks the desktop database before requesting guest sessions', async () => {
  vi.spyOn(hostCodexSessions, 'list').mockResolvedValue({ sessions: [host] });
  vi.spyOn(machinesApi, 'machines').mockResolvedValue({ machines: [machine] });
  const changed = new Error('Database changed');
  vi.spyOn(desktopDatabase, 'assertUnchanged').mockImplementation(() => {
    throw changed;
  });
  const vmList = vi.spyOn(globalThis, 'fetch');
  await expect(loadSessionSources(new AbortController().signal)).rejects.toBe(
    changed,
  );
  expect(vmList).not.toHaveBeenCalled();
});

it('isolates host and VM metadata and keeps newer activity only for the same run', () => {
  const newer: CodexSessionRecord = {
    ...host,
    title: 'Renamed host',
    metadataRevision: 2,
    activity: {
      observation: { instanceId: 'service', revision: 3 },
      state: 'working',
      needsAttention: false,
    },
  };
  const vm = tagVMSession({ ...newer, title: 'Renamed VM' }, target);
  const otherVM = tagVMSession(host, { ...target, hostId: 'other-host' });
  const siblingVM = tagVMSession(host, { ...target, machineId: 'other-vm' });
  const resumedVM = tagVMSession(
    {
      ...host,
      runId: 'next',
      continuation: { state: 'active', activeRunId: 'next' },
    },
    target,
  );
  const lateHost: CodexSessionRecord = {
    ...host,
    status: 'starting',
    activity: {
      observation: { instanceId: 'service', revision: 1 },
      state: 'idle',
      needsAttention: false,
    },
  };
  const merged = mergeSessionList(
    [newer, vm],
    [otherVM, resumedVM, lateHost, siblingVM],
  );
  expect(merged).toEqual([
    otherVM,
    { ...resumedVM, title: vm.title, metadataRevision: vm.metadataRevision },
    newer,
    siblingVM,
  ]);
  expect(merged[0]).toBe(otherVM);
});

it('uses the first previous match for repeated keys and drops rows absent from the refresh', () => {
  const first = { ...host, title: 'First', metadataRevision: 2 };
  const duplicate = { ...host, title: 'Duplicate', metadataRevision: 3 };
  const missing = { ...host, id: 'removed' };
  expect(mergeSessionList([first, duplicate, missing], [host, host])).toEqual([
    first,
    first,
  ]);
});
