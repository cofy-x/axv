import { useState } from 'react';
import {
  Button,
  Field,
  PixelIcon,
  Select,
  Tabs,
  TextArea,
} from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import type { Project } from '../../shared/domains/projects/api';
import { projectLabel } from '../../shared/domains/projects/presentation';
import {
  confirmDialog,
  useDirtyCloseGuard,
} from '../../shared/desktop/dialogs';
import { workflowsAPI } from './api';
import {
  Lines,
  Notice,
  Section,
  useOperation,
  useUnsavedChanges,
} from './common';
import { Policy } from './Policy';
import { manualDefinition, quantity } from './model';
import { NodeEditor } from './NodeEditor';
import { ModelPicker } from './ModelPicker';
import { DefinitionView } from './Versions';
import type { Definition, ModelSettings, Workflow } from './types';

export interface EditorStart {
  projectId?: string;
  original?: Workflow;
  draft?: Definition;
  reason?: string;
}

interface Props extends Pick<AppWindowProps, 'desktop' | 'window'> {
  start: EditorStart;
  current?: Workflow;
  projects: Project[];
  templates: Definition[];
  capabilities: string[];
  onSave: (saved: Workflow) => void;
  onClose: () => void;
}

const discardDialog = {
  title: 'Discard workflow draft?',
  message: 'Changes to the objective, nodes and limits will be lost.',
  confirmLabel: 'Discard draft',
  defaultButton: 'cancel',
} as const;

