import { useState } from 'react';
import { Button, Select } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { openHostProject } from '../../shared/desktop/app-launchers';
import type { Project } from '../../shared/domains/projects/api';
import { HostProjectForm } from '../../shared/domains/projects/HostProjectForm';
import { projectLabel } from '../../shared/domains/projects/presentation';
import { registerHostProject } from '../../shared/domains/projects/useHostProjectRegistration';
import { Glyph } from './CycleIcon';
import type { useOperation } from './common';
import type { Workflow } from './types';

export function CycleProject({
  desktop,
  projects,
  project,
  cycles = [],
  selectedCycleId,
  busy,
  select,
  selectCycle,
  settings,
}: {
  desktop?: DesktopAPI;
  projects: Project[];
  project?: Project;
  cycles?: Workflow[];
  selectedCycleId?: string;
  busy: boolean;
  select: (id: string) => void;
  selectCycle?: (workflowId: string) => void;
  settings?: () => void;
}) {
  return (
    <div className="cycle-project">
      {project && desktop ? (
        <Button
          className="ns-icon-button"
          aria-label="Open Project Files"
          title="Open Project Files"
          disabled={busy}
          onClick={() =>
            openHostProject(desktop, {
              projectId: project.id,
              title: project.name,
            })
          }
        >
          <Glyph name="folder" />
        </Button>
      ) : (
        <span className="cycle-project-icon" aria-hidden="true">
          <Glyph name="folder" />
        </span>
      )}
      {projects.length ? (
        <Select
          aria-label="Project"
          value={project?.id ?? ''}
          disabled={busy}
          title={project?.rootPath}
          onChange={(e) => select(e.currentTarget.value)}
        >
          {!project && <option value="">Select a project</option>}
          {projects.map((p) => (
            <option value={p.id} key={p.id}>
              {projectLabel(p, projects)}
              {projects.some(
                (other) =>
                  other.name === p.name && other.rootPath !== p.rootPath,
              )
                ? ' · ' + p.rootPath
                : ''}
            </option>
          ))}
          {project && <option value="">Register a project…</option>}
        </Select>
      ) : (
        <strong>Host project</strong>
      )}
      {project && cycles.length > 1 && selectCycle && (
        <Select
          aria-label="Workflow cycle"
          value={selectedCycleId ?? cycles[0].id}
          disabled={busy}
          onChange={(e) => selectCycle(e.currentTarget.value)}
        >
          {cycles.map((c) => (
            <option value={c.id} key={c.id}>
              {c.definition.name} · v{c.version}
            </option>
          ))}
        </Select>
      )}
      {project && (
        <Button
          className="ns-icon-button"
          aria-label="Project workflow settings"
          title="Project workflow settings"
          disabled={busy || !settings}
          onClick={settings}
        >
          <Glyph name="gear" />
        </Button>
      )}
    </div>
  );
}

export function CycleRegistration({
  hasProjects,
  busy,
  execute,
  resetError,
  registered,
  onCancel,
}: {
  hasProjects: boolean;
  busy: boolean;
  execute: ReturnType<typeof useOperation>['execute'];
  resetError: () => void;
  registered: (project: Project) => void;
  onCancel?: () => void;
}) {
  const [root, setRoot] = useState('');

  function open() {
    execute('Opening host folder…', async (signal) => {
      const project = await registerHostProject(root);
      if (!signal.aborted) registered(project);
    });
  }

  return (
    <div className="cycle-registration">
      <div className="wf-row cycle-registration-head">
        <div className="wf-grow">
          <span className="cycle-label">Host project</span>
          <h2>{hasProjects ? 'Open another project' : 'Open a project'}</h2>
        </div>
        {hasProjects && onCancel && (
          <Button disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
      <p className="cycle-caption">
        Select a local folder on this host to configure an autonomous project
        cycle.
      </p>
      <HostProjectForm
        root={root}
        setRoot={(path) => {
          resetError();
          setRoot(path);
        }}
        busy={busy}
        onOpen={open}
      />
    </div>
  );
}

export function CycleBase({
  modeText,
  showBack,
  showDetails,
  showRefresh,
  busy,
  project,
  projects,
  onBack,
  onDetails,
  onAdvanced,
  onRefresh,
}: {
  modeText: string;
  showBack: boolean;
  showDetails: boolean;
  showRefresh: boolean;
  busy: boolean;
  project?: Project;
  projects: Project[];
  onBack: () => void;
  onDetails: () => void;
  onAdvanced: () => void;
  onRefresh: () => void;
}) {
  return (
    <div className="cycle-base">
      <span className="cycle-meta">
        <Glyph name="loop" />
        {modeText}
      </span>
      {showBack && (
        <button
          type="button"
          className="cycle-link"
          disabled={busy}
          onClick={onBack}
        >
          Back to cycle
        </button>
      )}
      {showDetails && (
        <button
          type="button"
          className="cycle-link"
          disabled={busy}
          onClick={onDetails}
        >
          Run details
        </button>
      )}
      <button
        type="button"
        className="cycle-link"
        disabled={busy}
        onClick={onAdvanced}
      >
        Advanced
      </button>
      {showRefresh && (
        <button type="button" className="cycle-link" onClick={onRefresh}>
          Refresh workflows
        </button>
      )}
      {project && (
        <span title={project.rootPath} className="cycle-target">
          Host · {projectLabel(project, projects)}
        </span>
      )}
    </div>
  );
}
