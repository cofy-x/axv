import { describe, expect, it } from 'vitest';
import type { RepositoryPolicy, ReviewJob, ReviewTest } from '../api';
import { latestTest, reviewStageStates } from './review-evidence';

function makeJob(overrides: Partial<ReviewJob> = {}): ReviewJob {
  return {
    repository: 'octo/work',
    number: 42,
    baseSha: 'base-sha-1',
    headSha: 'head-sha-1',
    source: 'repository',
    status: 'reviewed',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeTest(overrides: Partial<ReviewTest> = {}): ReviewTest {
  return {
    attempt: 1,
    status: 'passed',
    checkoutSha: 'head-sha-1',
    selectionBaseSha: 'base-sha-1',
    ...overrides,
  };
}

function makePolicy(
  overrides: Partial<RepositoryPolicy> = {},
): RepositoryPolicy {
  return {
    rules: '',
    testCommand: [],
    ...overrides,
  };
}

describe('latestTest', () => {
  it('returns undefined when evidence or tests are absent or empty', () => {
    expect(latestTest(makeJob())).toBeUndefined();
    expect(
      latestTest(
        makeJob({
          evidence: {
            policy: makePolicy(),
            checks: { status: 'passed' },
            tests: [],
          },
        }),
      ),
    ).toBeUndefined();
  });

  it('returns the last recorded test attempt', () => {
    const first = makeTest({ attempt: 1, status: 'failed' });
    const second = makeTest({ attempt: 2, status: 'passed' });
    expect(
      latestTest(
        makeJob({
          evidence: {
            policy: makePolicy(),
            checks: { status: 'passed' },
            tests: [first, second],
          },
        }),
      ),
    ).toEqual(second);
  });
});

describe('reviewStageStates', () => {
  it('marks codex stage using stale status, recorded evidence, job status fallback, or missing', () => {
    expect(
      reviewStageStates(
        makeJob({
          status: 'stale',
          evidence: {
            review: { status: 'completed' },
            policy: makePolicy(),
            checks: { status: 'passed' },
            tests: [],
          },
        }),
      ).codex,
    ).toEqual({
      state: 'stale',
      label: 'Earlier revision',
      disposition: 'attention',
    });

    expect(
      reviewStageStates(
        makeJob({
          evidence: {
            review: { status: 'completed' },
            policy: makePolicy(),
            checks: { status: 'passed' },
            tests: [],
          },
        }),
      ).codex,
    ).toEqual({
      state: 'completed',
      label: undefined,
      disposition: 'passed',
    });

    expect(reviewStageStates(makeJob({ status: 'reviewing' })).codex).toEqual({
      state: 'reviewing',
      label: undefined,
      disposition: 'active',
    });

    expect(reviewStageStates(makeJob({ status: 'interrupted' })).codex).toEqual(
      {
        state: 'interrupted',
        label: undefined,
        disposition: 'attention',
      },
    );

    expect(reviewStageStates(makeJob({ status: 'reviewed' })).codex).toEqual({
      state: 'missing',
      label: 'No review record',
      disposition: 'attention',
    });
  });

  it('marks checks stage with stale priority, refresh errors, active pending, or missing', () => {
    expect(
      reviewStageStates(
        makeJob({
          status: 'stale',
          evidence: {
            policy: makePolicy(),
            checks: {
              status: 'passed',
              refreshErrorAt: '2026-01-01T00:01:00Z',
            },
            tests: [],
          },
        }),
      ).checks,
    ).toEqual({
      state: 'stale',
      label: 'Earlier revision',
      disposition: 'attention',
    });

    expect(
      reviewStageStates(
        makeJob({
          evidence: {
            policy: makePolicy(),
            checks: {
              status: 'passed',
              refreshErrorAt: '2026-01-01T00:01:00Z',
            },
            tests: [],
          },
        }),
      ).checks,
    ).toEqual({
      state: 'error',
      label: 'Refresh failed',
      disposition: 'attention',
    });

    expect(reviewStageStates(makeJob({ status: 'queued' })).checks).toEqual({
      state: 'pending',
      label: 'Waiting for review',
      disposition: 'active',
    });

    expect(reviewStageStates(makeJob({ status: 'reviewed' })).checks).toEqual({
      state: 'missing',
      label: 'No evidence',
      disposition: 'attention',
    });
  });

  it('marks quickTest stage across unconfigured, pending, missing, stale, checkout verification, and passing cases', () => {
    expect(reviewStageStates(makeJob()).quickTest).toEqual({
      state: 'not_configured',
      label: 'No evidence',
      disposition: 'optional',
    });

    expect(
      reviewStageStates(
        makeJob({
          evidence: {
            policy: makePolicy(),
            checks: { status: 'empty' },
            tests: [],
          },
        }),
      ).quickTest,
    ).toEqual({
      state: 'not_configured',
      label: 'Not configured',
      disposition: 'optional',
    });

    const configured = makePolicy({ testCommand: ['pnpm test'] });
    expect(
      reviewStageStates(makeJob({ status: 'reviewing' }), configured).quickTest,
    ).toEqual({
      state: 'pending',
      label: 'Waiting for review',
      disposition: 'active',
    });

    expect(
      reviewStageStates(makeJob({ status: 'reviewed' }), configured).quickTest,
    ).toEqual({
      state: 'missing',
      label: 'No test result',
      disposition: 'attention',
    });

    expect(
      reviewStageStates(
        makeJob({
          evidence: {
            policy: configured,
            checks: { status: 'passed' },
            tests: [makeTest({ selectionBaseSha: 'old-base-sha' })],
          },
        }),
      ).quickTest,
    ).toEqual({
      state: 'stale',
      label: 'Earlier comparison',
      disposition: 'attention',
    });

    expect(
      reviewStageStates(
        makeJob({
          evidence: {
            policy: configured,
            checks: { status: 'passed' },
            tests: [makeTest({ checkoutSha: 'other-head-sha' })],
          },
        }),
      ).quickTest,
    ).toEqual({
      state: 'error',
      label: 'Unexpected checkout',
      disposition: 'attention',
    });

    expect(
      reviewStageStates(
        makeJob({
          evidence: {
            policy: configured,
            checks: { status: 'passed' },
            tests: [makeTest({ checkoutSha: '' })],
          },
        }),
      ).quickTest,
    ).toEqual({
      state: 'missing',
      label: 'Checkout unverified',
      disposition: 'attention',
    });

    expect(
      reviewStageStates(
        makeJob({
          evidence: {
            policy: configured,
            checks: { status: 'passed' },
            tests: [makeTest()],
          },
        }),
      ).quickTest,
    ).toEqual({
      state: 'passed',
      label: undefined,
      disposition: 'passed',
    });
  });

  it('marks comparisons stage using the latest comparison on each candidate and followup', () => {
    expect(reviewStageStates(makeJob()).comparisons).toEqual({
      state: 'not_run',
      label: 'Not run',
      disposition: 'optional',
    });

    const baseComparison = {
      id: 'cmp-1',
      candidateId: 'cand-1',
      repository: 'octo/work',
      number: 42,
      baseSha: 'base-sha-1',
      headSha: 'head-sha-1',
      mergeBaseSha: 'base-sha-1',
      runtime: { id: 'sh', name: 'Shell', command: ['/bin/sh', '-ec'] },
      status: 'completed',
      outcome: 'both_passed' as const,
      baseline: { targetSha: 'base-sha-1', status: 'passed' },
      head: { targetSha: 'head-sha-1', status: 'passed' },
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };

    expect(
      reviewStageStates(
        makeJob({
          status: 'stale',
          candidates: [
            {
              id: 'cand-1',
              trackId: 't1',
              index: 1,
              status: 'pending',
              note: '',
              revision: 1,
              comparisons: [baseComparison],
            },
          ],
        }),
      ).comparisons,
    ).toEqual({
      state: 'stale',
      label: 'Earlier revision',
      disposition: 'attention',
    });

    expect(
      reviewStageStates(
        makeJob({
          followups: [
            {
              originId: 'o1',
              originBaseSha: 'b0',
              originHeadSha: 'h0',
              path: 'a.ts',
              line: 1,
              severity: 'high',
              body: 'Issue',
              id: 'f1',
              trackId: 't2',
              index: 1,
              status: 'pending',
              title: 'Followup',
              note: '',
              revision: 1,
              comparisons: [
                { ...baseComparison, status: 'failed' },
                { ...baseComparison, id: 'cmp-2', status: 'queued' },
              ],
            },
          ],
        }),
      ).comparisons,
    ).toEqual({
      state: 'running',
      label: undefined,
      disposition: 'active',
    });

    expect(
      reviewStageStates(
        makeJob({
          candidates: [
            {
              id: 'cand-1',
              trackId: 't1',
              index: 1,
              status: 'pending',
              note: '',
              revision: 1,
              comparisons: [{ ...baseComparison, outcome: 'inconclusive' }],
            },
          ],
        }),
      ).comparisons,
    ).toEqual({
      state: 'neutral',
      label: 'Inconclusive',
      disposition: 'attention',
    });

    expect(
      reviewStageStates(
        makeJob({
          candidates: [
            {
              id: 'cand-1',
              trackId: 't1',
              index: 1,
              status: 'confirmed',
              note: '',
              revision: 1,
              comparisons: [{ ...baseComparison, outcome: 'head_only_failed' }],
            },
          ],
        }),
      ).comparisons,
    ).toEqual({
      state: 'completed',
      label: undefined,
      disposition: 'passed',
    });
  });
});
