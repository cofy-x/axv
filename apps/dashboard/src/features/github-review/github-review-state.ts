import type { ReviewSnapshot, ReviewTarget } from './api';
import type { DecisionDraft } from './candidates/CandidateDecisions';
import type { ComparisonDraft } from './candidates/CandidateComparisons';
import type { CommentDraftEdit } from './candidates/CommentDraft';
import type { ReviewSettingsDestination } from './settings/ReviewSettings';
import type { SettingsDraft } from './settings/review-settings';

export type RequestedPullRequest = {
  repository: string;
  number: number;
  url: string;
  headSha?: string;
  requestId: string;
};

export type RequestedReviewTarget = ReviewTarget & { requestId: string };

export function parseRequestedPullRequest(
  raw: unknown,
): RequestedPullRequest | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.repository !== 'string' ||
    typeof candidate.number !== 'number' ||
    typeof candidate.url !== 'string' ||
    typeof candidate.requestId !== 'string' ||
    !candidate.requestId
  )
    return undefined;
  return {
    repository: candidate.repository,
    number: candidate.number,
    url: candidate.url,
    headSha:
      typeof candidate.headSha === 'string' ? candidate.headSha : undefined,
    requestId: candidate.requestId,
  };
}

export function parseRequestedReviewTarget(
  raw: unknown,
): RequestedReviewTarget | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.repository !== 'string' ||
    typeof candidate.number !== 'number' ||
    typeof candidate.baseSha !== 'string' ||
    typeof candidate.headSha !== 'string' ||
    typeof candidate.requestId !== 'string' ||
    !candidate.requestId
  )
    return undefined;
  return {
    repository: candidate.repository,
    number: candidate.number,
    baseSha: candidate.baseSha,
    headSha: candidate.headSha,
    requestId: candidate.requestId,
  };
}

export function findRequestedPullRequestMatch(
  jobs: ReviewSnapshot['jobs'],
  requested: Pick<RequestedPullRequest, 'repository' | 'number' | 'headSha'>,
) {
  const matches = (jobs ?? []).filter(
    (job) =>
      job.repository.toLowerCase() === requested.repository.toLowerCase() &&
      job.number === requested.number,
  );
  return (
    (requested.headSha
      ? matches.find((job) => job.headSha === requested.headSha)
      : undefined) ?? matches[0]
  );
}

export function hasUnsavedReviewEdits(args: {
  snapshot?: ReviewSnapshot;
  assessmentDrafts: Record<string, Record<string, DecisionDraft>>;
  comparisonDrafts: Record<string, ComparisonDraft>;
  commentEdits: Record<string, Record<string, CommentDraftEdit>>;
}): boolean {
  const dirtyDecisions = Object.values(args.assessmentDrafts).some((byId) =>
    Object.values(byId).some((draft) => draft.changed),
  );
  if (dirtyDecisions) return true;
  const recordedComparisons = new Set(
    args.snapshot?.jobs.flatMap((job) =>
      [...(job.candidates ?? []), ...(job.followups ?? [])].flatMap(
        (candidate) => candidate.comparisons?.map((run) => run.id) ?? [],
      ),
    ),
  );
  const dirtyComparisons = Object.values(args.comparisonDrafts).some(
    (draft) =>
      !!draft.assertion.trim() && !recordedComparisons.has(draft.requestId),
  );
  if (dirtyComparisons) return true;
  return Object.values(args.commentEdits).some((byId) =>
    Object.values(byId).some((edit) => edit.body !== edit.savedBody),
  );
}

export function isDraftUnchanged(
  next: SettingsDraft,
  saved?: SettingsDraft,
): boolean {
  if (!saved) return false;
  return (
    next.revision === saved.revision &&
    JSON.stringify(next.repositories) === JSON.stringify(saved.repositories) &&
    next.intervalMinutes === saved.intervalMinutes &&
    next.dailyLimit === saved.dailyLimit &&
    next.enabled === saved.enabled &&
    next.watchOnly === saved.watchOnly &&
    JSON.stringify(next.policies) === JSON.stringify(saved.policies) &&
    JSON.stringify(next.vmTargets) === JSON.stringify(saved.vmTargets)
  );
}

