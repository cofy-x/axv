import type { MutableRefObject } from 'react';
import { IconButton, PixelIcon } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { Project } from '../../shared/domains/projects/api';
import {
  openCodexHostFolder,
  openTerminalWindow,
  openWorkflows,
} from '../../shared/desktop/app-launchers';

interface HostProjectToolbarProps {
  desktop: DesktopAPI;
  windowId: string;
  projectId: string;
  project?: Project;
  folder: string;
  file: string;
  downloading: boolean;
  mounted: MutableRefObject<boolean>;
  onNavigateUp: () => void;
  onRefresh: () => void;
  onDownload: (path: string) => void;
}

export function HostProjectToolbar({
  desktop,
  windowId,
  projectId,
  project,
  folder,
  file,
  downloading,
  mounted,
  onNavigateUp,
  onRefresh,
  onDownload,
}: HostProjectToolbarProps) {
  return (
    <div className="app-toolbar host-project-toolbar">
      <div
        className="project-browser-navigation"
        role="group"
        aria-label="Project navigation"
      >
        <IconButton
          icon="up"
          label="Up"
          disabled={!folder}
          onClick={onNavigateUp}
        />
        <IconButton icon="refresh" label="Refresh" onClick={onRefresh} />
      </div>
      <details className="project-location">
        <summary className="ns-disclosure" title={folder || 'Project root'}>
          <strong>Host</strong>
          <PixelIcon name="folder" size={16} />
          <span>{folder || 'Project root'}</span>
          <span className="visually-hidden">Project details</span>
        </summary>
        <dl className="info-list">
          {project && (
            <>
              <dt>Project name</dt>
              <dd>{project.name}</dd>
            </>
          )}
          <dt>Project directory</dt>
          <dd>
            <code>{project?.rootPath || 'Loading project…'}</code>
          </dd>
          <dt>Current folder</dt>
          <dd>
            <code>{folder || 'Project root'}</code>
          </dd>
          <dt>Registered project</dt>
          <dd>
            <code>{projectId}</code>
          </dd>
        </dl>
      </details>
      <div
        className="project-browser-actions"
        role="group"
        aria-label="Project actions"
      >
        <IconButton
          icon="more"
          label="More project actions"
          aria-haspopup="menu"
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            const rect = event.currentTarget.getBoundingClientRect();
            const rootPath = project?.rootPath;
            const activeDirectory = rootPath
              ? folder
                ? `${rootPath.replace(/\/+$/, '')}/${folder}`
                : rootPath
              : undefined;
            desktop.contextMenu(
              [
                ...(activeDirectory
                  ? [
                      {
                        label: 'Open in Terminal',
                        action: () =>
                          openTerminalWindow(desktop, activeDirectory),
                      },
                      {
                        label: 'Open in Codex',
                        action: () =>
                          openCodexHostFolder(desktop, activeDirectory),
                      },
                      {
                        label: 'Project Workflows',
                        action: () => openWorkflows(desktop, { projectId }),
                      },
                      { separator: true },
                    ]
                  : []),
                ...(file
                  ? [
                      {
                        label: downloading ? 'Downloading…' : 'Download',
                        disabled: downloading,
                        action: () => onDownload(file),
                      },
                      { separator: true },
                    ]
                  : []),
                {
                  label: 'Projects',
                  action: () => {
                    if (mounted.current) desktop.openApp('project-files');
                  },
                },
              ],
              { x: rect.left, y: rect.bottom },
              {
                title: file.split('/').pop() || 'Project actions',
                ownerWindowId: windowId,
              },
            );
          }}
        />
      </div>
    </div>
  );
}
