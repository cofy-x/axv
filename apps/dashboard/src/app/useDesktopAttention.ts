import { useEffect, useMemo, useRef, useState } from 'react';
import { request } from '../shared/api/http';
import { useVisiblePoller } from '../shared/api/useVisiblePoller';
import { codexAPI, sessionKey } from '../features/codex/api';
import type { CodexActivity, CodexSessionRecord } from '../features/codex/api';
import {
  hasActivityAction,
  mergeSessionActivity,
  subscribeSessionActivityPassive,
} from '../features/codex/activity';
import {
  mergeSessionMetadata,
  subscribeSessionMetadata,
} from '../features/codex/metadata';
import { vmCodexAPI } from '../features/codex/vm-api';
import type {
  ReviewInboxPage,
  ReviewJob,
} from '../features/github-review/types';
import type { Machine } from '../features/machines/types';

export type DesktopAttentionItem =
  | {
      kind: 'codex';
      id: string;
      urgency: number;
      updatedAt: string;
      badge: string;
      session: CodexSessionRecord;
    }
  | {
      kind: 'github-review';
      id: string;
      urgency: number;
      updatedAt: string;
      badge: string;
      job: ReviewJob;
    };

export interface AttentionPillSummary {
  label: string;
  ariaLabel: string;
  hasApproval: boolean;
}

export function codexAttentionBadge(state?: CodexActivity['state']): string {
  switch (state) {
    case 'waiting_approval':
      return 'Approval';
    case 'waiting_input':
      return 'Input';
    case 'failed':
      return 'Failed';
    case 'interrupted':
      return 'Interrupted';
    default:
      return 'Attention';
  }
}

function codexUrgency(state?: CodexActivity['state']): number {
  if (state === 'waiting_approval' || state === 'waiting_input') return 0;
  return 1;
}

function reviewKey(job: ReviewJob): string {
  return `${job.repository.toLowerCase()}#${job.number}:${job.baseSha}:${job.headSha}`;
}

export function buildAttentionItems(
  sessions: CodexSessionRecord[],
  reviewJobs: ReviewJob[],
): DesktopAttentionItem[] {
  const items: DesktopAttentionItem[] = [];
  const seenSessions = new Set<string>();

  for (const session of sessions) {
    if (!hasActivityAction(session.activity)) continue;
    const dedupeKey = `${sessionKey(session)}:${session.runId}`;
    if (seenSessions.has(dedupeKey)) continue;
    seenSessions.add(dedupeKey);
    items.push({
      kind: 'codex',
      id: `codex:${dedupeKey}`,
      urgency: codexUrgency(session.activity?.state),
      updatedAt: session.activity?.updatedAt || session.createdAt,
      badge: codexAttentionBadge(session.activity?.state),
      session,
    });
  }

  const seenReviews = new Set<string>();
  for (const job of reviewJobs) {
    if (job.status === 'stale') continue;
    const key = reviewKey(job);
    if (seenReviews.has(key)) continue;
    seenReviews.add(key);
    items.push({
      kind: 'github-review',
      id: `github-review:${key}`,
      urgency: 2,
      updatedAt: job.updatedAt,
      badge: 'PR review',
      job,
    });
  }

  return items.sort(
    (a, b) => a.urgency - b.urgency || b.updatedAt.localeCompare(a.updatedAt),
  );
}

export function attentionPillSummary(
  items: DesktopAttentionItem[],
): AttentionPillSummary {
  const hasApproval = items.some(
    (item) =>
      item.kind === 'codex' &&
      item.session.activity?.state === 'waiting_approval',
  );
  if (items.length === 1) {
    const only = items[0]!;
    if (only.kind === 'codex') {
      const state = only.session.activity?.state;
      if (state === 'waiting_approval')
        return {
          label: '1 approval',
          ariaLabel: '1 Codex session waiting for approval',
          hasApproval: true,
        };
      if (state === 'waiting_input')
        return {
          label: '1 input',
          ariaLabel: '1 Codex session waiting for input',
          hasApproval: false,
        };
      return {
        label: '1 alert',
        ariaLabel: '1 Codex alert needs review',
        hasApproval: false,
      };
    }
    return {
      label: '1 review',
      ariaLabel: '1 pull request needs review',
      hasApproval: false,
    };
  }
  return {
    label: `${items.length} attention`,
    ariaLabel: `${items.length} items need attention`,
    hasApproval,
  };
}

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
  const [reviewJobs, setReviewJobs] = useState<ReviewJob[]>([]);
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
          request<ReviewInboxPage>('/github-review/inbox?view=action', {
            signal,
            cache: 'no-store',
          }),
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
