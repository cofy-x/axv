import { useState } from 'react';
import { Button, Checkbox, Select } from '@cofy-x/axv-nextstep';
import { formatDateTime } from '../../shared/format/date';
import { Section } from './common';
import { label, nodeMode, responsibilities, quantity } from './model';
import type { Definition, Version, WorkflowNode } from './types';

export function NodeDetails({
  node,
  nodes,
}: {
  node: WorkflowNode;
  nodes: WorkflowNode[];
}) {
  const find = (id: string) => nodes.find((n) => n.id === id)?.name || id;
  return (
    <div className="wf-stack">
      <strong>
        {responsibilities[node.kind]} · {nodeMode(node)} · {label(node.context)}
      </strong>
      {node.from && <p>Continue from {find(node.from)}</p>}
      {node.prompt && <pre>{node.prompt}</pre>}
      {node.command?.length > 0 && (
        <div className="wf-caution">
          <strong>Trusted host command · executable and arguments</strong>
          <pre>{JSON.stringify(node.command)}</pre>
        </div>
      )}
      <dl className="info-list">
        {node.criteria && (
          <>
            <dt>Criteria</dt>
            <dd>{node.criteria}</dd>
          </>
        )}
        {node.inputs?.length > 0 && (
          <>
            <dt>Inputs</dt>
            <dd>{node.inputs.join(', ')}</dd>
          </>
        )}
        {node.outputs?.length > 0 && (
          <>
            <dt>Outputs</dt>
            <dd>{node.outputs.join(', ')}</dd>
          </>
        )}
        {node.tools?.length > 0 && (
          <>
            <dt>Tools</dt>
            <dd>{node.tools.join(', ')}</dd>
          </>
        )}
        <dt>Timeout</dt>
        <dd>{quantity(node.timeout, 'second')}</dd>
        <dt>On failure</dt>
        <dd>
          {quantity(node.retries, 'retry', 'retries')}
          {node.reworkTo ? ` · Rework from ${find(node.reworkTo)}` : ''}
        </dd>
        <dt>Approval</dt>
        <dd>{node.approval ? 'Required' : 'Within run authorization'}</dd>
      </dl>
    </div>
  );
}

export function DefinitionView({
  definition,
  inspect,
}: {
  definition: Definition;
  inspect?: (index: number) => void;
}) {
  const {
    name,
    objective,
    description,
    scope,
    nodes,
    tasks,
    limits,
    engineering,
    autoImprove,
  } = definition;
  return (
    <div className="wf-stack">
      <div>
        <h2>{name}</h2>
        {description && <p>{description}</p>}
      </div>
      <div className="wf-paper">
        <strong>Objective</strong>
        <p>{objective}</p>
        {scope && (
          <>
            <strong>Scope</strong>
            <p>{scope}</p>
          </>
        )}
        {tasks?.length > 0 && (
          <ol>
            {tasks.map((task, index) => (
              <li key={index}>{task}</li>
            ))}
          </ol>
        )}
      </div>
      <h3>Execution order · {quantity(nodes.length, 'node')}</h3>
      <div className="wf-ledger">
        {nodes.map((node, i) => (
          <Section
            key={node.id}
            title={
              <>
                <span className="wf-index">{i + 1}</span>
                <strong className="wf-grow">{node.name}</strong>
                <span className="wf-annotation">
                  {nodeMode(node)}
                  {node.approval ? ' · Approval' : ''}
                </span>
              </>
            }
          >
            <NodeDetails node={node} nodes={nodes} />
            {inspect && <Button onClick={() => inspect(i)}>Edit node</Button>}
          </Section>
        ))}
      </div>
      <dl className="info-list">
        <dt>Requested model</dt>
        <dd>
          {definition.model || 'Codex default'}
          {definition.reasoningEffort && ' · ' + definition.reasoningEffort}
        </dd>
        <dt>{definition.cycle ? 'Budget defaults' : 'Run limits'}</dt>
        <dd>
          {quantity(limits.iterations, 'iteration')} · {limits.seconds}s elapsed
          {definition.cycle && ' · ' + quantity(limits.rework, 'shared repair')}
        </dd>
        <dt>{definition.cycle ? 'Execution failures' : 'Failures'}</dt>
        <dd>
          {limits.failures} total · {limits.consecutive} consecutive
          {!definition.cycle && ' · ' + quantity(limits.rework, 'rework cycle')}
        </dd>
        {definition.cycle && (
          <>
            <dt>Local commits</dt>
            <dd>{definition.localCommit ? 'Verified changes only' : 'Off'}</dd>
          </>
        )}
        <dt>Engineering</dt>
        <dd>{engineering?.join(', ') || 'No autonomous improvements'}</dd>
        <dt>Prompt edits</dt>
        <dd>
          {autoImprove
            ? 'Automatic for selection, retrospective and handoff'
            : 'Review required'}
        </dd>
      </dl>
    </div>
  );
}

