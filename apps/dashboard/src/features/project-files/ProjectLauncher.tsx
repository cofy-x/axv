import './project-files.css';
import { desktopDatabase } from '../../shared/api/desktop';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, IconButton, PixelIcon, Tabs } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { useDesktopResource as useResource } from '../../shared/api/useDesktopResource';
import { openHostProject } from '../../shared/desktop/app-launchers';
import { projectsAPI } from '../../shared/domains/projects/api';
import { projectLabel } from '../../shared/domains/projects/presentation';
import { HostProjectForm } from '../../shared/domains/projects/HostProjectForm';
import { VMProjectLauncherView } from './VMProjectWindows';

export function ProjectLauncher(props: AppWindowProps) {
  const { desktop, interactive } = props;
  const [location, setLocation] = useState<'host' | 'vm'>(() =>
    props.window.params.projectLocation === 'vm' ? 'vm' : 'host',
  );
  const [root, setRoot] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(() => projectsAPI.list(), []);
  const result = useResource(`projects:${refresh}`, load);
  const projects = result.data?.projects;
  const mounted = useRef(false);
  const hostInteractive = interactive && location === 'host';

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function register() {
    if (busy || !hostInteractive) return;
    setBusy(true);
    setError('');
    try {
      const { project } = await projectsAPI.register(root);
      desktopDatabase.assertUnchanged();
      if (!mounted.current) return;
      const projects = [
        ...(result.data?.projects || []).filter(
          (item) => item.id !== project.id,
        ),
        project,
      ];
      setRefresh((value) => value + 1);
      openHostProject(desktop, {
        projectId: project.id,
        title: projectLabel(project, projects),
      });
    } catch (error) {
      if (mounted.current)
        setError(error instanceof Error ? error.message : String(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <div className="project-launcher app-pad">
      <Tabs
        label="Project location"
        value={location}
        onChange={(value) => setLocation(value === 'vm' ? 'vm' : 'host')}
        tabs={[
          { id: 'host', label: 'Host', disabled: !interactive },
          { id: 'vm', label: 'VM', disabled: !interactive },
        ]}
      >
        <section
          className="project-launcher-pane"
          aria-label="Host projects"
          hidden={location !== 'host'}
          inert={!hostInteractive}
        >
          <div className="project-launcher-heading">
            <h2>Projects</h2>
            <IconButton
              icon="refresh"
              label="Refresh host projects"
              disabled={!hostInteractive || busy}
              onClick={() => setRefresh((value) => value + 1)}
            />
          </div>
          {result.error && result.error !== error && (
            <p role="alert">{result.error}</p>
          )}
          {!projects && !result.error && <p role="status">Loading projects…</p>}
          {projects &&
            (projects.length > 0 ? (
              <ul
                className="project-list"
                role="list"
                aria-label="Registered host projects"
              >
                {projects.map((project) => {
                  const label = projectLabel(project, projects);
                  return (
                    <li key={project.id}>
                      <Button
                        disabled={!hostInteractive}
                        onClick={() =>
                          openHostProject(desktop, {
                            projectId: project.id,
                            title: label,
                          })
                        }
                      >
                        <strong>{label}</strong>
                        <small>{project.rootPath}</small>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="app-empty-state project-list-empty">
                <PixelIcon name="folder" size={28} />
                <div>
                  <strong>No host projects yet</strong>
                  <p>
                    Enter an absolute directory path below or click Choose
                    Folder to browse files.
                  </p>
                </div>
              </div>
            ))}
          <HostProjectForm
            root={root}
            setRoot={setRoot}
            busy={busy}
            disabled={!hostInteractive}
            onOpen={() => void register()}
          />
          {error && <p role="alert">{error}</p>}
        </section>
        <div
          className="project-launcher-pane"
          hidden={location !== 'vm'}
          inert={!interactive || location !== 'vm'}
        >
          <VMProjectLauncherView
            {...props}
            visible={props.visible !== false && location === 'vm'}
            interactive={interactive && location === 'vm'}
          />
        </div>
      </Tabs>
    </div>
  );
}
