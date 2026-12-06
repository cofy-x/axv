import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { machinesApi } from '../../../shared/domains/machines/api';
import type {
  ComputeBinding,
  Operation,
  Volume,
} from '../../../shared/domains/machines/api';
import {
  integer,
  nameError,
  resourceBusy,
} from '../../../shared/domains/machines/form-state';
import { OperationFeedback, RequestDetails } from '../OperationFeedback';
import { computeStore } from '../../../shared/domains/machines/compute-store';
import {
  OperationRequest,
  operationError,
} from '../../../shared/domains/machines/operation-requests';
import type { useCompute } from '../useCompute';
import { volumeActionAllowed } from '../../../shared/domains/machines/volume-policy';
import type { VolumePolicyAction } from '../../../shared/domains/machines/volume-policy';
import { VolumeEditorForm } from './VolumeEditorForm';
import type { VolumeEditor } from './VolumeEditorForm';
import { VolumeInventoryTable } from './VolumeInventoryTable';
import { VolumeSelectionPanel } from './VolumeSelectionPanel';
import type { VolumeMenuAction } from './VolumeSelectionPanel';

type VolumeChange = Parameters<typeof machinesApi.volumeAction>[1];

type VolumeInput = { binding: ComputeBinding } & (
  | { kind: 'create'; spec: Parameters<typeof machinesApi.createVolume>[0] }
  | { kind: 'action'; volume: Volume; change: VolumeChange }
  | { kind: 'delete'; volume: Volume }
);

