import { useRef, useState } from 'react';
import {
  Button,
  IconButton,
  Select,
  StatusBar,
  Tabs,
  TextArea,
} from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { RunTime, StageProgress } from './StageProgress';
import { useRun } from './useRun';
import { useSharedDesktopAttention } from '../../shared/desktop/DesktopAttentionContext';
import { openHostProject } from '../../shared/desktop/app-launchers';
import {
  confirmDialog,
  useDirtyCloseGuard,
} from '../../shared/desktop/dialogs';
import { formatDateTime } from '../../shared/format/date';
import { workflowsAPI } from './api';
import {
  Notice,
  Section,
  Status,
  useOperation,
  useUnsavedChanges,
} from './common';
import { nodeDisplayName } from './cycle-model';
import { Attempts, Baselines, Handoff, Proposal } from './Evidence';
import { isTerminal, nodeMode, quantity } from './model';
import type { Action, Iteration, Run } from './types';
import { DefinitionView, NodeDetails } from './Versions';
import { confirmHostCheck } from './ReviewCheck';

interface Props extends AppWindowProps {
  runId: string;
  active: boolean;
  onBack: () => void;
}

const confirmations: Partial<Record<Action, [string, string]>> = {
  cancel: ['Cancel run', 'Stop now and keep partial changes.'],
  'stop-node': [
    'Stop after node',
    'Finish this node and stop. A new run needs approval.',
  ],
  recover: [
    'Accept and recover',
    'Accept the current files and resume. Interrupted work may repeat.',
  ],
  approve: ['Approve node', 'Run this node with the displayed permissions.'],
  accept: [
    'Accept proposal',
    'Save the proposed prompt as a new version. It may apply next iteration.',
  ],
  reject: ['Reject proposal', 'Keep the current prompt.'],
};

