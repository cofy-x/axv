import { useEffect } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { desktopDatabase } from '../../shared/api/desktop';
import { codexAPI, sessionKey } from './api';
import { vmCodexAPI } from './vm-api';
import type { VMTarget } from './vm-api';
import type { CodexConnection } from './session';
import { publishSessionMetadata, subscribeSessionMetadata } from './metadata';
import { publishSessionActivity, subscribeSessionActivity } from './activity';

interface UseCodexRunPollingOptions {
  id: string;
  runId: string;
  currentSessionKey: string;
  visible: boolean;
  isVM: boolean;
  vmHostId: string;
  vmMachineId: string;
  vmMachineName: string;
  connection: MutableRefObject<CodexConnection | null>;
  setMetadataError: Dispatch<SetStateAction<string>>;
}

export function useCodexRunPolling({
  id,
  runId,
  currentSessionKey,
  visible,
  isVM,
  vmHostId,
  vmMachineId,
  vmMachineName,
  connection,
  setMetadataError,
}: UseCodexRunPollingOptions) {
  useEffect(() => {
    const unsubscribe = subscribeSessionMetadata((session) => {
      if (sessionKey(session) === currentSessionKey)
        connection.current?.updateMetadata(session);
    });
    const unsubscribeActivity = subscribeSessionActivity((session) => {
      if (
        sessionKey(session) === currentSessionKey &&
        connection.current?.updateActivity(session)
      )
        setMetadataError('');
    });
    return () => {
      unsubscribe();
      unsubscribeActivity();
    };
  }, [id, runId, currentSessionKey, connection, setMetadataError]);

  useEffect(() => {
    let disposed = false;
    let pending: AbortController | null = null;
    const target: VMTarget | null = isVM
      ? { hostId: vmHostId, machineId: vmMachineId, machineName: vmMachineName }
      : null;
    const refresh = async () => {
      if (
        desktopDatabase.getSnapshot() ||
        pending ||
        disposed ||
        !visible ||
        document.visibilityState !== 'visible'
      )
        return;
      const controller = new AbortController();
      pending = controller;
      try {
        const received = target
          ? await vmCodexAPI.getRun(target, id, runId, controller.signal)
          : await codexAPI.getRun(id, runId, controller.signal);
        if (!disposed && !controller.signal.aborted) {
          const session = publishSessionActivity(received);
          connection.current?.updateRunInfo(session);
          publishSessionMetadata(session);
          setMetadataError('');
        }
      } catch (error) {
        if (!disposed && !controller.signal.aborted)
          setMetadataError(
            `Session activity may be outdated. ${error instanceof Error ? error.message : 'Choose Refresh in the manager.'}`,
          );
      } finally {
        if (pending === controller) pending = null;
      }
    };
    const focus = () => void refresh();
    const visibility = () => {
      if (document.visibilityState !== 'visible') pending?.abort();
      else void refresh();
    };
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 4000);
    globalThis.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      disposed = true;
      pending?.abort();
      clearInterval(timer);
      globalThis.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [
    id,
    runId,
    visible,
    isVM,
    vmHostId,
    vmMachineId,
    vmMachineName,
    connection,
    setMetadataError,
  ]);
}