export function Editor({
  start,
  current,
  projects,
  templates,
  capabilities,
  desktop,
  window,
  onSave,
  onClose,
}: Props) {
  const { original } = start;
  const [draft, setDraft] = useState(start.draft);
  const [projectId, setProjectId] = useState(
    original?.projectId ?? start.projectId ?? '',
  );
  const [goal, setGoal] = useState(start.draft?.objective ?? '');
  const [modelChoice, setModelChoice] = useState<ModelSettings>();
  const [reason, setReason] = useState(start.reason ?? '');
  const [selected, setSelected] = useState(0);
  const [templateIndex, setTemplateIndex] = useState('');
  const [tab, setTab] = useState('general');
  const [generated, setGenerated] = useState(false);
  const { busy, error, execute, cancel, setError } = useOperation();
  const project = projects.find((p) => p.id === projectId);
  const template =
    templateIndex === '' ? undefined : templates[Number(templateIndex)];
  const modelSettings = modelChoice ?? {
    model: template?.model ?? '',
    reasoningEffort: template?.reasoningEffort ?? '',
  };
  const stale = !!original && original.version !== current?.version;
  const dirty =
    !!busy ||
    (draft ? draft !== original?.definition || reason !== '' : !!goal.trim());
  useDirtyCloseGuard(desktop, window.id, dirty, discardDialog);
  useUnsavedChanges(dirty);

  function edit(definition: Definition, ai = false) {
    setGenerated(ai);
    setDraft(definition);
    setSelected(0);
    setTab(ai ? 'review' : 'general');
    setError('');
  }

  async function close() {
    if (!dirty || (await confirmDialog(desktop, discardDialog))) onClose();
  }

  function design() {
    execute(
      'Codex is inspecting the host project in read-only mode…',
      async (signal) => {
        if (
          draft &&
          !(await confirmDialog(desktop, {
            title: 'Regenerate workflow?',
            message:
              'Replace the draft with a new proposal for the current objective? Your saved versions will remain available.',
            confirmLabel: 'Regenerate',
            defaultButton: 'cancel',
          }))
        )
          return;
        const next = await workflowsAPI.design(
          {
            projectId,
            goal: draft?.objective ?? goal,
            definition: template,
            model: draft?.model ?? modelSettings.model,
            reasoningEffort:
              draft?.reasoningEffort ?? modelSettings.reasoningEffort,
          },
          signal,
        );
        if (!signal.aborted) edit(next, true);
      },
    );
  }

  function save(asCopy = false) {
    if (!draft || !project || (stale && !asCopy)) return;
    execute('Validating and saving workflow…', async (signal) => {
      const saved = await workflowsAPI.save({
        id: asCopy ? undefined : original?.id,
        version: asCopy ? undefined : original?.version,
        projectId,
        definition: draft,
        enabled: asCopy ? false : (original?.enabled ?? true),
        archived: false,
        reason:
          reason.trim() ||
          (generated
            ? 'Reviewed AI design'
            : original
              ? 'Edited workflow'
              : 'Created workflow'),
      });
      if (!signal.aborted) onSave(saved);
    });
  }

  function importFile(file: File) {
    execute('Checking portable workflow…', async (signal) => {
      if (file.size > 256 * 1024)
        throw new Error('Choose a workflow file up to 256 KiB.');
      const raw: unknown = JSON.parse(await file.text());
      const next = await workflowsAPI.portable(raw);
      if (!signal.aborted)
        edit({ ...next, objective: goal.trim() || next.objective });
    });
  }

  function update(value: Partial<Definition>) {
    if (!draft) return;
    if (value.nodes && value.nodes.length !== draft.nodes.length) {
      const id = draft.nodes[selected]?.id;
      setSelected(
        Math.max(
          0,
          value.nodes.findIndex((n) => n.id === id),
        ),
      );
    }
    setDraft({ ...draft, ...value });
  }

  return (
    <div className="wf-page">
      <div className="app-toolbar">
        <Button disabled={!!busy} onClick={() => void close()}>
          Cancel
        </Button>
        <strong className="toolbar-caption">
          {draft
            ? original
              ? `Edit version ${original.version}`
              : 'Review draft'
            : 'New workflow'}
        </strong>
        {draft && (
          <>
            {generated && (
              <Button disabled={!!busy} onClick={design}>
                Regenerate
              </Button>
            )}
            <Button
              primary
              disabled={!project || stale || !!busy}
              onClick={() => save()}
            >
              Save workflow
            </Button>
          </>
        )}
      </div>
      <Notice
        error={error}
        busy={busy}
        onCancel={
          busy.startsWith('Codex') || busy.startsWith('Analyzing')
            ? cancel
            : undefined
        }
      />
      {stale && (
        <div className="app-error" role="alert">
          This workflow changed elsewhere. Your draft is intact.
          <div className="wf-row">
            <Button disabled={!!busy || !project} onClick={() => save(true)}>
              Save disabled copy
            </Button>
          </div>
        </div>
      )}
      <fieldset disabled={!!busy} className="wf-body">
        {!draft ? (
          <div className="wf-create wf-stack">
            <div className="wf-row wf-create-head">
              <PixelIcon name="workflow" size={32} />
              <div>
                <span className="wf-eyebrow">New workflow</span>
                <h2>Design a workflow</h2>
              </div>
            </div>
            <div className="wf-row">
              <div className="wf-grow">
                <Select
                  label="Host project"
                  value={projectId}
                  onChange={(event) => setProjectId(event.currentTarget.value)}
                >
                  <option value="">Select a registered project</option>
                  {projects.map((p) => (
                    <option value={p.id} key={p.id}>
                      {projectLabel(p, projects)}
                    </option>
                  ))}
                </Select>
              </div>
              <Button onClick={() => desktop.openApp('project-files')}>
                Project Files
              </Button>
            </div>
            {project ? (
              <p className="wf-location">{project.rootPath}</p>
            ) : (
              <p className="wf-hint">
                Register a host folder in Project Files.
              </p>
            )}
            <TextArea
              label="Long-term objective"
              rows={5}
              placeholder="What should the agent deliver each iteration?"
              value={goal}
              onChange={(event) => setGoal(event.currentTarget.value)}
            />
            <div className="wf-create-panel wf-stack">
              <ModelPicker value={modelSettings} update={setModelChoice} />
              <Select
                label="Starting template"
                value={templateIndex}
                onChange={(e) => setTemplateIndex(e.currentTarget.value)}
              >
                <option value="">Design from the objective</option>
                {templates.map((t, i) => (
                  <option key={i} value={i}>
                    {t.name} · {quantity(t.nodes.length, 'node')}
                    {t.name === 'Reusable workflow' ? ` · #${i + 1}` : ''}
                  </option>
                ))}
              </Select>
              {template && <p className="wf-hint">{template.description}</p>}
            </div>
            <div className="wf-row wf-create-foot">
              <Button
                primary
                disabled={!project || !goal.trim()}
                onClick={design}
              >
                {template ? 'Adapt with AI' : 'Design with AI'}
              </Button>
              {template && (
                <Button
                  disabled={!project}
                  onClick={() =>
                    edit({
                      ...template,
                      ...modelSettings,
                      objective: goal.trim() || template.objective,
                    })
                  }
                >
                  Use template
                </Button>
              )}
              <Button
                disabled={!project}
                onClick={() =>
                  edit({ ...manualDefinition(goal), ...modelSettings })
                }
              >
                Create manually
              </Button>
            </div>
            <p className="wf-hint">
              AI design is read-only and may send project data to your provider.
              Leave out credentials.
            </p>
            <Section title="Import a portable workflow">
              <p>
                Import resets project-specific text, paths, commands and
                permissions.
              </p>
              <Field
                type="file"
                label="Workflow JSON"
                accept=".json,application/json"
                disabled={!project}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (file) importFile(file);
                }}
              />
            </Section>
            <Capabilities items={capabilities} />
          </div>
        ) : (
          <div className="wf-stack">
            <p className="wf-location">
              Host · {project?.rootPath ?? 'Original project unavailable'} ·
              Saving does not start a run.
            </p>
            <Tabs
              label="Workflow editor"
              value={tab}
              onChange={setTab}
              tabs={[
                { id: 'general', label: 'Goal' },
                { id: 'nodes', label: 'Nodes' },
                { id: 'policy', label: 'Limits' },
                { id: 'review', label: 'Review' },
              ]}
            >
              {tab === 'general' && (
                <div className="wf-stack wf-editor-form">
                  <Field
                    label="Workflow name"
                    value={draft.name}
                    onChange={(e) => update({ name: e.currentTarget.value })}
                  />
                  <TextArea
                    rows={3}
                    label="Description"
                    value={draft.description}
                    onChange={(e) =>
                      update({ description: e.currentTarget.value })
                    }
                  />
                  <TextArea
                    rows={4}
                    label="Long-term objective"
                    value={draft.objective}
                    onChange={(e) =>
                      update({ objective: e.currentTarget.value })
                    }
                  />
                  <TextArea
                    rows={3}
                    label="Scope and constraints"
                    value={draft.scope}
                    onChange={(e) => update({ scope: e.currentTarget.value })}
                  />
                  <ModelPicker value={draft} update={update} />
                  {!draft.cycle && (
                    <>
                      <Lines
                        label="Predefined tasks · one per iteration, in order"
                        values={draft.tasks}
                        onChange={(tasks) => update({ tasks })}
                      />
                      <p className="wf-hint">
                        For automatic topics, leave this blank and start with
                        Select objective.
                      </p>
                    </>
                  )}
                </div>
              )}
              {tab === 'nodes' && (
                <NodeEditor
                  desktop={desktop}
                  projectId={projectId}
                  definition={draft}
                  selected={selected}
                  onSelect={setSelected}
                  change={(nodes) => update({ nodes })}
                  execute={execute}
                />
              )}
              {tab === 'policy' && (
                <div className="wf-editor-form">
                  <Policy definition={draft} update={update} />
                </div>
              )}
              {tab === 'review' && (
                <div className="wf-stack wf-editor-form">
                  {generated && (
                    <p className="wf-caution">
                      Review the AI draft. Add trusted commands manually.
                    </p>
                  )}
                  <DefinitionView
                    definition={draft}
                    inspect={(i) => {
                      setSelected(i);
                      setTab('nodes');
                    }}
                  />
                  <Capabilities items={capabilities} />
                  <Field
                    label="Version note"
                    value={reason}
                    onChange={(e) => setReason(e.currentTarget.value)}
                  />
                </div>
              )}
            </Tabs>
          </div>
        )}
      </fieldset>
    </div>
  );
}

export function Capabilities({ items }: { items: string[] }) {
  return (
    <Section title="Host capabilities">
      <p>{items.join(' · ') || 'No capabilities reported.'}</p>
      <p>
        Codex may send project data to your provider. Host commands run with
        your permissions.
      </p>
    </Section>
  );
}
