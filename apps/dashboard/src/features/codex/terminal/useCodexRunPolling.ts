import { codexSessions } from '../../../shared/domains/codex/session-api';
import { useEffect } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { desktopDatabase } from '../../../shared/api/desktop';
import { useVisiblePoller } from '../../../shared/api/useVisiblePoller';
import { sessionKey } from '../../../shared/domains/codex/api';
import type { VMTarget } from '../../../shared/domains/codex/session-api';
import type { CodexConnection } from '../session';
import {
  publishSessionMetadata,
  subscribeSessionMetadata,
} from '../../../shared/domains/codex/metadata';
import {
  publishSessionActivity,
  subscribeSessionActivity,
} from '../../../shared/domains/codex/activity';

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

  useVisiblePoller({
    enabled: visible,
    resetKey: `${currentSessionKey}:${runId}`,
    intervalMs: 4000,
    timeoutMs: 15000,
    canPoll: () => !desktopDatabase.getSnapshot(),
    read: async ({ signal, isCurrent }) => {
      const target: VMTarget | null = isVM
        ? {
            hostId: vmHostId,
            machineId: vmMachineId,
            machineName: vmMachineName,
          }
        : null;
      const received = await codexSessions(target).getRun(id, runId, signal);
      if (!isCurrent()) return;
      const session = publishSessionActivity(received);
      connection.current?.updateRunInfo(session);
      publishSessionMetadata(session);
      setMetadataError('');
    },
    onError: (error, { isCurrent }) => {
      if (!isCurrent()) return;
      setMetadataError(
        `Session activity may be outdated. ${error instanceof Error ? error.message : 'Choose Refresh in the manager.'}`,
      );
    },
  });
}
