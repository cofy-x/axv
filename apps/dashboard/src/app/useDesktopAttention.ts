import { useEffect, useMemo, useRef, useState } from 'react';
import { useVisiblePoller } from '../shared/api/useVisiblePoller';
import {
  attentionPillSummary,
  buildAttentionItems,
  codexAttentionBadge,
} from '../shared/desktop/attention';
import type {
  AttentionPillSummary,
  DesktopAttentionItem,
} from '../shared/desktop/attention';
import { codexAPI, sessionKey } from '../shared/domains/codex/api';
import type { CodexSessionRecord } from '../shared/domains/codex/api';
import { vmCodexAPI } from '../shared/domains/codex/vm-api';
import { fetchReviewInbox } from '../shared/domains/github-review/inbox';
import type { ReviewJobSummary } from '../shared/domains/github-review/inbox';
import type { Machine } from '../shared/domains/machines/types';
import {
  mergeSessionActivity,
  subscribeSessionActivityPassive,
} from '../features/codex/activity';
import {
  mergeSessionMetadata,
  subscribeSessionMetadata,
} from '../features/codex/metadata';

export {
  attentionPillSummary,
  buildAttentionItems,
  codexAttentionBadge,
  type AttentionPillSummary,
  type DesktopAttentionItem,
};

export function useDesktopAttention({
  enabled,
  codexReady,
  machines,
}: {
  enabled: boolean;
  codexReady: boolean;
  machines: Machine[];
}) {
  const [codexSessions, setCodexSessions] = useState<CodexSessionRecord[]>([]);
  const [reviewJobs, setReviewJobs] = useState<ReviewJobSummary[]>([]);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const codexMachines = useMemo(
    () =>
      machines.filter(
        (machine) =>
          machine.status === 'running' &&
          machine.ready &&
          machine.guestCapabilities?.includes('codex'),
      ),
    [machines],
  );
  const vmTargetsRef = useRef(codexMachines);
  vmTargetsRef.current = codexMachines;
  const vmResetKey = codexMachines
    .map((machine) => `${machine.hostId}:${machine.id}`)
    .join(',');

  useEffect(() => {
    const unsubscribeActivity = subscribeSessionActivityPassive((update) => {
      setCodexSessions((current) => {
        const index = current.findIndex(
          (item) =>
            sessionKey(item) === sessionKey(update) &&
            item.runId === update.runId,
        );
        if (index < 0) return [update, ...current];
        const next = [...current];
        next[index] = mergeSessionActivity(current[index]!, update);
        return next;
      });
    });
    const unsubscribeMetadata = subscribeSessionMetadata((metadata) => {
      setCodexSessions((current) =>
        current.map((session) => mergeSessionMetadata(session, metadata)),
      );
    });
    return () => {
      unsubscribeActivity();
      unsubscribeMetadata();
    };
  }, []);

  const { refresh } = useVisiblePoller({
    enabled,
    intervalMs: 8000,
    timeoutMs: 12000,
    resetKey: `${codexReady}:${vmResetKey}`,
    read: async ({ signal, isCurrent }) => {
      const vmTargets = vmTargetsRef.current;
      const [hostCodexResult, vmCodexResult, reviewResult] =
        await Promise.allSettled([
          codexReady
            ? codexAPI.list(signal)
            : Promise.resolve({ sessions: [] as CodexSessionRecord[] }),
          Promise.all(
            vmTargets.map((machine) =>
              vmCodexAPI
                .list(
                  {
                    hostId: machine.hostId,
                    machineId: machine.id,
                    machineName: machine.spec.name || machine.id,
                  },
                  signal,
                )
                .then((res) => res.sessions)
                .catch(() => [] as CodexSessionRecord[]),
            ),
          ),
          fetchReviewInbox('action', '', signal),
        ]);
      if (!mounted.current || !isCurrent() || signal.aborted) return;

      if (
        hostCodexResult.status === 'fulfilled' ||
        vmCodexResult.status === 'fulfilled'
      ) {
        setCodexSessions((previous) => {
          const hostList =
            hostCodexResult.status === 'fulfilled' &&
            Array.isArray(hostCodexResult.value?.sessions)
              ? hostCodexResult.value.sessions
              : previous.filter((session) => !session.machineId);
          const vmList =
            vmCodexResult.status === 'fulfilled'
              ? vmCodexResult.value.flat()
              : previous.filter((session) => !!session.machineId);
          return [...hostList, ...vmList];
        });
      }

      if (
        reviewResult.status === 'fulfilled' &&
        Array.isArray(reviewResult.value?.jobs)
      ) {
        setReviewJobs(reviewResult.value.jobs);
      }
    },
    onError: () => {
      /* Global top-bar indicator stays non-intrusive on transient errors. */
    },
  });

  const items = useMemo(
    () => buildAttentionItems(codexSessions, reviewJobs),
    [codexSessions, reviewJobs],
  );
  const summary = useMemo(() => attentionPillSummary(items), [items]);

  return {
    items,
    summary,
    codexSessions,
    reviewJobs,
    refresh,
  };
}
