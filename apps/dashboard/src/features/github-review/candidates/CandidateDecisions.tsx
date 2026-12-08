import { useId, useState } from 'react';
import { completedComparison } from './CandidateComparisons';
import { reviewCommentURL } from '../api';
import type { ReviewJob } from '../api';
import {
  DecisionBadge,
  FindingLocation,
  PreviousDecisions,
} from './CandidateDecisionEditor';
import type {
  AssessmentControls,
  CandidateFocus,
  DecisionDraft,
} from './CandidateDecisionEditor';
import { SelectedCandidateCard } from './SelectedCandidateCard';
import './github-review-candidates.css';

export type { AssessmentControls, CandidateFocus, DecisionDraft };

export function CandidateDecisions({
  job,
  controls,
  focus,
}: {
  job: ReviewJob;
  controls: AssessmentControls;
  focus?: CandidateFocus;
}) {
  const detailId = useId();
  const [selection, setSelection] = useState({
    external: focus,
    key: focus?.candidateId,
    request: focus,
  });
  if (selection.external !== focus)
    setSelection({ external: focus, key: focus?.candidateId, request: focus });

  function select(candidateId: string, request?: CandidateFocus) {
    setSelection({ external: focus, key: candidateId, request });
  }

  const findings = job.findings ?? [];
  const posted = job.status === 'published' || Boolean(reviewCommentURL(job));
  const complete = ['clean', 'analyzed', 'published', 'publishing'].includes(
    job.status,
  );
  const linkedOccurrences = new Set(
    [...(job.candidates ?? []), ...(job.followups ?? [])]
      .flatMap((c) => c.history?.map((h) => h.id) ?? [])
      .concat((job.followups ?? []).map((f) => f.originId)),
  );
  const unmatched = (job.previousCandidates ?? []).filter(
    (c) => !linkedOccurrences.has(c.id),
  );
  const url = reviewCommentURL(job);
  const rows = [
    ...findings.map((finding, index) => ({
      finding,
      candidate: job.candidates?.find((c) => c.index === index),
      originHeadSha: '',
      originBaseSha: '',
    })),
    ...(job.followups ?? []).map((f) => ({
      finding: f,
      candidate: f,
      originHeadSha: f.originHeadSha,
      originBaseSha: f.originBaseSha,
    })),
  ].map((row, index) => ({
    ...row,
    key: row.candidate?.id ?? `${job.headSha}/${job.baseSha}/${index}`,
    comparison: row.candidate && completedComparison(row.candidate, job),
  }));
  const selected = rows.find((row) => row.key === selection.key) ?? rows[0];
  if (!selected && !unmatched.length && !url) return null;
  return (
    <section
      className="github-review-comments"
      aria-label={posted ? 'Posted findings' : 'Local candidate comments'}
    >
      <header className="github-review-row">
        <h3>{posted ? 'Posted findings' : 'Local candidate comments'}</h3>
        {url && (
          <a href={url} target="_blank" rel="noreferrer">
            View comment on GitHub
          </a>
        )}
      </header>
      {rows.length > 1 && (
        <ul
          className="github-review-candidate-index"
          aria-label="Choose a candidate"
        >
          {rows.map((row, index) => (
            <li key={row.key}>
              <button
                type="button"
                aria-controls={detailId}
                aria-pressed={row.key === selected?.key}
                aria-label={
                  row.key === selected?.key
                    ? `Candidate ${index + 1} of ${rows.length} · ${row.finding.title}`
                    : undefined
                }
                className="github-review-candidate-choice"
                onClick={() => select(row.key)}
              >
                {row.key === selected?.key ? (
                  <strong>
                    Candidate {index + 1} of {rows.length}
                  </strong>
                ) : (
                  <>
                    <span className="github-review-candidate-choice-label">
                      <strong>{row.finding.title}</strong>
                      <FindingLocation finding={row.finding} />
                    </span>
                    {row.candidate && (
                      <DecisionBadge
                        candidate={row.candidate}
                        comparison={row.comparison}
                      />
                    )}
                  </>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {selected && (
        <ol className="github-review-selected-candidate">
          <SelectedCandidateCard
            key={selected.key}
            id={detailId}
            job={job}
            controls={controls}
            complete={complete}
            comparison={selected.comparison}
            focus={
              selected.key === selection.request?.candidateId
                ? selection.request
                : undefined
            }
            finding={selected.finding}
            candidate={selected.candidate}
            originHeadSha={selected.originHeadSha}
            originBaseSha={selected.originBaseSha}
            onViewComparison={(comparisonId) =>
              select(selected.key, {
                kind: 'comparison',
                candidateId: selected.key,
                comparisonId,
              })
            }
          />
        </ol>
      )}
      <PreviousDecisions
        unmatched
        history={unmatched}
        disabled={controls.disabled}
        onFollowup={
          complete ? (id) => controls.onFollowup(job, id, select) : undefined
        }
      />
    </section>
  );
}
