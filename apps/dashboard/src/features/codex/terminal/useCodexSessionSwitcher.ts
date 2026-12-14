import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { desktopDatabase } from '../../../shared/api/desktop';
import { useVisiblePoller } from '../../../shared/api/useVisiblePoller';
import {
  hasActivityAction,
  mergeSessionActivity,
  subscribeSessionActivity,
} from '../../../shared/domains/codex/activity';
import { sessionIsLive, sessionKey } from '../../../shared/domains/codex/api';
import type { CodexSessionRecord } from '../../../shared/domains/codex/api';
import {
  mergeSessionMetadata,
  subscribeSessionMetadata,
} from '../../../shared/domains/codex/metadata';
import {
  loadSessionSources,
  mergeSessionList,
  sessionsByCreationTime,
} from '../manager/session-list';
import { createInventorySource } from '../manager/useCodexSessionInventory';

const MAX_RECENT_SESSIONS = 6;

export interface SwitchableSessions {
  attention: CodexSessionRecord[];
  active: CodexSessionRecord[];
  recent: CodexSessionRecord[];
  all: CodexSessionRecord[];
  nextAttention?: CodexSessionRecord;
}

function activitySortTime(session: CodexSessionRecord): string {
  return session.activity?.updatedAt || session.createdAt;
}

export function selectSwitchableSessions(
  sessions: CodexSessionRecord[],
  currentSessionKey: string,
  currentRunId: string,
): SwitchableSessions {
  const candidates = sessions.filter(
    (session) =>
      !(
        sessionKey(session) === currentSessionKey &&
        session.runId === currentRunId
      ) &&
      (!session.archivedAt || hasActivityAction(session.activity)),
  );

  const attention = candidates
    .filter((session) => hasActivityAction(session.activity))
    .sort((a, b) => activitySortTime(b).localeCompare(activitySortTime(a)));

  const attentionIds = new Set(
    attention.map((session) => `${sessionKey(session)}:${session.runId}`),
  );

  const active = candidates.filter(
    (session) =>
      !attentionIds.has(`${sessionKey(session)}:${session.runId}`) &&
      sessionIsLive(session),
  );

  const activeIds = new Set(
    active.map((session) => `${sessionKey(session)}:${session.runId}`),
  );

  const recent = candidates
    .filter((session) => {
      const id = `${sessionKey(session)}:${session.runId}`;
      return !session.archivedAt && !attentionIds.has(id) && !activeIds.has(id);
    })
    .slice(0, MAX_RECENT_SESSIONS);

  return {
    attention,
    active,
    recent,
    all: [...attention, ...active, ...recent],
    nextAttention: attention[0],
  };
}

export function useCodexSessionSwitcher({
  currentSessionKey,
  currentRunId,
  visible,
}: {
  currentSessionKey: string;
  currentRunId: string;
  visible: boolean;
}) {
  const [sessions, setSessions] = useState<CodexSessionRecord[]>([]);
  const mounted = useRef(true);

  const source = useMemo(
    () =>
      createInventorySource(
        loadSessionSources,
        ({ host, vmSessions }) => {
          const ordered = sessionsByCreationTime(host.sessions, vmSessions);
          // Do not publish activity here; useCodexRunPolling owns the active run's badge.
          setSessions((current) => mergeSessionList(current, ordered));
        },
        () => {
          /* Background switcher read errors stay silent in the terminal toolbar. */
        },
        'Could not load Codex sessions.',
        mounted,
      ),
    [],
  );

  useEffect(() => {
    mounted.current = true;
    const unsubscribeMetadata = subscribeSessionMetadata((metadata) => {
      setSessions((current) =>
        current.map((session) => mergeSessionMetadata(session, metadata)),
      );
    });
    const unsubscribeActivity = subscribeSessionActivity((update) => {
      setSessions((current) =>
        current.map((session) =>
          mergeSessionMetadata(mergeSessionActivity(session, update), update),
        ),
      );
    });
    return () => {
      mounted.current = false;
      unsubscribeMetadata();
      unsubscribeActivity();
      source.cancel();
    };
  }, [source]);

  useVisiblePoller({
    enabled: visible,
    resetKey: `${currentSessionKey}:${currentRunId}`,
    intervalMs: 5000,
    timeoutMs: 10000,
    read: source.read,
    onError: source.onError,
    canPoll: () => !desktopDatabase.getSnapshot() && source.canPoll(),
  });

  const refresh = useCallback(() => {
    if (!desktopDatabase.getSnapshot()) void source.refresh();
  }, [source]);

  const switchable = useMemo(
    () => selectSwitchableSessions(sessions, currentSessionKey, currentRunId),
    [sessions, currentSessionKey, currentRunId],
  );

  return {
    ...switchable,
    refresh,
  };
}
