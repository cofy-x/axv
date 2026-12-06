import { Button } from '@cofy-x/axv-nextstep';
import { reviewCheckURL } from '../api';
import type { ReviewChecks, ReviewJob } from '../api';
import type { CandidateFocus } from '../candidates/CandidateDecisions';
import type { ReviewStageState } from './review-evidence';
import { Commit, Status, reviewCandidates } from '../ReviewPrimitives';

export type ReviewCheckRun = NonNullable<ReviewChecks['runs']>[number];

export function checkOutcome(run: ReviewCheckRun) {
  if (run.status !== 'completed') return 'pending';
  switch (run.conclusion) {
    case 'success':
      return 'passed';
    case 'skipped':
      return 'skipped';
    case 'neutral':
      return 'neutral';
    case 'timed_out':
    case 'cancelled':
    case 'action_required':
    case 'failure':
    case 'startup_failure':
    case 'stale':
      return 'failed';
    default:
      return 'pending';
  }
}

export function checkoutKind(run: ReviewCheckRun, headSha: string) {
  if (run.executionSha === headSha) return 'PR head';
  if (/^refs\/(?:remotes\/)?pull\/\d+\/merge$/.test(run.executionRef ?? '')) {
    return 'merge commit';
  }
  return run.executionRef;
}

export function checkoutsHint(checks: ReviewChecks | undefined) {
  const applicable = (checks?.runs ?? []).filter(
    (run) => checkOutcome(run) !== 'skipped',
  );
  if (!applicable.length) return;
  const unknown = applicable.filter((run) => !run.executionSha).length;
  if (unknown === applicable.length) return 'Checkout unreported';
  if (unknown) return `${unknown} without checkout`;
  const checkouts = new Set(applicable.map((run) => run.executionSha));
  if (checkouts.size > 1) return `${checkouts.size} checkouts`;
  const sha = applicable[0].executionSha;
  if (sha)
    return (
      <>
        Checkout <Commit sha={sha} />
      </>
    );
}

export function ComparisonOverview({
  job,
  stage,
  onOpen,
}: {
  job: ReviewJob;
  stage: ReviewStageState;
  onOpen: (focus: CandidateFocus) => void;
}) {
  const results = reviewCandidates(job).flatMap((candidate) => {
    const run = candidate.comparisons?.at(-1);
    return run ? [{ run, candidate }] : [];
  });
  if (!results.length) return null;
  const differences = results.filter(
    ({ run }) =>
      run.outcome === 'head_only_failed' ||
      run.outcome === 'baseline_only_failed',
  ).length;
  const inconclusive = results.filter(
    ({ run }) =>
      ['error', 'canceled'].includes(run.status) ||
      run.outcome === 'inconclusive',
  ).length;
  const description = [
    differences > 0 &&
      `${differences} assertion ${differences === 1 ? 'difference' : 'differences'}`,
    inconclusive > 0 && `${inconclusive} inconclusive`,
  ]
    .filter(Boolean)
    .join(' · ');
  const open = ({ candidate, run }: (typeof results)[number]) =>
    onOpen({
      kind: 'comparison',
      candidateId: candidate.id,
      comparisonId: run.id,
    });
  return (
    <div className="github-review-comparison-overview">
      <strong>Candidate comparisons</strong>
      <span className="github-review-stage-status">
        <Status value={stage.state} label={stage.label} />
        {description && (
          <span className="github-review-stage-hint">{description}</span>
        )}
      </span>
      {results.length === 1 ? (
        <Button onClick={() => open(results[0])}>View comparison</Button>
      ) : (
        <details className="github-review-comparison-links">
          <summary>View comparisons</summary>
          <ul>
            {results.map((result) => {
              const { candidate, run } = result;
              const label =
                'title' in candidate && typeof candidate.title === 'string'
                  ? candidate.title
                  : (job.findings?.[candidate.index]?.title ??
                    'Candidate comparison');
              return (
                <li key={run.id}>
                  <Button onClick={() => open(result)}>{label}</Button>
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </div>
  );
}

function CheckList({
  runs,
  headSha,
}: {
  runs: ReviewCheckRun[];
  headSha: string;
}) {
  if (!runs.length) return null;
  return (
    <ul className="github-review-checks">
      {runs.map((run, index) => {
        const url = reviewCheckURL(run.url);
        const provenance = reviewCheckURL(run.provenanceUrl);
        const kind = checkoutKind(run, headSha);
        return (
          <li key={`${index}/${run.name}`}>
            <div className="github-review-row">
              {url ? (
                <a href={url} target="_blank" rel="noreferrer">
                  {run.name}
                </a>
              ) : (
                <span>{run.name}</span>
              )}
              <span>{(run.conclusion || run.status).replaceAll('_', ' ')}</span>
            </div>
            {run.scope && (
              <p className="github-review-check-scope">{run.scope}</p>
            )}
            {run.conclusion !== 'skipped' && (
              <div className="github-review-meta">
                <span>
                  Checkout{' '}
                  {run.executionSha ? (
                    <>
                      <Commit sha={run.executionSha} />
                      {kind && ` · ${kind}`}
                    </>
                  ) : (
                    'unknown'
                  )}
                </span>
                {provenance && (
                  <a href={provenance} target="_blank" rel="noreferrer">
                    Checkout evidence
                  </a>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function CheckRuns({
  runs,
  headSha,
}: {
  runs: ReviewCheckRun[];
  headSha: string;
}) {
  const groups: Record<ReturnType<typeof checkOutcome>, ReviewCheckRun[]> = {
    failed: [],
    pending: [],
    passed: [],
    skipped: [],
    neutral: [],
  };
  for (const run of runs) groups[checkOutcome(run)].push(run);
  const ordered = Object.values(groups).flat();
  if (runs.length <= 5) return <CheckList runs={ordered} headSha={headSha} />;
  const summary = Object.entries(groups)
    .filter(([, items]) => items.length)
    .map(([label, items]) => `${items.length} ${label}`)
    .join(' · ');
  const visibleCount = Math.min(
    3,
    groups.failed.length + groups.pending.length,
  );
  const checkouts = new Map<string, { run: ReviewCheckRun; count: number }>();
  for (const run of ordered) {
    if (!run.executionSha || run.conclusion === 'skipped') continue;
    const key = JSON.stringify([run.executionSha, checkoutKind(run, headSha)]);
    const existing = checkouts.get(key);
    if (existing) existing.count++;
    else checkouts.set(key, { run, count: 1 });
  }
  const unverified = ordered.filter(
    (run) => !run.executionSha && run.conclusion !== 'skipped',
  ).length;
  return (
    <>
      <p className="github-review-check-totals">{summary}</p>
      {Array.from(checkouts, ([key, { run, count }]) => {
        const kind = checkoutKind(run, headSha);
        return (
          <div className="github-review-meta" key={key}>
            <span>
              Checkout <Commit sha={run.executionSha!} />
              {kind && ` · ${kind}`} · {count}{' '}
              {count === 1 ? 'check' : 'checks'}
            </span>
          </div>
        );
      })}
      {unverified > 0 && (
        <div className="github-review-meta">
          Checkout unknown for {unverified}{' '}
          {unverified === 1 ? 'check' : 'checks'}
        </div>
      )}
      <CheckList runs={ordered.slice(0, visibleCount)} headSha={headSha} />
      <details className="github-review-identities">
        <summary>
          {visibleCount
            ? `${runs.length - visibleCount} more check runs`
            : `Show ${runs.length} check runs`}
        </summary>
        <CheckList runs={ordered.slice(visibleCount)} headSha={headSha} />
      </details>
    </>
  );
}
