import { describe, expect, it } from 'vitest';
import { checkOutcome, checkoutKind } from './ReviewCheckRunsSection';

describe('ReviewCheckRunsSection helpers', () => {
  it('classifies check outcomes from status and conclusion', () => {
    expect(checkOutcome({ name: 'ci', status: 'in_progress' })).toBe('pending');
    expect(
      checkOutcome({ name: 'ci', status: 'completed', conclusion: 'success' }),
    ).toBe('passed');
    expect(
      checkOutcome({ name: 'ci', status: 'completed', conclusion: 'skipped' }),
    ).toBe('skipped');
    expect(
      checkOutcome({ name: 'ci', status: 'completed', conclusion: 'neutral' }),
    ).toBe('neutral');
    expect(
      checkOutcome({
        name: 'ci',
        status: 'completed',
        conclusion: 'timed_out',
      }),
    ).toBe('failed');
    expect(
      checkOutcome({ name: 'ci', status: 'completed', conclusion: 'failure' }),
    ).toBe('failed');
  });

  it('identifies PR head, merge commit, and fallback execution refs', () => {
    expect(
      checkoutKind(
        { name: 'ci', status: 'completed', executionSha: 'abc' },
        'abc',
      ),
    ).toBe('PR head');
    expect(
      checkoutKind(
        {
          name: 'ci',
          status: 'completed',
          executionSha: 'def',
          executionRef: 'refs/pull/42/merge',
        },
        'abc',
      ),
    ).toBe('merge commit');
    expect(
      checkoutKind(
        {
          name: 'ci',
          status: 'completed',
          executionSha: 'def',
          executionRef: 'refs/heads/feature',
        },
        'abc',
      ),
    ).toBe('refs/heads/feature');
  });
});
