import { useEffect, useRef, useState } from 'react';
import { Button, Select, TextArea } from '@cofy-x/axv-nextstep';
import { ComparisonEvidence } from './CandidateComparisons';
import type { ComparisonControls } from './CandidateComparisons';
import { CandidateAutomaticValidation } from './CandidateAutomaticValidation';
import { HistoricalCommentDraft } from './CommentDraft';
import type { CommentDraftEdit } from './CommentDraft';
import { reviewCheckURL } from '../api';
import type {
  Candidate,
  CandidateComparison,
  CandidateOccurrence,
  ComparisonScenario,
  EvidenceItem,
  Finding,
  FindingStatus,
  ReviewJob,
} from '../api';

export const decisions = {
  pending: 'Needs verification',
  confirmed: 'Confirmed',
  false_positive: 'False positive',
  resolved: 'Resolved on this revision',
} satisfies Record<FindingStatus, string>;

const sources = {
  check: 'Upstream CI',
  test: 'Local quick test',
} satisfies Record<EvidenceItem['kind'], string>;

export interface DecisionDraft {
  revision: number;
  status: FindingStatus;
  note: string;
  evidence: EvidenceItem[];
  previousCandidateId: string;
  changed: boolean;
}

export interface AssessmentControls {
  comparisons: ComparisonControls;
  automation: {
    scenarios: (job: ReviewJob) => ComparisonScenario[];
    onApprove: (
      job: ReviewJob,
      candidate: Candidate,
      comparison: CandidateComparison,
      name: string,
    ) => void;
  };
  comments: {
    edits: Record<string, CommentDraftEdit>;
    onEdit: (id: string, edit?: CommentDraftEdit) => void;
    onSave: (job: ReviewJob, id: string, edit: CommentDraftEdit) => void;
    onReviewed: (
      job: ReviewJob,
      id: string,
      revision: number,
      reviewed: boolean,
    ) => void;
  };
  drafts: Record<string, DecisionDraft>;
  disabled: boolean;
  onEdit: (id: string, draft?: DecisionDraft) => void;
  onFollowup: (
    job: ReviewJob,
    previousCandidateId: string,
    onOpened: (candidateId: string) => void,
  ) => void;
  onSave: (job: ReviewJob, id: string, draft: DecisionDraft) => void;
  onOpenInCodex?: (job: ReviewJob, finding: Finding) => void;
}

export type CandidateFocus =
  | { kind: 'candidate' | 'draft'; candidateId: string }
  | { kind: 'comparison'; candidateId: string; comparisonId?: string };

export function startDraft(candidate: Candidate): DecisionDraft {
  return {
    status: candidate.status,
    note: candidate.note,
    evidence: candidate.evidence ?? [],
    revision: candidate.revision,
    previousCandidateId: '',
    changed: false,
  };
}

export function quickDecisionDraft(
  candidate: Candidate,
  status: 'confirmed' | 'false_positive',
  noteOverride?: string,
): DecisionDraft {
  return {
    ...startDraft(candidate),
    status,
    note: noteOverride ?? candidate.note,
    changed: true,
  };
}

export function DecisionBadge({
  candidate,
  comparison,
}: {
  candidate: Pick<Candidate, 'status' | 'autoValidation' | 'commentDraft'>;
  comparison?: CandidateComparison;
}) {
  const { status, autoValidation, commentDraft } = candidate;
  const ready =
    status === 'pending' &&
    autoValidation?.state === 'verified' &&
    !!autoValidation.suggestion;
  const label = ready
    ? commentDraft && !commentDraft.stale && !commentDraft.reviewedAt
      ? 'Draft to review'
      : 'Suggestion ready'
    : comparison
      ? 'Needs assessment'
      : decisions[status];
  return (
    <span
      className="github-review-decision-state"
      data-decision={ready ? 'suggested' : status}
    >
      {label}
    </span>
  );
}

export function LinkedEvidence({
  item,
  unlink,
}: {
  item: EvidenceItem;
  unlink?: () => void;
}) {
  const url = reviewCheckURL(item.url);
  return (
    <div className="github-review-linked-evidence">
      <details>
        <summary>
          <span>{item.label}</span>
          <span className="github-review-detail">
            {[sources[item.kind], item.status].filter(Boolean).join(' · ')}
          </span>
        </summary>
        {item.sha && (
          <div className="github-review-detail">
            Commit <code>{item.sha}</code>
          </div>
        )}
        {item.detail && (
          <pre className="github-review-log" tabIndex={0}>
            {item.detail}
          </pre>
        )}
        {url && (
          <a href={url} target="_blank" rel="noreferrer">
            Open GitHub evidence
          </a>
        )}
      </details>
      {unlink && (
        <Button aria-label={`Unlink ${item.label}`} onClick={unlink}>
          Unlink
        </Button>
      )}
    </div>
  );
}

