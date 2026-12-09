import type { ReactNode } from 'react';
import { Button, Checkbox, IconButton, Select } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type {
  HostInfo,
  Machine,
  Volume,
} from '../../../shared/domains/machines/api';
import type { VolumeEditor } from './VolumeEditorForm';
import {
  isProjectBackup,
  volumeActionAllowed,
} from '../../../shared/domains/machines/volume-policy';
import type { VolumePolicyAction } from '../../../shared/domains/machines/volume-policy';

export type VolumeMenuAction = 'rename' | 'resize' | 'detach' | 'delete';

interface VolumeSelectionPanelProps {
  desktop: DesktopAPI;
  windowId: string;
  selected: Volume;
  attached?: Machine;
  provider?: NonNullable<HostInfo['providers']>[number];
  supported?: boolean;
  stopped: boolean;
  disabled: boolean;
  showAttach: boolean;
  attachOpen: boolean;
  attachmentId: string;
  targetId: string;
  eligible: Machine[];
  attachTarget?: Machine;
  volumeFeedback: ReactNode;
  revealAttachment: (element: HTMLDivElement | null) => void;
  canAction: (action: VolumePolicyAction) => boolean;
  menuEnabled: (action: VolumeMenuAction) => boolean;
  onToggleAttach: () => void;
  onAttachTargetChange: (machineId: string) => void;
  onAttachSubmit: (machine: Machine) => void;
  onOpenEditor: (kind: VolumeEditor['kind'], retain?: boolean) => void;
  onInvokeMenuAction: (action: VolumeMenuAction) => void;
}

export function VolumeSelectionPanel({
  desktop,
  windowId,
  selected,
  attached,
  provider,
  supported,
  stopped,
  disabled,
  showAttach,
  attachOpen,
  attachmentId,
  targetId,
  eligible,
  attachTarget,
  volumeFeedback,
  revealAttachment,
  canAction,
  menuEnabled,
  onToggleAttach,
  onAttachTargetChange,
  onAttachSubmit,
  onOpenEditor,
  onInvokeMenuAction,
}: VolumeSelectionPanelProps) {
  return (
    <>
      <div className="machines-volume-controls">
        {showAttach && (
          <Button
            aria-label={
              attachOpen
                ? `Close attachment picker for ${selected.name || selected.id}`
                : `Attach ${selected.name || selected.id}`
            }
            aria-expanded={attachOpen}
            aria-controls={attachOpen ? attachmentId : undefined}
            disabled={!attachOpen && !canAction('attach')}
            onClick={onToggleAttach}
          >
            {attachOpen ? 'Close' : 'Attach'}
          </Button>
        )}
        <Button
          disabled={
            disabled ||
            !supported ||
            !volumeActionAllowed(selected, 'copy') ||
            selected.status !== 'ready' ||
            !stopped ||
            !!selected.pendingSizeGiB
          }
          onClick={() => onOpenEditor('copy')}
        >
          Copy
        </Button>
        <IconButton
          icon="more"
          label="More volume actions"
          aria-haspopup="menu"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            desktop.contextMenu(
              [
                {
                  label: 'Rename',
                  disabled: !menuEnabled('rename'),
                  action: () => onInvokeMenuAction('rename'),
                },
                {
                  label: 'Grow',
                  disabled: !menuEnabled('resize'),
                  action: () => onInvokeMenuAction('resize'),
                },
                {
                  label: 'Detach',
                  disabled: !menuEnabled('detach'),
                  action: () => onInvokeMenuAction('detach'),
                },
                { separator: true },
                {
                  label: 'Delete',
                  disabled: !menuEnabled('delete'),
                  action: () => onInvokeMenuAction('delete'),
                },
              ],
              { x: rect.left, y: rect.bottom },
              {
                ownerWindowId: windowId,
                title: selected.name || selected.id,
              },
            );
          }}
        />
      </div>
      {volumeFeedback}
      {!supported && (
        <p className="machines-warning">
          {provider?.reason ||
            'This provider is unavailable or does not support volume changes.'}
        </p>
      )}
      {!stopped && (
        <p className="machines-form-help">
          Stop the attached VM and finish its pending configuration before
          copying, growing or detaching this volume.
        </p>
      )}
      {isProjectBackup(selected) && (
        <p className="machines-form-help">
          Restore this backup in Project Files to use its files in a VM.
        </p>
      )}
      {selected.restoredFrom && (
        <p className="machines-form-help">
          Use Project Files to back up this working volume.
        </p>
      )}
      {selected.status === 'failed' && (
        <p className="machines-warning">
          {selected.pendingAction === 'create-volume' ||
          selected.pendingAction === 'copy-volume'
            ? 'Remove this incomplete detached volume, then create a new volume or copy.'
            : `Retry the failed ${selected.pendingAction?.replace('-volume', '') || 'volume'} action. Other changes remain unavailable until it is resolved.`}
        </p>
      )}
      <div className="machines-volume-retention">
        <Checkbox
          label="Keep this volume after VM deletion"
          checked={selected.retain}
          disabled={
            !canAction('retain') || attached?.spec.kind === 'development'
          }
          onChange={(event) => onOpenEditor('retain', event.target.checked)}
        />
        {selected.status === 'failed' &&
          selected.pendingAction === 'retain-volume' && (
            <Button
              disabled={!canAction('retain')}
              onClick={() => onOpenEditor('retain')}
            >
              Retry Retention
            </Button>
          )}
      </div>
      {showAttach && attachOpen && (
        <div
          className="machines-form machines-volume-attachment"
          id={attachmentId}
          ref={revealAttachment}
        >
          {!eligible.length && !targetId ? (
            <p className="machines-form-help">
              No compatible stopped VM without a project volume.
            </p>
          ) : (
            <fieldset disabled={!canAction('attach')}>
              <legend>Attach to a stopped VM</legend>
              <Select
                label="VM without a project volume"
                value={targetId}
                disabled={!!selected.pendingMachineId}
                onChange={(event) => onAttachTargetChange(event.target.value)}
              >
                <option value="">Choose a compatible stopped VM</option>
                {targetId && !attachTarget && (
                  <option value={targetId}>Selected VM unavailable</option>
                )}
                {eligible.map((machine) => (
                  <option key={machine.id} value={machine.id}>
                    {machine.spec.name}
                  </option>
                ))}
              </Select>
              {targetId && !attachTarget && (
                <p className="machines-warning">
                  The selected VM is no longer eligible. A pending attachment
                  must be retried against its original VM after that VM is
                  stopped and available.
                </p>
              )}
              <Button
                disabled={!attachTarget}
                onClick={() => {
                  if (attachTarget) onAttachSubmit(attachTarget);
                }}
              >
                Attach
              </Button>
            </fieldset>
          )}
        </div>
      )}
    </>
  );
}
