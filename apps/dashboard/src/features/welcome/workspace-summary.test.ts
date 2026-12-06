import { describe, expect, it } from 'vitest';
import type { CodexSessionRecord } from '../../shared/domains/codex/api';
import type { Machine } from '../../shared/domains/machines/api';
import { summarizeWorkspace } from './workspace-summary';

function makeSession(
  id: string,
  overrides: Partial<CodexSessionRecord> = {},
): CodexSessionRecord {
  return {
    id,
    runId: `run-${id}`,
    target: 'host',
    projectPath: '/tmp/work',
    title: `Session ${id}`,
    metadataRevision: 1,
    tmuxSession: `axv-${id}`,
    tmuxSocket: '/tmp/tmux.sock',
    attachCommand: `tmux attach -t axv-${id}`,
    status: 'running',
    createdAt: '2026-01-01T00:00:00Z',
    connections: 0,
    continuation: { state: 'available' },
    ...overrides,
  };
}

function makeMachine(id: string, status: string): Machine {
  return {
    id,
    hostId: 'h1',
    spec: {
      name: id,
      provider: 'lima',
      imageId: 'ubuntu-24.04',
      kind: 'development',
      resources: { cpus: 2, memoryMiB: 2048, diskGiB: 10 },
      projectGiB: 5,
      retainVolume: false,
    },
    revision: 1,
    status,
    desired: 'running',
    ready: status === 'running',
    guestState: status === 'running' ? 'ready' : 'stopped',
    reserved: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

const attentionActivity = {
  observation: { instanceId: 'inst-1', revision: 1 },
  state: 'waiting_approval' as const,
  needsAttention: true,
};

describe('summarizeWorkspace', () => {
  it('returns empty summary when there are no sessions, machines, or projects', () => {
    expect(
      summarizeWorkspace({
        sessions: [],
        machines: [],
        vmProjectsCount: 0,
        hostProjectsCount: 0,
      }),
    ).toEqual({
      attentionSessions: [],
      activeSessions: [],
      visibleMachines: [],
      runningMachinesCount: 0,
      totalProjects: 0,
      hasContent: false,
      summaryParts: [],
    });
  });

  it('partitions attention and active sessions while excluding archived and ended ones', () => {
    const summary = summarizeWorkspace({
      sessions: [
        makeSession('archived-attn', {
          archivedAt: '2026-01-02T00:00:00Z',
          activity: attentionActivity,
        }),
        makeSession('attn', {
          status: 'ended',
          activity: attentionActivity,
        }),
        makeSession('run'),
        makeSession('start', { status: 'starting' }),
        makeSession('done', { status: 'ended' }),
      ],
      machines: [],
      vmProjectsCount: 0,
      hostProjectsCount: 1,
    });

    expect(summary.attentionSessions.map((s) => s.id)).toEqual(['attn']);
    expect(summary.activeSessions.map((s) => s.id)).toEqual(['run', 'start']);
    expect(summary.totalProjects).toBe(1);
    expect(summary.hasContent).toBe(true);
    expect(summary.summaryParts).toEqual(['1 project', '3 active sessions']);
  });

  it('sorts machines by running, starting, then other states and caps visible machines', () => {
    const summary = summarizeWorkspace({
      sessions: [makeSession('only-active')],
      machines: [
        makeMachine('stopped-1', 'stopped'),
        makeMachine('starting-1', 'starting'),
        makeMachine('running-1', 'running'),
        makeMachine('error-1', 'error'),
        makeMachine('starting-2', 'starting'),
      ],
      vmProjectsCount: 2,
      hostProjectsCount: 1,
    });

    expect(summary.visibleMachines.map((m) => m.id)).toEqual([
      'running-1',
      'starting-1',
      'starting-2',
      'stopped-1',
    ]);
    expect(summary.runningMachinesCount).toBe(1);
    expect(summary.summaryParts).toEqual([
      '1 VM running',
      '3 projects',
      '1 active session',
    ]);
  });

  it('summarizes total VMs when none are running and pluralizes running VMs', () => {
    const idleSummary = summarizeWorkspace({
      sessions: [],
      machines: [makeMachine('stopped-1', 'stopped')],
      vmProjectsCount: 0,
      hostProjectsCount: 0,
    });
    expect(idleSummary.summaryParts).toEqual(['1 VM']);

    const busySummary = summarizeWorkspace({
      sessions: [],
      machines: [
        makeMachine('r1', 'running'),
        makeMachine('r2', 'running'),
        makeMachine('s1', 'stopped'),
      ],
      vmProjectsCount: 0,
      hostProjectsCount: 0,
    });
    expect(busySummary.summaryParts).toEqual(['2 VMs running']);
  });
});
