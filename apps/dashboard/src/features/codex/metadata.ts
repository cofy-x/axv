import { desktopDatabase } from '../../shared/api/desktop';
import { sessionKey } from '../../shared/domains/codex/api';
import type { CodexSessionRecord } from '../../shared/domains/codex/api';

type Listener = (session: CodexSessionRecord) => void;

const listeners = new Set<Listener>();

/** Metadata updates never overwrite process or connection state. */
export function mergeSessionMetadata(
  session: CodexSessionRecord,
  metadata: CodexSessionRecord,
): CodexSessionRecord {
  if (
    sessionKey(session) !== sessionKey(metadata) ||
    metadata.metadataRevision <= session.metadataRevision
  )
    return session;
  return {
    ...session,
    title: metadata.title,
    archivedAt: metadata.archivedAt,
    metadataRevision: metadata.metadataRevision,
  };
}

export function publishSessionMetadata(session: CodexSessionRecord) {
  desktopDatabase.assertUnchanged();
  for (const listener of listeners) listener(session);
}

export function subscribeSessionMetadata(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
