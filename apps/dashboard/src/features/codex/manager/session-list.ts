import { desktopDatabase } from '../../../shared/api/desktop';
import { machinesApi } from '../../../shared/domains/machines/api';
import { mergeSessionSnapshot } from '../activity';
import { codexAPI, sessionKey } from '../../../shared/domains/codex/api';
import type { CodexSessionRecord } from '../../../shared/domains/codex/api';
import { vmCodexAPI } from '../../../shared/domains/codex/vm-api';

export async function loadSessionSources(signal: AbortSignal) {
  const [host, inventory] = await Promise.all([
    codexAPI.list(signal),
    machinesApi.machines(signal).catch(() => ({ machines: [] })),
  ]);
  desktopDatabase.assertUnchanged();
  const machines = Array.isArray(inventory.machines) ? inventory.machines : [];
  const codexMachines = machines.filter(
    (machine) =>
      machine.status === 'running' &&
      machine.ready &&
      machine.guestCapabilities?.includes('codex'),
  );
  const vmSessions = await Promise.all(
    codexMachines.map((machine) =>
      vmCodexAPI
        .list(
          {
            hostId: machine.hostId,
            machineId: machine.id,
            machineName: machine.spec.name || machine.id,
          },
          signal,
        )
        .then((result) => result.sessions)
        .catch(() => []),
    ),
  );
  return { machines, host, vmSessions };
}

export function sessionsByCreationTime(
  hostSessions: CodexSessionRecord[],
  vmSessions: CodexSessionRecord[][],
) {
  return [...hostSessions, ...vmSessions.flat()].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}

export function mergeSessionList(
  current: CodexSessionRecord[],
  snapshots: CodexSessionRecord[],
) {
  const previousByKey = new Map<string, CodexSessionRecord>();
  for (const session of current) {
    const key = sessionKey(session);
    // Keep the first row if a source repeats a session key.
    if (!previousByKey.has(key)) previousByKey.set(key, session);
  }
  return snapshots.map((session) => {
    const previous = previousByKey.get(sessionKey(session));
    return previous ? mergeSessionSnapshot(previous, session) : session;
  });
}
