import { describe, expect, test } from 'vitest';
import type { ReviewJob, ReviewSnapshot } from './api';
import {
  findRequestedPullRequestMatch,
  githubReviewReducer,
  hasUnsavedReviewEdits,
  initialGitHubReviewState,
  isDraftUnchanged,
  parseRequestedPullRequest,
  parseRequestedReviewTarget,
} from './github-review-state';
import type { SettingsDraft } from './settings/review-settings';

describe('github-review-state helpers', () => {
  test('parses valid requested pull requests and targets while rejecting incomplete shapes', () => {
    expect(parseRequestedPullRequest(null)).toBeUndefined();
    expect(
      parseRequestedPullRequest({ repository: 'a/b', number: 1, url: 'u' }),
    ).toBeUndefined();
    expect(
      parseRequestedPullRequest({
        repository: 'org/repo',
        number: 42,
        url: 'https://github.com/org/repo/pull/42',
        headSha: 'abc123',
        requestId: 'req-1',
      }),
    ).toEqual({
      repository: 'org/repo',
      number: 42,
      url: 'https://github.com/org/repo/pull/42',
      headSha: 'abc123',
      requestId: 'req-1',
    });

    expect(
      parseRequestedReviewTarget({
        repository: 'org/repo',
        number: 42,
        baseSha: 'b1',
        headSha: 'h1',
        requestId: 'req-2',
      }),
    ).toEqual({
      repository: 'org/repo',
      number: 42,
      baseSha: 'b1',
      headSha: 'h1',
      requestId: 'req-2',
    });
    expect(
      parseRequestedReviewTarget({
        repository: 'org/repo',
        number: 42,
        baseSha: 'b1',
        requestId: 'req-2',
      }),
    ).toBeUndefined();
  });

  test('matches PR jobs case-insensitively and prefers exact headSha', () => {
    const older = {
      repository: 'Org/Repo',
      number: 7,
      headSha: 'sha-old',
    } as ReviewJob;
    const exact = {
      repository: 'org/repo',
      number: 7,
      headSha: 'sha-new',
    } as ReviewJob;

    expect(
      findRequestedPullRequestMatch([older, exact], {
        repository: 'org/repo',
        number: 7,
        headSha: 'sha-new',
      }),
    ).toBe(exact);

    expect(
      findRequestedPullRequestMatch([older, exact], {
        repository: 'ORG/REPO',
        number: 7,
        headSha: 'missing',
      }),
    ).toBe(older);
  });

  test('detects unsaved review edits across decisions, unrecorded comparisons, and comments', () => {
    const snapshot = {
      jobs: [
        {
          candidates: [{ comparisons: [{ id: 'done-req' }] }],
        },
      ],
    } as ReviewSnapshot;

    expect(
      hasUnsavedReviewEdits({
        snapshot,
        assessmentDrafts: {},
        comparisonDrafts: {
          k1: { assertion: 'check auth', requestId: 'done-req' },
        } as never,
        commentEdits: {},
      }),
    ).toBe(false);

    expect(
      hasUnsavedReviewEdits({
        snapshot,
        assessmentDrafts: {},
        comparisonDrafts: {
          k1: { assertion: 'check auth', requestId: 'pending-req' },
        } as never,
        commentEdits: {},
      }),
    ).toBe(true);

    expect(
      hasUnsavedReviewEdits({
        snapshot,
        assessmentDrafts: {
          job1: { c1: { changed: true } },
        } as never,
        comparisonDrafts: {},
        commentEdits: {},
      }),
    ).toBe(true);

    expect(
      hasUnsavedReviewEdits({
        snapshot,
        assessmentDrafts: {},
        comparisonDrafts: {},
        commentEdits: {
          job1: { cm1: { body: 'edited', savedBody: 'saved' } },
        } as never,
      }),
    ).toBe(true);
  });

  test('compares edited settings draft against saved settings', () => {
    const saved = {
      revision: 3,
      repositories: ['a/b'],
      intervalMinutes: 15,
      dailyLimit: 20,
      enabled: true,
      watchOnly: false,
      policies: [],
      vmTargets: [],
    } as unknown as SettingsDraft;
    expect(isDraftUnchanged({ ...saved }, saved)).toBe(true);
    expect(isDraftUnchanged({ ...saved, dailyLimit: '25' }, saved)).toBe(false);
    expect(isDraftUnchanged({ ...saved }, undefined)).toBe(false);
  });
});

describe('githubReviewReducer', () => {
  test('handles snapshot loading, draft editing/discard, intake prefill consumption, and counters', () => {
    const snap = {
      config: { revision: 2 },
      jobs: [],
    } as unknown as ReviewSnapshot;
    let state = githubReviewReducer(
      { ...initialGitHubReviewState, readError: 'stale error' },
      { type: 'snapshotLoaded', snapshot: snap },
    );
    expect(state.snapshot).toBe(snap);
    expect(state.readError).toBe('');

    state = githubReviewReducer(state, {
      type: 'reviewRefresh',
      value: (n) => n + 1,
    });
    expect(state.reviewRefresh).toBe(1);

    state = githubReviewReducer(state, {
      type: 'requestIntakePrefill',
      url: 'https://github.com/org/repo/pull/9',
      requestId: 'r9',
    });
    expect(state.clearSelectionKey).toBe('r9');
    expect(state.intakePrefill?.requestId).toBe('r9');

    const ignored = githubReviewReducer(state, {
      type: 'consumeIntakePrefill',
      requestId: 'other',
    });
    expect(ignored).toBe(state);

    state = githubReviewReducer(state, {
      type: 'consumeIntakePrefill',
      requestId: 'r9',
    });
    expect(state.intakePrefill).toBeUndefined();

    state = githubReviewReducer(
      {
        ...state,
        notice: 'old',
        actionError: 'err',
      },
      { type: 'editDraft', draft: { revision: 2 } as SettingsDraft },
    );
    expect(state.notice).toBe('');
    expect(state.actionError).toBe('');
    expect(state.draft?.revision).toBe(2);

    state = githubReviewReducer(
      { ...state, actionError: 'err' },
      { type: 'reloadSettingsDiscard' },
    );
    expect(state.draft).toBeUndefined();
    expect(state.actionError).toBe('');
  });
});
