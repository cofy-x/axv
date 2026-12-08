import { describe, expect, it } from 'vitest';
import type { Candidate } from '../api';
import { quickDecisionDraft } from './CandidateDecisionEditor';

const baseCandidate: Candidate = {
  id: 'cand-1',
  trackId: 'track-1',
  index: 0,
  status: 'pending',
  note: 'Existing analyst note',
  revision: 4,
  evidence: [
    { kind: 'check', id: 'chk-1', label: 'CI unit tests', status: 'completed' },
  ],
};

describe('quickDecisionDraft', () => {
  it('builds a one-click confirmed or false_positive payload preserving revision, note, and evidence', () => {
    const confirmed = quickDecisionDraft(baseCandidate, 'confirmed');
    expect(confirmed).toEqual({
      status: 'confirmed',
      note: 'Existing analyst note',
      evidence: [
        {
          kind: 'check',
          id: 'chk-1',
          label: 'CI unit tests',
          status: 'completed',
        },
      ],
      revision: 4,
      previousCandidateId: '',
      changed: true,
    });

    const falsePositive = quickDecisionDraft(baseCandidate, 'false_positive');
    expect(falsePositive.status).toBe('false_positive');
    expect(falsePositive.revision).toBe(4);
    expect(falsePositive.changed).toBe(true);
  });

  it('allows verified suggestion reason override when confirming an empty note', () => {
    const withoutNote: Candidate = { ...baseCandidate, note: '' };
    const confirmed = quickDecisionDraft(
      withoutNote,
      'confirmed',
      'Verified by comparison run.',
    );
    expect(confirmed.status).toBe('confirmed');
    expect(confirmed.note).toBe('Verified by comparison run.');
    expect(confirmed.changed).toBe(true);
  });
});