export type StateUpdater<T> = T | ((prev: T) => T);

function applyUpdater<T>(current: T, next: StateUpdater<T>): T {
  return typeof next === 'function' ? (next as (prev: T) => T)(current) : next;
}

export interface GitHubReviewState {
  snapshot: ReviewSnapshot | undefined;
  draft: SettingsDraft | undefined;
  settingsNavigation: { section: ReviewSettingsDestination } | undefined;
  busy: string;
  readError: string;
  actionError: string;
  notice: string;
  reviewRefresh: number;
  assessmentDrafts: Record<string, Record<string, DecisionDraft>>;
  comparisonDrafts: Record<string, ComparisonDraft>;
  commentEdits: Record<string, Record<string, CommentDraftEdit>>;
  intakePrefill: { url: string; requestId: string } | undefined;
  clearSelectionKey: string;
}

export const initialGitHubReviewState: GitHubReviewState = {
  snapshot: undefined,
  draft: undefined,
  settingsNavigation: undefined,
  busy: '',
  readError: '',
  actionError: '',
  notice: '',
  reviewRefresh: 0,
  assessmentDrafts: {},
  comparisonDrafts: {},
  commentEdits: {},
  intakePrefill: undefined,
  clearSelectionKey: '',
};

export type GitHubReviewAction =
  | {
      [K in keyof GitHubReviewState]: {
        type: K;
        value: StateUpdater<GitHubReviewState[K]>;
      };
    }[keyof GitHubReviewState]
  | { type: 'snapshotLoaded'; snapshot: ReviewSnapshot }
  | { type: 'editDraft'; draft: SettingsDraft | undefined }
  | { type: 'reloadSettingsDiscard' }
  | { type: 'requestIntakePrefill'; url: string; requestId: string }
  | { type: 'consumeIntakePrefill'; requestId: string };

function updateField<K extends keyof GitHubReviewState>(
  state: GitHubReviewState,
  field: K,
  value: StateUpdater<GitHubReviewState[K]>,
): GitHubReviewState {
  const next = applyUpdater(state[field], value);
  if (Object.is(next, state[field])) return state;
  return { ...state, [field]: next };
}

export function githubReviewReducer(
  state: GitHubReviewState,
  action: GitHubReviewAction,
): GitHubReviewState {
  switch (action.type) {
    case 'snapshot':
      return updateField(state, 'snapshot', action.value);
    case 'draft':
      return updateField(state, 'draft', action.value);
    case 'settingsNavigation':
      return updateField(state, 'settingsNavigation', action.value);
    case 'busy':
      return updateField(state, 'busy', action.value);
    case 'readError':
      return updateField(state, 'readError', action.value);
    case 'actionError':
      return updateField(state, 'actionError', action.value);
    case 'notice':
      return updateField(state, 'notice', action.value);
    case 'reviewRefresh':
      return updateField(state, 'reviewRefresh', action.value);
    case 'assessmentDrafts':
      return updateField(state, 'assessmentDrafts', action.value);
    case 'comparisonDrafts':
      return updateField(state, 'comparisonDrafts', action.value);
    case 'commentEdits':
      return updateField(state, 'commentEdits', action.value);
    case 'intakePrefill':
      return updateField(state, 'intakePrefill', action.value);
    case 'clearSelectionKey':
      return updateField(state, 'clearSelectionKey', action.value);
    case 'snapshotLoaded':
      return { ...state, snapshot: action.snapshot, readError: '' };
    case 'editDraft':
      return { ...state, draft: action.draft, notice: '', actionError: '' };
    case 'reloadSettingsDiscard':
      return { ...state, draft: undefined, actionError: '' };
    case 'requestIntakePrefill':
      return {
        ...state,
        clearSelectionKey: action.requestId,
        intakePrefill: { url: action.url, requestId: action.requestId },
      };
    case 'consumeIntakePrefill':
      if (state.intakePrefill?.requestId !== action.requestId) return state;
      return { ...state, intakePrefill: undefined };
  }
}
