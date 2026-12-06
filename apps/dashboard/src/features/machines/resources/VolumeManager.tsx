import { useCallback, useId, useRef } from 'react';
import { Button } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { Volume } from '../../../shared/domains/machines/api';
import { OperationFeedback, RequestDetails } from '../OperationFeedback';
import type { useCompute } from '../useCompute';
import { VolumeEditorForm } from './VolumeEditorForm';
import { VolumeInventoryTable } from './VolumeInventoryTable';
import { VolumeSelectionPanel } from './VolumeSelectionPanel';
import { useVolumeManagerActions } from './useVolumeManagerActions';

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
  const {
    selectedVolume,
    selectVolume,
    editor,
    setEditor,
    setAttach,
    setAttachment,
    busy,
    error,
    accepted,
    deleted,
    requests,
    hostId,
    selected,
    resourceKey,
    attachOpen,
    showAttach,
    attached,
    provider,
    availableProvider,
    createsVolumesWithVMs,
    locked,
    disabled,
    supported,
    stopped,
    canAction,
    canDelete,
    showRowActions,
    menuEnabled,
    eligible,
    targetId,
    attachTarget,
    latestEditorVolume,
    latestEditorMachine,
    editorChanged,
    minimumSize,
    editorReason,
    openEditor,
    run,
    applyEditor,
    confirmAction,
  } = useVolumeManagerActions({ data, desktop, visible });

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
