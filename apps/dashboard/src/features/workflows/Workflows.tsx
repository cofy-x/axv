import { useEffect, useState } from 'react';
import {
  Button,
  Checkbox,
  IconButton,
  PixelIcon,
  Select,
  StatusBar,
} from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { usePollingResource } from '../../shared/api/usePollingResource';
import { usePageVisibility } from '../../shared/desktop/usePageVisibility';
import { projectLabel } from '../../shared/domains/projects/presentation';
import { readCatalog } from './api';
import { Notice, Status } from './common';
import { Cycle } from './Cycle';
import type { Workflow } from './types';
import { Editor } from './Editor';
import type { EditorStart } from './Editor';
import { Inspector } from './Inspector';
import { RunView } from './RunView';
import { isTerminal, quantity } from './model';
import './workflows.css';
import './cycle.css';
import './cycle-graph.css';
import './workflows-surface.css';
import './workflows-empty.css';

function OnboardingCard({
  eyebrow,
  title,
  description,
  actionLabel,
  disabled,
  onAction,
}: {
  eyebrow: string;
  title: string;
  description: string;
  actionLabel: string;
  disabled?: boolean;
  onAction: () => void;
}) {
  return (
    <div className="wf-empty-stage">
      <div className="wf-empty-card">
        <PixelIcon name="workflow" size={42} />
        <span className="wf-eyebrow">{eyebrow}</span>
        <h2>{title}</h2>
        <p>{description}</p>
        <div className="wf-empty-foot">
          <Button primary disabled={disabled} onClick={onAction}>
            {actionLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function Workflows(props: AppWindowProps) {
  const { desktop, window, visible = true } = props;
  const active = usePageVisibility() && visible;
  const { params, viewState } = window;
  const [editor, setEditor] = useState<EditorStart>();
  const [filter, setFilter] = useState(params.projectId ?? '');
  const [archived, setArchived] = useState(false);
  const selected =
    typeof viewState.workflowId === 'string' ? viewState.workflowId : '';
  const runId =
    params.runId ||
    (typeof viewState.runId === 'string' ? viewState.runId : '');
  const [localOnlyBlocked, setLocalOnlyBlocked] = useState(false);
  const catalog = usePollingResource(
    readCatalog,
    active && !runId && !localOnlyBlocked,
    {
      pollMs: editor ? 12000 : 5000,
    },
  );
  useEffect(() => {
    if (catalog.error && /local desktop|host_forbidden/i.test(catalog.error))
      setLocalOnlyBlocked(true);
  }, [catalog.error]);
  const {
    workflows = [],
    projects = [],
    templates = [],
    capabilities = [],
  } = catalog.value ?? {};
  const available = workflows.filter(
    (w) => (!filter || w.projectId === filter) && (archived || !w.archived),
  );
  const flow = available.find((w) => w.id === selected);
  const inspect = flow || (!selected ? available[0] : undefined);

  function navigate(workflowId: string, runId = '') {
    desktop.updateWindowState(window.id, { workflowId, runId });
  }

  function remember(saved: Workflow) {
    if (catalog.value)
      catalog.accept({
        ...catalog.value,
        workflows: [
          {
            ...saved,
            latest:
              saved.latest ?? workflows.find((w) => w.id === saved.id)?.latest,
          },
          ...workflows.filter((w) => w.id !== saved.id),
        ],
      });
    navigate(saved.id);
  }

  function refresh() {
    setLocalOnlyBlocked(false);
    catalog.refresh();
  }

  if (runId)
    return (
      <RunView
        {...props}
        active={active}
        runId={runId}
        key={runId}
        onBack={() => {
          if (params.runId) void desktop.closeWindow(window.id);
          else navigate(selected);
        }}
      />
    );
  if (editor)
    return (
      <div className="wf-app">
        <Editor
          {...props}
          start={editor}
          current={workflows.find((w) => w.id === editor.original?.id)}
          projects={projects}
          templates={templates}
          capabilities={capabilities}
          onClose={() => setEditor(undefined)}
          onSave={(saved) => {
            remember(saved);
            if (filter && filter !== saved.projectId) setFilter('');
            setEditor(undefined);
          }}
        />
      </div>
    );
  if (!viewState.advanced) {
    const projectId =
      typeof viewState.projectId === 'string'
        ? viewState.projectId
        : params.projectId;
    return (
      <div className="wf-app wf-page wf-cycle">
        {catalog.value ? (
          <Cycle
            key={projectId}
            {...props}
            {...catalog.value}
            active={active}
            initialProjectId={projectId}
            selected={selected}
            error={catalog.error}
            refresh={refresh}
            save={remember}
            registered={(project) => {
              if (catalog.value)
                catalog.accept({
                  ...catalog.value,
                  projects: [
                    ...projects.filter((p) => p.id !== project.id),
                    project,
                  ],
                });
              desktop.updateWindowState(window.id, {
                projectId: project.id,
                workflowId: '',
              });
            }}
            showRun={(run) => navigate(run.workflowId, run.id)}
            showAdvanced={(id, workflowId) => {
              setFilter(id);
              desktop.updateWindowState(window.id, {
                advanced: true,
                projectId: id,
                workflowId,
              });
            }}
          />
        ) : (
          <div className="wf-empty">
            <Notice error={catalog.error} busy="Loading workflows…" />
            {catalog.error && (
              <Button onClick={refresh}>Refresh workflows</Button>
            )}
          </div>
        )}
      </div>
    );
  }
  const openProjectRegistration = () =>
    desktop.updateWindowState(window.id, {
      advanced: false,
      projectId: '',
      workflowId: '',
    });

  return (
    <div className="wf-app wf-page">
      <div className="app-toolbar">
        <Button
          onClick={() =>
            desktop.updateWindowState(window.id, {
              advanced: false,
              projectId: inspect?.projectId || filter,
            })
          }
        >
          Cycle
        </Button>
        <Button
          primary={projects.length > 0}
          disabled={!catalog.value || !!catalog.error}
          onClick={() => setEditor({ projectId: filter || undefined })}
        >
          New workflow
        </Button>
        <div className="wf-grow wf-project-filter">
          <Select
            aria-label="Filter by project"
            value={filter}
            onChange={(e) => {
              setFilter(e.currentTarget.value);
              navigate('');
            }}
          >
            <option value="">All host projects</option>
            {projects.map((p) => (
              <option value={p.id} key={p.id}>
                {projectLabel(p, projects)} · {p.rootPath}
              </option>
            ))}
          </Select>
        </div>
        <IconButton
          label="Refresh workflows"
          icon="refresh"
          onClick={refresh}
        />
      </div>
      <Notice
        error={
          catalog.error &&
          `${catalog.error} Open the local desktop and refresh. Retained information may be stale.`
        }
        busy={!catalog.value ? 'Loading workflows…' : ''}
      />
      {catalog.value &&
        (!projects.length && !workflows.length ? (
          <OnboardingCard
            eyebrow="Host projects"
            title="Register a project to get started"
            description="Register a local folder on this host to create, inspect, and version autonomous workflows."
            actionLabel="Register a project"
            onAction={openProjectRegistration}
          />
        ) : (
          <div className="wf-browser" data-detail={!!flow}>
            <aside className="wf-sidebar">
              <div className="wf-row">
                <strong className="wf-grow">
                  Workflows · {available.length}
                </strong>
                <Checkbox
                  checked={archived}
                  onChange={(e) => {
                    setArchived(e.currentTarget.checked);
                    navigate('');
                  }}
                >
                  Archived
                </Checkbox>
              </div>
              {available.length === 0 ? (
                <div className="wf-list-empty">
                  <p>
                    {!workflows.length
                      ? 'No workflows yet.'
                      : 'No matching workflows.'}
                  </p>
                  <Button
                    primary
                    className="wf-compact"
                    disabled={projects.length > 0 && !!catalog.error}
                    onClick={
                      projects.length > 0
                        ? () => setEditor({ projectId: filter || undefined })
                        : openProjectRegistration
                    }
                  >
                    {projects.length > 0
                      ? 'New workflow'
                      : 'Register a project'}
                  </Button>
                </div>
              ) : (
                <ul className="ns-list wf-list" aria-label="Project workflows">
                  {available.map((w) => {
                    const project = projects.find((p) => p.id === w.projectId);
                    return (
                      <li key={w.id}>
                        <button
                          type="button"
                          aria-current={inspect === w}
                          onClick={() => navigate(w.id)}
                        >
                          <small>
                            {project
                              ? projectLabel(project, projects)
                              : 'Unavailable project'}{' '}
                            · v{w.version}
                          </small>
                          <strong>{w.definition.name}</strong>
                          <span className="wf-row">
                            <Status
                              value={
                                w.latest?.status ??
                                (w.enabled ? 'ready' : 'disabled')
                              }
                            />
                            {w.latest && (
                              <small>Iteration {w.latest.iteration}</small>
                            )}
                            {w.archived
                              ? 'Archived'
                              : !w.enabled && w.latest
                                ? 'Disabled'
                                : ''}
                          </span>
                          {w.latest && (
                            <small title={w.latest.reason}>
                              {w.latest.node || w.latest.reason}
                            </small>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </aside>
            <div className="wf-inspector">
              {inspect ? (
                <Inspector
                  key={inspect.id}
                  workflow={inspect}
                  project={projects.find((p) => p.id === inspect.projectId)}
                  capabilities={capabilities}
                  disabled={!!catalog.error}
                  desktop={desktop}
                  edit={setEditor}
                  run={(id) => navigate(inspect.id, id)}
                  back={() => navigate('')}
                  refresh={refresh}
                />
              ) : available.length > 0 ? (
                <div className="wf-empty">
                  <PixelIcon name="workflow" size={42} />
                  <h2>Select a workflow</h2>
                  <p>
                    Choose a workflow from the list to inspect its plan,
                    versions, and run history.
                  </p>
                </div>
              ) : projects.length > 0 ? (
                <OnboardingCard
                  eyebrow="Workflows"
                  title={
                    workflows.length
                      ? 'No matching workflows'
                      : 'Create a workflow'
                  }
                  description={
                    workflows.length
                      ? 'Adjust the project filter or Archived toggle, or create a new workflow.'
                      : 'Define an autonomous cycle or import a portable workflow JSON for this project.'
                  }
                  actionLabel="New workflow"
                  disabled={!!catalog.error}
                  onAction={() => setEditor({ projectId: filter || undefined })}
                />
              ) : (
                <OnboardingCard
                  eyebrow="Host projects"
                  title="Register a project to get started"
                  description="Register a local folder on this host to create, inspect, and version autonomous workflows."
                  actionLabel="Register a project"
                  onAction={openProjectRegistration}
                />
              )}
            </div>
          </div>
        ))}
      <StatusBar>
        Host projects · Local desktop only
        <span>
          {quantity(
            workflows.filter((w) => w.latest && !isTerminal(w.latest.status))
              .length,
            'active run',
          )}
        </span>
      </StatusBar>
    </div>
  );
}