export function VolumeManager({
  data,
  desktop,
  windowId,
  visible,
  onShowActivity,
}: {
  data: ReturnType<typeof useCompute>;
  desktop: DesktopAPI;
  windowId: string;
  visible: boolean;
  onShowActivity?: (id: string) => void;
}) {
  const [selectedVolume, selectVolume] = useState<{
    id: string;
    hostId: string;
  }>();
  const [editor, setEditor] = useState<VolumeEditor>();
  const [attachId, setAttach] = useState('');
  const [attachment, setAttachment] = useState('');
  const attachmentId = useId();
  const reveal = useCallback((element: HTMLElement | null) => {
    element?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, []);
  const revealAttachment = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      reveal(element);
      element
        .querySelector<HTMLSelectElement>('select:not(:disabled)')
        ?.focus({ preventScroll: true });
    },
    [reveal],
  );
  const [busy, setBusy] = useState(false);
  const [lastChanges, setLastChanges] = useState<Record<string, VolumeChange>>(
    {},
  );
  const [error, setError] = useState('');
  const [accepted, setAccepted] = useState<{
    operation: Operation;
    label: string;
    hostId: string;
    deletedVolumeId?: string;
  }>();
  const currentOperation =
    accepted &&
    (data.operations.find(
      (operation) => operation.id === accepted.operation.id,
    ) ||
      accepted.operation);
  const deleted =
    !!accepted?.deletedVolumeId &&
    currentOperation?.status === 'succeeded' &&
    data.info?.hostId === accepted.hostId &&
    !data.volumes.some((volume) => volume.id === accepted.deletedVolumeId);
  useEffect(() => {
    if (!deleted || !accepted) return;
    selectVolume((current) =>
      current?.id === accepted.deletedVolumeId &&
      current?.hostId === accepted.hostId
        ? undefined
        : current,
    );
    const clear = () =>
      setAccepted((current) => (current === accepted ? undefined : current));
    if (!visible) {
      clear();
      return;
    }
    const timer = setTimeout(clear, 5000);
    return () => clearTimeout(timer);
  }, [accepted, deleted, visible]);
  const [requests] = useState(
    () =>
      new OperationRequest<
        VolumeInput,
        { operation: Operation; volume?: Volume }
      >(async (input, id) => {
        if (input.kind === 'create')
          return machinesApi.createVolume(input.spec, id, input.binding);
        if (input.kind === 'action')
          return machinesApi.volumeAction(
            input.volume,
            input.change,
            id,
            input.binding,
          );
        return {
          operation: await machinesApi.deleteVolume(
            input.volume,
            id,
            input.binding,
          ),
        };
      }),
  );
  const hostId = data.info?.hostId || '';
  const selected =
    selectedVolume?.hostId === hostId
      ? data.volumes.find((volume) => volume.id === selectedVolume.id)
      : undefined;
  const resourceKey = (id: string, host = hostId) => JSON.stringify([host, id]);
  const selectedKey = selected && resourceKey(selected.id);
  const attachOpen = !!selectedKey && attachment === selectedKey;
  const showAttach =
    selected && !selected.machineId && volumeActionAllowed(selected, 'attach');
  const attached = data.machines.find(
    (machine) => machine.id === selected?.machineId,
  );
  const provider = data.info?.providers?.find(
    (item) => item.provider === selected?.provider,
  );
  const availableProvider = data.info?.providers?.find(
    (item) => item.available && item.volumes,
  );
  const createsVolumesWithVMs =
    !availableProvider &&
    data.info?.providers?.some(
      (item) => item.provider === 'firecracker' && item.persistentVolumes,
    );
  const locked = busy || !!requests.pending;
  const volumeBusy = (volume: Volume) =>
    !['ready', 'failed'].includes(volume.status) ||
    resourceBusy(
      data.operations,
      volume.id,
      volume.machineId,
      volume.pendingMachineId,
    );
  const writesBlocked = locked || !!data.error || !!editor;
  const disabled = writesBlocked || !selected || volumeBusy(selected);
  const supported = provider?.available && provider.volumes;
  const stopped =
    !selected?.machineId ||
    (!!attached &&
      attached.status === 'stopped' &&
      attached.desired === 'stopped' &&
      !attached.pendingSpec);
  const canAction = (action: VolumePolicyAction) =>
    !disabled &&
    !!supported &&
    !!selected &&
    volumeActionAllowed(selected, action) &&
    (selected?.status === 'ready' ||
      selected?.pendingAction === `${action}-volume`);
  const canDelete = (volume: Volume) =>
    !writesBlocked &&
    !volumeBusy(volume) &&
    !volume.machineId &&
    !volume.pendingMachineId;
  const showRowActions = createsVolumesWithVMs && data.volumes.some(canDelete);
  const menuEnabled = (action: VolumeMenuAction) =>
    action === 'delete'
      ? !!selected && canDelete(selected)
      : action === 'detach'
        ? canAction(action) && !!attached && stopped
        : canAction(action) && (action !== 'resize' || stopped);
  const eligible = data.machines.filter(
    (machine) =>
      machine.status === 'stopped' &&
      machine.desired === 'stopped' &&
      !machine.pendingSpec &&
      !machine.spec.volumeId &&
      machine.spec.provider === selected?.provider &&
      (machine.spec.kind !== 'development' || selected?.retain) &&
      !resourceBusy(data.operations, machine.id),
  );
  const targetId = selected?.pendingMachineId || attachId;
  const attachTarget = eligible.find((machine) => machine.id === targetId);
  const latestEditorVolume = data.volumes.find(
    (volume) => volume.id === editor?.volume?.id,
  );
  const latestEditorMachine = data.machines.find(
    (machine) => machine.id === editor?.machine?.id,
  );
  const editorChanged =
    !!editor?.volume &&
    (!latestEditorVolume ||
      editor.volume.revision !== latestEditorVolume.revision ||
      editor.machine?.revision !== latestEditorMachine?.revision);
  const editorProvider = data.info?.providers?.find(
    (item) => item.provider === editor?.provider,
  );
  const minimumSize = editor?.volume
    ? editor.volume.pendingSizeGiB || editor.volume.sizeGiB
    : 1;
  const editorReason = !editor
    ? ''
    : (editor.hostId !== hostId
        ? 'This draft belongs to another VM host. Cancel it and open a new form for the current host.'
        : '') ||
      data.error ||
      (latestEditorVolume &&
      editor.kind !== 'create' &&
      !volumeActionAllowed(latestEditorVolume, editor.kind)
        ? 'This protected project volume cannot use this action. Use the backup and restore workflow in Project Files.'
        : '') ||
      (!editorProvider?.available || !editorProvider.volumes
        ? editorProvider?.reason || 'This volume provider is unavailable.'
        : editorChanged
          ? 'The source or target changed. Review its current revision before applying this draft.'
          : editor.volume &&
              resourceBusy(
                data.operations,
                editor.volume.id,
                editor.volume.machineId,
              )
            ? 'Wait for the active volume or VM operation to finish.'
            : editor.kind === 'rename' ||
                editor.kind === 'create' ||
                editor.kind === 'copy'
              ? nameError(editor.name)
              : '') ||
      (['create', 'copy', 'resize'].includes(editor.kind) &&
      !integer(editor.size, minimumSize, data.info?.capacity?.diskGiB)
        ? `Enter a whole disk size of at least ${minimumSize} GiB within the host capacity.`
        : '');

  function openEditor(kind: VolumeEditor['kind'], retain?: boolean) {
    if (
      kind !== 'create' &&
      (!selected || !volumeActionAllowed(selected, kind))
    )
      return;
    const previous =
      selected?.status === 'failed' &&
      selected.pendingAction === `${kind}-volume`
        ? lastChanges[resourceKey(selected.id)]
        : undefined;
    setEditor({
      kind,
      hostId,
      provider:
        kind === 'create'
          ? availableProvider?.provider || ''
          : selected!.provider,
      ...(kind !== 'create'
        ? {
            volume: structuredClone(selected),
            machine: attached ? structuredClone(attached) : undefined,
          }
        : {}),
      name:
        kind === 'copy'
          ? `${selected?.name || 'Project'} copy`
          : kind === 'create'
            ? 'Project volume'
            : previous?.name || selected?.name || '',
      size: String(
        kind === 'create'
          ? 4
          : selected?.pendingSizeGiB || selected?.sizeGiB || 4,
      ),
      retain: retain ?? previous?.retain ?? selected?.retain ?? true,
    });
    setError('');
  }

  async function run(input?: VolumeInput, label?: string) {
    const originalInput = input || requests.pending?.input;
    const latest = computeStore.getSnapshot();
    if (
      !latest.info?.hostId ||
      originalInput?.binding.hostId !== latest.info.hostId
    ) {
      setError(
        'This request belongs to another VM host. Reconnect to its original host to resolve it.',
      );
      return;
    }
    if (latest.error) {
      setError('Reconnect to the host before making changes.');
      return;
    }
    if (input) {
      const sourceId =
        input.kind === 'create' ? input.spec.sourceVolumeId : input.volume.id;
      const action =
        input.kind === 'create'
          ? 'copy'
          : input.kind === 'delete'
            ? 'delete'
            : input.change.action;
      const source = latest.volumes.find((volume) => volume.id === sourceId);
      if (source && !volumeActionAllowed(source, action)) {
        setError(
          'This protected project volume cannot use this action. Use the backup and restore workflow in Project Files.',
        );
        return;
      }
    }
    setBusy(true);
    setError('');
    const requestLabel = label || requests.pending?.label || 'Volume operation';
    try {
      const result = input
        ? await requests.submit(input, requestLabel)
        : await requests.retry();
      setAccepted({
        operation: result.operation,
        label: requestLabel,
        hostId: latest.info.hostId,
        deletedVolumeId:
          originalInput.kind === 'delete' ? originalInput.volume.id : undefined,
      });
      if (originalInput?.kind === 'action')
        setLastChanges((current) => ({
          ...current,
          [resourceKey(originalInput.volume.id, originalInput.binding.hostId)]:
            originalInput.change,
        }));
      if (
        originalInput?.kind === 'action' &&
        originalInput.change.action === 'attach'
      )
        setAttachment('');
      if (result.volume)
        selectVolume({ id: result.volume.id, hostId: latest.info.hostId });
      setEditor(undefined);
      data.refresh();
    } catch (failure) {
      setError(operationError(failure));
    } finally {
      setBusy(false);
    }
  }

  function applyEditor() {
    if (!editor || editorReason) return;
    if (editor.kind === 'create' || editor.kind === 'copy') {
      void run(
        {
          kind: 'create',
          binding: { hostId: editor.hostId },
          spec: {
            name: editor.name.trim(),
            provider: editor.provider,
            sizeGiB: Number(editor.size),
            retain: editor.retain,
            ...(editor.volume ? { sourceVolumeId: editor.volume.id } : {}),
          },
        },
        `${editor.kind === 'copy' ? 'Copy' : 'Create'} “${editor.name.trim()}”`,
      );
    } else {
      const change: VolumeChange = {
        action: editor.kind,
        ...(editor.kind === 'rename'
          ? { name: editor.name.trim() }
          : editor.kind === 'resize'
            ? {
                sizeGiB: Number(editor.size),
                machineRevision: editor.machine?.revision,
              }
            : { retain: editor.retain }),
      };
      void run(
        {
          kind: 'action',
          volume: editor.volume!,
          change,
          binding: { hostId: editor.hostId },
        },
        `${editor.kind === 'rename' ? 'Rename' : editor.kind === 'resize' ? 'Grow' : 'Change retention for'} “${editor.volume!.name}”`,
      );
    }
  }

  async function confirmAction(action: 'delete' | 'detach', volume: Volume) {
    const answer = await desktop.dialog({
      title:
        action === 'delete'
          ? 'Delete project volume?'
          : 'Detach project volume?',
      message:
        action === 'delete'
          ? `Permanently delete “${volume.name || volume.id}” and all of its files?`
          : `Detach this disk from “${attached?.spec.name}”? Its data stays on the volume. The VM needs a project volume before it can start again.`,
      buttons: [
        { label: 'Cancel', value: 'cancel', default: true, cancel: true },
        {
          label: action === 'delete' ? 'Delete Volume' : 'Detach',
          value: 'continue',
        },
      ],
    });
    if (answer?.button !== 'continue') return;
    if (action === 'delete')
      await run(
        { kind: 'delete', volume, binding: { hostId } },
        `Delete “${volume.name}”`,
      );
    else if (attached)
      await run(
        {
          kind: 'action',
          binding: { hostId },
          volume,
          change: {
            action: 'detach',
            machineId: attached.id,
            machineRevision: attached.revision,
          },
        },
        `Detach “${volume.name}”`,
      );
  }

  const actions = {
    hostId,
    selected,
    volumes: data.volumes,
    canDelete,
    menuEnabled,
    openEditor,
    confirmAction,
  };
  const current = useRef(actions);
  current.current = actions;

  function openVolumeActions(anchor: HTMLButtonElement, volume: Volume) {
    const rect = anchor.getBoundingClientRect();
    desktop.contextMenu(
      [
        {
          label: 'Delete',
          action: () => {
            const latest = current.current;
            const target = latest.volumes.find((item) => item.id === volume.id);
            if (
              latest.hostId === hostId &&
              target &&
              target.revision === volume.revision &&
              latest.canDelete(target)
            )
              void latest.confirmAction('delete', target);
          },
        },
      ],
      { x: rect.right, y: rect.bottom },
      {
        ownerWindowId: windowId,
        align: 'end',
        title: volume.name || volume.id,
      },
    );
  }

  const volumeFeedback = (
    <>
      {error && (
        <p className="machines-error" role="alert">
          {error}
        </p>
      )}
      {deleted ? (
        <p className="machines-message" role="status">
          Volume deleted.
        </p>
      ) : (
        <OperationFeedback
          accepted={
            accepted?.hostId === data.info?.hostId ? accepted : undefined
          }
          operations={data.operations}
          onShowActivity={onShowActivity}
        />
      )}
      {requests.pending && !busy && (
        <div className="machines-operation-feedback">
          <p>
            The response to {requests.pending.label} was interrupted. Resolve
            that exact request before making another change.
          </p>
          {requests.pending.input.binding.hostId !== hostId && (
            <p>Reconnect to the original VM host to resolve this request.</p>
          )}
          <Button
            disabled={
              !!data.error || requests.pending.input.binding.hostId !== hostId
            }
            onClick={() => void run()}
          >
            Retry Original
          </Button>
          <RequestDetails
            requestId={requests.pending.requestId}
            hostId={requests.pending.input.binding.hostId}
          />
        </div>
      )}
    </>
  );
  const selection = selected && !createsVolumesWithVMs && (
    <VolumeSelectionPanel
      desktop={desktop}
      windowId={windowId}
      selected={selected}
      attached={attached}
      provider={provider}
      supported={supported}
      stopped={stopped}
      disabled={disabled}
      showAttach={!!showAttach}
      attachOpen={attachOpen}
      attachmentId={attachmentId}
      targetId={targetId}
      eligible={eligible}
      attachTarget={attachTarget}
      volumeFeedback={volumeFeedback}
      revealAttachment={revealAttachment}
      canAction={canAction}
      menuEnabled={menuEnabled}
      onToggleAttach={() => {
        setAttach('');
        setAttachment(attachOpen ? '' : resourceKey(selected.id));
      }}
      onAttachTargetChange={setAttach}
      onAttachSubmit={(machine) =>
        void run(
          {
            kind: 'action',
            binding: { hostId },
            volume: selected,
            change: {
              action: 'attach',
              machineId: machine.id,
              machineRevision: machine.revision,
            },
          },
          `Attach “${selected.name}” to “${machine.spec.name}”`,
        )
      }
      onOpenEditor={openEditor}
      onInvokeMenuAction={(action) => {
        const latest = current.current;
        if (
          latest.hostId !== hostId ||
          latest.selected?.id !== selected.id ||
          !latest.menuEnabled(action)
        )
          return;
        if (action === 'delete' || action === 'detach')
          void latest.confirmAction(action, latest.selected);
        else latest.openEditor(action);
      }}
    />
  );

  return (
    <div>
      {!createsVolumesWithVMs && (
        <div className="app-toolbar machines-toolbar">
          <Button
            disabled={locked || !!editor || !!data.error || !availableProvider}
            onClick={() => openEditor('create')}
          >
            New Volume
          </Button>
        </div>
      )}
      {!selection && volumeFeedback}
      {!availableProvider && !createsVolumesWithVMs && (
        <p className="machines-message">
          {data.info
            ? 'An available provider with project-volume support is required to create storage.'
            : 'Checking host storage support…'}
        </p>
      )}
      {editor && (
        <VolumeEditorForm
          editor={editor}
          locked={locked}
          minimumSize={minimumSize}
          maxDiskGiB={data.info?.capacity?.diskGiB}
          editorReason={editorReason}
          editorChanged={editorChanged}
          latestEditorVolume={latestEditorVolume}
          latestEditorMachine={latestEditorMachine}
          hostId={hostId}
          revealRef={reveal}
          onChange={setEditor}
          onSubmit={applyEditor}
          onCancel={() => setEditor(undefined)}
        />
      )}
      {data.volumes.length ? (
        <VolumeInventoryTable
          volumes={data.volumes}
          machines={data.machines}
          selected={selected}
          selection={selection}
          showRowActions={!!showRowActions}
          createsVolumesWithVMs={!!createsVolumesWithVMs}
          hasError={!!data.error}
          revealRef={reveal}
          canDelete={canDelete}
          onSelectVolume={(volume) => {
            if (selected === volume) return;
            selectVolume({ id: volume.id, hostId });
            setAttach('');
            setAttachment('');
          }}
          onOpenActions={openVolumeActions}
        />
      ) : !editor && !data.loading && !data.error ? (
        <div className="machines-empty-status">
          <h2>No project volumes yet</h2>
          {createsVolumesWithVMs && <p>Create a VM to add a project volume.</p>}
        </div>
      ) : null}
      {selectedVolume &&
        !selected &&
        !(
          deleted &&
          selectedVolume.id === accepted?.deletedVolumeId &&
          selectedVolume.hostId === accepted.hostId
        ) && (
          <p className="machines-warning">
            The selected volume is no longer present. Select another volume
            explicitly.
          </p>
        )}
    </div>
  );
}
