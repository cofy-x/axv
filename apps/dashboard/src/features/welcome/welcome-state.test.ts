import { describe, expect, test } from 'vitest';
import type { CodexSessionRecord } from '../../shared/domains/codex/api';
import type { Machine } from '../../shared/domains/machines/api';
import {
  deriveWelcomeOverview,
  initialWelcomeWorkspaceState,
  welcomeWorkspaceReducer,
} from './welcome-state';

function session(overrides: Partial<CodexSessionRecord>): CodexSessionRecord {
  return {
    id: 'conv-1',
    runId: 'run-1',
    createdAt: '2026-12-01T00:00:00Z',
    projectPath: '/workspace/app',
    status: 'ended',
    continuation: { state: 'available' },
    ...overrides,
  } as CodexSessionRecord;
}

function machine(overrides: Partial<Machine>): Machine {
  return {
    id: 'vm-1',
    hostId: 'host-1',
    revision: 1,
    status: 'stopped',
    spec: { name: 'dev', provider: 'lima', kind: 'development' },
    ...overrides,
  } as Machine;
}

describe('welcomeWorkspaceReducer', () => {
  test('manages focus tabs, terminal launch, continuation, and errors', () => {
    let state = welcomeWorkspaceReducer(initialWelcomeWorkspaceState, {
      type: 'setFocusTab',
      tab: 'alerts',
    });
    expect(state.focusTab).toBe('alerts');

    state = welcomeWorkspaceReducer(state, {
      type: 'actionError',
      error: 'previous failure',
    });
    state = welcomeWorkspaceReducer(state, {
      type: 'openTerminalStart',
      machineId: 'vm-1',
    });
    expect(state.openingTerminalId).toBe('vm-1');
    expect(state.actionError).toBe('');

    state = welcomeWorkspaceReducer(state, { type: 'openTerminalDone' });
    expect(state.openingTerminalId).toBe('');

    state = welcomeWorkspaceReducer(state, {
      type: 'continueStart',
      key: 'conv-1',
    });
    expect(state.continuingKey).toBe('conv-1');

    state = welcomeWorkspaceReducer(state, { type: 'continueDone' });
    expect(state.continuingKey).toBe('');
  });

  test('derives machine ranking, deduplicated recent sessions, and summary parts', () => {
    const overview = deriveWelcomeOverview({
      attentionItems: [],
      codexSessions: [
        session({
          id: 'c-active',
          runId: 'r-1',
          status: 'running',
          createdAt: '2026-12-03T00:00:00Z',
        }),
        session({
          id: 'c-recent-1',
          runId: 'r-2',
          status: 'ended',
          createdAt: '2026-12-02T00:00:00Z',
        }),
        session({
          id: 'c-recent-1',
          runId: 'r-1',
          status: 'ended',
          createdAt: '2026-12-01T00:00:00Z',
        }),
        session({
          id: 'c-archived',
          runId: 'r-3',
          archivedAt: '2026-12-01T01:00:00Z',
        }),
      ],
      machines: [
        machine({ id: 'vm-stopped', status: 'stopped' }),
        machine({ id: 'vm-running', status: 'running' }),
      ],
      hostProjects: [{ id: 'hp-1', name: 'host', path: '/tmp/a' } as never],
      vmProjects: [],
      reviewJobs: [{ status: 'ready' } as never, { status: 'stale' } as never],
    });

    expect(overview.visibleMachines.map((m) => m.id)).toEqual([
      'vm-running',
      'vm-stopped',
    ]);
    expect(overview.activeSessions).toHaveLength(1);
    expect(overview.recentSessions).toHaveLength(1);
    expect(overview.actionableReviewsCount).toBe(1);
    expect(overview.hasContent).toBe(true);
    expect(overview.summaryParts).toEqual([
      '1 VM running',
      '1 project',
      '1 active session',
      '1 PR review',
    ]);
  });
});
