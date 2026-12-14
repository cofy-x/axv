import {
  listVMSessions,
  vmCodexTargets,
} from '../../../shared/domains/codex/vm-api';
import { hostCodexSessions } from '../../../shared/domains/codex/session-api';
import { desktopDatabase } from '../../../shared/api/desktop';
import { machinesApi } from '../../../shared/domains/machines/api';
import { mergeSessionSnapshot } from '../../../shared/domains/codex/activity';
import { sessionKey } from '../../../shared/domains/codex/api';
import type { CodexSessionRecord } from '../../../shared/domains/codex/api';

export async function loadSessionSources(signal: AbortSignal) {
  const [host, inventory] = await Promise.all([
    hostCodexSessions.list(signal),
    machinesApi.machines(signal).catch(() => ({ machines: [] })),
  ]);
  desktopDatabase.assertUnchanged();
  const machines = Array.isArray(inventory.machines) ? inventory.machines : [];
  const vmSessions = await listVMSessions(vmCodexTargets(machines), signal);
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
