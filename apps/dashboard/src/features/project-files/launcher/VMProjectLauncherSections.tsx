import { Button, IconButton } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { Machine, Volume } from '../../../shared/domains/machines/api';
import { openMachineInspector } from '../../../shared/desktop/app-launchers';
import type { VMProject } from '../../../shared/domains/projects/vm-api';
import type { VMProjectVolumeScope } from '../../../shared/domains/machines/vm-project-volume';
import { shortResourceId } from './vm-project-launcher-poller';
import type { Inventory } from './vm-project-launcher-poller';

export function VMRegisteredProjectList({
  desktop,
  scope,
  data,
  projects,
  selected,
  scopedMachine,
  scopedBooting,
  pending,
  busy,
  active,
  canInteract,
  verified,
  removingId,
  mode,
  inventoryError,
  actionError,
  eligibleCount,
  onRefresh,
  onOpen,
  onRemove,
  onRegisterRoot,
}: {
  desktop: DesktopAPI;
  scope?: VMProjectVolumeScope;
  data?: Inventory;
  projects?: VMProject[];
  selected?: { volume: Volume; machine: Machine };
  scopedMachine?: Machine;
  scopedBooting: boolean;
  pending: boolean;
  busy: boolean;
  active: boolean;
  canInteract: boolean;
  verified: boolean;
  removingId: string;
  mode: 'open' | 'create' | 'clone';
  inventoryError?: string;
  actionError: string;
  eligibleCount?: number;
  onRefresh: () => void;
  onOpen: (project: VMProject) => void;
  onRemove: (project: VMProject) => void;
  onRegisterRoot: () => void;
}) {
  return (
    <div className="project-launcher-card">
      <div className="project-launcher-heading">
        <h2>Projects</h2>
        <IconButton
          icon="refresh"
          label="Refresh VM projects"
          disabled={busy || !active || !canInteract || pending}
          onClick={onRefresh}
        />
      </div>
      {!data && !inventoryError && <p role="status">Loading VM projects…</p>}
      {inventoryError && inventoryError !== actionError && (
        <p className="project-error" role="alert">
          {inventoryError}
        </p>
      )}
      {projects &&
        (projects.length > 0 ? (
          <ul
            className="project-list"
            role="list"
            aria-label="Registered VM projects"
          >
            {projects.map((project) => {
              const projectVolume = data?.volumes.find(
                (item) => item.id === project.volumeId,
              );
              return (
                <li key={project.id} className="project-list-row">
                  <Button
                    className="project-list-open"
                    disabled={!verified || (!!scope && !selected)}
                    onClick={() => onOpen(project)}
                  >
                    <strong>
                      {project.root === ''
                        ? `Volume workspace · ${project.name}`
                        : project.name}{' '}
                      <span className="project-list-id">
                        · {shortResourceId(project.id)}
                      </span>
                    </strong>
                    <small>
                      {projectVolume
                        ? `${projectVolume.name} · ${shortResourceId(project.volumeId)}`
                        : `Volume ${shortResourceId(project.volumeId)}`}{' '}
                      / {project.root || 'Volume root'}
                    </small>
                  </Button>
                  <Button
                    className="project-list-remove"
                    disabled={!verified || busy || !!removingId}
                    aria-label={`Remove ${project.name}`}
                    onClick={() => onRemove(project)}
                  >
                    {removingId === project.id ? 'Removing…' : 'Remove'}
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="project-list-empty">No VM projects yet.</p>
        ))}
      {data && !pending && !inventoryError && eligibleCount === 0 && (
        <p
          className="project-launcher-notice"
          role={scopedBooting ? 'status' : undefined}
        >
          {scopedBooting && scopedMachine
            ? `Waiting for VM “${scopedMachine.spec.name}” to finish starting and connect its guest service… Project actions unlock automatically once ready.`
            : scope
              ? 'The original VM project volume is unavailable.'
              : `No ready retained volumes are attached to a running VM with project file access${mode !== 'open' ? ' and persistent task support' : ''}.`}
        </p>
      )}
      {(inventoryError || (!pending && eligibleCount === 0)) && (
        <div className="project-launcher-fallback">
          {scopedBooting && scopedMachine ? (
            <Button
              disabled={!canInteract}
              onClick={() => openMachineInspector(desktop, scopedMachine)}
            >
              Open VM Inspector
            </Button>
          ) : (
            <>
              {!scope && !inventoryError && (
                <Button
                  primary
                  disabled={!canInteract}
                  onClick={() => desktop.openApp('machine-create')}
                >
                  New VM
                </Button>
              )}
              <Button
                disabled={!canInteract}
                onClick={() => desktop.openApp('machines')}
              >
                Open Virtual Machines
              </Button>
            </>
          )}
        </div>
      )}
      {scope && selected && projects && projects.length === 0 && (
        <div className="project-register-actions project-workspace-quick">
          <Button primary disabled={busy || !verified} onClick={onRegisterRoot}>
            {busy ? 'Opening…' : 'Open Volume Workspace'}
          </Button>
        </div>
      )}
    </div>
  );
}