function text(value: unknown) {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

export function changes(before: object, after: object) {
  const left = new Map(Object.entries(before));
  const right = new Map(Object.entries(after));
  return Array.from(new Set([...left.keys(), ...right.keys()])).flatMap(
    (key) => {
      const a = text(left.get(key)),
        b = text(right.get(key));
      return a === b ? [] : [{ key, before: a, after: b }];
    },
  );
}

export function Changes({ before, after }: { before: object; after: object }) {
  const entries = changes(before, after);
  if (!entries.length) return <p className="wf-hint">No changes.</p>;
  return (
    <div className="wf-stack">
      {entries.map((change) => (
        <div key={change.key}>
          <strong>{label(change.key)}</strong>
          <div className="wf-columns">
            <div>
              <small>Before</small>
              <pre>{change.before || '—'}</pre>
            </div>
            <div>
              <small>After</small>
              <pre>{change.after || '—'}</pre>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function Compare({ before, after }: { before: Definition; after: Definition }) {
  const { nodes: left, ...a } = before;
  const { nodes: right, ...b } = after;
  const rows = Array.from(
    new Set([...left, ...right].map((node) => node.id)),
  ).map((id) => {
    const previous = left.find((node) => node.id === id);
    const next = right.find((node) => node.id === id);
    const oldIndex = left.findIndex((node) => node.id === id);
    const newIndex = right.findIndex((node) => node.id === id);
    const edited = !!previous && !!next && changes(previous, next).length > 0;
    const moved = !!previous && !!next && oldIndex !== newIndex;
    const kind = !previous
      ? 'added'
      : !next
        ? 'removed'
        : edited
          ? 'changed'
          : moved
            ? 'moved'
            : 'unchanged';
    const message = !previous
      ? 'Added'
      : !next
        ? 'Removed'
        : moved && edited
          ? `Moved from ${oldIndex + 1} to ${newIndex + 1} · Edited`
          : moved
            ? `Moved from ${oldIndex + 1} to ${newIndex + 1}`
            : edited
              ? 'Edited'
              : 'Unchanged';
    return {
      id,
      name: next?.name ?? previous?.name ?? id,
      previous,
      next,
      kind,
      message,
      edited,
    };
  });
  const changedCount = rows.filter((row) => row.kind !== 'unchanged').length;
  const unchangedCount = rows.length - changedCount;
  const [hideUnchanged, setHideUnchanged] = useState(
    () => changedCount > 0 && unchangedCount > 0,
  );
  const visible =
    hideUnchanged && changedCount > 0
      ? rows.filter((row) => row.kind !== 'unchanged')
      : rows;
  return (
    <div className="wf-stack">
      <h3>Settings</h3>
      <Changes before={a} after={b} />
      <div className="wf-row">
        <h3 className="wf-grow">Node changes · {rows.length}</h3>
        {unchangedCount > 0 && changedCount > 0 && (
          <Checkbox
            checked={hideUnchanged}
            onChange={(e) => setHideUnchanged(e.currentTarget.checked)}
          >
            Hide unchanged ({unchangedCount})
          </Checkbox>
        )}
      </div>
      {visible.map((row) => (
        <Section
          key={row.id}
          className={row.kind === 'unchanged' ? 'wf-diff-unchanged' : undefined}
          title={
            <>
              <strong className="wf-grow">{row.name}</strong>
              <span className="wf-diff-badge" data-kind={row.kind}>
                {row.message}
              </span>
            </>
          }
          open={row.edited}
        >
          <Changes before={row.previous ?? {}} after={row.next ?? {}} />
        </Section>
      ))}
    </div>
  );
}

export function Versions({
  versions,
  restore,
}: {
  versions: Version[];
  restore?: (version: Version) => void;
}) {
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState(0);
  const previous =
    versions.find((v) => v.version === from) ?? versions[1] ?? versions[0];
  const next = versions.find((v) => v.version === to) ?? versions[0];
  if (!previous || !next) return <p>No versions recorded.</p>;
  const options = versions.map((v) => (
    <option key={v.version} value={v.version}>
      v{v.version} · {formatDateTime(v.createdAt)}
    </option>
  ));
  return (
    <div className="wf-stack">
      {versions.length > 1 ? (
        <div className="wf-columns">
          <Select
            label="Earlier version"
            value={previous.version}
            onChange={(e) => setFrom(Number(e.currentTarget.value))}
          >
            {options}
          </Select>
          <Select
            label="Compare with"
            value={next.version}
            onChange={(e) => setTo(Number(e.currentTarget.value))}
          >
            {options}
          </Select>
        </div>
      ) : (
        <p className="wf-hint">
          Only v{versions[0].version} exists so far. Save an edit to compare
          versions.
        </p>
      )}
      {[...new Set([previous, next])].map((version) => (
        <div className="wf-stack" key={version.version}>
          <div className="wf-row">
            <strong className="wf-grow">
              v{version.version} · {version.reason || 'Saved workflow'}
            </strong>
            {restore && version.version !== versions[0].version && (
              <Button onClick={() => restore(version)}>
                Restore v{version.version}
              </Button>
            )}
          </div>
          <Section title={`Inspect v${version.version}`}>
            <DefinitionView definition={version.definition} />
          </Section>
        </div>
      ))}
      {previous !== next && (
        <Compare before={previous.definition} after={next.definition} />
      )}
    </div>
  );
}
