import { describe, expect, it } from 'vitest';
import type {
  CodexActivity,
  CodexSessionRecord,
} from '../../../shared/domains/codex/api';
import { selectSwitchableSessions } from './useCodexSessionSwitcher';

function makeSession(
  overrides: Partial<CodexSessionRecord>,
): CodexSessionRecord {
  return {
    id: 'sess-1',
    runId: 'run-1',
    target: 'host',
    projectPath: '/workspace/app',
    title: 'Session',
    metadataRevision: 1,
    tmuxSession: 'axv-codex-1',
    tmuxSocket: '',
    attachCommand: '',
    status: 'running',
    createdAt: '2026-12-01T10:00:00Z',
    connections: 0,
    continuation: { state: 'active', activeRunId: 'run-1' },
    ...overrides,
  };
}

function attentionActivity(updatedAt: string): CodexActivity {
  return {
    observation: { instanceId: 'inst', revision: 2 },
    state: 'waiting_approval',
    eventId: 'evt-attn',
    updatedAt,
    needsAttention: true,
  };
}

describe('selectSwitchableSessions', () => {
  it('excludes the current run and prioritizes attention, then active, then up to 6 recent sessions', () => {
    const current = makeSession({ id: 'cur', runId: 'run-cur' });
    const olderAlert = makeSession({
      id: 'alert-old',
      runId: 'run-a1',
      activity: attentionActivity('2026-12-01T10:01:00Z'),
    });
    const newerAlert = makeSession({
      id: 'alert-new',
      runId: 'run-a2',
      target: 'vm',
      hostId: 'h1',
      machineId: 'm1',
      machineName: 'dev-vm',
      archivedAt: '2026-12-01T10:02:00Z',
      activity: attentionActivity('2026-12-01T10:05:00Z'),
    });
    const active = makeSession({
      id: 'active-1',
      runId: 'run-act',
      status: 'running',
    });
    const archivedEnded = makeSession({
      id: 'archived',
      runId: 'run-arch',
      status: 'ended',
      archivedAt: '2026-12-01T09:00:00Z',
    });
    const recents = Array.from({ length: 8 }, (_, index) =>
      makeSession({
        id: `recent-${index}`,
        runId: `run-r${index}`,
        status: 'ended',
      }),
    );

    const selected = selectSwitchableSessions(
      [current, olderAlert, newerAlert, active, archivedEnded, ...recents],
      'cur',
      'run-cur',
    );

    expect(selected.attention.map((s) => s.id)).toEqual([
      'alert-new',
      'alert-old',
    ]);
    expect(selected.nextAttention?.id).toBe('alert-new');
    expect(selected.active.map((s) => s.id)).toEqual(['active-1']);
    expect(selected.recent).toHaveLength(6);
    expect(selected.all.some((s) => s.id === 'cur')).toBe(false);
    expect(selected.all.some((s) => s.id === 'archived')).toBe(false);
  });

  it('distinguishes VM sessions sharing the same conversation id from the current host run', () => {
    const hostRun = makeSession({
      id: 'shared',
      runId: 'run-1',
      target: 'host',
    });
    const vmRun = makeSession({
      id: 'shared',
      runId: 'run-1',
      target: 'vm',
      hostId: 'h1',
      machineId: 'm1',
      machineName: 'vm-1',
    });

    const selected = selectSwitchableSessions(
      [hostRun, vmRun],
      'shared',
      'run-1',
    );
    expect(selected.active.map((s) => s.target)).toEqual(['vm']);
  });
});
