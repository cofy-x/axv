import { Button, Select } from '@cofy-x/axv-nextstep';
import type { Machine } from '../../../shared/domains/machines/api';
import type { VMProject } from '../../../shared/domains/projects/vm-api';
import { restoredMachineSpec } from './vm-backup-api';
import type { ProjectBackup } from './vm-backup-api';
import type { BackupIntent } from './useBackupOperationPolling';

interface ActionProps {
  name: string;
  disabled: boolean;
  action: (intent: BackupIntent) => Promise<void>;
}

export function BackupSection({
  name,
  disabled,
  action,
  dirty,
  machine,
  volume,
  project,
  supportsCopy,
  inventoryLoaded,
  canStop,
  stopVM,
}: ActionProps & {
  dirty: boolean;
  machine?: Machine;
  volume?: ProjectBackup;
  project?: VMProject;
  supportsCopy?: boolean;
  inventoryLoaded: boolean;
  canStop: boolean;
  stopVM: () => Promise<void>;
}) {
  return (
    <section className="vm-project-backup-step" aria-label="Back up project">
      <div className="vm-project-backup-step-heading">
        <h3>1. Back Up</h3>
        {machine && (
          <p>
            {machine.spec.name} · {machine.status}
          </p>
        )}
      </div>
      <p>Whole-volume copy. Save drafts, finish tasks and stop the VM.</p>
      <div className="vm-project-backup-controls">
        <Button disabled={!canStop} onClick={() => void stopVM()}>
          Stop VM
        </Button>
        <Button
          disabled={
            disabled ||
            dirty ||
            !supportsCopy ||
            !name.trim() ||
            !project ||
            !volume ||
            !machine ||
            machine.status !== 'stopped' ||
            machine.desired !== 'stopped'
          }
          onClick={() =>
            project &&
            volume &&
            machine &&
            void action({
              kind: 'backup',
              values: {
                requestId: crypto.randomUUID(),
                projectRevision: project.revision,
                volumeRevision: volume.revision,
                machineId: machine.id,
                machineRevision: machine.revision,
                name: name.trim(),
              },
            })
          }
        >
          Back Up
        </Button>
      </div>
      {dirty && (
        <p>
          Save or explicitly discard the editor draft before stopping this VM.
        </p>
      )}
      {inventoryLoaded && !supportsCopy && (
        <p>
          The source provider does not currently support offline volume copies.
        </p>
      )}
    </section>
  );
}

export function RestoreSection({
  name,
  disabled,
  action,
  backupId,
  backups,
  backup,
  onSelect,
  supportsCopy,
}: ActionProps & {
  backupId: string;
  backups?: ProjectBackup[];
  backup?: ProjectBackup;
  onSelect: (id: string) => void;
  supportsCopy?: boolean;
}) {
  return (
    <section className="vm-project-backup-step" aria-label="Restore backup">
      <h3>2. Restore</h3>
      <Select
        label="Backup"
        value={backupId}
        disabled={disabled}
        onChange={(e) => onSelect(e.target.value)}
      >
        <option value="">Choose a backup</option>
        {backups?.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name} · {v.status} · {v.id.slice(0, 12)}
          </option>
        ))}
      </Select>
      {backup?.reason && <p role="alert">{backup.reason}</p>}
      <div className="vm-project-backup-controls">
        <Button
          disabled={
            disabled ||
            !name.trim() ||
            backup?.status !== 'ready' ||
            !supportsCopy
          }
          onClick={() =>
            backup &&
            void action({
              kind: 'restore',
              backupId: backup.id,
              values: {
                requestId: crypto.randomUUID(),
                revision: backup.revision,
                name: name.trim(),
              },
            })
          }
        >
          Restore
        </Button>
      </div>
      <p>Creates an independent volume. Backup remains immutable.</p>
    </section>
  );
}

export function OpenRestoredProjectSection({
  name,
  disabled,
  action,
  backupId,
  backup,
  restored,
  restoredId,
  setRestoredId,
  target,
  targetMachine,
  template,
  projectId,
}: ActionProps & {
  backupId: string;
  backup?: ProjectBackup;
  restored?: ProjectBackup[];
  restoredId: string;
  setRestoredId: (id: string) => void;
  target?: ProjectBackup;
  targetMachine?: Machine;
  template?: Machine;
  projectId: string;
}) {
  return (
    <section
      className="vm-project-backup-step"
      aria-label="Open restored project"
    >
      <h3>3. Open Project</h3>
      <Select
        label="Restored volume"
        value={restoredId}
        disabled={disabled}
        onChange={(e) => setRestoredId(e.target.value)}
      >
        <option value="">Choose restored storage</option>
        {restored?.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name} · {v.status} · {v.id.slice(0, 12)}
          </option>
        ))}
      </Select>
      {Array.from(
        new Set(
          [target?.reason, targetMachine?.reason, targetMachine?.guestReason]
            .map((reason) => reason?.trim())
            .filter((reason): reason is string => !!reason),
        ),
      ).map((reason) => (
        <p role="alert" key={reason}>
          {reason}
        </p>
      ))}
      {targetMachine && (
        <p>
          {targetMachine.spec.name} · {targetMachine.status}
        </p>
      )}
      <div className="vm-project-backup-controls">
        <Button
          disabled={
            disabled ||
            !name.trim() ||
            !template ||
            target?.status !== 'ready' ||
            !!target.machineId
          }
          onClick={() =>
            template &&
            target &&
            void action({
              kind: 'create-vm',
              backupId,
              values: {
                requestId: crypto.randomUUID(),
                spec: restoredMachineSpec(
                  template.spec,
                  target,
                  `${name.trim()} VM`,
                ),
                start: true,
              },
            })
          }
        >
          Create VM
        </Button>
        <Button
          disabled={
            disabled ||
            !target ||
            !targetMachine?.ready ||
            !targetMachine.guestCapabilities?.includes('project-restore') ||
            !name.trim()
          }
          onClick={() =>
            target &&
            targetMachine &&
            void action({
              kind: 'bind',
              backupId,
              values: {
                requestId: crypto.randomUUID(),
                sourceProjectId: projectId,
                volumeId: target.id,
                volumeRevision: target.revision,
                machineId: targetMachine.id,
                name: name.trim(),
              },
            })
          }
        >
          Open Project
        </Button>
      </div>
      <p>New verified project; original unchanged.</p>
      {!!backup && !template && (
        <p>
          Create a compatible VM with this restored volume in Virtual Machines,
          then refresh here.
        </p>
      )}
    </section>
  );
}
