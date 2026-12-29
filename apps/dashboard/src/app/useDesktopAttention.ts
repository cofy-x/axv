import { readWorkflowAttention } from '../shared/domains/workflows/attention';
import type { WorkflowAttention } from '../shared/domains/workflows/attention';
import { hostCodexSessions } from '../shared/domains/codex/session-api';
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
import { sessionKey } from '../shared/domains/codex/api';
import type { CodexSessionRecord } from '../shared/domains/codex/api';
import { listVMSessions, vmCodexTargets } from '../shared/domains/codex/vm-api';
import { fetchReviewInbox } from '../shared/domains/github-review/inbox';
import type { ReviewJobSummary } from '../shared/domains/github-review/inbox';
import type { Machine } from '../shared/domains/machines/types';
import {
  mergeSessionActivity,
  subscribeSessionActivityPassive,
} from '../shared/domains/codex/activity';
import {
  mergeSessionMetadata,
  subscribeSessionMetadata,
} from '../shared/domains/codex/metadata';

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
  const [workflows, setWorkflows] = useState<WorkflowAttention[]>([]);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const targets = useMemo(() => vmCodexTargets(machines), [machines]);
  const vmTargetsRef = useRef(targets);
  vmTargetsRef.current = targets;
  const vmResetKey = targets
    .map((target) => `${target.hostId}:${target.machineId}`)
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
      const [hostCodexResult, vmCodexResult, reviewResult, workflowResult] =
        await Promise.allSettled([
          codexReady
            ? hostCodexSessions.list(signal)
            : Promise.resolve({ sessions: [] as CodexSessionRecord[] }),
          listVMSessions(vmTargets, signal),
          fetchReviewInbox('action', '', signal),
          readWorkflowAttention(signal),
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

      if (workflowResult.status === 'fulfilled')
        setWorkflows(workflowResult.value?.items ?? []);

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
    () => buildAttentionItems(codexSessions, reviewJobs, workflows),
    [codexSessions, reviewJobs, workflows],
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
