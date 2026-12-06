import { Fragment } from 'react';
import type { ReactNode, Ref } from 'react';
import { IconButton } from '@cofy-x/axv-nextstep';
import type { Machine, Volume } from '../../../shared/domains/machines/api';
import { humanize } from '../../../shared/domains/machines/presentation';
import { isProjectBackup } from '../../../shared/domains/machines/volume-policy';

interface VolumeInventoryTableProps {
  volumes: Volume[];
  machines: Machine[];
  selected?: Volume;
  selection: ReactNode;
  showRowActions: boolean;
  createsVolumesWithVMs: boolean;
  hasError: boolean;
  revealRef: Ref<HTMLTableRowElement>;
  canDelete: (volume: Volume) => boolean;
  onSelectVolume: (volume: Volume) => void;
  onOpenActions: (button: HTMLButtonElement, volume: Volume) => void;
}

export function VolumeInventoryTable({
  volumes,
  machines,
  selected,
  selection,
  showRowActions,
  createsVolumesWithVMs,
  hasError,
  revealRef,
  canDelete,
  onSelectVolume,
  onOpenActions,
}: VolumeInventoryTableProps) {
  return (
    <table className="machines-table machines-inventory-table">
      <colgroup>
        <col />
        <col className="machines-inventory-secondary-column" />
        {showRowActions && <col className="machines-volume-actions-column" />}
      </colgroup>
      <thead>
        <tr>
          <th scope="col">Project volume</th>
          <th scope="col">Attached to</th>
          {showRowActions && <th scope="col" aria-label="Volume actions" />}
        </tr>
      </thead>
      <tbody>
        {volumes.map((volume) => {
          const backup = isProjectBackup(volume);
          const sourceId = volume.restoredFrom || volume.backup?.sourceVolumeId;
          const sourceName = sourceId
            ? volumes.find((item) => item.id === sourceId)?.name
            : undefined;
          const machineName = machines.find(
            (machine) => machine.id === volume.machineId,
          )?.spec.name;
          return (
            <Fragment key={volume.id}>
              <tr data-selected={selected === volume}>
                <td>
                  {createsVolumesWithVMs ? (
                    <strong>{volume.name || volume.id}</strong>
                  ) : (
                    <button
                      className="machines-select"
                      aria-pressed={selected?.id === volume.id}
                      onClick={() => onSelectVolume(volume)}
                    >
                      {volume.name || volume.id}
                    </button>
                  )}
                  <small>
                    {volume.sizeGiB} GiB ·{' '}
                    <span>
                      {backup
                        ? 'Immutable backup'
                        : volume.retain
                          ? 'Retained'
                          : 'Delete with VM'}
                    </span>
                  </small>
                  {backup && sourceName && (
                    <small>Backup of {sourceName}</small>
                  )}
                  {backup && createsVolumesWithVMs && !hasError && (
                    <small>Restore in Project Files</small>
                  )}
                  {volume.restoredFrom && (
                    <small>
                      {sourceName
                        ? `Restored from ${sourceName}`
                        : 'Restored working volume'}
                    </small>
                  )}
                  {volume.status !== 'ready' && (
                    <small>{humanize(volume.status)}</small>
                  )}
                  {volume.pendingSizeGiB && (
                    <small>Pending {volume.pendingSizeGiB} GiB</small>
                  )}
                  {volume.transientGiB && (
                    <small>
                      {volume.transientGiB} GiB reserved for temporary copies
                    </small>
                  )}
                  {volume.reason && (
                    <small className="machines-failure">{volume.reason}</small>
                  )}
                  {volume.status === 'failed' && volume.pendingMachineId && (
                    <small>
                      Retry the pending attachment before deleting this volume
                      or VM.
                    </small>
                  )}
                </td>
                <td>
                  {backup ? (
                    <span className="machines-muted">—</span>
                  ) : machineName || volume.machineId ? (
                    <span className="machines-status-dot" data-status="running">
                      {machineName || volume.machineId}
                    </span>
                  ) : (
                    <span className="machines-muted">Detached</span>
                  )}
                </td>
                {showRowActions && (
                  <td className="machines-inventory-action machines-volume-actions-cell">
                    {canDelete(volume) && (
                      <IconButton
                        icon="more"
                        label={`Volume actions for ${volume.name || volume.id}`}
                        aria-haspopup="menu"
                        onClick={(event) =>
                          onOpenActions(event.currentTarget, volume)
                        }
                      />
                    )}
                  </td>
                )}
              </tr>
              {selected === volume && selection && (
                <tr ref={revealRef} className="machines-volume-selection">
                  <td colSpan={2}>{selection}</td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
