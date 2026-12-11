import { describe, expect, test } from 'vitest';
import type {
  GitDiffSnapshot,
  GitHubAssociationState,
  GitHubGitState,
  GitHubResult,
  GitWorkspaceSnapshot,
} from './vm-github-api';
import {
  initialVMProjectGitHubState,
  vmProjectGitHubReducer,
} from './vm-project-github-state';

const gitA = { branch: 'main', headSha: 'aaa' } as GitHubGitState;
const gitB = { branch: 'feat', headSha: 'bbb' } as GitHubGitState;

describe('vmProjectGitHubReducer', () => {
  test('tracks association loads, stale resets, workspace diffs, and errors', () => {
    let state = vmProjectGitHubReducer(initialVMProjectGitHubState, {
      type: 'loadAssociationStart',
    });
    expect(state.working).toBe('Loading association…');

    state = vmProjectGitHubReducer(state, {
      type: 'loadAssociationSuccess',
      result: { revision: 1 } as GitHubAssociationState,
    });
    state = vmProjectGitHubReducer(state, { type: 'clearWorking' });
    expect(state.state?.revision).toBe(1);
    expect(state.stale).toBe(true);

    state = vmProjectGitHubReducer(state, {
      type: 'observationLoaded',
      action: 'refresh',
      result: { observation: { git: gitA } } as GitHubResult,
    });
    expect(state.stale).toBe(false);
    expect(state.snapshot?.observation.git.headSha).toBe('aaa');

    state = vmProjectGitHubReducer(state, {
      type: 'observationLoaded',
      action: 'git',
      result: { observation: { git: gitB } } as GitHubResult,
    });
    expect(state.stale).toBe(true);

    state = vmProjectGitHubReducer(state, {
      type: 'diffStart',
      path: 'README.md',
      scope: 'unstaged',
    });
    expect(state.diffLoading).toBe(true);
    state = vmProjectGitHubReducer(state, {
      type: 'diffSuccess',
      diff: { path: 'README.md', diff: '+ok' } as unknown as GitDiffSnapshot,
    });
    state = vmProjectGitHubReducer(state, { type: 'diffDone' });
    expect(state.diffLoading).toBe(false);
    expect(state.diff?.path).toBe('README.md');

    state = vmProjectGitHubReducer(state, {
      type: 'workspaceLoaded',
      git: gitB,
      workspaceResult: {
        bindingKey: 'k',
        revision: 1,
        snapshot: { git: gitB } as GitWorkspaceSnapshot,
      },
    });
    expect(state.diff).toBeNull();
    expect(state.selectedChange).toBeNull();
  });
});
