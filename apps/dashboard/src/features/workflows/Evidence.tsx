import { useState } from 'react';
import { Button, TextArea } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { openHostProject } from '../../shared/desktop/app-launchers';
import { formatDateTime } from '../../shared/format/date';
import { workflowsAPI } from './api';
import { Notice, Section, Status, useOperation } from './common';
import { download, elapsed, label, responsibilities } from './model';
import type { Action, Attempt, Baseline, Iteration, Run } from './types';

export function Baselines({ start, end }: { start: Baseline; end: Baseline }) {
  return (
    <dl className="info-list">
      <dt>Start revision</dt>
      <dd>{start.revision || 'No revision recorded'}</dd>
      <dt>Start digest</dt>
      <dd>
        <code>{start.digest || 'Unavailable'}</code>
      </dd>
      <dt>End revision</dt>
      <dd>{end.revision || 'No revision recorded'}</dd>
      <dt>End digest</dt>
      <dd>
        <code>{end.digest || 'Unavailable'}</code>
      </dd>
    </dl>
  );
}

function AttemptDetails({
  attempt: a,
  run,
  desktop,
}: {
  attempt: Attempt;
  run: Run;
  desktop: DesktopAPI;
}) {
  const node = run.definition.nodes.find((n) => n.id === a.nodeId);
  const result = a.result;
  return (
    <>
      {a.error && <p className="wf-caution">{a.error}</p>}
      {result.summary && result.summary !== a.error && <p>{result.summary}</p>}
      {result.next && (
        <p>
          <strong>Next step</strong> · {result.next}
        </p>
      )}
      <dl className="info-list">
        <dt>Invocation</dt>
        <dd>
          {label(a.kind)} · {node ? responsibilities[node.kind] : a.nodeId} ·{' '}
          {node?.context}
        </dd>
        <dt>Started</dt>
        <dd>{formatDateTime(a.startedAt)}</dd>
        <dt>Ended</dt>
        <dd>{a.endedAt ? formatDateTime(a.endedAt) : 'Pending'}</dd>
        {a.endedAt && (
          <>
            <dt>Elapsed</dt>
            <dd>{elapsed(a.startedAt, a.endedAt)}</dd>
          </>
        )}
        {node?.kind !== 'command' && (
          <>
            <dt>Reported tokens</dt>
            <dd>
              {a.tokens > 0 ? a.tokens.toLocaleString() : 'Unavailable'}
              {a.tokens > 0 &&
                node?.context === 'continue' &&
                ' · May include earlier turns in this thread'}
            </dd>
          </>
        )}
        {result.outcome && (
          <>
            <dt>{node?.kind === 'command' ? 'Check' : 'Agent report'}</dt>
            <dd>{label(result.outcome)}</dd>
          </>
        )}
        {a.repair && (
          <>
            <dt>Repair decision</dt>
            <dd>
              {
                {
                  repair: 'Repair and recheck',
                  repeat: 'Same failure after repair',
                  change: 'Change approach',
                  stalled: 'Stopped for guidance',
                  exhausted: 'Shared budget exhausted',
                }[a.repair]
              }
            </dd>
          </>
        )}
      </dl>
      {result.findings?.map((f, i) => (
        <div className="wf-paper" key={i}>
          <strong>
            {f.severity} · {f.output}
          </strong>
          {f.caseId && <p>Case · {f.caseId}</p>}
          <p>{f.evidence}</p>
          {f.uncertainty && <p>Uncertainty · {f.uncertainty}</p>}
          <p>Recommendation · {f.action}</p>
        </div>
      ))}
      {a.artifacts?.map((artifact) => (
        <div key={artifact.path}>
          <div className="wf-row">
            <strong className="wf-grow">
              {artifact.path} · {artifact.size.toLocaleString()} bytes
            </strong>
            <Button
              onClick={() => {
                const id = openHostProject(desktop, {
                  projectId: run.projectId,
                  title: run.root.split('/').pop() || 'Project Files',
                });
                if (id)
                  desktop.updateWindowState(id, {
                    file: artifact.path,
                    folder: artifact.path.split('/').slice(0, -1).join('/'),
                    cursor: '',
                    reading: true,
                  });
              }}
            >
              Open current file
            </Button>
          </div>
          <code>Recorded SHA-256 · {artifact.sha256}</code>
        </div>
      ))}
      {node?.command?.length ? (
        <Section title="Executed command">
          <pre>{JSON.stringify(node.command)}</pre>
        </Section>
      ) : null}
      {a.prompt && (
        <Section title="Actual prompt">
          <pre>{a.prompt}</pre>
        </Section>
      )}
      <Section title="Execution identity and project state">
        <dl className="info-list">
          <dt>Attempt</dt>
          <dd>
            <code>{a.id}</code>
          </dd>
          <dt>Codex thread</dt>
          <dd>
            <code>{a.thread || 'Unavailable'}</code>
          </dd>
          <dt>Node</dt>
          <dd>{a.nodeId}</dd>
        </dl>
        <Baselines start={a.before} end={a.after} />
      </Section>
    </>
  );
}

