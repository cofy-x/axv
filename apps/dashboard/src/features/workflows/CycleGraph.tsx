import { Fragment, useEffect, useRef, useState } from 'react';
import { Button, Select } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { ArtifactPreview } from './ArtifactPreview';
import { CycleIcon, Glyph } from './CycleIcon';
import {
  currentStep,
  cycleSteps,
  passedAttempt,
  handoffLabel,
} from './cycle-model';
import { isTerminal, quantity } from './model';
import { stageProgress } from './stage-progress';
import { StageProgress } from './StageProgress';
import type { Definition, Iteration, Run } from './types';

interface Props {
  definition: Definition;
  run?: Run;
  edit: (id: string) => void;
}

const positions = [
  [1, 1],
  [3, 1],
  [5, 1],
  [5, 3],
  [3, 3],
  [1, 3],
];
const tracks = [
  [2, 1, '', ''],
  [4, 1, '', ''],
  [5, 2, 'vertical', 'Recheck'],
  [4, 3, 'reverse', ''],
  [2, 3, 'reverse', ''],
  [1, 2, 'vertical fresh', 'Fresh context'],
] as const;

export function CycleGraph({
  desktop,
  definition,
  run,
  edit,
  showHandoff,
}: { desktop: DesktopAPI; showHandoff: (n: number) => void } & Props) {
  const steps = cycleSteps(definition.localCommit);
  const stage = currentStep(run);
  const current = run?.iterations.at(-1);
  const handoff = run?.iterations.filter((it) => it.handoff).at(-1);
  const finished = !!run && isTerminal(run.status);
  const node = run?.definition.nodes[run.index];
  const progress = run && stageProgress(run);
  const status = progress?.stalled ? 'No progress' : (progress?.title ?? '');
  const attempt = current?.attempts?.at(-1);
  const prompt =
    node && node.kind !== 'command' && attempt?.nodeId === node.id
      ? attempt.prompt
      : undefined;
  return (
    <>
      <div className="cycle-map" aria-label="Cycle" role="group">
        <div className="cycle-route">
          {steps.map((entry, index) => {
            const [gridColumn, gridRow] = positions[index];
            const active = stage === index && !current?.handoff;
            const skipped =
              !!current?.handoff && index === 5 && !current.nextObjective;
            const done =
              index < stage ||
              (!!current?.handoff && (index < 5 || !!current.nextObjective));
            return (
              <button
                key={entry.main}
                type="button"
                style={{ gridRow, gridColumn }}
                className="cycle-node"
                data-skipped={skipped || undefined}
                data-rework={
                  (active &&
                    (progress?.rework ||
                      progress?.retry ||
                      progress?.stalled)) ||
                  undefined
                }
                aria-current={active ? 'step' : undefined}
                aria-label={'Edit prompt for ' + entry.name}
                aria-description={
                  done
                    ? 'Complete'
                    : skipped
                      ? 'Skipped'
                      : active
                        ? status
                        : entry.caption
                }
                onClick={() => edit(entry.main)}
              >
                <CycleIcon name={entry.icon} />
                <span>
                  {entry.name}
                  <span className="cycle-caption">
                    {active ? status : skipped ? 'Skipped' : entry.caption}
                  </span>
                </span>
                {done ? (
                  <span className="cycle-done">
                    <Glyph name="check" />
                  </span>
                ) : skipped ? (
                  <span className="cycle-caption" aria-hidden="true">
                    —
                  </span>
                ) : (
                  active && <span className="cycle-indicator" />
                )}
              </button>
            );
          })}
          {tracks.map(([gridColumn, gridRow, direction, text]) => (
            <div
              key={gridColumn + '-' + gridRow}
              style={{ gridColumn, gridRow }}
              className={'cycle-track ' + direction}
            >
              {text && <span>{text}</span>}
            </div>
          ))}
        </div>
      </div>
      <div className="cycle-strip">
        {run && current && (finished || stage === 1 || stage === 2) && (
          <ArtifactPreview run={run} iteration={current} desktop={desktop} />
        )}
        {run ? (
          <StageProgress run={run} />
        ) : (
          <p className="wf-grow">
            <strong>First topic</strong> · Selected by the agent
          </p>
        )}
        {handoff && (
          <Button onClick={() => showHandoff(handoff.number)}>
            View handoff
          </Button>
        )}
        {!run && <Button onClick={() => edit('work')}>Edit prompt</Button>}
        {prompt && !finished && (
          <Button
            onClick={() =>
              void desktop.dialog({
                title: 'Actual prompt',
                size: 'wide',
                showIcon: false,
                message: <pre className="cycle-actual-prompt">{prompt}</pre>,
                buttons: [
                  {
                    label: 'Close',
                    value: 'close',
                    default: true,
                    cancel: true,
                  },
                ],
              })
            }
          >
            Actual prompt
          </Button>
        )}
      </div>
    </>
  );
}

