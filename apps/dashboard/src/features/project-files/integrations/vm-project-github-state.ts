import type {
  GitDiffScope,
  GitDiffSnapshot,
  GitHubAssociationState,
  GitHubGitState,
  GitHubResult,
  GitWorkspaceSnapshot,
} from './vm-github-api';

export interface VMProjectGitHubState {
  state: GitHubAssociationState | null;
  repository: string;
  git: GitHubGitState | null;
  workspaceResult: {
    bindingKey: string;
    revision: number;
    snapshot: GitWorkspaceSnapshot;
  } | null;
  selectedChange: {
    path: string;
    scope: GitDiffScope;
  } | null;
  diff: GitDiffSnapshot | null;
  diffLoading: boolean;
  diffError: string;
  review: GitHubResult | null;
  snapshot: GitHubResult | null;
  stale: boolean;
  error: string;
  feedback: string;
  working: string;
}

export type VMProjectGitHubAction =
  | { type: 'setRepository'; repository: string }
  | { type: 'invalidate' }
  | { type: 'resetContext' }
  | { type: 'loadAssociationStart' }
  | { type: 'loadAssociationSuccess'; result: GitHubAssociationState }
  | { type: 'loadAssociationError'; error: string }
  | { type: 'clearWorking' }
  | {
      type: 'actionStart';
      working: string;
      clearReview: boolean;
      markStale: boolean;
    }
  | {
      type: 'associationSaved';
      result: GitHubAssociationState;
      feedback: string;
    }
  | {
      type: 'workspaceLoaded';
      git: GitHubGitState;
      workspaceResult: NonNullable<VMProjectGitHubState['workspaceResult']>;
    }
  | {
      type: 'observationLoaded';
      action: 'git' | 'review' | 'refresh';
      result: GitHubResult;
    }
  | { type: 'actionError'; error: string }
  | { type: 'cancelDiff' }
  | { type: 'diffStart'; path: string; scope: GitDiffScope }
  | { type: 'diffSuccess'; diff: GitDiffSnapshot }
  | { type: 'diffError'; error: string }
  | { type: 'diffDone' };

export const initialVMProjectGitHubState: VMProjectGitHubState = {
  state: null,
  repository: '',
  git: null,
  workspaceResult: null,
  selectedChange: null,
  diff: null,
  diffLoading: false,
  diffError: '',
  review: null,
  snapshot: null,
  stale: false,
  error: '',
  feedback: '',
  working: '',
};

export function vmProjectGitHubReducer(
  prev: VMProjectGitHubState,
  action: VMProjectGitHubAction,
): VMProjectGitHubState {
  switch (action.type) {
    case 'setRepository':
      return { ...prev, repository: action.repository, review: null };
    case 'invalidate':
      return { ...prev, working: '', diffLoading: false };
    case 'resetContext':
      return {
        ...prev,
        working: '',
        diffLoading: false,
        review: null,
        git: null,
        workspaceResult: null,
        selectedChange: null,
        diff: null,
        diffError: '',
        stale: true,
      };
    case 'loadAssociationStart':
      return { ...prev, working: 'Loading association…', diffLoading: false };
    case 'loadAssociationSuccess': {
      const revisionChanged = prev.state?.revision !== action.result.revision;
      return {
        ...prev,
        state: action.result,
        error: '',
        review: revisionChanged ? null : prev.review,
        stale: revisionChanged ? true : prev.stale,
      };
    }
    case 'loadAssociationError':
      return { ...prev, error: action.error };
    case 'clearWorking':
      return { ...prev, working: '' };
    case 'actionStart':
      return {
        ...prev,
        working: action.working,
        error: '',
        feedback: '',
        review: action.clearReview ? null : prev.review,
        stale: action.markStale ? true : prev.stale,
      };
    case 'associationSaved':
      return {
        ...prev,
        state: action.result,
        review: null,
        snapshot: null,
        feedback: action.feedback,
      };
    case 'workspaceLoaded':
      return {
        ...prev,
        diffLoading: false,
        selectedChange: null,
        diff: null,
        diffError: '',
        git: action.git,
        workspaceResult: action.workspaceResult,
      };
    case 'observationLoaded': {
      const nextGit = action.result.observation.git;
      const headChanged =
        action.action !== 'refresh' &&
        !!prev.snapshot &&
        (prev.snapshot.observation.git.headSha !== nextGit.headSha ||
          prev.snapshot.observation.git.branch !== nextGit.branch);
      return {
        ...prev,
        git: nextGit,
        stale:
          action.action === 'refresh' ? false : headChanged ? true : prev.stale,
        review: action.action === 'review' ? action.result : prev.review,
        snapshot: action.action === 'refresh' ? action.result : prev.snapshot,
      };
    }
    case 'actionError':
      return { ...prev, error: action.error, stale: true };
    case 'cancelDiff':
      return { ...prev, diffLoading: false };
    case 'diffStart':
      return {
        ...prev,
        selectedChange: { path: action.path, scope: action.scope },
        diff: null,
        diffError: '',
        diffLoading: true,
      };
    case 'diffSuccess':
      return { ...prev, diff: action.diff };
    case 'diffError':
      return { ...prev, diffError: action.error };
    case 'diffDone':
      return { ...prev, diffLoading: false };
  }
}
