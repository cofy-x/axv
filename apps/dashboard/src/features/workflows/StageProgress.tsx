import { useEffect, useState } from 'react';
import { cycleActivity, nodeDisplayName, passedAttempt } from './cycle-model';
import { isTerminal, label, quantity, statusTone } from './model';
import {
  activityText,
  budgetDuration,
  elapsed,
  stageProgress,
} from './stage-progress';
import type { Run, Summary } from './types';
import './stage-progress.css';

function useClock(running: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const timer = globalThis.setInterval(() => setNow(Date.now()), 1000);
    return () => globalThis.clearInterval(timer);
  }, [running]);
  return now;
}

export function CycleStatus({ run, status }: { run?: Run; status: string }) {
  const progress = run && stageProgress(run);
  const rawTone = progress?.tone ?? statusTone(status);
  const tone =
    rawTone === 'neutral' && status === 'running' ? 'running' : rawTone;
  return (
    <span role="status" className="cycle-status" data-tone={tone}>
      {progress?.title ?? label(status)}
    </span>
  );
}

export function RunTime({ run }: { run: Summary | Run }) {
  const done = isTerminal(run.status);
  const now = useClock(!done);
  const duration = elapsed(
    run.startedAt,
    done ? Date.parse(run.updatedAt) : now,
  );
  if ('budget' in run && run.budget) {
    const repairs = run.repairsUsed ?? 0;
    return (
      <span className="cycle-id wf-run-time">
        <span className="wf-metric">
          <span className="wf-metric-label">Elapsed</span>{' '}
          <strong className="wf-metric-value">{duration || '0s'}</strong>{' '}
          <span className="wf-metric-limit">
            / {budgetDuration(run.budget.seconds)}
          </span>
        </span>
        <span
          className="wf-metric"
          data-tone={repairs > 0 ? 'warn' : undefined}
        >
          <span className="wf-metric-label">Repairs</span>{' '}
          <strong className="wf-metric-value">{repairs}</strong>{' '}
          <span className="wf-metric-limit">/ {run.budget.repairs}</span>
        </span>
      </span>
    );
  }
  return duration ? (
    <span className="cycle-id">
      {'repairOf' in run && run.repairOf ? 'Repair run' : 'Run'} · {duration}
    </span>
  ) : null;
}

function Issue({
  issue,
  source,
  stopped,
  rework,
  retry,
}: ReturnType<typeof stageProgress>) {
  if (!issue) return null;
  const fixes = issue.result.findings?.filter((f) => f.action) ?? [];
  const why = issue.error || issue.result.summary || 'The last check failed.';
  const cause = source?.name || 'Failed check';
  const brief =
    stopped ||
    (rework || retry
      ? fixes[0]?.action ||
        (source?.kind === 'command' && source.criteria) ||
        why
      : 'Rechecking the latest changes.');
  return (
    <div className="wf-issue" key={issue.id}>
      <p className="wf-stage-brief">{brief}</p>
      {(fixes.length > 0 || why.length > 120 || brief !== why) && (
        <details
          onToggle={({ currentTarget }) => {
            if (currentTarget.open)
              currentTarget.scrollIntoView({ block: 'nearest' });
          }}
        >
          <summary>
            {fixes.length
              ? quantity(fixes.length, 'requested fix', 'requested fixes')
              : 'Reason'}{' '}
            · {cause}
          </summary>
          <p>{why}</p>
          {fixes.map((f, index) => (
            <p key={index}>
              <strong>{f.output || f.severity}</strong> · {f.action}
            </p>
          ))}
        </details>
      )}
    </div>
  );
}

export function StageProgress({
  run,
  compact = false,
}: {
  run: Run;
  compact?: boolean;
}) {
  const node = run.definition.nodes[run.index];
  const progress = stageProgress(run);
  const { active, activity, action, issue, rework, retry } = progress;
  const now = useClock(!!active && !isTerminal(run.status));
  const duration = active && elapsed(active.startedAt, now);
  const current = run.iterations.at(-1);
  const result =
    current &&
    node &&
    ['command', 'review', 'verify'].includes(node.kind) &&
    (passedAttempt(current, 'improve') ?? passedAttempt(current, 'work'));
  const caption =
    run.status === 'running' && !run.stop && result
      ? result.result.summary
      : cycleActivity(run);
  const heading = isTerminal(run.status)
    ? label(run.status)
    : action ||
      (run.definition.cycle
        ? nodeDisplayName(run.definition, node)
        : run.reason) ||
      label(run.status);
  return (
    <div
      className="wf-stage wf-grow"
      data-rework={rework || retry || progress.stalled || undefined}
    >
      <div className="wf-stage-title">
        <strong>{heading}</strong>
        {duration && (
          <span
            title={node ? 'Stage limit · ' + node.timeout + 's' : undefined}
          >
            {duration}
          </span>
        )}
      </div>
      {issue ? (
        <Issue {...progress} />
      ) : (
        (!compact || run.status !== 'running' || run.stop) && (
          <p
            className={
              run.status === 'running' && !run.stop
                ? 'wf-stage-brief'
                : undefined
            }
          >
            {caption}
          </p>
        )
      )}
      {activity && (
        <div className="wf-stage-meta">{activityText(activity, now)}</div>
      )}
    </div>
  );
}