export function CycleHandoff({
  desktop,
  run,
  iteration,
  edit,
  viewPrompt,
  showHandoff,
}: {
  desktop: DesktopAPI;
  run: Run;
  iteration: Iteration;
  edit: Props['edit'];
  viewPrompt: () => void;
  showHandoff: (number: number) => void;
}) {
  const stage = currentStep(run);
  const history = run.iterations.filter(
    (item) => item.handoff || item.hasHandoff,
  );
  const done =
    (!!iteration.handoff || !!iteration.hasHandoff) && !iteration.nextObjective;
  const summary = (id: string) => passedAttempt(iteration, id)?.result.summary;
  const evidence = summary('recheck') || summary('verify');
  const review = passedAttempt(iteration, 'retrospective')?.result;
  const actions = review?.findings
    ?.filter((f) => run.definition.engineering?.includes(f.severity))
    .map((f) => f.action);
  // The writer reports before the final check, so its summary can still
  // say "verification pending" even after a successful recheck.
  const files = passedAttempt(iteration, 'improve')?.artifacts?.map(
    (artifact) => artifact.path,
  );
  // Count actual invocations, including the ones before a repair grant.
  const checks = iteration.attempts.filter(
    (a) => a.thread === 'command' && a.status === 'passed',
  ).length;
  const repairs = iteration.attempts.filter((a) => a.kind === 'rework').length;
  const choose = iteration.attempts?.filter((a) => a.nodeId === 'next').at(-1);
  return (
    <>
      <div className="cycle-handoff" role="group" aria-label="Handoff">
        {history.length > 1 && iteration.handoff && (
          <div className="cycle-handoff-bar">
            <span className="cycle-label">
              Handoff history · {quantity(history.length, 'iteration')}
            </span>
            <Select
              aria-label="Handoff iteration"
              value={iteration.number}
              onChange={(event) =>
                showHandoff(Number(event.currentTarget.value))
              }
            >
              {history.map((item) => (
                <option key={item.number} value={item.number}>
                  Iteration {item.number} · Completed
                </option>
              ))}
            </Select>
          </div>
        )}
        <div className="cycle-paper">
          <section className="cycle-leaf">
            <span
              className="cycle-label"
              data-done={iteration.handoff ? 'true' : undefined}
            >
              Iteration {iteration.number} ·{' '}
              {iteration.handoff ? 'Completed' : 'Current context'}
            </span>
            <CycleExcerpt title text={iteration.objective} />
            <div className="cycle-excerpt">
              <ArtifactPreview
                run={run}
                iteration={iteration}
                desktop={desktop}
              />
              <CycleExcerpt
                text={
                  iteration.compacted
                    ? 'Loading iteration…'
                    : summary('handoff') || summary('commit') || summary('work')
                }
              />
            </div>
            {(evidence || review) && (
              <details className="cycle-topic">
                <summary>
                  {checks
                    ? `${quantity(checks, 'host check')} passed`
                    : 'Agent review'}
                  {repairs > 0 && ' · ' + quantity(repairs, 'repair')}
                  {review && ' · Retrospective'}
                </summary>
                <div className="cycle-notes">
                  {review && (
                    <p>
                      <strong>
                        {actions?.length
                          ? 'Recommended change'
                          : 'Retrospective'}
                      </strong>
                      {' · '}
                      {actions?.join('\n') || review.summary}
                    </p>
                  )}
                  {summary('improve') && (
                    <p>
                      <strong>Refinement</strong> · {summary('improve')}
                    </p>
                  )}
                  {!!files?.length && (
                    <p>
                      <strong>Refinement files</strong> · {files.join(', ')}
                    </p>
                  )}
                  {evidence && (
                    <p>
                      <strong>Verification</strong> · {evidence}
                    </p>
                  )}
                </div>
              </details>
            )}
            <div className="wf-grow" />
            <div className="cycle-leaf-foot cycle-meta cycle-id">
              <Glyph name="git" />
              {iteration.commit
                ? iteration.commit.slice(0, 8) + ' · Local commit'
                : 'No local commit'}
            </div>
          </section>
          <div className="cycle-track" />
          <section className="cycle-leaf next">
            <span className="cycle-label">{handoffLabel(run, iteration)}</span>
            <CycleExcerpt
              title
              text={
                iteration.nextObjective ||
                (done ? 'No further topic' : 'Choose the next topic')
              }
            />
            <CycleExcerpt
              text={
                iteration.nextRationale ||
                choose?.result.summary ||
                (done ? run.reason : 'Preparing the next prompt…')
              }
            />
            {iteration.deferred &&
              iteration.handoff &&
              iteration.number === run.iteration && (
                <p className="cycle-caption">{run.reason}</p>
              )}
            {!iteration.handoff &&
            run.status === 'running' &&
            iteration.number === run.iteration ? (
              <StageProgress run={run} compact />
            ) : (
              <div className="wf-grow" />
            )}
            <div className="cycle-leaf-foot">
              {iteration.handoff ? (
                <Button primary onClick={viewPrompt}>
                  {done ? 'View handoff' : 'View next prompt'}{' '}
                  <Glyph name="open" />
                </Button>
              ) : (
                <Button onClick={() => edit('handoff')}>
                  Edit future instructions
                </Button>
              )}
            </div>
          </section>
        </div>
      </div>
      <div className="cycle-ribbon">
        {cycleSteps(run.definition.localCommit).map((step, i) => (
          <Fragment key={step.main}>
            {i > 0 && (
              <span className="cycle-arrow" aria-hidden="true">
                →
              </span>
            )}
            <button
              type="button"
              className="cycle-chip"
              aria-label={'Edit prompt for ' + step.name}
              aria-current={
                !iteration.handoff &&
                iteration.number === run.iteration &&
                i === stage
                  ? 'step'
                  : undefined
              }
              onClick={() => edit(step.main)}
            >
              <span className="cycle-chip-index" aria-hidden="true">
                {i + 1}
              </span>
              <CycleIcon name={step.icon} />
              {step.name}
            </button>
          </Fragment>
        ))}
      </div>
    </>
  );
}

