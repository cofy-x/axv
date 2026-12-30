import { useCallback, useState } from 'react';
import { Button, IconButton, Tabs } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { useAuthorizeRun } from './authorization';
import { useResource } from '../../shared/api/useResource';
import { openHostProject } from '../../shared/desktop/app-launchers';
import { confirmDialog } from '../../shared/desktop/dialogs';
import type { Project } from '../../shared/domains/projects/api';
import { formatDateTime } from '../../shared/format/date';
import { workflowsAPI } from './api';
import { Notice, Status, useOperation } from './common';
import { Capabilities } from './Editor';
import type { EditorStart } from './Editor';
import { DefinitionView, Versions } from './Versions';
import { download, isTerminal } from './model';
import type { Workflow } from './types';

interface InspectorProps {
  workflow: Workflow;
  project?: Project;
  desktop: DesktopAPI;
  capabilities: string[];
  disabled: boolean;
  run: (id: string) => void;
  edit: (start: EditorStart) => void;
  back: () => void;
  refresh: () => void;
}

export function Inspector({
  workflow,
  project,
  desktop,
  capabilities,
  disabled,
  run,
  edit,
  back,
  refresh,
}: InspectorProps) {
  const { definition, latest, version, id } = workflow;
  const [tab, setTab] = useState(latest ? 'runs' : 'plan');
  const [notice, setNotice] = useState('');
  const { busy, error, execute } = useOperation();
  const read = useCallback(
    (signal: AbortSignal) => workflowsAPI.history(id, signal),
    [id],
  );
  const { data, error: loadError } = useResource(
    tab === 'plan' ? null : `${id}:${version}:${latest?.id}`,
    read,
  );
  const active = latest && !isTerminal(latest.status);

  const start = useAuthorizeRun({
    desktop,
    project,
    workflow,
    capabilities,
    execute,
    started: (result) => run(result.id),
    refresh,
  });

  function toggle(archive: boolean) {
    const archived = archive ? !workflow.archived : workflow.archived;
    const enabled = archive ? false : !workflow.enabled;
    const action = archive
      ? archived
        ? 'Archive'
        : 'Unarchive'
      : enabled
        ? 'Enable'
        : 'Disable';
    execute('Saving workflow…', async (signal) => {
      if (
        !(await confirmDialog(desktop, {
          title: `${action} workflow?`,
          message: `${definition.name} · Host · ${project?.rootPath ?? 'Unavailable project'}. This changes future starts and preserves run history.`,
          confirmLabel: action,
          defaultButton: 'cancel',
        }))
      )
        return;
      if (signal.aborted) return;
      await workflowsAPI.save({
        ...workflow,
        archived,
        enabled,
        reason: `${action} workflow`,
      });
      refresh();
      if (archived) back();
    });
  }

  return (
    <div className="wf-page">
      <div className="wf-heading">
        <div className="wf-row">
          <IconButton
            icon="back"
            label="Back to workflows"
            className="wf-compact"
            onClick={back}
          />
          <div className="wf-grow">
            <h2>{definition.name}</h2>
            <p className="wf-location">
              Host · {project?.rootPath ?? 'Original project unavailable'}
            </p>
          </div>
          {active ? (
            <Button primary onClick={() => run(latest.id)}>
              Open run
            </Button>
          ) : (
            <Button
              primary
              disabled={
                disabled ||
                !workflow.enabled ||
                workflow.archived ||
                !project ||
                !!busy
              }
              onClick={start}
            >
              Start run
            </Button>
          )}
        </div>
        <div className="wf-row">
          <strong>v{version}</strong>
          <span
            className="wf-status"
            data-tone={
              workflow.archived || !workflow.enabled ? 'neutral' : 'success'
            }
          >
            {workflow.archived
              ? 'Archived'
              : workflow.enabled
                ? 'Enabled'
                : 'Disabled'}
          </span>
          {!workflow.archived && (
            <Button
              disabled={disabled || !!busy}
              onClick={() => edit({ original: workflow, draft: definition })}
            >
              Edit
            </Button>
          )}
          <Button
            disabled={disabled || !!busy}
            onClick={() =>
              edit({
                projectId: workflow.projectId,
                draft: { ...definition, name: `${definition.name} copy` },
                reason: `Duplicated v${version}`,
              })
            }
          >
            Duplicate
          </Button>
          <Button
            aria-haspopup="menu"
            disabled={disabled || !!busy}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              desktop.contextMenu(
                [
                  {
                    label: 'Project Files',
                    disabled: !project,
                    action: () =>
                      openHostProject(desktop, {
                        projectId: workflow.projectId,
                        title: project!.name,
                      }),
                  },
                  {
                    label: 'Save as template',
                    action: () =>
                      execute('Saving portable method…', async () => {
                        await workflowsAPI.template(workflow);
                        setNotice(
                          'Reusable workflow saved. Project text, paths, commands and permissions were removed.',
                        );
                        refresh();
                      }),
                  },
                  {
                    label: 'Export workflow',
                    action: () =>
                      execute('Preparing portable method…', async (signal) => {
                        const portable =
                          await workflowsAPI.portable(definition);
                        if (!signal.aborted)
                          download(
                            'workflow.json',
                            JSON.stringify(portable, null, 2),
                          );
                        setNotice(
                          'Exported portable stages without project text, commands or permissions.',
                        );
                      }),
                  },
                  { separator: true },
                  {
                    label: workflow.enabled ? 'Disable' : 'Enable',
                    disabled: workflow.archived,
                    action: () => toggle(false),
                  },
                  {
                    label: workflow.archived ? 'Unarchive' : 'Archive',
                    disabled: !!active,
                    action: () => toggle(true),
                  },
                ],
                { x: rect.left, y: rect.bottom },
                { title: 'Workflow actions' },
              );
            }}
          >
            More
          </Button>
        </div>
      </div>
      <Notice error={error || loadError} busy={busy} />
      {notice && (
        <p role="status" className="wf-wait">
          {notice}
        </p>
      )}
      <div className="wf-scroll">
        <Tabs
          label="Workflow details"
          tabs={[
            { id: 'plan', label: 'Plan' },
            { id: 'runs', label: 'Runs' },
            { id: 'versions', label: 'Versions' },
          ]}
          value={tab}
          onChange={setTab}
        >
          {tab === 'plan' ? (
            <div className="wf-stack">
              <DefinitionView definition={definition} />
              <Capabilities items={capabilities} />
            </div>
          ) : !data ? (
            !loadError && <p>Loading history…</p>
          ) : tab === 'versions' ? (
            <Versions
              versions={data.versions}
              restore={
                workflow.archived
                  ? undefined
                  : (v) =>
                      edit({
                        original: workflow,
                        draft: v.definition,
                        reason: `Restored v${v.version}`,
                      })
              }
            />
          ) : (
            <div className="wf-stack">
              {!data.runs?.length && (
                <p>No runs yet. Review the plan, then start a run.</p>
              )}
              {data.runs?.map((entry) => {
                const summary = latest?.id === entry.id ? latest : entry;
                return (
                  <button
                    className="wf-paper wf-run-link"
                    key={entry.id}
                    onClick={() => run(entry.id)}
                  >
                    <div className="wf-row">
                      <Status value={summary.status} />
                      <strong className="wf-grow">
                        Iteration {summary.iteration} ·{' '}
                        {summary.node || `v${summary.version}`}
                      </strong>
                      <small>{formatDateTime(summary.startedAt)}</small>
                    </div>
                    <p>{summary.reason}</p>
                  </button>
                );
              })}
            </div>
          )}
        </Tabs>
      </div>
    </div>
  );
}