export function Attempts({
  iteration,
  run,
  desktop,
}: {
  iteration: Iteration;
  run: Run;
  desktop: DesktopAPI;
}) {
  const [limit, setLimit] = useState(20);
  const attempts = iteration.attempts ?? [];
  const { busy, error, execute } = useOperation();
  const [check, setCheck] = useState<{
    at: string;
    items: { path: string; status: string }[];
  }>();

  function inspect() {
    execute('Checking files against recorded digests…', async (signal) => {
      setCheck(undefined);
      const result = await workflowsAPI.artifacts(run.id, iteration.number);
      if (!signal.aborted)
        setCheck({ at: new Date().toISOString(), items: result.items ?? [] });
    });
  }

  return (
    <div className="wf-stack">
      <div className="wf-row">
        <h3 className="wf-grow">Attempts · {attempts.length}</h3>
        <Button
          disabled={!!busy || !attempts.some((a) => a.artifacts?.length)}
          onClick={inspect}
        >
          Check artifacts
        </Button>
      </div>
      <Notice error={error} busy={busy} />
      {check && (
        <div className="wf-paper wf-stack">
          <strong>Checked {formatDateTime(check.at)}</strong>
          {check.items.map((item) => (
            <div className="wf-row" key={item.path}>
              <Status value={item.status} />
              <code>{item.path}</code>
            </div>
          ))}
        </div>
      )}
      {attempts.length === 0 ? (
        <p>No invocations recorded yet.</p>
      ) : (
        <div className="wf-ledger">
          {attempts
            .slice(-limit)
            .reverse()
            .map((a, i) => (
              <Section
                key={a.id}
                title={
                  <>
                    <span className="wf-index">{attempts.length - i}</span>
                    <strong className="wf-grow">
                      {run.definition.nodes.find((n) => n.id === a.nodeId)
                        ?.name || a.nodeId}
                    </strong>
                    <small>{label(a.kind)}</small>
                    <Status value={a.status} />
                  </>
                }
              >
                <AttemptDetails attempt={a} run={run} desktop={desktop} />
              </Section>
            ))}
        </div>
      )}
      {attempts.length > limit && (
        <Button onClick={() => setLimit((n) => n + 20)}>
          Show earlier attempts
        </Button>
      )}
    </div>
  );
}

export function Handoff({
  run,
  iteration,
  control,
  editable,
  value,
  source,
  onEdit,
}: {
  run: Run;
  iteration: Iteration;
  control: (action: Action, input?: string) => void;
  editable: boolean;
  value?: string;
  source?: string;
  onEdit: (text: string) => void;
}) {
  const draft = value ?? iteration.handoff;
  const [message, setMessage] = useState('');
  const conflict =
    source !== undefined &&
    iteration.handoff !== source &&
    iteration.handoff !== draft;
  return (
    <div className="wf-stack">
      <div className="wf-row">
        <h3 className="wf-grow">Next-context prompt</h3>
        <Button
          onClick={() => {
            if (!navigator.clipboard) {
              setMessage(
                'Clipboard unavailable. Select and copy the text manually.',
              );
              return;
            }
            void navigator.clipboard.writeText(draft).then(
              () => setMessage('Copied to clipboard.'),
              () =>
                setMessage(
                  'Clipboard unavailable. Select and copy the text manually.',
                ),
            );
          }}
        >
          Copy
        </Button>
        <Button
          onClick={() => download(`handoff-${iteration.number}.txt`, draft)}
        >
          Export
        </Button>
      </div>
      <TextArea
        rows={12}
        aria-label="Handoff prompt"
        value={draft}
        onChange={(e) => onEdit(e.currentTarget.value)}
      />
      {message && <p role="status">{message}</p>}
      {conflict && (
        <p role="alert">
          The saved handoff changed. Your edits are preserved for copying.
        </p>
      )}
      {iteration.number === run.iteration && editable ? (
        <Button
          disabled={conflict || draft === iteration.handoff || !draft.trim()}
          onClick={() => control('edit-handoff', draft)}
        >
          Save handoff
        </Button>
      ) : (
        <p className="wf-hint">
          Edit a copy for export. Only the latest handoff in a paused or
          finished run can be saved.
        </p>
      )}
      <p className="wf-hint">
        Check project paths and private details before sharing this prompt.
      </p>
    </div>
  );
}

export function Proposal({
  iteration,
  run,
  control,
}: {
  iteration: Iteration;
  run: Run;
  control: (action: Action) => void;
}) {
  const proposal = iteration.proposal;
  if (!proposal) return null;
  const node = run.definition.nodes.find((n) => n.id === proposal.nodeId);
  return (
    <div className="wf-paper wf-stack">
      <h3>Proposed prompt · {node?.name || proposal.nodeId}</h3>
      <p>{proposal.reason}</p>
      <p>Evidence · {proposal.evidence}</p>
      {node && (
        <Section title={`Run prompt · v${run.version}`}>
          <pre>{node.prompt}</pre>
        </Section>
      )}
      <pre>{proposal.prompt}</pre>
      {iteration.decision ? (
        <strong>{iteration.decision}</strong>
      ) : iteration.handoff ? (
        <div className="wf-row">
          <Button primary onClick={() => control('accept')}>
            Accept proposal
          </Button>
          <Button onClick={() => control('reject')}>Reject proposal</Button>
        </div>
      ) : (
        <p>Review at an iteration boundary.</p>
      )}
    </div>
  );
}
