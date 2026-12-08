import { Button, Select, TextArea } from '@cofy-x/axv-nextstep';
import { useEffect, useRef } from 'react';
import type { Candidate, ComparisonRuntime, ReviewJob } from '../api';
import {
  activeComparison,
  orderedComparisons,
  useComparisonDetail,
} from './CandidateComparisonResult';
import './candidate-comparisons.css';

export {
  ComparisonEvidence,
  comparisonResultLabel,
} from './CandidateComparisonResult';

export interface ComparisonDraft {
  runtime: ComparisonRuntime;
  assertion: string;
  requestId: string;
  reuseComparisonId?: string;
}

export interface ComparisonControls {
  drafts: Record<string, ComparisonDraft>;
  runtimes: (job: ReviewJob) => ComparisonRuntime[];
  ready: (job: ReviewJob) => boolean;
  disabled: boolean;
  onEdit: (id: string, draft?: ComparisonDraft) => void;
  onRun: (job: ReviewJob, candidateId: string, draft: ComparisonDraft) => void;
}

export function completedComparison(candidate: Candidate, job: ReviewJob) {
  if (job.status === 'stale' || candidate.status !== 'pending') return;
  const latest = orderedComparisons(candidate.comparisons)[0];
  if (
    latest?.status === 'completed' &&
    latest.outcome &&
    latest.outcome !== 'inconclusive' &&
    latest.baseSha === job.baseSha &&
    latest.headSha === job.headSha &&
    latest.mergeBaseSha === job.mergeBaseSha &&
    latest.baseline.checkoutSha === job.mergeBaseSha &&
    latest.head.checkoutSha === job.headSha
  ) {
    return latest;
  }
}

export function CandidateComparisonEditor({
  job,
  candidate,
  controls,
  inline = false,
}: {
  job: ReviewJob;
  candidate: Candidate;
  controls: ComparisonControls;
  inline?: boolean;
}) {
  const runtimes = controls.runtimes(job);
  const draft = controls.drafts[candidate.id];
  const runs = orderedComparisons(candidate.comparisons);
  const last = runs[0];
  const replay = runs.find((run) => run.id === draft?.reuseComparisonId);
  const replayDetail = useComparisonDetail(replay);
  const form = useRef<HTMLFormElement>(null);
  const focusForm = useRef(false);
  const autoState = candidate.autoValidation?.state;
  const active =
    runs.some(activeComparison) ||
    autoState === 'queued' ||
    autoState === 'running';
  const complete = ['analyzed', 'clean', 'published'].includes(job.status);
  const canOpen = complete && !!job.mergeBaseSha && runtimes.length > 0;
  const editing = draft && !runs.some((run) => run.id === draft.requestId);
  const ready = controls.ready(job);
  const showVMNotice = canOpen && !active && !ready;
  const current =
    draft &&
    runtimes.find(
      (item) =>
        item.id === draft.runtime.id &&
        JSON.stringify(item.command) === JSON.stringify(draft.runtime.command),
    );
  const assertion = draft?.reuseComparisonId
    ? (replayDetail.data?.assertion ?? '')
    : (draft?.assertion ?? '');
  const tooLong = new TextEncoder().encode(assertion).byteLength > 8192;

  const canSubmit =
    !!current &&
    !controls.disabled &&
    ready &&
    canOpen &&
    !active &&
    !tooLong &&
    !!assertion.trim();

  useEffect(() => {
    if (editing && focusForm.current) {
      focusForm.current = false;
      form.current
        ?.querySelector<HTMLSelectElement>('select:not(:disabled)')
        ?.focus();
    }
  }, [editing]);

  function start() {
    const previous =
      last &&
      runtimes.find(
        (r) =>
          r.id === last.runtime.id &&
          JSON.stringify(r.command) === JSON.stringify(last.runtime.command),
      );
    focusForm.current = true;
    controls.onEdit(candidate.id, {
      runtime: previous ?? runtimes[0],
      assertion: '',
      requestId: crypto.randomUUID(),
      reuseComparisonId: previous ? last.id : undefined,
    });
  }

  function update(change: Partial<ComparisonDraft>) {
    if (draft)
      controls.onEdit(candidate.id, {
        ...draft,
        ...change,
        requestId: crypto.randomUUID(),
      });
  }

  return (
    <>
      {editing ? (
        <form
          ref={form}
          className="github-review-comparison-form"
          aria-label="Compare revisions"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSubmit)
              controls.onRun(job, candidate.id, { ...draft, assertion });
          }}
        >
          <strong>Compare revisions</strong>
          <p className="github-review-detail">
            Run the assertion at the common ancestor and PR head on the same
            dedicated VM. Exit 0 means the assertion passed.
          </p>
          <Select
            label="Runtime"
            aria-label="Runtime"
            value={current?.id || ''}
            disabled={controls.disabled || !canOpen || active}
            onChange={(e) => {
              const runtime = runtimes.find((r) => r.id === e.target.value);
              if (runtime) update({ runtime });
            }}
          >
            {!current && <option value="">Choose a runtime…</option>}
            {runtimes.map((r) => (
              <option value={r.id} key={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
          {current ? (
            <code className="github-review-detail github-review-runtime-command">
              {current.command.map((arg) => JSON.stringify(arg)).join(' ')}
            </code>
          ) : (
            canOpen && (
              <p role="alert">
                The saved runtime changed. Choose a runtime for this assertion.
              </p>
            )
          )}
          <TextArea
            label="Assertion"
            aria-label="Assertion"
            rows={5}
            required
            spellCheck={false}
            disabled={controls.disabled || !canOpen || active}
            value={assertion}
            onChange={(e) =>
              update({
                assertion: e.target.value,
                reuseComparisonId: undefined,
              })
            }
          />
          {draft.reuseComparisonId &&
            (replayDetail.error ? (
              <div className="github-review-row">
                <span className="github-review-problem" role="alert">
                  {replayDetail.error}
                </span>
                <Button
                  disabled={controls.disabled}
                  onClick={replayDetail.retry}
                >
                  Retry loading assertion
                </Button>
              </div>
            ) : !replay ? (
              <p className="github-review-problem" role="alert">
                The earlier assertion is unavailable.
              </p>
            ) : !replayDetail.data ? (
              <p className="github-review-detail" role="status">
                Loading the earlier assertion…
              </p>
            ) : null)}
          {tooLong && (
            <p className="github-review-problem" role="alert">
              The assertion exceeds 8 KiB.
            </p>
          )}
          {!canOpen && (
            <p role="alert">
              This revision is unavailable for a new comparison.
            </p>
          )}
          {!ready && (
            <p className="github-review-detail">
              Configure the dedicated review VM to run a comparison.
            </p>
          )}
          <div className="app-actions">
            <Button type="submit" primary disabled={!canSubmit}>
              Run comparison
            </Button>
            <Button
              disabled={controls.disabled}
              onClick={() => controls.onEdit(candidate.id)}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : canOpen && !active ? (
        <>
          <Button
            primary={inline}
            disabled={controls.disabled || showVMNotice}
            onClick={start}
          >
            Compare revisions
          </Button>
          {showVMNotice && (
            <p className="github-review-detail">
              Configure the dedicated review VM to run a comparison.
            </p>
          )}
        </>
      ) : null}
    </>
  );
}
