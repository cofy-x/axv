import type { WorkflowAttention } from '../domains/workflows/attention';
import { hasActivityAction, sessionKey } from '../domains/codex/api';
import type { CodexActivity, CodexSessionRecord } from '../domains/codex/api';
import type { ReviewJobSummary } from '../domains/github-review/inbox';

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
      kind: 'workflow';
      id: string;
      urgency: number;
      updatedAt: string;
      badge: string;
      workflow: WorkflowAttention;
    }
  | {
      kind: 'github-review';
      id: string;
      urgency: number;
      updatedAt: string;
      badge: string;
      job: ReviewJobSummary;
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

function reviewKey(job: ReviewJobSummary): string {
  return `${job.repository.toLowerCase()}#${job.number}:${job.baseSha}:${job.headSha}`;
}

export function buildAttentionItems(
  sessions: CodexSessionRecord[],
  reviewJobs: ReviewJobSummary[],
  workflows: WorkflowAttention[] = [],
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

  for (const workflow of workflows) {
    items.push({
      kind: 'workflow',
      id: `workflow:${workflow.runId}`,
      urgency: ['approval', 'input'].includes(workflow.status) ? 0 : 1,
      updatedAt: workflow.updatedAt,
      badge: `Workflow · ${workflow.status}`,
      workflow,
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
      (item.kind === 'codex' &&
        item.session.activity?.state === 'waiting_approval') ||
      (item.kind === 'workflow' && item.workflow.status === 'approval'),
  );
  if (items.length === 1) {
    const only = items[0]!;
    if (only.kind === 'workflow') {
      return {
        label: hasApproval ? '1 approval' : '1 workflow',
        ariaLabel: hasApproval
          ? '1 workflow waiting for approval'
          : '1 workflow needs attention',
        hasApproval,
      };
    }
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
