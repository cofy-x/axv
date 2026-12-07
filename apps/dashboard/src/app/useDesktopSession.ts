import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { usePreferences } from '../features/appearance/usePreferences';
import type { ConnectionStatus } from '../shared/api/connection';
import { createPollingTask } from '../shared/api/polling-task';
import { desktopDatabase } from '../shared/api/desktop';
import { APIError } from '../shared/api/http';
import { desktopApi } from './api';
import type { ReadyDesktop } from './useBootstrap';
import { useLayoutPersistence } from './useLayoutPersistence';

type DesktopAccess =
  | { phase: ConnectionStatus }
  | { phase: 'authorization-required'; message: string };

export function startDesktopHealthChecks(
  onConnected: () => void,
  onError: (error: unknown) => void,
  flushLayout: () => Promise<void>,
) {
  let latestRead: symbol | null = null;
  let periodicRead: symbol | null = null;
  let manualRead: symbol | undefined;
  const lifetime = new AbortController();

  async function probe(
    read: symbol,
    signal: AbortSignal,
    retryLayout: boolean,
  ) {
    await desktopApi.health(signal);
    desktopDatabase.assertActive();
    signal.throwIfAborted();
    if (latestRead !== read) return;
    onConnected();
    if (retryLayout) void flushLayout();
  }

  const poller = createPollingTask({
    intervalMs: 5000,
    timeoutMs: 15000,
    read: async ({ signal }) => {
      if (manualRead || desktopDatabase.getSnapshot()) return;
      periodicRead = latestRead = Symbol();
      await probe(periodicRead, signal, true);
    },
    onError: (error) => {
      if (latestRead === periodicRead) onError(error);
    },
  });
  // Bootstrap already checked the connection. Keep the first periodic retry at 5s.
  const timer = setTimeout(() => poller.start(), 5000);

  const refresh = async () => {
    if (desktopDatabase.getSnapshot()) return;
    const read = Symbol();
    manualRead = read;
    latestRead = read;
    try {
      await probe(
        read,
        AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]),
        false,
      );
    } catch (error) {
      if (latestRead === read) onError(error);
    } finally {
      if (manualRead === read) manualRead = undefined;
    }
  };
  const visibility = () => {
    if (desktopDatabase.getSnapshot()) return;
    if (document.visibilityState === 'hidden') void flushLayout();
    else void refresh();
  };
  const focus = () => void refresh();
  globalThis.addEventListener('focus', focus);
  document.addEventListener('visibilitychange', visibility);
  return {
    refresh,
    stop() {
      latestRead = null;
      clearTimeout(timer);
      poller.stop();
      lifetime.abort();
      globalThis.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', visibility);
    },
  };
}

export function useDesktopSession({ bootstrap, clientId }: ReadyDesktop) {
  const [access, setAccess] = useState<DesktopAccess>({ phase: 'connected' });
  const reportConnection = useCallback((phase: ConnectionStatus) => {
    setAccess((previous) =>
      previous.phase === 'authorization-required' || previous.phase === phase
        ? previous
        : { phase },
    );
  }, []);
  const appearance = usePreferences(reportConnection, bootstrap.preferences);
  const databaseError = useSyncExternalStore(
    desktopDatabase.subscribe,
    desktopDatabase.getSnapshot,
  );
  const layout = useLayoutPersistence(clientId, reportConnection);
  const { flushLayout } = layout;
  const health = useRef<ReturnType<typeof startDesktopHealthChecks> | null>(
    null,
  );
  useEffect(() => {
    if (databaseError) return;
    const checks = startDesktopHealthChecks(
      () =>
        setAccess((previous) =>
          previous.phase === 'connected' ? previous : { phase: 'connected' },
        ),
      (error) => {
        if (
          error instanceof APIError &&
          error.code === 'authentication_required'
        ) {
          setAccess({
            phase: 'authorization-required',
            message: error.message,
          });
        } else reportConnection('offline');
      },
      flushLayout,
    );
    health.current = checks;
    return () => {
      health.current = null;
      checks.stop();
    };
  }, [databaseError, reportConnection, flushLayout]);
  const retryAuthentication = useCallback(async () => {
    await health.current?.refresh();
  }, []);
  const authorizationRequired = access.phase === 'authorization-required';
  return {
    ...layout,
    connection:
      databaseError || authorizationRequired
        ? ('offline' as const)
        : access.phase,
    appearance,
    databaseError,
    authenticationError: authorizationRequired ? access.message : '',
    retryAuthentication,
  };
}
