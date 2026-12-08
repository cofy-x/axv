import { useEffect, useRef } from 'react';
import { Button } from '@cofy-x/axv-nextstep';
import {
  CandidateComparisonEditor,
  comparisonResultLabel,
  ComparisonEvidence,
} from './CandidateComparisons';
import { CandidateAutomaticValidation } from './CandidateAutomaticValidation';
import { CommentDraft } from './CommentDraft';
import type {
  Candidate,
  CandidateComparison,
  Finding,
  ReviewJob,
} from '../api';
import {
  DecisionBadge,
  DecisionEditor,
  FindingLocation,
  LinkedEvidence,
  PreviousDecisions,
  quickDecisionDraft,
  startDraft,
} from './CandidateDecisionEditor';
import type {
  AssessmentControls,
  CandidateFocus,
} from './CandidateDecisionEditor';

interface SelectedCandidateCardProps {
  id: string;
  job: ReviewJob;
  finding: Finding;
  candidate?: Candidate;
  originHeadSha: string;
  originBaseSha: string;
  controls: AssessmentControls;
  complete: boolean;
  comparison?: CandidateComparison;
  focus?: CandidateFocus;
  onViewComparison: (comparisonId: string) => void;
}

export function SelectedCandidateCard({
  id,
  job,
  finding,
  candidate,
  originHeadSha,
  originBaseSha,
  controls,
  complete,
  comparison,
  focus,
  onViewComparison,
}: SelectedCandidateCardProps) {
  const storedDraft = candidate && controls.drafts[candidate.id];
  const draft =
    storedDraft && candidate && !storedDraft.changed
      ? startDraft(candidate)
      : storedDraft;
  const wasEditing = useRef(false);
  const assessmentTrigger = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const evidence = useRef<HTMLDetailsElement>(null);
  const editing = Boolean(draft);
  const anchorSha = finding.side === 'base' ? job.mergeBaseSha : job.headSha;
  const stale = job.status === 'stale';
  const canDraft = complete && job.status !== 'publishing';
  const validation = candidate?.autoValidation;
  const hasSuggestion =
    !stale &&
    complete &&
    candidate?.status === 'pending' &&
    validation?.state === 'verified' &&
    !!validation.suggestion;
  const validationComparison = validation?.comparisonId
    ? candidate?.comparisons?.find((run) => run.id === validation.comparisonId)
    : undefined;
  const hasComparisonResult =
    validationComparison?.status === 'completed' &&
    validationComparison.outcome &&
    validationComparison.outcome !== 'inconclusive';
  const showComparisonResult = comparison && !validationComparison;
  const compareInline =
    !stale &&
    candidate?.status === 'pending' &&
    validation?.state === 'needs_review' &&
    !hasComparisonResult;
  const showComparisonWithoutVM =
    !stale &&
    candidate?.status === 'pending' &&
    !validation &&
    !controls.comparisons.ready(job);
  const commentEdit = candidate && controls.comments.edits[candidate.id];
  const scenarioSource =
    !stale &&
    canDraft &&
    !originHeadSha &&
    candidate?.status === 'confirmed' &&
    controls.comparisons.ready(job)
      ? candidate.comparisons
          ?.filter(
            (run) =>
              !run.scenarioId &&
              run.status === 'completed' &&
              run.outcome === 'head_only_failed' &&
              run.baseSha === job.baseSha &&
              run.headSha === job.headSha &&
              run.mergeBaseSha === job.mergeBaseSha &&
              run.baseline.checkoutSha === job.mergeBaseSha &&
              run.head.checkoutSha === job.headSha &&
              run.baseline.assertionExitCode === 0 &&
              run.head.assertionExitCode !== undefined &&
              run.head.assertionExitCode !== 0,
          )
          .at(-1)
      : undefined;
  const canApproveScenario =
    scenarioSource &&
    controls.comparisons
      .runtimes(job)
      .some(
        (runtime) =>
          runtime.id === scenarioSource.runtime.id &&
          runtime.name === scenarioSource.runtime.name &&
          runtime.command.length === scenarioSource.runtime.command.length &&
          runtime.command.every(
            (argument, index) =>
              argument === scenarioSource.runtime.command[index],
          ),
      ) &&
    !controls.automation
      .scenarios(job)
      .some(
        (scenario) =>
          scenario.sourceComparisonId === scenarioSource.id ||
          (scenario.path === finding.path &&
            scenario.title === finding.title &&
            scenario.side === (finding.side ?? 'head')),
      );
  useEffect(() => {
    if (editing) wasEditing.current = true;
    else if (wasEditing.current && !controls.disabled) {
      assessmentTrigger.current
        ?.querySelector<HTMLButtonElement>('button:not(:disabled)')
        ?.focus();
      wasEditing.current = false;
    }
  }, [editing, controls.disabled]);
  useEffect(() => {
    if (focus?.kind === 'candidate') {
      title.current?.focus({ preventScroll: true });
      title.current?.scrollIntoView({ block: 'start' });
    }
    if (focus?.kind === 'comparison' && evidence.current) {
      evidence.current.open = true;
      const comparisonNode = evidence.current.querySelector<HTMLElement>(
        '.github-review-comparison-evidence',
      );
      comparisonNode?.focus({ preventScroll: true });
      comparisonNode?.scrollIntoView({ block: 'start' });
    }
  }, [focus]);
  const comparisonEditor = candidate && (
    <CandidateComparisonEditor
      job={job}
      candidate={candidate}
      controls={controls.comparisons}
      inline={compareInline}
    />
  );
  const comment = candidate &&
    (candidate.commentDraft ||
      commentEdit ||
      (!originHeadSha &&
        anchorSha &&
        finding.path &&
        finding.line > 0 &&
        !stale)) && (
      <CommentDraft
        finding={finding}
        anchorSha={anchorSha ?? ''}
        saved={candidate.commentDraft}
        edit={commentEdit}
        disabled={controls.disabled || !canDraft}
        stale={stale}
        focusInitially={focus?.kind === 'draft'}
        onEdit={(edit) => controls.comments.onEdit(candidate.id, edit)}
        onSave={(edit) => controls.comments.onSave(job, candidate.id, edit)}
        onReviewed={(revision, reviewed) =>
          controls.comments.onReviewed(job, candidate.id, revision, reviewed)
        }
      />
    );
  const hasDraft = !!(candidate?.commentDraft || commentEdit);
  const quickAssess = (
    status: 'confirmed' | 'false_positive',
    noteOverride?: string,
  ) => {
    if (!candidate || controls.disabled || !complete || stale) return;
    controls.onSave(
      job,
      candidate.id,
      quickDecisionDraft(candidate, status, noteOverride),
    );
  };
  return (
    <li className="github-review-finding" id={id}>
      <div className="github-review-row github-review-finding-title">
        <h4 ref={title} tabIndex={-1}>
          {originHeadSha && (
            <small className="github-review-followup-source">
              Reviewer follow-up
            </small>
          )}
          {finding.title}
        </h4>
        {candidate && (
          <DecisionBadge candidate={candidate} comparison={comparison} />
        )}
      </div>
      <div className="github-review-meta">
        <span className="github-review-severity">{finding.severity}</span>
        {originHeadSha && (
          <span title={`Head ${originHeadSha} · base ${originBaseSha}`}>
            Location on original head <code>{originHeadSha.slice(0, 12)}</code>
          </span>
        )}
        <FindingLocation finding={finding} />
      </div>
      {!candidate && <p className="github-review-preserve">{finding.body}</p>}
      {candidate && (
        <>
          {validation && (
            <CandidateAutomaticValidation
              validation={validation}
              title={finding.title}
              historical={stale}
              disabled={controls.disabled || Boolean(draft)}
              suggestionButton={hasSuggestion ? assessmentTrigger : undefined}
              onSuggestion={
                hasSuggestion
                  ? () =>
                      controls.onEdit(
                        candidate.id,
                        quickDecisionDraft(
                          candidate,
                          'confirmed',
                          candidate.note || validation.reason,
                        ),
                      )
                  : undefined
              }
              onConfirmSuggestion={
                hasSuggestion
                  ? () =>
                      quickAssess(
                        'confirmed',
                        candidate.note || validation.reason,
                      )
                  : undefined
              }
              onRejectSuggestion={
                hasSuggestion ? () => quickAssess('false_positive') : undefined
              }
              onViewComparison={
                validationComparison
                  ? () => onViewComparison(validationComparison.id)
                  : undefined
              }
            >
              {compareInline && comparisonEditor}
            </CandidateAutomaticValidation>
          )}
          {hasDraft && comment}
          {candidate.status === 'pending' && !validation?.suggestion && (
            <p className="github-review-preserve">{finding.body}</p>
          )}
          {showComparisonResult && (
            <div className="github-review-row github-review-candidate-result">
              <strong>{comparisonResultLabel(comparison)}</strong>
              <Button onClick={() => onViewComparison(comparison.id)}>
                View comparison
              </Button>
            </div>
          )}
          {draft ? (
            <DecisionEditor
              controls={controls}
              candidate={candidate}
              job={job}
              draft={draft}
            />
          ) : !stale && !hasSuggestion ? (
            <div
              ref={assessmentTrigger}
              className="app-actions github-review-quick-actions"
            >
              <Button
                primary={candidate.status === 'pending'}
                aria-pressed={candidate.status === 'confirmed'}
                disabled={
                  controls.disabled ||
                  !complete ||
                  candidate.status === 'confirmed'
                }
                onClick={() => quickAssess('confirmed')}
              >
                Confirm
              </Button>
              <Button
                aria-pressed={candidate.status === 'false_positive'}
                disabled={
                  controls.disabled ||
                  !complete ||
                  candidate.status === 'false_positive'
                }
                onClick={() => quickAssess('false_positive')}
              >
                Mark false positive
              </Button>
              <Button
                disabled={controls.disabled || !complete}
                onClick={() =>
                  controls.onEdit(candidate.id, startDraft(candidate))
                }
              >
                {candidate.status !== 'pending' ||
                candidate.note ||
                candidate.evidence?.length
                  ? 'Edit assessment'
                  : 'Assess candidate'}
              </Button>
              {controls.onOpenInCodex && (
                <Button onClick={() => controls.onOpenInCodex?.(job, finding)}>
                  Open in Codex
                </Button>
              )}
            </div>
          ) : !stale && controls.onOpenInCodex ? (
            <div className="app-actions">
              <Button onClick={() => controls.onOpenInCodex?.(job, finding)}>
                Open in Codex
              </Button>
            </div>
          ) : null}
          {showComparisonWithoutVM && comparisonEditor}
          {!hasDraft && comment}
          <details
            ref={evidence}
            className="github-review-finding-context github-review-candidate-evidence"
          >
            <summary>Candidate evidence</summary>
            {candidate.note && (
              <details className="github-review-finding-context github-review-note-disclosure">
                <summary>Assessment note</summary>
                <p className="github-review-assessment-note">
                  {candidate.note}
                </p>
              </details>
            )}
            {(candidate.status !== 'pending' || validation?.suggestion) && (
              <details className="github-review-finding-context">
                <summary>Original finding</summary>
                <p className="github-review-preserve">{finding.body}</p>
              </details>
            )}
            {!compareInline && !showComparisonWithoutVM && comparisonEditor}
            <ComparisonEvidence
              runs={candidate.comparisons}
              comparisonId={
                focus?.kind === 'comparison' && focus.comparisonId
                  ? focus.comparisonId
                  : validation?.comparisonId
              }
            />
            {scenarioSource && canApproveScenario && (
              <details className="github-review-automatic-scenario">
                <summary>Automatic scenario</summary>
                <p>
                  Approve the recorded assertion for candidates with this title,
                  file, and diff side in this repository.
                </p>
                <Button
                  disabled={controls.disabled}
                  onClick={() =>
                    controls.automation.onApprove(
                      job,
                      candidate,
                      scenarioSource,
                      finding.title,
                    )
                  }
                >
                  Use as automatic scenario
                </Button>
              </details>
            )}
            {!!candidate.evidence?.length && (
              <div
                role="group"
                aria-label="Linked evidence"
                className="github-review-linked"
              >
                <strong>Linked evidence</strong>
                {candidate.evidence.map((item) => {
                  const known = job.evidenceOptions?.find(
                    (option) => option.id === item.id,
                  );
                  return (
                    <LinkedEvidence
                      key={item.id}
                      item={known ? { ...item, label: known.label } : item}
                    />
                  );
                })}
              </div>
            )}
            <PreviousDecisions history={candidate.history ?? []} />
          </details>
        </>
      )}
    </li>
  );
}
