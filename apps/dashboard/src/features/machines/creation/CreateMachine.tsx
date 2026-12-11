import { useEffect, useReducer, useRef, useState } from 'react';
import {
  Button,
  Checkbox,
  Field,
  IconButton,
  Select,
} from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { machinesApi } from '../../../shared/domains/machines/api';
import type {
  ComputeBinding,
  MachineSpec,
} from '../../../shared/domains/machines/api';
import {
  creationDefaults,
  creationImages,
  integer,
  machineNameError,
  normalizeMachineName,
} from '../../../shared/domains/machines/form-state';
import {
  OperationRequest,
  operationError,
} from '../../../shared/domains/machines/operation-requests';
import { useCompute } from '../useCompute';
import { computeStore } from '../../../shared/domains/machines/compute-store';
import { RequestDetails } from '../OperationFeedback';
import { openMachineInspector } from '../../../shared/desktop/app-launchers';
import { imageTerminalSummary } from '../../../shared/domains/machines/presentation';
import { volumeAvailableForMachine } from '../../../shared/domains/machines/volume-policy';
import {
  createMachineFormReducer,
  initialCreateMachineFormState,
} from './create-machine-state';

export function CreateMachine({ desktop, window, visible }: AppWindowProps) {
  const { setTitle } = desktop;
  const data = useCompute(visible);
  const [state, dispatch] = useReducer(
    createMachineFormReducer,
    initialCreateMachineFormState,
  );
  const {
    name,
    binding,
    imageId,
    kind,
    cpus,
    memoryMiB,
    diskGiB,
    projectGiB,
    volumeId,
    retainVolume,
    ttl,
    startByDefault,
    afterCreate,
    busy,
    error,
  } = state;
  const initializedDefaults = useRef('');
  const initializedImage = useRef(false);
  const [requests] = useState(
    () =>
      new OperationRequest(
        (
          input: { spec: MachineSpec; start: boolean; binding: ComputeBinding },
          id,
        ) => machinesApi.create(input.spec, input.start, id, input.binding),
      ),
  );
  useEffect(() => setTitle(window.id, 'New VM'), [setTitle, window.id]);
  useEffect(() => {
    const defaults = creationDefaults(data.info);
    if (!defaults || !data.info?.hostId || data.error) return;
    if (
      initializedDefaults.current &&
      initializedDefaults.current !== data.info.hostId
    )
      return;
    if (!initializedDefaults.current) {
      initializedDefaults.current = data.info.hostId;
      dispatch({ type: 'initDefaults', hostId: data.info.hostId, defaults });
    }
    if (!initializedImage.current && defaults.spec.imageId) {
      initializedImage.current = true;
      dispatch({
        type: 'initImage',
        imageId: defaults.spec.imageId,
        minDiskGiB: defaults.spec.resources.diskGiB,
      });
    }
  }, [data.info, data.error]);

  const images = creationImages(data.info);
  const image = images.find((item) => item.id === imageId);
  const supportsProjectSetup =
    retainVolume &&
    !!image?.guest?.capabilities?.includes('project-files') &&
    !!image?.guest?.capabilities?.includes('project-initialization');
  const effectiveAfterCreate = supportsProjectSetup ? afterCreate : 'inspector';
  const showImagePicker = images.length > 1 || (images.length > 0 && !image);
  const volume = data.volumes.find((item) => item.id === volumeId);
  const availableVolumes = data.volumes.filter((item) =>
    volumeAvailableForMachine(item, image?.provider, kind, data.operations),
  );
  const selectedVolumeAvailable =
    !volumeId || availableVolumes.some((item) => item.id === volumeId);
  const selectedVolumeChanged =
    !!volume &&
    (volume.sizeGiB !== Number(projectGiB) || volume.retain !== retainVolume);
  const minimumRoot = Math.max(2, image?.minRootGiB || 2);
  const capacity = data.info?.capacity;
  const hostChanged = !!binding && binding.hostId !== data.info?.hostId;
  const unavailable =
    (hostChanged
      ? 'The VM host changed. This draft belongs to the original host. Reopen New VM to create on the current host.'
      : '') ||
    data.error ||
    (!data.info
      ? 'Checking the host…'
      : !data.info.configured
        ? data.info.reason || 'Configure the host before creating a VM.'
        : !data.info.defaults
          ? 'The host did not provide VM creation defaults. Update the host service.'
          : !image
            ? imageId && images.length
              ? 'The selected image is no longer available. Choose another image.'
              : 'An available provider and a compatible image are required.'
            : '');
  const nameValidation = machineNameError(name, data.machines);
  const advancedValidation = !integer(cpus, 1, capacity?.cpus)
    ? 'Enter a whole CPU count within the host capacity.'
    : !integer(memoryMiB, 128, capacity?.memoryMiB)
      ? 'Enter memory of at least 128 MiB within the host capacity.'
      : !integer(diskGiB, minimumRoot, capacity?.diskGiB)
        ? `Root disk must be at least ${minimumRoot} GiB and within the host capacity.`
        : !integer(projectGiB, 1, capacity?.diskGiB)
          ? 'Enter a project disk size within the host capacity.'
          : kind === 'task' && !integer(ttl, 1, 43200)
            ? 'Task leases must be 1–43,200 whole minutes.'
            : !selectedVolumeAvailable
              ? 'The selected volume is no longer available for attachment. Choose another volume.'
              : selectedVolumeChanged
                ? 'The selected volume changed. Review and use its current settings before creating the VM.'
                : '';
  const validation = nameValidation || advancedValidation;
  const unresolved = !!requests.pending;
  const locked =
    busy || unresolved || hostChanged || !binding || !data.info?.defaults;

  async function submit(start: boolean, retry = false) {
    if (!binding || hostChanged || data.error) return;
    const latest = computeStore.getSnapshot();
    if (latest.error || latest.info?.hostId !== binding.hostId) return;
    if (!retry && (unavailable || validation || !image)) return;
    dispatch({ type: 'submitStart' });
    try {
      const result = retry
        ? await requests.retry()
        : await requests.submit(
            {
              spec: {
                name: normalizeMachineName(name),
                imageId: image!.id,
                provider: image!.provider,
                kind,
                resources: {
                  cpus: Number(cpus),
                  memoryMiB: Number(memoryMiB),
                  diskGiB: Number(diskGiB),
                },
                projectGiB: Number(projectGiB),
                retainVolume,
                ...(volumeId ? { volumeId } : {}),
                ...(kind === 'task' ? { ttlSeconds: Number(ttl) * 60 } : {}),
              },
              start,
              binding,
            },
            `Create “${normalizeMachineName(name)}”`,
          );
      computeStore.receiveMachineOperation(result.machine, result.operation);
      if (
        start &&
        effectiveAfterCreate !== 'inspector' &&
        result.machine.spec.volumeId
      ) {
        desktop.openApp(
          'project-files',
          {
            hostId: result.machine.hostId,
            machineId: result.machine.id,
            vmProjectVolumeId: result.machine.spec.volumeId,
            initialMode: effectiveAfterCreate,
          },
          { title: `${result.machine.spec.name} — Project Setup` },
        );
      } else {
        openMachineInspector(desktop, result.machine);
      }
      await desktop.closeWindow(window.id);
    } catch (failure) {
      dispatch({ type: 'submitError', error: operationError(failure) });
    } finally {
      dispatch({ type: 'submitDone' });
    }
  }

  return (
    <div className="machines-app">
      <form
        className="machines-create-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(startByDefault);
        }}
      >
        <div className="app-pad machines-form machines-scroll machines-create-body">
          <div className="machines-create-card">
            <div className="machines-create-identity">
              <Field
                label="Name"
                value={name}
                required
                maxLength={80}
                disabled={locked}
                onChange={(event) =>
                  dispatch({ type: 'setName', name: event.target.value })
                }
              />
              <Select
                label="VM type"
                disabled={locked}
                value={kind}
                onChange={(event) => {
                  const next =
                    event.target.value === 'task' ? 'task' : 'development';
                  dispatch({
                    type: 'setKind',
                    kind: next,
                    taskRetainVolume: !!data.info?.defaults?.taskRetainVolume,
                  });
                }}
              >
                <option value="development">Development</option>
                <option value="task">Task</option>
              </Select>
            </div>
            {showImagePicker && (
              <Select
                label="Image"
                value={imageId}
                disabled={locked}
                onChange={(event) => {
                  const next = images.find(
                    (item) => item.id === event.target.value,
                  );
                  dispatch({
                    type: 'setImage',
                    imageId: event.target.value,
                    image: next,
                  });
                }}
              >
                {!image && (
                  <option value={imageId}>
                    {imageId
                      ? 'Selected image unavailable'
                      : 'No configured images'}
                  </option>
                )}
                {images.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name || item.id}
                    {item.guestVersion ? ` · ${item.guestVersion}` : ''} ·{' '}
                    {item.provider} · {item.arch}
                  </option>
                ))}
              </Select>
            )}
            {supportsProjectSetup && (
              <Select
                label="After creation"
                value={effectiveAfterCreate}
                disabled={locked}
                onChange={(event) =>
                  dispatch({
                    type: 'setAfterCreate',
                    afterCreate: event.target.value as
                      'inspector' | 'create' | 'clone',
                  })
                }
              >
                <option value="inspector">Open VM Inspector</option>
                <option value="create">Create a new project</option>
                <option value="clone">Clone a Git repository</option>
              </Select>
            )}
            {binding && (
              <dl className="info-list machines-create-summary">
                {!showImagePicker && image && (
                  <>
                    <dt>Image</dt>
                    <dd>{image.name || image.id}</dd>
                  </>
                )}
                {image && (
                  <>
                    <dt>Terminal</dt>
                    <dd>{imageTerminalSummary(image)}</dd>
                  </>
                )}
                <dt>Resources</dt>
                <dd>
                  {cpus || '—'} CPU · {memoryMiB || '—'} MiB memory
                </dd>
                <dt>Storage</dt>
                <dd>
                  {diskGiB || '—'} GiB root · {projectGiB || '—'} GiB{' '}
                  {retainVolume ? 'retained' : 'temporary'} project volume
                  {volume && ` · ${volume.name}`}
                </dd>
                {kind === 'task' && (
                  <>
                    <dt>Auto-delete</dt>
                    <dd>After {ttl || '—'} minutes, even while running</dd>
                  </>
                )}
              </dl>
            )}
          </div>
          <details className="machines-create-advanced">
            <summary className="ns-disclosure">Advanced</summary>
            <div className="machines-create-settings">
              {kind === 'task' && (
                <Field
                  label="Auto-delete after (minutes)"
                  type="number"
                  min={1}
                  max={43200}
                  disabled={locked}
                  required
                  value={ttl}
                  onChange={(event) =>
                    dispatch({
                      type: 'setField',
                      field: 'ttl',
                      value: event.target.value,
                    })
                  }
                />
              )}
              <fieldset disabled={locked}>
                <legend>Resources</legend>
                <div className="machines-resource-fields">
                  <Field
                    label="CPUs"
                    type="number"
                    min={1}
                    max={capacity?.cpus}
                    value={cpus}
                    required
                    onChange={(event) =>
                      dispatch({
                        type: 'setField',
                        field: 'cpus',
                        value: event.target.value,
                      })
                    }
                  />
                  <Field
                    label="Memory (MiB)"
                    type="number"
                    min={128}
                    max={capacity?.memoryMiB}
                    value={memoryMiB}
                    required
                    onChange={(event) =>
                      dispatch({
                        type: 'setField',
                        field: 'memoryMiB',
                        value: event.target.value,
                      })
                    }
                  />
                  <Field
                    label="Root disk (GiB)"
                    type="number"
                    min={minimumRoot}
                    max={capacity?.diskGiB}
                    value={diskGiB}
                    required
                    onChange={(event) =>
                      dispatch({
                        type: 'setField',
                        field: 'diskGiB',
                        value: event.target.value,
                      })
                    }
                  />
                </div>
              </fieldset>
              <fieldset disabled={locked}>
                <legend>Project storage</legend>
                <Select
                  label="Project volume"
                  value={volumeId}
                  onChange={(event) => {
                    const next = data.volumes.find(
                      (item) => item.id === event.target.value,
                    );
                    dispatch({
                      type: 'setVolume',
                      volumeId: event.target.value,
                      volume: next,
                    });
                  }}
                >
                  <option value="">New project volume</option>
                  {volumeId && !selectedVolumeAvailable && (
                    <option value={volumeId}>
                      {volume?.name || volumeId} · unavailable
                    </option>
                  )}
                  {!!availableVolumes.length && (
                    <optgroup label="Existing volumes">
                      {availableVolumes.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name || item.id} · {item.sizeGiB} GiB
                        </option>
                      ))}
                    </optgroup>
                  )}
                </Select>
                <Field
                  label="Project disk (GiB)"
                  type="number"
                  min={1}
                  max={capacity?.diskGiB}
                  disabled={!!volumeId}
                  value={projectGiB}
                  required
                  onChange={(event) =>
                    dispatch({
                      type: 'setField',
                      field: 'projectGiB',
                      value: event.target.value,
                    })
                  }
                />
                {kind === 'task' && !volumeId && (
                  <Checkbox
                    label="Keep project volume after VM deletion"
                    checked={retainVolume}
                    onChange={(event) =>
                      dispatch({
                        type: 'setRetainVolume',
                        retainVolume: event.target.checked,
                      })
                    }
                  />
                )}
                {selectedVolumeChanged && volume && (
                  <Button
                    onClick={() =>
                      dispatch({ type: 'applyVolumeCurrent', volume })
                    }
                  >
                    Use Current
                  </Button>
                )}
              </fieldset>
              <IconButton
                icon="refresh"
                label="Check Host"
                disabled={data.refreshing}
                onClick={data.refresh}
              />
            </div>
          </details>
        </div>
        <div className="machines-create-footer">
          {(unavailable || validation) && (
            <p className="machines-warning">
              {unavailable || validation}
              {!unavailable &&
                !nameValidation &&
                advancedValidation &&
                ' Review Advanced settings.'}
            </p>
          )}
          {error && (
            <p className="machines-error" role="alert">
              {error}
            </p>
          )}
          {requests.pending && !busy && (
            <>
              <p className="machines-warning">
                The response was interrupted. Retry the original request to find
                out whether this VM was created.
              </p>
              <RequestDetails
                requestId={requests.pending.requestId}
                hostId={requests.pending.input.binding.hostId}
              />
            </>
          )}
          <div className="machines-form-actions machines-create-actions">
            {unresolved && !busy ? (
              <Button
                disabled={hostChanged || !!data.error}
                onClick={() => void submit(startByDefault, true)}
              >
                Retry Original
              </Button>
            ) : (
              <>
                <Button
                  primary
                  type="submit"
                  disabled={locked || !!unavailable || !!validation}
                >
                  {busy
                    ? 'Creating…'
                    : startByDefault
                      ? 'Create & Start'
                      : 'Create stopped'}
                </Button>
                <Button
                  disabled={locked || !!unavailable || !!validation}
                  onClick={() => void submit(!startByDefault)}
                >
                  {startByDefault ? 'Create stopped' : 'Create & Start'}
                </Button>
              </>
            )}
            {data.error && (
              <Button disabled={data.refreshing} onClick={data.refresh}>
                Retry connection
              </Button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
