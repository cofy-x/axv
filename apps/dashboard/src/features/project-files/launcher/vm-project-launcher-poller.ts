import { createPollingTask } from '../../../shared/api/polling-task';
import { desktopDatabase } from '../../../shared/api/desktop';
import { machinesApi } from '../../../shared/domains/machines/api';
import { vmProjectsAPI } from '../../../shared/domains/projects/vm-api';
import type { VMProjectVolumeScope } from '../../../shared/domains/machines/vm-project-volume';

export function shortResourceId(id: string): string {
  const stripped = id.replace(/^(?:project|vol)-/, '');
  return (stripped || id).slice(0, 8);
}

export async function readInventory(
  scopedHostId: string | undefined,
  signal: AbortSignal,
) {
  const info = await machinesApi.info(
    signal,
    scopedHostId ? { hostId: scopedHostId } : undefined,
  );
  if (!info.configured || !info.hostId)
    throw new Error(info.reason || 'Start a VM host to open VM projects.');
  if (scopedHostId && info.hostId !== scopedHostId)
    throw new Error(
      'Reconnect to the original VM host to open these project files.',
    );
  const binding = { hostId: info.hostId };
  const [{ machines }, { volumes }, { projects }] = await Promise.all([
    machinesApi.machines(signal, binding),
    machinesApi.volumes(signal, binding),
    vmProjectsAPI.list(info.hostId, signal),
  ]);
  return { hostId: info.hostId, machines, volumes, projects };
}

export type Inventory = Awaited<ReturnType<typeof readInventory>>;

export function isScopedVMBooting(
  data: Inventory,
  scope?: VMProjectVolumeScope,
) {
  if (!scope || data.hostId !== scope.hostId) return false;
  const machine = data.machines.find((item) => item.id === scope.machineId);
  const volume = data.volumes.find((item) => item.id === scope.volumeId);
  return (
    !!machine &&
    machine.desired === 'running' &&
    (!machine.ready ||
      machine.status !== 'running' ||
      (!!volume && volume.status !== 'ready')) &&
    !['failed', 'deleted'].includes(machine.status)
  );
}

export function createVMProjectPoller(
  scope: VMProjectVolumeScope | undefined,
  callbacks: {
    onStart: () => void;
    onData: (data: Inventory) => void;
    onError: (message: string) => void;
  },
) {
  let booting = false;
  return createPollingTask({
    timeoutMs: 15000,
    intervalMs: () => (booting ? 1500 : 0),
    onStart: callbacks.onStart,
    read: async ({ signal, isCurrent }) => {
      const data = await readInventory(scope?.hostId, signal);
      if (!isCurrent()) return;
      signal.throwIfAborted();
      desktopDatabase.assertActive();
      booting = isScopedVMBooting(data, scope);
      callbacks.onData(data);
    },
    onError: (error) =>
      callbacks.onError(error instanceof Error ? error.message : String(error)),
  });
}