export function CycleExcerpt({
  title = false,
  text,
}: {
  title?: boolean;
  text?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!text) return null;
  const limit = title ? 88 : 150;
  const chars = Array.from(text);
  const shortened = chars.length > limit;
  const shown =
    shortened && !expanded
      ? chars
          .slice(0, limit)
          .join('')
          .replace(/\s+\S{1,18}$/u, '')
          .trimEnd()
          .replace(/[.,;:…]+$/u, '') + '…'
      : text;
  return (
    <div className="cycle-excerpt">
      {title ? <h2>{shown}</h2> : <span>{shown}</span>}
      {shortened && (
        <button
          type="button"
          className="cycle-link"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}

export function NextPrompt({
  iteration,
  back,
  edit,
}: {
  iteration: Iteration;
  back: () => void;
  edit: Props['edit'];
}) {
  const [full, setFull] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );
  const last = iteration.attempts?.at(-1);
  const prompt =
    iteration.nextObjective &&
    last?.nodeId === 'handoff' &&
    last.status === 'passed' &&
    last.result.next &&
    iteration.handoff.includes(last.result.next)
      ? last.result.next
      : undefined;
  const showPrompt = prompt && !full;
  const content = showPrompt ? prompt : iteration.handoff;

  function copyContent() {
    if (!navigator.clipboard || !content) return;
    void navigator.clipboard.writeText(content).then(
      () => {
        setCopied(true);
        if (copyTimer.current) clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => setCopied(false), 1800);
      },
      () => {},
    );
  }

  return (
    <>
      <div className="cycle-current">
        <div className="cycle-current-head">
          <div className="wf-grow">
            <span className="cycle-label">
              Iteration {iteration.number} · Handoff
            </span>
            <CycleExcerpt
              title
              text={iteration.nextObjective || iteration.objective}
            />
          </div>
          <Button onClick={back}>
            <Glyph name="back" />
            Handoff
          </Button>
        </div>
      </div>
      <div className="cycle-detail">
        <div className="wf-row">
          <h3 className="wf-grow">
            {showPrompt ? 'Next agent prompt' : 'Full handoff'}
          </h3>
          {prompt && (
            <Button onClick={() => setFull(!full)}>
              {full ? 'View next prompt' : 'View full handoff'}
            </Button>
          )}
          <Button onClick={copyContent}>{copied ? 'Copied' : 'Copy'}</Button>
        </div>
        <pre>{content}</pre>
        <div className="wf-row cycle-detail-foot">
          <span className="cycle-caption wf-grow">
            Prepared in context {iteration.number}
          </span>
          <Button onClick={() => edit('handoff')}>
            Edit future instructions
          </Button>
        </div>
      </div>
    </>
  );
}
