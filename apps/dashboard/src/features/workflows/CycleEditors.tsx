import { useCallback, useId } from 'react';
import { Button, Checkbox, Select, TextArea } from '@cofy-x/axv-nextstep';
import { usePollingResource } from '../../shared/api/usePollingResource';
import type { Project } from '../../shared/domains/projects/api';
import { workflowsAPI } from './api';
import { NumberField } from './common';
import { ModelPicker } from './ModelPicker';
import { CycleIcon, Glyph } from './CycleIcon';
import { currentStep, cycleSteps, stepIndex } from './cycle-model';
import type { Definition, Run, Workflow } from './types';

interface EditorProps {
  project: Project;
  busy: boolean;
  disabled: boolean;
  onSave: () => void;
  onSuggest: () => void;
}

export function CycleSettings({
  project,
  active,
  definition,
  saved,
  generated,
  busy,
  disabled,
  update,
  onSave,
  onSuggest,
  onCancel,
}: EditorProps & {
  active: boolean;
  definition: Definition;
  saved: boolean;
  generated: boolean;
  update: (change: Partial<Definition>) => void;
  onCancel: () => void;
}) {
  const read = useCallback(
    (signal: AbortSignal) => workflowsAPI.project(project.id, signal),
    [project.id],
  );
  const { value, error } = usePollingResource(read, active, { pollMs: 30000 });
  const goalId = useId();
  const { localCommit, limits, objective } = definition;
  const invalid =
    !objective.trim() ||
    !Number.isInteger(limits.iterations) ||
    limits.iterations < 1 ||
    limits.iterations > 100;
  return (
    <div className="cycle-detail cycle-settings">
      <header className="cycle-settings-head">
        <div className="wf-grow">
          <span className="cycle-label">
            {saved ? 'Cycle settings' : 'New project cycle'}
          </span>
          <h2>{project.name}</h2>
        </div>
        <span className="cycle-caption">
          {saved
            ? 'Changes apply to future runs.'
            : 'Configure goal and defaults before previewing.'}
        </span>
      </header>
      <div className="cycle-settings-section">
        <div className="cycle-field-head">
          <label className="ns-field-label" htmlFor={goalId}>
            Project goal
          </label>
          <span className="cycle-caption">
            Guides topic selection each iteration
          </span>
        </div>
        <TextArea
          id={goalId}
          rows={3}
          value={objective}
          required
          disabled={busy}
          placeholder="What should the agent deliver each iteration?"
          onChange={(e) => update({ objective: e.currentTarget.value })}
        />
      </div>
      <div className="cycle-settings-panel">
        <ModelPicker value={definition} update={update} disabled={busy} />
        <div className="cycle-options-grid">
          <NumberField
            label="Iteration limit"
            value={limits.iterations}
            min={1}
            max={100}
            onChange={(iterations) =>
              update({ limits: { ...limits, iterations } })
            }
          />
          <div className="cycle-git-option">
            <span className="ns-field-label">Local checkpoint</span>
            <Checkbox
              checked={!!localCommit}
              disabled={busy || (!localCommit && !value?.canCommit)}
              onChange={(e) => update({ localCommit: e.currentTarget.checked })}
            >
              Commit verified changes locally
            </Checkbox>
            {(error || value?.reason) && (
              <p className="cycle-caption">{error || value?.reason}</p>
            )}
          </div>
        </div>
      </div>
      {generated && (
        <div className="cycle-proposal" role="status">
          <strong>AI design for {project.name}</strong>
          <p>{definition.nodes.find((node) => node.id === 'work')?.prompt}</p>
          {definition.scope && <p>{definition.scope}</p>}
        </div>
      )}
      <footer className="cycle-settings-foot">
        <Button disabled={disabled || invalid} onClick={onSuggest}>
          <Glyph name="ai" />
          {saved ? 'Redesign with AI' : 'Design with AI'}
        </Button>
        <div className="wf-row">
          {saved && (
            <Button disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button
            primary
            disabled={
              disabled ||
              invalid ||
              (!!localCommit && !value?.canCommit && !saved)
            }
            onClick={onSave}
          >
            {saved ? 'Save settings' : 'Save & preview'}
          </Button>
        </div>
      </footer>
      <p className="cycle-settings-note">
        AI design is read-only and may send project data to your provider.
      </p>
    </div>
  );
}

export interface PromptDraft {
  workflow: Workflow;
  id: string;
  value: string;
  suggestion?: string;
  saved?: boolean;
}

export function promptDraft(workflow: Workflow, id: string): PromptDraft {
  const node = workflow.definition.nodes.find((n) => n.id === id);
  return { workflow, id, value: node?.prompt ?? '' };
}

export function CycleSteps({
  project,
  run,
  draft,
  busy,
  disabled,
  onSave,
  onSuggest,
  edit,
  change,
}: EditorProps & {
  run?: Run;
  draft: PromptDraft;
  edit: (id: string) => void;
  change: (draft: PromptDraft) => void;
}) {
  const definition = draft.workflow.definition;
  const steps = cycleSteps(definition.localCommit);
  const stage = currentStep(run);
  const iteration = run?.iterations.at(-1);
  const sealed = !!iteration?.handoff;
  const focus = stepIndex(draft.id);
  const step = steps[focus];
  const nodes = definition.nodes.filter(
    (n) => stepIndex(n.id) === focus && n.kind !== 'command',
  );
  const node = nodes.find((n) => n.id === draft.id)!;
  const suggesting = draft.suggestion !== undefined;
  const value = draft.suggestion ?? draft.value;
  const caption =
    node.id === 'commit'
      ? definition.localCommit
        ? 'Commit message only · Verified files'
        : 'Checkpoint only · No commit'
      : node.id === 'select'
        ? 'First iteration only'
        : node.context === 'verification' || node.context === 'independent'
          ? 'Independent check'
          : 'Current context';
  return (
    <div className="cycle-sidebar">
      <div className="cycle-steps" role="group" aria-label="Steps">
        {steps.map((entry, index) => (
          <button
            type="button"
            className="cycle-step"
            key={entry.main}
            disabled={busy}
            aria-pressed={index === focus}
            aria-current={!sealed && index === stage ? 'step' : undefined}
            aria-label={'Edit prompt for ' + entry.name}
            onClick={() => {
              if (focus !== index) edit(entry.main);
            }}
          >
            <span className="cycle-point">
              {index < stage || (sealed && iteration.nextObjective) ? (
                <Glyph name="check" />
              ) : sealed && index === 5 && !iteration.nextObjective ? (
                '—'
              ) : (
                index + 1
              )}
            </span>
            {entry.name}
          </button>
        ))}
        <div className="cycle-repeat">
          <span className="cycle-repeat-icon">
            <Glyph name="loop" />
          </span>
          Fresh context
        </div>
      </div>
      <div className="cycle-prompt">
        <div className="wf-row">
          <CycleIcon name={step.icon} />
          <div className="wf-grow">
            <h3>{step.name}</h3>
            <span className="cycle-caption">{caption}</span>
          </div>
          {nodes.length > 1 && (
            <Select
              aria-label="Stage"
              value={draft.id}
              disabled={busy}
              onChange={(e) => edit(e.currentTarget.value)}
            >
              {nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name}
                </option>
              ))}
            </Select>
          )}
        </div>
        <TextArea
          label={
            suggesting ? 'AI suggestion for ' + project.name : 'Node prompt'
          }
          aria-label="Node prompt"
          rows={4}
          disabled={busy}
          spellCheck={false}
          value={value}
          onChange={(e) =>
            change({
              ...draft,
              saved: false,
              ...(suggesting
                ? { suggestion: e.currentTarget.value }
                : { value: e.currentTarget.value }),
            })
          }
        />
        <div className="wf-row">
          {suggesting ? (
            <Button
              disabled={busy}
              onClick={() => change({ ...draft, suggestion: undefined })}
            >
              Discard suggestion
            </Button>
          ) : (
            <Button
              disabled={disabled}
              onClick={onSuggest}
              title="Analyze this project in a fresh read-only Codex context"
            >
              <Glyph name="ai" />
              Suggest with AI
            </Button>
          )}
          <div className="wf-grow" />
          <Button
            primary
            disabled={
              !value.trim() ||
              disabled ||
              (!suggesting && value === node.prompt)
            }
            onClick={onSave}
          >
            {suggesting ? 'Apply suggestion' : 'Save prompt'}
          </Button>
        </div>
        {draft.saved ? (
          <p className="cycle-saved" role="status">
            Saved for the next run
          </p>
        ) : (
          <p className="cycle-caption">
            {run && 'Edits apply to the next run. '}
            AI suggestions may send project data to your provider.
          </p>
        )}
      </div>
    </div>
  );
}
