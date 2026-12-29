import { describe, expect, it } from 'vitest';
import type { CodexSessionRecord } from '../shared/domains/codex/api';
import type { ReviewJobSummary as ReviewJob } from '../shared/domains/github-review/inbox';
import {
  attentionPillSummary,
  buildAttentionItems,
} from '../shared/desktop/attention';

function sessionRecord(
  id: string,
  state: NonNullable<CodexSessionRecord['activity']>['state'],
  updatedAt: string,
  overrides?: Partial<CodexSessionRecord>,
): CodexSessionRecord {
  return {
    id,
    runId: `run-${id}`,
    target: 'host',
    title: `Session ${id}`,
    projectPath: `/work/${id}`,
    status:
      state === 'failed'
        ? 'failed'
        : state === 'interrupted'
          ? 'ended'
          : 'running',
    createdAt: updatedAt,
    metadataRevision: 1,
    tmuxSession: `tmux-${id}`,
    tmuxSocket: 'default',
    attachCommand: `tmux attach -t tmux-${id}`,
    connections: 0,
    continuation: { state: 'unavailable' },
    activity: {
      state,
      needsAttention: true,
      updatedAt,
      observation: { instanceId: 'inst-1', revision: 1 },
    },
    ...overrides,
  };
}

function reviewRecord(
  number: number,
  updatedAt: string,
  status = 'analyzed',
): ReviewJob {
  return {
    repository: 'example/repo',
    number,
    title: `Fix #${number}`,
    baseSha: 'a'.repeat(40),
    headSha: String(number).repeat(40).slice(0, 40),
    source: 'requested',
    status,
    updatedAt,
  };
}

describe('useDesktopAttention', () => {
  it('orders waiting approvals/input before failed alerts and actionable PRs', () => {
    const items = buildAttentionItems(
      [
        sessionRecord('failed', 'failed', '2026-12-07T10:05:00Z', {
          archivedAt: '2026-12-07T10:06:00Z',
        }),
        sessionRecord('approval', 'waiting_approval', '2026-12-07T10:01:00Z'),
        sessionRecord('input', 'waiting_input', '2026-12-07T10:02:00Z'),
        sessionRecord('working', 'working', '2026-12-07T10:09:00Z', {
          activity: {
            state: 'working',
            needsAttention: false,
            updatedAt: '2026-12-07T10:09:00Z',
            observation: { instanceId: 'inst-1', revision: 1 },
          },
        }),
      ],
      [
        reviewRecord(42, '2026-12-07T10:08:00Z'),
        reviewRecord(43, '2026-12-07T10:10:00Z', 'stale'),
        reviewRecord(42, '2026-12-07T10:08:00Z'),
      ],
    );

    expect(items.map((item) => item.id)).toEqual([
      'codex:input:run-input',
      'codex:approval:run-approval',
      'codex:failed:run-failed',
      'github-review:example/repo#42:' + 'a'.repeat(40) + ':' + '42'.repeat(20),
    ]);
  });

  it('formats singular and aggregate attention pill labels accurately', () => {
    const approval = buildAttentionItems(
      [sessionRecord('a', 'waiting_approval', '2026-12-07T10:00:00Z')],
      [],
    );
    expect(attentionPillSummary(approval)).toEqual({
      label: '1 approval',
      ariaLabel: '1 Codex session waiting for approval',
      hasApproval: true,
    });

    const input = buildAttentionItems(
      [sessionRecord('b', 'waiting_input', '2026-12-07T10:00:00Z')],
      [],
    );
    expect(attentionPillSummary(input)).toEqual({
      label: '1 input',
      ariaLabel: '1 Codex session waiting for input',
      hasApproval: false,
    });

    const alert = buildAttentionItems(
      [sessionRecord('c', 'interrupted', '2026-12-07T10:00:00Z')],
      [],
    );
    expect(attentionPillSummary(alert)).toEqual({
      label: '1 alert',
      ariaLabel: '1 Codex alert needs review',
      hasApproval: false,
    });

    const pr = buildAttentionItems(
      [],
      [reviewRecord(9, '2026-12-07T10:00:00Z')],
    );
    expect(attentionPillSummary(pr)).toEqual({
      label: '1 review',
      ariaLabel: '1 pull request needs review',
      hasApproval: false,
    });

    const combined = buildAttentionItems(
      [sessionRecord('a', 'waiting_approval', '2026-12-07T10:00:00Z')],
      [reviewRecord(9, '2026-12-07T10:00:00Z')],
    );
    expect(attentionPillSummary(combined)).toEqual({
      label: '2 attention',
      ariaLabel: '2 items need attention',
      hasApproval: true,
    });
  });
});

it('prioritizes workflow approvals and targets the original run', () => {
  const alert = {
    name: 'Maintenance',
    workflowId: 'w1',
    runId: 'r1',
    status: 'approval',
    node: 'work',
    iteration: 2,
    updatedAt: '2026-12-07T10:00:00Z',
  };
  const items = buildAttentionItems(
    [],
    [],
    [{ ...alert, runId: 'r2', status: 'recovery' }, alert],
  );
  expect(items.map((item) => item.id)).toEqual(['workflow:r1', 'workflow:r2']);
  expect(attentionPillSummary(items.slice(0, 1))).toEqual({
    label: '1 approval',
    ariaLabel: '1 workflow waiting for approval',
    hasApproval: true,
  });
});
