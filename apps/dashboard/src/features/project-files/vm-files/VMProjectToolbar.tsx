import { VMProjectSwitch } from '../../../shared/desktop/VMProjectSwitch';
import { VMProjectLocationDetails } from './VMProjectLocationDetails';
import { Button, IconButton } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import {
  openMachineInspectorTarget,
  openVMProjectTasks,
} from '../../../shared/desktop/app-launchers';
import type {
  VMProject,
  VMProjectBinding,
} from '../../../shared/domains/projects/vm-api';

export interface VMProjectToolbarProps {
  desktop: DesktopAPI;
  projectId: string;
  hostId: string;
  project?: VMProject;
  binding: VMProjectBinding | null;
  section: string;
  folder: string;
  windowInteractive?: boolean;
  interactive: boolean;
  unavailable: boolean;
  saving: boolean;
  composing: boolean;
  opening: boolean;
  machineName?: string;
  projectPath?: string;
  onOpenTerminal: () => void;
  onOpenCodex: () => void;
  onOpenMoreMenu: (rect: DOMRect) => void;
  onNavigateUp: () => void;
  onRefresh: () => void;
}

export function VMProjectToolbar({
  desktop,
  projectId,
  hostId,
  project,
  binding,
  section,
  folder,
  windowInteractive,
  interactive,
  unavailable,
  saving,
  composing,
  opening,
  projectPath,
  machineName,
  onOpenTerminal,
  onOpenCodex,
  onOpenMoreMenu,
  onNavigateUp,
  onRefresh,
}: VMProjectToolbarProps) {
  return (
    <div className="app-toolbar project-browser-toolbar">
      <VMProjectSwitch
        current="files"
        terminal={
          windowInteractive && projectPath && !opening
            ? onOpenTerminal
            : undefined
        }
        codex={
          windowInteractive && projectPath && !opening ? onOpenCodex : undefined
        }
      />
      <VMProjectLocationDetails
        folder={folder}
        projectPath={projectPath}
        id={projectId}
        hostId={hostId}
        project={project}
        binding={binding}
      />
      <div
        className="project-browser-actions"
        role="group"
        aria-label="VM project actions"
      >
        <Button
          disabled={!windowInteractive}
          onClick={() =>
            openVMProjectTasks(desktop, {
              hostId,
              projectId,
              title: `Tasks · ${project?.name || 'VM project'}`,
            })
          }
        >
          Tasks
        </Button>
        {binding && (
          <Button
            disabled={!windowInteractive}
            onClick={() =>
              openMachineInspectorTarget(desktop, {
                hostId: binding.hostId,
                machineId: binding.machineId,
                title: `${machineName || binding.machineId} — Inspector`,
              })
            }
          >
            VM Inspector
          </Button>
        )}
        <IconButton
          icon="more"
          label="More VM project actions"
          aria-haspopup="menu"
          onClick={(event) => {
            if (!windowInteractive) return;
            event.currentTarget.focus({ preventScroll: true });
            onOpenMoreMenu(event.currentTarget.getBoundingClientRect());
          }}
        />
      </div>
      <div
        className="project-browser-navigation"
        role="group"
        aria-label="Project navigation"
        hidden={section !== 'files'}
        inert={!interactive}
      >
        <IconButton
          icon="up"
          label="Up"
          disabled={!folder || saving || composing || !interactive}
          onClick={onNavigateUp}
        />
        <IconButton
          icon="refresh"
          label="Refresh directory"
          disabled={unavailable || !interactive}
          onClick={onRefresh}
        />
      </div>
    </div>
  );
}
