import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Field, IconButton } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { useResource } from '../../../shared/api/useResource';
import { machinesApi } from '../../../shared/domains/machines/api';
import { confirmVMAction } from '../../../shared/domains/machines/lifecycle';
import { vmProjectsAPI } from '../../../shared/domains/projects/vm-api';
import { projectBackups, backupActionLabel } from './vm-backup-api';
import type { ProjectBackup } from './vm-backup-api';
import { useBackupOperationPolling } from './useBackupOperationPolling';
import {
  BackupSection,
  RestoreSection,
  OpenRestoredProjectSection,
} from './VMProjectBackupSections';
import './project-backups.css';

interface Props {
  projectId: string;
  hostId: string;
  active: boolean;
  interactive: boolean;
  dirty: boolean;
  desktop: AppWindowProps['desktop'];
  onNoticeChange: (notice: '' | 'recovery' | 'error' | 'working') => void;
}

export function VMProjectBackups({
  projectId,
  hostId,
  active,
  interactive,
  dirty,
  desktop,
  onNoticeChange,
}: Props) {
  const [refresh, setRefresh] = useState(0);
  const [name, setName] = useState('');
  const [backupId, setBackupId] = useState('');
  const [restoredId, setRestoredId] = useState('');
  const onRefresh = useCallback(() => setRefresh((v) => v + 1), []);
  const {
    error,
    setError,
    busy,
    feedback,
    pending,
    operation,
    recoveryBlocked,
    submit,
    action,
    releaseRequest,
    mounted,
    interactiveRef,
  } = useBackupOperationPolling({
    active,
    interactive,
    hostId,
    projectId,
    desktop,
    onRefresh,
    setBackupId,
    setRestoredId,
  });
  const load = useCallback(
    async (signal: AbortSignal) => {
      if (!active) return null;
      const binding = { hostId };
      const [{ machines }, { volumes }, { projects }, { backups }, info] =
        await Promise.all([
          machinesApi.machines(signal, binding),
          machinesApi.volumes(signal, binding),
          vmProjectsAPI.list(hostId, signal),
          projectBackups(hostId, signal),
          machinesApi.info(signal, binding),
        ]);
      return {
        machines,
        volumes: volumes as ProjectBackup[],
        projects,
        backups,
        info,
      };
    },
    [hostId, active],
  );
  const inventory = useResource(
    `${hostId}:${projectId}:backups:${refresh}`,
    load,
  );
  const data = inventory.data;
  const project = data?.projects.find((p) => p.id === projectId);
  const volume = data?.volumes.find((v) => v.id === project?.volumeId);
  const machine = data?.machines.find((m) => m.id === volume?.machineId);
  const supportsCopy = data?.info.providers?.some(
    (provider) =>
      provider.provider === volume?.provider &&
      provider.available &&
      provider.volumeCopy,
  );
  const backups = data?.backups.filter((v) =>
    v.backup?.projects.some((p) => p.id === projectId),
  );
  const backup = backups?.find((v) => v.id === backupId);
  const restored = data?.volumes.filter((v) => v.restoredFrom === backupId);
  const target = restored?.find((v) => v.id === restoredId);
  const targetMachine = data?.machines.find((m) => m.id === target?.machineId);
  const template = data?.machines.find(
    (m) => m.id === backup?.backup?.sourceMachineId,
  );
  const disabled =
    !interactive || busy || !!pending || recoveryBlocked || !!inventory.error;
  const stopTarget =
    !disabled && !dirty && supportsCopy && machine?.status === 'running'
      ? machine
      : undefined;
  const currentStopTarget = useRef(stopTarget);
  currentStopTarget.current = stopTarget;
  const notice =
    recoveryBlocked || (pending && !pending.operationId && !busy)
      ? 'recovery'
      : error ||
          inventory.error ||
          backup?.reason ||
          target?.reason ||
          targetMachine?.reason ||
          targetMachine?.guestReason
        ? 'error'
        : pending || busy
          ? 'working'
          : '';
  useEffect(() => {
    // Suspended inventory may clear locally; keep its unread notice until shown.
    if (active || notice) onNoticeChange(notice);
  }, [active, notice, onNoticeChange]);

  async function stopVM() {
    if (!stopTarget || !(await confirmVMAction(desktop, stopTarget, 'stop')))
      return;
    if (!mounted.current || !interactiveRef.current) return;
    const current = currentStopTarget.current;
    if (
      current?.id !== stopTarget.id ||
      current.hostId !== stopTarget.hostId ||
      current.revision !== stopTarget.revision
    ) {
      setError('The VM changed. Review its current state before stopping it.');
      return;
    }
    await action({
      kind: 'stop',
      machineId: stopTarget.id,
      values: {
        requestId: crypto.randomUUID(),
        revision: stopTarget.revision,
        action: 'stop',
      },
    });
  }

  const actionProps = { name, disabled, action };

  return (
    <section className="vm-project-backups" aria-label="Backup and restore">
      <h2 className="vm-project-workflow-title">Backup and restore</h2>
      <div className="vm-project-backup-name">
        <Field
          label="Name"
          value={name}
          placeholder="e.g. pre-upgrade"
          disabled={disabled}
          onChange={(e) => setName(e.target.value)}
        />
        <IconButton
          icon="refresh"
          label="Refresh backups"
          disabled={!interactive || busy}
          onClick={onRefresh}
        />
      </div>
      {!name.trim() && !pending && !recoveryBlocked && (
        <p className="vm-project-backup-hint">
          Enter a name above to enable backup, restore, or project creation.
        </p>
      )}
      {feedback && <p role="status">{feedback}</p>}
      {Array.from(
        new Set(
          [error, inventory.error]
            .map((reason) => reason?.trim())
            .filter((reason): reason is string => !!reason),
        ),
      ).map((reason) => (
        <p role="alert" key={reason}>
          {reason}
        </p>
      ))}
      {(pending || recoveryBlocked) && (
        <section
          className="vm-project-backup-recovery"
          aria-label="Request recovery"
        >
          {pending && (
            <div role="status">
              <p>
                {pending.operationId
                  ? 'Tracking operation'
                  : 'Retained request'}
                : {backupActionLabel(pending.action)}
                {pending.operationId && (
                  <> · {operation?.status || 'checking'}</>
                )}
              </p>
              {!pending.operationId && (
                <p>Retry uses its original target and payload.</p>
              )}
              {operation?.phase === 'waiting-for-provider' &&
                pending.operationId && (
                  <p>Waiting for the previous disk copy to finish.</p>
                )}
              <details className="vm-project-backup-details">
                <summary>Request Details</summary>
                <p>Request ID: {pending.action.values.requestId}</p>
                {pending.operationId && (
                  <p>
                    Operation {pending.operationId}:{' '}
                    {operation?.status || 'checking'}
                  </p>
                )}
              </details>
            </div>
          )}
          <div className="vm-project-backup-controls">
            {pending && !pending.operationId && (
              <Button
                disabled={!interactive || busy}
                onClick={() => void submit(pending.action)}
              >
                Recover
              </Button>
            )}
            <Button
              disabled={!interactive || busy}
              onClick={() => void releaseRequest()}
            >
              Release
            </Button>
          </div>
          <p>Release removes browser recovery. Accepted work keeps running.</p>
        </section>
      )}
      <div className="vm-project-backup-flow">
        <BackupSection
          {...actionProps}
          dirty={dirty}
          machine={machine}
          volume={volume}
          project={project}
          supportsCopy={supportsCopy}
          inventoryLoaded={!!data}
          canStop={!!stopTarget}
          stopVM={stopVM}
        />
        <RestoreSection
          {...actionProps}
          backupId={backupId}
          backups={backups}
          backup={backup}
          onSelect={(id) => {
            setBackupId(id);
            setRestoredId('');
          }}
          supportsCopy={data?.info.providers?.some(
            (provider) =>
              provider.provider === backup?.provider &&
              provider.available &&
              provider.volumeCopy,
          )}
        />
        <OpenRestoredProjectSection
          {...actionProps}
          backupId={backupId}
          backup={backup}
          restored={restored}
          restoredId={restoredId}
          setRestoredId={setRestoredId}
          target={target}
          targetMachine={targetMachine}
          template={template}
          projectId={projectId}
        />
      </div>
      <details className="vm-project-backup-details">
        <summary>Details</summary>
        <dl>
          <dt>Source project</dt>
          <dd>{projectId}</dd>
          {volume && (
            <>
              <dt>Source volume</dt>
              <dd>{volume.id}</dd>
            </>
          )}
          {machine && (
            <>
              <dt>Source VM</dt>
              <dd>{machine.id}</dd>
            </>
          )}
          {backup && (
            <>
              <dt>Backup</dt>
              <dd>{backup.id}</dd>
            </>
          )}
          {target && (
            <>
              <dt>Restored volume</dt>
              <dd>{target.id}</dd>
            </>
          )}
          {targetMachine && (
            <>
              <dt>Restored VM</dt>
              <dd>{targetMachine.id}</dd>
            </>
          )}
        </dl>
        {!!backup && <p>Copies preserve original Git/worktree locations.</p>}
      </details>
    </section>
  );
}
