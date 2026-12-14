import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { createPollingTask } from '../../../shared/api/polling-task';
import { useDraftNamespace } from '../../../shared/drafts/context';
import { openVMProject } from '../../../shared/desktop/app-launchers';
import type { Operation } from '../../../shared/domains/machines/api';
import {
  backupActionLabel,
  backupOperation,
  readBackupRecovery,
  submitBackupAction,
} from './vm-backup-api';
import type { BackupAction, BackupRecovery } from './vm-backup-api';
import { replaceVMRecoveryRecord } from '../vm-workflow-recovery';

type Unscoped<A> = A extends BackupAction
  ? Omit<A, 'hostId' | 'projectId'>
  : never;

export type BackupIntent = Unscoped<BackupAction>;

export function startBackupOperationPolling(
  receipt: BackupRecovery,
  receiptRaw: string | null,
  persist: (next: null, expected: string | null) => Promise<string | null>,
  receive: (current: Operation) => void,
  finish: (current: Operation) => void,
  fail: (error: unknown) => void,
) {
  const { action, operationId } = receipt;
  if (!operationId) return;
  const task = createPollingTask({
    intervalMs: 1500,
    timeoutMs: 15000,
    async read({ signal, isCurrent }) {
      const current = await backupOperation(action.hostId, operationId, signal);
      signal.throwIfAborted();
      if (
        current.id !== operationId ||
        current.requestId !== action.values.requestId
      )
        throw new Error('The host returned another operation identity.');
      receive(current);
      if (['succeeded', 'failed', 'cancelled'].includes(current.status)) {
        await persist(null, receiptRaw);
        if (!isCurrent()) return;
        finish(current);
        task.stop();
      }
    },
    onError: fail,
  });
  task.start();
  return () => task.stop();
}

export function useBackupOperationPolling({
  hostId,
  projectId,
  active,
  interactive,
  desktop,
  onRefresh,
  setBackupId,
  setRestoredId,
}: {
  hostId: string;
  projectId: string;
  active: boolean;
  interactive: boolean;
  desktop: DesktopAPI;
  onRefresh: () => void;
  setBackupId: (id: string) => void;
  setRestoredId: (id: string) => void;
}) {
  const { databaseId, clientId } = useDraftNamespace();
  const key = JSON.stringify([
    'axv-project-backup-request',
    databaseId,
    clientId,
    hostId,
    projectId,
  ]);
  const [recovery] = useState(() => {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(key);
      return {
        pending:
          raw === null ? null : readBackupRecovery(raw, hostId, projectId),
        error: '',
        raw,
      };
    } catch {
      return {
        pending: null,
        raw,
        error:
          'Backup request recovery could not be read. Review the original operation before clearing this browser’s recovery record.',
      };
    }
  });
  const [error, setError] = useState(recovery.error);
  const [recoveryBlocked, setRecoveryBlocked] = useState(!!recovery.error);
  const [{ pending, raw: receiptRaw }, setRecord] = useState({
    pending: recovery.pending,
    raw: recovery.raw,
  });
  const [operation, setOperation] = useState<Operation | null>(null);
  const retainedRaw = useRef(recovery.raw);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const busyRef = useRef(false);
  const interactiveRef = useRef(interactive);
  interactiveRef.current = interactive;
  const persist = useCallback(
    async (next: BackupRecovery | null, expected = retainedRaw.current) => {
      if (expected !== retainedRaw.current)
        throw new Error(
          'Backup recovery changed in another window. Reload to review its current request.',
        );
      const raw = next ? JSON.stringify(next) : null;
      await replaceVMRecoveryRecord(key, expected, raw);
      retainedRaw.current = raw;
      if (mounted.current) setRecord({ pending: next, raw });
      return raw;
    },
    [key],
  );

  useEffect(() => {
    if (!interactive || !active || !pending?.operationId) return;
    return startBackupOperationPolling(
      pending,
      receiptRaw,
      persist,
      (current) => {
        setOperation(current);
        setError('');
      },
      (current) => {
        setFeedback(`${backupActionLabel(pending.action)} ${current.status}.`);
        if (current.error) setError(current.error);
        onRefresh();
        if (current.volumeId && pending.action.kind === 'backup')
          setBackupId(current.volumeId);
        if (pending.action.kind === 'restore') {
          setBackupId(pending.action.backupId);
          if (current.volumeId) setRestoredId(current.volumeId);
        }
      },
      (error) =>
        setError(error instanceof Error ? error.message : String(error)),
    );
  }, [
    interactive,
    active,
    pending,
    receiptRaw,
    persist,
    onRefresh,
    setBackupId,
    setRestoredId,
  ]);

  async function submit(action: BackupAction) {
    if (
      !interactive ||
      busyRef.current ||
      action.hostId !== hostId ||
      action.projectId !== projectId
    )
      return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      // Persist the complete captured payload before submission. A reload or
      // changed inventory must not turn an uncertain retry into another action.
      const submittedRaw = await persist({ version: 1, action });
      if (!mounted.current || !interactiveRef.current) return;
      const result = await submitBackupAction(action);
      if (!mounted.current) return;
      if (result.operation) {
        if (result.operation.requestId !== action.values.requestId)
          throw new Error(
            'The host returned an operation for another request. Recover the retained original request.',
          );
        await persist(
          { version: 1, action, operationId: result.operation.id },
          submittedRaw,
        );
        setOperation(result.operation);
      } else await persist(null, submittedRaw);
      if (!mounted.current) return;
      setFeedback(
        result.operation
          ? `${backupActionLabel(action)} accepted. Tracking the original operation.`
          : `${backupActionLabel(action)} completed.`,
      );
      onRefresh();
      if (result.volume?.restoredFrom) setRestoredId(result.volume.id);
      if (result.volume?.backup && !result.volume.restoredFrom)
        setBackupId(result.volume.id);
      if (result.project && mounted.current && interactiveRef.current)
        openVMProject(desktop, {
          projectId: result.project.id,
          hostId: result.project.hostId,
          title: `VM · ${result.project.name}`,
        });
    } catch (error) {
      if (mounted.current)
        setError(error instanceof Error ? error.message : String(error));
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function action(value: BackupIntent) {
    return submit({ ...value, hostId, projectId });
  }

  async function releaseRequest() {
    if (!interactive || busyRef.current) return;
    const reviewedRaw = retainedRaw.current;
    const answer = await desktop.dialog({
      title: 'Release backup request?',
      message:
        'First inspect the original operation and storage. It may already have succeeded. Releasing this recovery record allows a separate new request; it does not stop accepted work.',
      buttons: [
        { label: 'Cancel', value: 'cancel', cancel: true },
        { label: 'Release Request', value: 'release' },
      ],
    });
    if (
      answer?.button !== 'release' ||
      !mounted.current ||
      !interactiveRef.current
    )
      return;
    try {
      await persist(null, reviewedRaw);
      setRecoveryBlocked(false);
      setError('');
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }

  return {
    error,
    setError,
    pending,
    operation,
    busy,
    recoveryBlocked,
    feedback,
    action,
    submit,
    releaseRequest,
    mounted,
    interactiveRef,
  };
}