export function RunView({ desktop, window, runId, active, onBack }: Props) {
  const { refresh: refreshAttention } = useSharedDesktopAttention();
  const { run, readError, refresh, accept, loadIteration } = useRun(
    runId,
    active,
  );
  const [input, setInput] = useState('');
  const [selected, setSelected] = useState(0);
  const [draft, setDraft] = useState<{ source: string; value: string }>();
  const dirty = !!draft || !!input.trim();
  const discard = {
    title: 'Discard unsaved changes?',
    message: 'Unsaved handoff edits or guidance will be lost.',
    confirmLabel: 'Discard',
    defaultButton: 'cancel',
  } as const;
  useDirtyCloseGuard(desktop, window.id, dirty, discard);
  useUnsavedChanges(dirty);

  async function leave() {
    if (
      window.params.runId ||
      !dirty ||
      (await confirmDialog(desktop, discard))
    )
      onBack();
  }

  async function inspect(next: number) {
    if (draft && !(await confirmDialog(desktop, discard))) return;
    setDraft(undefined);
    setSelected(next);
    if (next > 0) void loadIteration(next);
  }

  const [tab, setTab] = useState('progress');
  const { execute, busy, error } = useOperation();
  const confirming = useRef(false);

  function control(action: Action, value?: string) {
    if (!run || confirming.current) return;
    const confirm = confirmations[action];
    const runAction = () =>
      execute('Updating run…', async (signal) => {
        try {
          const updated = await workflowsAPI.control(
            run,
            action,
            value,
            action === 'accept' || action === 'reject'
              ? iteration?.number
              : undefined,
          );
          if (signal.aborted) return;
          accept(updated);
          if (action === 'edit-handoff') setDraft(undefined);
          if (
            action !== 'edit-handoff' &&
            action !== 'accept' &&
            action !== 'reject'
          )
            setInput('');
          refreshAttention();
        } catch (failure) {
          refresh();
          throw failure;
        }
      });

    if (
      action === 'approve' &&
      run.definition.nodes[run.index]?.kind === 'command'
    ) {
      confirming.current = true;
      void confirmHostCheck(desktop, run)
        .then((ok) => ok && runAction())
        .finally(() => {
          confirming.current = false;
        });
      return;
    }
    if (confirm) {
      confirming.current = true;
      void confirmDialog(desktop, {
        title: `${confirm[0]}?`,
        message: `${run.definition.name} · v${run.version} · Host · ${run.root}\n${confirm[1]}`,
        confirmLabel: confirm[0],
        defaultButton: 'cancel',
      })
        .then((ok) => ok && runAction())
        .finally(() => {
          confirming.current = false;
        });
      return;
    }
    runAction();
  }

  const controlsDisabled = !!busy || !!readError;

  const iteration =
    run?.iterations.find((i) => i.number === selected) ??
    run?.iterations.at(-1);
  const terminal = !!run && isTerminal(run.status);
  const node = run?.definition.nodes[run.index];
  const attention =
    run &&
    ['approval', 'input', 'paused', 'blocked', 'recovery'].includes(run.status);
  const attempts = iteration?.attempts ?? [];
  const failures = attempts.filter(
    (a) => a.status === 'failed' || a.status === 'interrupted',
  );
  return (
    <div className="wf-app wf-page">
      <div className="app-toolbar">
        <IconButton
          label={window.params.runId ? 'Close run' : 'Back to workflow'}
          icon="back"
          onClick={() => void leave()}
        />
        <strong className="toolbar-caption">
          {run?.definition.name || 'Workflow run'}
        </strong>
        {run && <Status value={run.status} />}
        {run && (
          <Button
            onClick={() =>
              openHostProject(desktop, {
                projectId: run.projectId,
                title: run.root.split('/').pop() || 'Project Files',
              })
            }
          >
            Project Files
          </Button>
        )}
        <IconButton icon="refresh" label="Refresh run" onClick={refresh} />
      </div>
      <Notice
        error={
          error ||
          (readError && `${readError} Retained information may be stale.`)
        }
        busy={busy || (!run ? 'Loading run…' : '')}
      />
      {run && iteration && (
        <div className="wf-body">
          <div className="wf-stack">
            <div className="wf-location">
              Host · {run.root} · v{run.version}
            </div>
            <div
              className={`wf-stack ${attention ? 'wf-caution' : 'wf-paper'}`}
            >
              <div className="wf-row">
                <h2 className="wf-grow">
                  Iteration {run.iteration} of{' '}
                  {run.budget?.iterations ?? run.definition.limits.iterations}
                  {run.node &&
                    ` · ${nodeDisplayName(run.definition, node) || run.node}`}
                </h2>
                {run.budget ? (
                  <RunTime run={run} />
                ) : (
                  <span>
                    {run.failures} of{' '}
                    {quantity(run.definition.limits.failures, 'failure')}
                    {run.repairOf && ' in this run'}
                  </span>
                )}
              </div>
              {run.status === 'running' && !run.stop ? (
                <StageProgress run={run} compact />
              ) : (
                <p role="status">{run.reason}</p>
              )}
              {run.status === 'approval' && node && (
                <Section title="Review requested node" open>
                  <NodeDetails node={node} nodes={run.definition.nodes} />
                </Section>
              )}
              {run.status === 'recovery' && (
                <Section title="Last expected project state" open>
                  <code>
                    {run.expected.revision || 'No Git revision'} ·{' '}
                    {run.expected.digest}
                  </code>
                  <p>
                    Check Project Files and the last attempt before accepting
                    changes or repeating work.
                  </p>
                </Section>
              )}
              {attention && (
                <TextArea
                  rows={2}
                  disabled={controlsDisabled}
                  className="wf-lines"
                  label={
                    run.status === 'input'
                      ? 'Requested input'
                      : 'Additional guidance (optional)'
                  }
                  value={input}
                  onChange={(event) => setInput(event.currentTarget.value)}
                />
              )}
              {!terminal && run.status !== 'cancelling' && (
                <div className="wf-row">
                  {run.status === 'running' && (
                    <>
                      <Button
                        disabled={controlsDisabled || !!run.stop}
                        onClick={() => control('pause')}
                      >
                        Pause
                      </Button>
                      <Button
                        disabled={controlsDisabled || !!run.stop}
                        onClick={() => control('stop-node')}
                      >
                        Stop after node
                      </Button>
                      <Button
                        disabled={controlsDisabled || !!run.stop}
                        onClick={() => control('stop-iteration')}
                      >
                        Stop after iteration
                      </Button>
                    </>
                  )}
                  {run.status === 'approval' && (
                    <Button
                      primary
                      disabled={controlsDisabled}
                      onClick={() => control('approve', input)}
                    >
                      Approve node
                    </Button>
                  )}
                  {run.status === 'recovery' && (
                    <Button
                      primary
                      disabled={controlsDisabled}
                      onClick={() => control('recover', input)}
                    >
                      Accept and recover
                    </Button>
                  )}
                  {run.status === 'blocked' && (
                    <Button
                      primary
                      disabled={controlsDisabled}
                      onClick={() => control('retry', input)}
                    >
                      Retry
                    </Button>
                  )}
                  {run.status === 'input' && (
                    <Button
                      primary
                      disabled={controlsDisabled || !input.trim()}
                      onClick={() => control('input', input)}
                    >
                      Submit input
                    </Button>
                  )}
                  {run.status === 'paused' && (
                    <Button
                      primary
                      disabled={controlsDisabled || !!draft}
                      onClick={() => control('resume', input)}
                    >
                      Resume
                    </Button>
                  )}
                  <Button
                    disabled={controlsDisabled}
                    onClick={() => control('cancel')}
                  >
                    Cancel run
                  </Button>
                </div>
              )}
              {draft && run.status === 'paused' && (
                <p>
                  Save your handoff or discard edits before resuming.{' '}
                  <Button onClick={() => void inspect(selected)}>
                    Discard edits
                  </Button>
                </p>
              )}
              {!terminal && (
                <p className="wf-hint">
                  Other runs on this project must wait. Pause takes effect
                  between nodes.
                </p>
              )}
            </div>
            <div className="wf-row">
              <Select
                aria-label="Inspect iteration"
                value={selected}
                onChange={(e) => void inspect(Number(e.currentTarget.value))}
              >
                <option value={0}>Latest iteration</option>
                {run.iterations.map((i) => (
                  <option key={i.number} value={i.number}>
                    Iteration {i.number} · v{i.version}
                  </option>
                ))}
              </Select>
              <small className="wf-grow">
                {quantity(attempts.length, 'attempt')} ·{' '}
                {quantity(
                  attempts.filter((a) => a.kind === 'rework').length,
                  'rework cycle',
                )}{' '}
                · {run.definition.model || 'Codex default'}
                {run.definition.reasoningEffort &&
                  ' · ' + run.definition.reasoningEffort}
              </small>
            </div>
            <Tabs
              label="Run inspection"
              tabs={[
                { id: 'progress', label: 'Progress' },
                { id: 'attempts', label: 'Evidence' },
                { id: 'handoff', label: 'Handoff' },
                { id: 'record', label: 'Record' },
              ]}
              value={tab}
              onChange={setTab}
            >
              {tab === 'progress' && (
                <div className="wf-stack">
                  <Section
                    title={`Iteration ${iteration.number} · Topic and checks`}
                  >
                    <strong>{iteration.objective}</strong>
                    {iteration.rationale && <p>{iteration.rationale}</p>}
                  </Section>
                  <Progress run={run} iteration={iteration} />
                  {failures.length > 0 && (
                    <div className="wf-caution">
                      <strong>Most recent failure</strong>
                      <p>
                        {failures.at(-1)?.error ||
                          'Completion was interrupted.'}
                      </p>
                    </div>
                  )}
                  {iteration.proposal && (
                    <Proposal
                      iteration={iteration}
                      run={run}
                      control={control}
                    />
                  )}
                  <div className="wf-row">
                    <Button onClick={() => setTab('attempts')}>
                      Inspect attempts
                    </Button>
                    {iteration.handoff && (
                      <Button onClick={() => setTab('handoff')}>
                        View handoff
                      </Button>
                    )}
                  </div>
                </div>
              )}
              {tab === 'attempts' &&
                (iteration.compacted ? (
                  <p role="status">Loading iteration…</p>
                ) : (
                  <Attempts
                    iteration={iteration}
                    run={run}
                    desktop={desktop}
                    key={iteration.number}
                  />
                ))}
              <div hidden={tab !== 'handoff'}>
                {iteration.compacted ? (
                  <p role="status">Loading iteration…</p>
                ) : iteration.handoff ? (
                  <Handoff
                    run={run}
                    iteration={iteration}
                    key={iteration.number}
                    control={control}
                    editable={
                      !controlsDisabled && (terminal || run.status === 'paused')
                    }
                    source={draft?.source}
                    value={draft?.value}
                    onEdit={(value) => {
                      setSelected(iteration.number);
                      setDraft(
                        value === iteration.handoff
                          ? undefined
                          : {
                              source: draft?.source ?? iteration.handoff,
                              value,
                            },
                      );
                    }}
                  />
                ) : (
                  <p>
                    A handoff becomes available after all required checks pass.
                  </p>
                )}
              </div>
              {tab === 'record' && (
                <div className="wf-stack">
                  <dl className="info-list">
                    <dt>Started</dt>
                    <dd>{formatDateTime(run.startedAt)}</dd>
                    <dt>Updated</dt>
                    <dd>{formatDateTime(run.updatedAt)}</dd>
                    {run.autoChecks && (
                      <>
                        <dt>Host checks</dt>
                        <dd>
                          Approved for every iteration and retry of this run
                        </dd>
                      </>
                    )}
                    {run.repairOf && (
                      <>
                        <dt>Repair of</dt>
                        <dd>
                          <code>{run.repairOf}</code> · Previous attempts
                          retained
                        </dd>
                      </>
                    )}
                    {run.budget && (
                      <>
                        <dt>Run budget</dt>
                        <dd>
                          Through iteration {run.budget.iterations} ·{' '}
                          {run.budget.seconds}s total · {run.repairsUsed ?? 0}{' '}
                          of {run.budget.repairs} shared repairs used
                        </dd>
                      </>
                    )}
                    <dt>
                      {run.budget ? 'Execution failures' : 'Failures this run'}
                    </dt>
                    <dd>
                      {run.failures} total · {run.consecutive} consecutive
                    </dd>
                    <dt>Run</dt>
                    <dd>
                      <code>{run.id}</code>
                    </dd>
                    <dt>Workflow</dt>
                    <dd>
                      <code>{run.workflowId}</code>
                    </dd>
                    <dt>Project</dt>
                    <dd>
                      <code>{run.projectId}</code>
                    </dd>
                    {run.input && (
                      <>
                        <dt>Owner input</dt>
                        <dd>{run.input}</dd>
                      </>
                    )}
                  </dl>
                  <Section
                    title={`Iteration ${iteration.number} · project baseline`}
                  >
                    <Baselines start={iteration.start} end={iteration.end} />
                  </Section>
                  <Section title={`Effective definition · v${run.version}`}>
                    <DefinitionView definition={run.definition} />
                  </Section>
                  <Section title="Run history" open>
                    <pre>{run.history.join('\n')}</pre>
                  </Section>
                </div>
              )}
            </Tabs>
          </div>
        </div>
      )}
      {run && (
        <StatusBar>
          Updated {formatDateTime(run.updatedAt)}
          <span>{terminal ? 'Project released' : 'Project reserved'}</span>
        </StatusBar>
      )}
    </div>
  );
}

function Progress({ run, iteration }: { run: Run; iteration: Iteration }) {
  return (
    <ol className="wf-ledger wf-progress">
      {run.definition.nodes.map((node, i) => {
        const latest = iteration.attempts
          ?.filter((a) => a.nodeId === node.id)
          .at(-1);
        const current =
          iteration.number === run.iteration &&
          run.index === i &&
          !isTerminal(run.status);
        const status = current
          ? run.status
          : (latest?.status ??
            (iteration.handoff || run.index > i ? 'skipped' : 'pending'));
        return (
          <li key={node.id} aria-current={current ? 'step' : undefined}>
            <span className="wf-index">{i + 1}</span>
            <span className="wf-grow">
              <strong>{nodeDisplayName(run.definition, node)}</strong>
              <small>
                {nodeMode(node)} ·{' '}
                {node.kind === 'command' ? 'Exit status' : node.context}
                {node.kind === 'command' && run.autoChecks
                  ? ' · Approved for this run'
                  : node.approval
                    ? ' · Approval'
                    : ''}
              </small>
              {latest?.result.summary && <p>{latest.result.summary}</p>}
            </span>
            <Status value={status} />
          </li>
        );
      })}
    </ol>
  );
}
