import { useState } from 'react';
import { Button, Select } from '@cofy-x/axv-nextstep';
import { desktopDatabase } from '../../shared/api/desktop';
import { projectsAPI } from '../../shared/domains/projects/api';
import type { Project } from '../../shared/domains/projects/api';
import { HostProjectForm } from '../../shared/domains/projects/HostProjectForm';
import { projectLabel } from '../../shared/domains/projects/presentation';
import { CycleIcon, Glyph } from './CycleIcon';
import type { useOperation } from './common';

export function CycleProject({
  projects,
  project,
  busy,
  select,
  settings,
}: {
  projects: Project[];
  project?: Project;
  busy: boolean;
  select: (id: string) => void;
  settings?: () => void;
}) {
  return (
    <div className="cycle-project">
      <CycleIcon name="folder" />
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
}: {
  hasProjects: boolean;
  busy: boolean;
  execute: ReturnType<typeof useOperation>['execute'];
  resetError: () => void;
  registered: (project: Project) => void;
}) {
  const [root, setRoot] = useState('');

  function open() {
    execute('Opening host folder…', async (signal) => {
      const { project } = await projectsAPI.register(root);
      desktopDatabase.assertUnchanged();
      if (!signal.aborted) registered(project);
    });
  }

  return (
    <div className="cycle-registration">
      <h2>{hasProjects ? 'Open another project' : 'Open a project'}</h2>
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
