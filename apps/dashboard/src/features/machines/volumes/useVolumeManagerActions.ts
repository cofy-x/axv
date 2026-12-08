import { useEffect, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { machinesApi } from '../api';
import type { ComputeBinding, Machine, Operation, Volume } from '../api';
import { computeStore } from '../compute-store';
import { OperationRequest, operationError } from '../operation-requests';
import type { useCompute } from '../useCompute';
import { volumeActionAllowed } from './volume-policy';
import type { VolumeEditor } from './VolumeEditorForm';

export type VolumeChange = Parameters<typeof machinesApi.volumeAction>[1];

export type VolumeInput = { binding: ComputeBinding } & (
  | { kind: 'create'; spec: Parameters<typeof machinesApi.createVolume>[0] }
  | { kind: 'action'; volume: Volume; change: VolumeChange }
  | { kind: 'delete'; volume: Volume }
);

export function volumeResourceKey(id: string, hostId: string) {
  return JSON.stringify([hostId, id]);
}

export function useVolumeManagerActions({
  data,
  desktop,
  visible,
  hostId,
  selected,
  attached,
  availableProvider,
  editor,
  selectVolume,
  setEditor,
  setAttachment,
}: {
  data: ReturnType<typeof useCompute>;
  desktop: DesktopAPI;
  visible: boolean;
  hostId: string;
  selected?: Volume;
  attached?: Machine;
  availableProvider?: { provider: string };
  editor?: VolumeEditor;
  selectVolume: Dispatch<
    SetStateAction<{ id: string; hostId: string } | undefined>
  >;
  setEditor: Dispatch<SetStateAction<VolumeEditor | undefined>>;
  setAttachment: Dispatch<SetStateAction<string>>;
}) {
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
  }, [accepted, deleted, selectVolume, visible]);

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

  function openEditor(kind: VolumeEditor['kind'], retain?: boolean) {
    if (
      kind !== 'create' &&
      (!selected || !volumeActionAllowed(selected, kind))
    )
      return;
    const previous =
      selected?.status === 'failed' &&
      selected.pendingAction === `${kind}-volume`
        ? lastChanges[volumeResourceKey(selected.id, hostId)]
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
          [volumeResourceKey(
            originalInput.volume.id,
            originalInput.binding.hostId || '',
          )]: originalInput.change,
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

  function applyEditor(editorReason: string) {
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

  return {
    busy,
    error,
    accepted,
    deleted,
    requests,
    openEditor,
    run,
    applyEditor,
    confirmAction,
  };
}
