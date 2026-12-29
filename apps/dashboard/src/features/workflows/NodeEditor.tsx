import { useState } from 'react';
import {
  Button,
  Checkbox,
  Field,
  Select,
  TextArea,
} from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { confirmDialog } from '../../shared/desktop/dialogs';
import { workflowsAPI } from './api';
import { updateTrustedCheck } from './cycle-model';
import { Lines, NumberField, Section } from './common';
import type { useOperation } from './common';
import {
  contexts,
  createNode,
  label,
  moveNode,
  nodeMode,
  responsibilities,
  writers,
} from './model';
import type { Context, Definition, NodeKind, WorkflowNode } from './types';
import { Changes } from './Versions';
import { hostAccess } from './ReviewCheck';

interface Props {
  desktop: DesktopAPI;
  projectId: string;
  definition: Definition;
  selected: number;
  onSelect: (index: number) => void;
  change: (nodes: WorkflowNode[]) => void;
  execute: ReturnType<typeof useOperation>['execute'];
}

function RolePicker({
  value,
  change,
  label,
}: {
  value: NodeKind;
  change: (kind: NodeKind) => void;
  label: string;
}) {
  return (
    <Select
      label={label}
      value={value}
      onChange={(e) => change(e.currentTarget.value as NodeKind)}
    >
      {Object.entries(responsibilities)
        .filter(([id]) => !['commit', 'next'].includes(id))
        .map(([id, title]) => (
          <option key={id} value={id}>
            {title}
          </option>
        ))}
    </Select>
  );
}

export function NodeEditor(props: Props) {
  const {
    desktop,
    definition: { nodes },
    selected,
    onSelect,
    change,
  } = props;
  const node = nodes[selected];
  const [kind, setKind] = useState<NodeKind>('review');

  function insert() {
    const at =
      kind === 'select'
        ? 0
        : kind === 'handoff'
          ? nodes.length
          : Math.min(
              selected + 1,
              nodes.at(-1)?.kind === 'handoff'
                ? nodes.length - 1
                : nodes.length,
            );
    const next = nodes.slice();
    next.splice(at, 0, createNode(kind, at, nodes));
    change(next);
    onSelect(at);
  }

  function move(delta: number) {
    change(moveNode(nodes, selected, delta));
    onSelect(selected + delta);
  }

  async function remove() {
    if (
      !(await confirmDialog(desktop, {
        title: 'Remove node?',
        message: `Remove “${node.name}” and its instructions from the draft? Check references from later nodes before saving.`,
        confirmLabel: 'Remove',
        defaultButton: 'cancel',
      }))
    )
      return;
    change(nodes.filter((_, i) => i !== selected));
    onSelect(Math.max(0, Math.min(selected, nodes.length - 2)));
  }

  return (
    <div className="wf-split">
      <div className="wf-stack">
        <h3>Execution order · {nodes.length}</h3>
        <ol className="ns-list wf-steps" aria-label="Ordered nodes">
          {nodes.map((entry, i) => (
            <li key={entry.id}>
              <button
                type="button"
                aria-current={selected === i}
                onClick={() => onSelect(i)}
              >
                <span className="wf-index">{i + 1}</span>
                <span>
                  <strong>{entry.name || 'Untitled node'}</strong>
                  <small>
                    {nodeMode(entry)}
                    {entry.approval ? ' · Approval' : ''}
                  </small>
                </span>
              </button>
            </li>
          ))}
        </ol>
        {!props.definition.cycle && (
          <>
            <div className="wf-row">
              <Button disabled={selected === 0} onClick={() => move(-1)}>
                Move up
              </Button>
              <Button
                disabled={selected >= nodes.length - 1}
                onClick={() => move(1)}
              >
                Move down
              </Button>
              <Button disabled={!node} onClick={() => void remove()}>
                Remove
              </Button>
            </div>
            <div className="wf-row">
              <RolePicker
                label="New responsibility"
                value={kind}
                change={setKind}
              />
              <Button disabled={nodes.length >= 24} onClick={insert}>
                Add node
              </Button>
            </div>
            <p className="wf-hint">
              Add a check after the last project change. Keep objective
              selection first and handoff last.
            </p>
          </>
        )}
      </div>
      {node && <NodeFields {...props} node={node} key={node.id} />}
    </div>
  );
}