export function PreviousDecisions({
  history,
  unmatched = false,
  onFollowup,
  disabled,
}: {
  history: CandidateOccurrence[];
  unmatched?: boolean;
  onFollowup?: (id: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (!history.length) return null;
  return (
    <details
      className="github-review-history"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        {unmatched ? 'Earlier findings on this PR' : 'Issue history'} ·{' '}
        {history.length}{' '}
        {history.length === 1 ? 'earlier occurrence' : 'earlier occurrences'}
      </summary>
      {unmatched && (
        <p className="github-review-detail">
          These assessments belong to earlier revisions. Select an issue to
          reconsider against this revision.
        </p>
      )}
      {history.map((item) => (
        <div className="github-review-occurrence" key={item.id}>
          <div className="github-review-row">
            <strong>{item.title}</strong>
            <DecisionBadge candidate={item} />
          </div>
          <div className="github-review-meta">
            <code>{item.path}</code>
            <span>
              Head <code title={item.headSha}>{item.headSha.slice(0, 12)}</code>
            </span>
            <span>
              Base <code title={item.baseSha}>{item.baseSha.slice(0, 12)}</code>
            </span>
          </div>
          {item.note && <p className="github-review-preserve">{item.note}</p>}
          {open && item.autoValidation && (
            <CandidateAutomaticValidation
              validation={item.autoValidation}
              title={item.title}
              historical
            />
          )}
          {open && item.commentDraft && (
            <HistoricalCommentDraft draft={item.commentDraft} />
          )}
          {onFollowup && (
            <Button disabled={disabled} onClick={() => onFollowup(item.id)}>
              Follow up on this revision
            </Button>
          )}
          {open && <ComparisonEvidence runs={item.comparisons} />}
          {item.evidence?.map((e) => (
            <LinkedEvidence item={e} key={e.id} />
          ))}
        </div>
      ))}
    </details>
  );
}

export function DecisionEditor({
  job,
  candidate,
  draft,
  controls,
}: {
  job: ReviewJob;
  candidate: Candidate;
  draft: DecisionDraft;
  controls: AssessmentControls;
}) {
  const editor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    editor.current
      ?.querySelector<HTMLSelectElement>('select:not(:disabled)')
      ?.focus();
  }, []);
  const change = (update: Partial<DecisionDraft>) =>
    controls.onEdit(candidate.id, { ...draft, ...update, changed: true });
  const conflict = draft.revision !== candidate.revision;
  const historical = job.status === 'stale';
  const used = new Set(draft.evidence.map((item) => item.id));
  const available = (job.evidenceOptions ?? []).filter(
    (item) => !used.has(item.id),
  );
  const occurrences = (job.previousCandidates ?? []).filter(
    (i) =>
      i.id !== candidate.id && !candidate.history?.some((h) => i.id === h.id),
  );
  return (
    <div className="github-review-decision-editor" ref={editor}>
      {conflict && (
        <div className="github-review-warning" role="alert">
          <strong>
            The saved assessment changed. Your edits are still here.
          </strong>
          <p>
            Latest decision · {decisions[candidate.status]}
            {candidate.note && ` · ${candidate.note}`}
          </p>
          {candidate.evidence?.map((item) => (
            <LinkedEvidence key={item.id} item={item} />
          ))}
          <Button
            disabled={controls.disabled || historical}
            onClick={() => change({ revision: candidate.revision })}
          >
            Keep my edits on this revision
          </Button>
        </div>
      )}
      <fieldset disabled={controls.disabled || historical}>
        <legend>Local assessment</legend>
        <Select
          label="Decision"
          value={draft.status}
          onChange={(event) =>
            change({ status: event.target.value as FindingStatus })
          }
        >
          {Object.entries(decisions)
            .filter(([id]) => id !== 'resolved' || candidate.index === -1)
            .map(([id, label]) => (
              <option value={id} key={id}>
                {label}
              </option>
            ))}
        </Select>
        <TextArea
          label="Reason or next check"
          rows={2}
          value={draft.note}
          onChange={(e) => change({ note: e.target.value })}
        />
        <Select
          label="Link evidence from this revision"
          value=""
          disabled={!available.length || used.size >= 16}
          onChange={(e) => {
            const item = available.find((i) => i.id === e.target.value);
            if (item) change({ evidence: [...draft.evidence, item] });
          }}
        >
          <option value="">
            {available.length
              ? 'Select evidence…'
              : 'No further evidence available'}
          </option>
          {Object.entries(sources).map(([kind, source]) => {
            const group = available.filter((item) => item.kind === kind);
            return (
              group.length > 0 && (
                <optgroup label={source} key={kind}>
                  {group.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label} · {item.status}
                      {item.sha ? ` · ${item.sha.slice(0, 8)}` : ''}
                    </option>
                  ))}
                </optgroup>
              )
            );
          })}
        </Select>
        {draft.evidence.map((item) => (
          <LinkedEvidence
            key={item.id}
            item={item}
            unlink={() =>
              change({
                evidence: draft.evidence.filter(
                  (selected) => selected.id !== item.id,
                ),
              })
            }
          />
        ))}
        {candidate.index !== -1 && occurrences.length > 0 && (
          <Select
            label="Track the same issue across revisions"
            value={draft.previousCandidateId}
            onChange={(e) => change({ previousCandidateId: e.target.value })}
          >
            <option value="">Keep current issue history</option>
            {occurrences.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title} · {item.path} · {item.headSha.slice(0, 8)} /{' '}
                {item.baseSha.slice(0, 8)}
              </option>
            ))}
          </Select>
        )}
      </fieldset>
      <div className="app-actions">
        <Button
          primary
          disabled={
            controls.disabled || conflict || historical || !draft.changed
          }
          onClick={() => controls.onSave(job, candidate.id, draft)}
        >
          Save assessment
        </Button>
        <Button
          disabled={controls.disabled && !historical}
          onClick={() => controls.onEdit(candidate.id)}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function FindingLocation({ finding }: { finding: Finding }) {
  if (!finding.path) return null;
  return (
    <code>
      {finding.path}
      {finding.line > 0 && `:${finding.line}`}
      {finding.side === 'base' && ' (base)'}
    </code>
  );
}
