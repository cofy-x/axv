import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Field, Select } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { RequestIdentity } from '../../../shared/api/request-identity';
import { usePageVisibility } from '../../../shared/desktop/usePageVisibility';
import { useDraftNamespace } from '../../../shared/drafts/context';
import { vmProjectsAPI } from '../../../shared/domains/projects/vm-api';
import type { VMProject } from '../../../shared/domains/projects/vm-api';
import { VMProjectInitialize } from './VMProjectInitialize';
import {
  canOpenVMProjectVolume,
  sameVMProjectVolume,
  vmProjectVolumeScope,
} from '../../../shared/domains/machines/vm-project-volume';
import type { VMProjectVolumeScope } from '../../../shared/domains/machines/vm-project-volume';
import {
  createVMProjectPoller,
  isScopedVMBooting,
  shortResourceId,
} from './vm-project-launcher-poller';
import type { Inventory } from './vm-project-launcher-poller';
import { VMRegisteredProjectList } from './VMProjectLauncherSections';

export { createVMProjectPoller } from './vm-project-launcher-poller';

export function VMProjectLauncher({
  desktop,
  window,
  visible,
  interactive,
}: AppWindowProps) {
  const { hostId, machineId, vmProjectVolumeId } = window.params;
  const scope = useMemo(
    () => vmProjectVolumeScope({ hostId, machineId, vmProjectVolumeId }),
    [hostId, machineId, vmProjectVolumeId],
  );
  const pageVisible = usePageVisibility();
  const active =
    pageVisible && visible !== false && desktop.activeWindowId === window.id;
  const canInteract = !!interactive;
  const [selection, setSelection] = useState(scope);
  const [root, setRoot] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [removingId, setRemovingId] = useState('');
  const [error, setError] = useState('');
  const { databaseId, clientId } = useDraftNamespace();
  const [mode, setMode] = useState<'open' | 'create' | 'clone'>(() => {
    const requested = window.params.initialMode;
    if (requested === 'create' || requested === 'clone' || requested === 'open')
      return requested;
    if (scope) return 'open';
    try {
      return localStorage.getItem(
        JSON.stringify(['axv-vm-project-initialization', databaseId, clientId]),
      )
        ? 'create'
        : 'open';
    } catch {
      return 'create';
    }
  });
  const requests = useRef(new RequestIdentity(`${databaseId}:vm-projects`));
  const mounted = useRef(false);
  const latestDesktop = useRef(desktop);
  latestDesktop.current = desktop;
  const canOpen = useRef(active && canInteract);
  canOpen.current = active && canInteract;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [inventory, setInventory] = useState<{
    scope?: VMProjectVolumeScope;
    data?: Inventory;
    pending: boolean;
    error?: string;
  }>({ pending: true });
  const poller = useMemo(
    () =>
      createVMProjectPoller(scope, {
        onStart: () =>
          setInventory((previous) => ({
            scope,
            data: previous.data,
            pending: true,
          })),
        onData: (data) => setInventory({ scope, data, pending: false }),
        onError: (error) =>
          setInventory((previous) => ({ ...previous, pending: false, error })),
      }),
    [scope],
  );
  useLayoutEffect(() => {
    if (!active) {
      // Keep the last inventory on screen, but recheck before enabling actions.
      setInventory((previous) =>
        previous.pending ? previous : { ...previous, pending: true },
      );
      return;
    }
    poller.start();
    return () => poller.stop();
  }, [active, poller]);
  const refresh = () => poller.refresh();
  const data = inventory.data;
  const pending = inventory.pending || inventory.scope !== scope;
  const verified = active && canInteract && !pending && !inventory.error;
  const eligible = data?.volumes.flatMap((volume) => {
    const machine = data.machines.find(
      (item) => item.id === volume.machineId && item.hostId === data.hostId,
    );
    if (!machine || !canOpenVMProjectVolume(machine, volume)) return [];
    if (
      scope &&
      (volume.id !== scope.volumeId || machine.id !== scope.machineId)
    )
      return [];
    if (
      mode !== 'open' &&
      (!machine.guestCapabilities?.includes('project-tasks') ||
        !machine.guestCapabilities.includes('project-initialization'))
    )
      return [];
    return [{ volume, machine }];
  });
  const selected =
    selection && data?.hostId === selection.hostId
      ? eligible?.find(
          ({ volume, machine }) =>
            volume.id === selection.volumeId &&
            machine.id === selection.machineId,
        )
      : undefined;
  const scopedMachine =
    scope && data?.hostId === scope.hostId
      ? data.machines.find((item) => item.id === scope.machineId)
      : undefined;
  const scopedBooting = !!data && isScopedVMBooting(data, scope);

  const projects = data?.projects.filter(
    (item) =>
      item.hostId === data.hostId &&
      (!scope || item.volumeId === scope.volumeId),
  );

  function open(project: VMProject) {
    const desktop = latestDesktop.current;
    const existing =
      scope &&
      desktop.windows.find(
        ({ appId, params }) =>
          appId === 'project-files' &&
          params.hostId === project.hostId &&
          params.vmProjectId === project.id,
      );
    if (
      scope &&
      existing &&
      !sameVMProjectVolume(scope, vmProjectVolumeScope(existing.params))
    ) {
      void desktop
        .dialog({
          title: 'Project already open',
          message:
            'To open the project for this VM, close its existing Project Files window first.',
          buttons: [
            { label: 'Cancel', value: 'cancel', cancel: true },
            { label: 'Show Window', value: 'show', default: true },
          ],
        })
        .then((answer) => {
          if (mounted.current && answer?.button === 'show')
            desktop.focusWindow(existing.id);
        });
      return;
    }
    desktop.openApp(
      'project-files',
      {
        vmProjectId: project.id,
        hostId: project.hostId,
        ...(scope && {
          machineId: scope.machineId,
          vmProjectVolumeId: scope.volumeId,
        }),
      },
      { title: `VM · ${project.name}` },
    );
  }

  async function register(overrideRoot?: string) {
    if (!data || !selected || busy || !verified) return;
    const { volume, machine } = selected;
    const targetRoot = overrideRoot !== undefined ? overrideRoot : root;
    const targetName = overrideRoot !== undefined ? '' : name.trim();
    setBusy(true);
    setError('');
    try {
      const values = {
        volumeId: volume.id,
        volumeRevision: volume.revision,
        machineId: machine.id,
        root: targetRoot,
        ...(targetName ? { name: targetName } : {}),
      };
      const requestId = requests.current.for({
        hostId: data.hostId,
        ...values,
      });
      const { project } = await vmProjectsAPI.register(data.hostId, {
        ...values,
        requestId,
      });
      if (project.hostId !== data.hostId || project.volumeId !== volume.id)
        throw new Error(
          'The project receipt does not match the original volume.',
        );
      if (!mounted.current) return;
      if (!requests.current.complete(requestId))
        setError('Project saved. Its retry identity could not be cleared.');
      refresh();
      if (canOpen.current) open(project);
    } catch (error) {
      if (mounted.current)
        setError(error instanceof Error ? error.message : String(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function removeProject(project: VMProject) {
    if (!data || busy || removingId || !verified) return;
    const answer = await desktop.dialog({
      title: 'Remove VM project?',
      message: `Remove project registration “${project.name}” from AXV? Files on the project volume remain on disk; detached volumes can then be deleted in Virtual Machines → Volumes.`,
      buttons: [
        { label: 'Cancel', value: 'cancel', default: true, cancel: true },
        { label: 'Remove', value: 'remove' },
      ],
    });
    if (answer?.button !== 'remove') return;
    setRemovingId(project.id);
    setError('');
    try {
      await vmProjectsAPI.delete(
        project.id,
        project.hostId,
        crypto.randomUUID(),
        project.revision,
      );
      if (mounted.current) refresh();
    } catch (error) {
      if (mounted.current)
        setError(error instanceof Error ? error.message : String(error));
    } finally {
      if (mounted.current) setRemovingId('');
    }
  }

  return (
    <section className="vm-project-launcher" aria-label="VM projects">
      <VMRegisteredProjectList
        desktop={desktop}
        scope={scope}
        data={data}
        projects={projects}
        selected={selected}
        scopedMachine={scopedMachine}
        scopedBooting={scopedBooting}
        pending={pending}
        busy={busy}
        active={active}
        canInteract={canInteract}
        verified={verified}
        removingId={removingId}
        mode={mode}
        inventoryError={inventory.error}
        actionError={error}
        eligibleCount={eligible?.length}
        onRefresh={refresh}
        onOpen={open}
        onRemove={(project) => void removeProject(project)}
        onRegisterRoot={() => void register('')}
      />
      <div className="project-launcher-card" hidden={!data}>
        <form
          className="project-register-form"
          aria-label="VM project setup"
          aria-busy={pending || undefined}
          onSubmit={(event) => {
            event.preventDefault();
            if (mode === 'open') void register();
          }}
        >
          <div className="project-setup-header">
            <h3>Add or open a project</h3>
            {scope && selected && (
              <span className="project-volume-badge">
                Volume:{' '}
                <strong className="project-register-volume">
                  {selected.volume.name}
                </strong>
              </span>
            )}
          </div>
          <div
            className={`project-register-fields${scope ? ' is-scoped' : ''}`}
          >
            <Select
              label="Project action"
              value={mode}
              disabled={busy || !canInteract}
              onChange={(event) =>
                setMode(event.target.value as 'open' | 'create' | 'clone')
              }
            >
              <option value="open">Open Folder</option>
              <option value="create">Create Project</option>
              <option value="clone">Clone Repository</option>
            </Select>
            {!scope && (
              <Select
                label="Project volume"
                value={selected?.volume.id || ''}
                disabled={busy || !canInteract}
                onChange={(event) => {
                  const choice = eligible?.find(
                    ({ volume }) => volume.id === event.target.value,
                  );
                  setSelection(
                    choice
                      ? {
                          hostId: choice.machine.hostId,
                          machineId: choice.machine.id,
                          volumeId: choice.volume.id,
                        }
                      : undefined,
                  );
                }}
              >
                <option value="">Choose a ready volume</option>
                {eligible?.map(({ volume, machine }) => (
                  <option key={volume.id} value={volume.id}>
                    {volume.name} · {machine.spec.name} ·{' '}
                    {shortResourceId(volume.id)}
                  </option>
                ))}
              </Select>
            )}
            {mode === 'open' && (
              <>
                <Field
                  label="Directory"
                  value={root}
                  placeholder="Blank for volume root"
                  disabled={busy || !canInteract}
                  onChange={(event) => setRoot(event.target.value)}
                />
                <Field
                  label="Project name"
                  value={name}
                  placeholder="Optional"
                  disabled={busy || !canInteract}
                  onChange={(event) => setName(event.target.value)}
                />
              </>
            )}
          </div>
          {mode === 'open' && (
            <div className="project-register-actions">
              <Button
                type="submit"
                disabled={!selected || busy || !verified}
                primary={!(scope && projects && projects.length === 0)}
              >
                {busy ? 'Opening…' : 'Open'}
              </Button>
            </div>
          )}
        </form>
        <VMProjectInitialize
          desktop={desktop}
          interactive={active && canInteract}
          inventoryAvailable={!!data}
          mode={mode}
          scoped={!!scope}
          target={
            selected && verified
              ? {
                  hostId: selected.machine.hostId,
                  volumeId: selected.volume.id,
                  volumeRevision: selected.volume.revision,
                  machineId: selected.machine.id,
                  machineName: selected.machine.spec.name,
                  label:
                    selected.volume.name === selected.machine.spec.name
                      ? `VM: ${selected.machine.spec.name}`
                      : `${selected.volume.name} · ${selected.machine.spec.name}`,
                }
              : null
          }
          onCreated={refresh}
        />
      </div>
      {error && (
        <p className="project-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