function NodeFields({
  desktop,
  projectId,
  definition,
  selected,
  node,
  change,
  execute,
}: Props & { node: WorkflowNode }) {
  const { nodes } = definition;
  const prior = nodes.slice(0, selected);
  const [feedback, setFeedback] = useState('');
  const [preview, setPreview] = useState('');
  const [suggestion, setSuggestion] = useState<WorkflowNode>();

  function patch(patch: Partial<WorkflowNode>) {
    setPreview('');
    setSuggestion(undefined);
    if (
      definition.cycle &&
      node.kind === 'command' &&
      (patch.command || patch.criteria !== undefined)
    ) {
      change(updateTrustedCheck(nodes, patch));
    } else {
      change(
        nodes.map((entry, i) =>
          i === selected ? { ...entry, ...patch } : entry,
        ),
      );
    }
  }

  async function changeKind(kind: NodeKind) {
    const replacement = createNode(kind, selected, nodes);
    if (
      !(await confirmDialog(desktop, {
        title: 'Change responsibility?',
        message:
          'This replaces the prompt, context and transition settings with defaults for the selected role. The node identity, files, checks and existing approval boundary are kept.',
        confirmLabel: 'Change role',
        defaultButton: 'cancel',
      }))
    )
      return;
    patch({
      kind,
      name: replacement.name,
      prompt: replacement.prompt,
      context: replacement.context,
      command: [],
      from: '',
      reworkTo: replacement.reworkTo,
      approval: node.approval || replacement.approval,
    });
  }

  function suggest() {
    execute('Analyzing this node with Codex…', async (signal) => {
      const response = await workflowsAPI.design(
        {
          projectId,
          goal: definition.objective,
          definition,
          nodeId: node.id,
          feedback,
        },
        signal,
      );
      if (signal.aborted) return;
      const next = response.nodes.find((n) => n.id === node.id);
      if (!next || next.kind !== node.kind)
        throw new Error('The response did not preserve the selected node.');
      setSuggestion(next);
    });
  }

  const blind = node.context === 'blind';
  const command = node.kind === 'command';
  const routes = writers(prior);
  const continuing = prior.filter((n) => n.kind === 'work');
  return (
    <div className="wf-stack">
      <div className="wf-columns">
        <Field
          label="Node name"
          required
          value={node.name}
          onChange={(e) => patch({ name: e.currentTarget.value })}
        />
        {definition.cycle ? (
          <p>
            {responsibilities[node.kind]} · {label(node.context)}
          </p>
        ) : (
          <>
            <RolePicker
              label="Responsibility"
              value={node.kind}
              change={(kind) => void changeKind(kind)}
            />
            {!command && (
              <Select
                label="Context"
                value={node.context}
                onChange={(e) =>
                  patch({
                    context: e.currentTarget.value as Context,
                    from: '',
                    ...(e.currentTarget.value === 'blind'
                      ? { tools: [], outputs: [] }
                      : {}),
                  })
                }
              >
                {contexts[node.kind].map((context) => (
                  <option
                    key={context}
                    value={context}
                    disabled={context === 'continue' && !continuing.length}
                  >
                    {label(context)}
                  </option>
                ))}
              </Select>
            )}
            {node.context === 'continue' && (
              <Select
                label="Continue work from"
                value={node.from}
                onChange={(e) => patch({ from: e.currentTarget.value })}
              >
                <option value="">Choose a work node</option>
                {continuing.map((n) => (
                  <option value={n.id} key={n.id}>
                    {n.name}
                  </option>
                ))}
              </Select>
            )}
            {['command', 'verify', 'review'].includes(node.kind) && (
              <Select
                label="Rework after failure"
                value={node.reworkTo}
                onChange={(e) => patch({ reworkTo: e.currentTarget.value })}
              >
                <option value="">No rework</option>
                {routes.map((n) => (
                  <option value={n.id} key={n.id}>
                    {n.name}
                  </option>
                ))}
              </Select>
            )}
          </>
        )}
      </div>
      {command ? (
        <div className="wf-caution wf-stack">
          <strong>Trusted host command</strong>
          {definition.cycle && (
            <p>Both checks share these settings. Disable them in Limits.</p>
          )}
          <p>{hostAccess} Check arguments and logs stay private.</p>
          <Lines
            label="Executable and arguments · one per line"
            placeholder={'npm\ntest'}
            values={node.command}
            onChange={(command) => patch({ command })}
          />
        </div>
      ) : (
        <>
          {blind && (
            <p className="wf-caution">
              Use neutral instructions and only the materials under review.
              Blind review excludes project history and workspace tools. Do not
              include agent instructions or expected answers.
            </p>
          )}
          <TextArea
            rows={6}
            label="Prompt template"
            required
            value={node.prompt}
            onChange={(e) => patch({ prompt: e.currentTarget.value })}
          />
          <div className="wf-row">
            <Button
              onClick={() =>
                execute('Composing preview…', async (signal) => {
                  const result = await workflowsAPI.preview(
                    projectId,
                    definition,
                    node.id,
                  );
                  if (!signal.aborted) setPreview(result.prompt);
                })
              }
            >
              Preview prompt
            </Button>
          </div>
          {preview && (
            <div className="wf-stack">
              <strong>Preview before run data</strong>
              <pre>{preview}</pre>
            </div>
          )}
          <Section title="Improve with AI">
            <TextArea
              label="Requested change"
              rows={3}
              placeholder="Clarify which regression evidence is needed and reduce unrelated context."
              value={feedback}
              onChange={(e) => setFeedback(e.currentTarget.value)}
            />
            <Button disabled={!feedback.trim()} onClick={suggest}>
              Suggest changes
            </Button>
            {suggestion && (
              <>
                <Changes before={node} after={suggestion} />
                <div className="wf-row">
                  <Button primary onClick={() => patch(suggestion)}>
                    Apply to this node
                  </Button>
                  <Button onClick={() => setSuggestion(undefined)}>
                    Dismiss
                  </Button>
                </div>
              </>
            )}
          </Section>
        </>
      )}
      <TextArea
        rows={2}
        className="wf-lines"
        label={
          blind
            ? 'Private owner criteria · excluded from blind review'
            : 'Acceptance criteria'
        }
        value={node.criteria}
        onChange={(e) => patch({ criteria: e.currentTarget.value })}
      />
      <p className="wf-hint">
        Use project-relative file paths and executable names, one per line.
      </p>
      <div className="wf-columns">
        <Lines
          label={blind ? 'Blind review materials' : 'Input files'}
          values={node.inputs}
          onChange={(inputs) => patch({ inputs })}
        />
        {!blind && (
          <>
            <Lines
              label="Required output files"
              values={node.outputs}
              onChange={(outputs) => patch({ outputs })}
            />
            <Lines
              label="Required tools"
              values={node.tools}
              onChange={(tools) => patch({ tools })}
            />
          </>
        )}
      </div>
      <div className="wf-columns">
        <NumberField
          label="Timeout (seconds)"
          min={1}
          max={86400}
          value={node.timeout}
          onChange={(timeout) => patch({ timeout })}
        />
        <NumberField
          label="Retries"
          min={0}
          max={10}
          value={node.retries}
          onChange={(retries) => patch({ retries })}
        />
      </div>
      <Checkbox
        checked={node.approval}
        onChange={(e) => patch({ approval: e.currentTarget.checked })}
      >
        Require my approval before this node
      </Checkbox>
      <Section title="Node identity">
        <code>{node.id}</code>
      </Section>
    </div>
  );
}
