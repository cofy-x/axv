import { useEffect, useState } from 'react';
import { connectionAPI, validateAuthorizationURL } from './api';
import type {
  ConnectionInfo,
  LocalRemoteSnapshot,
  LocalRemoteStatus,
  RemoteState,
} from './types';

interface LocalRemoteStatusOptions {
  interactive: boolean;
  info?: ConnectionInfo;
  changing: boolean;
  hasConnectionError: boolean;
  diagnosticsOpen: boolean;
  revision: number;
  updatedAt?: number;
}

const emptyLocalSnapshot: LocalRemoteSnapshot = { loading: false };

export function needsLocalRemoteStatus({
  interactive,
  info,
  changing,
  hasConnectionError,
  diagnosticsOpen,
}: Omit<LocalRemoteStatusOptions, 'revision' | 'updatedAt'>): boolean {
  const remoteState = info?.remote.state;
  const hasMessage = !!info?.remote.message;
  const local = info?.local === true;
  const supported = info?.remote.supported === true;
  return (
    interactive &&
    !changing &&
    !hasConnectionError &&
    local &&
    supported &&
    (remoteState === 'needs-login' ||
      remoteState === 'needs-https' ||
      remoteState === 'error' ||
      (remoteState === 'ready' && hasMessage) ||
      diagnosticsOpen)
  );
}

export function beginLocalRemoteFetch(
  previous: LocalRemoteSnapshot,
  remoteState: RemoteState,
): LocalRemoteSnapshot {
  const enteringLogin = remoteState === 'needs-login' && !previous.authUrl;
  const shouldShowLoading = !previous.status || enteringLogin;
  return {
    ...previous,
    ...(remoteState !== 'needs-login'
      ? { authUrl: undefined, authError: undefined }
      : {}),
    loading: shouldShowLoading,
    error: undefined,
  };
}

export function deriveLocalRemoteSnapshot(
  remoteState: RemoteState,
  status?: LocalRemoteStatus,
): LocalRemoteSnapshot {
  if (!status) return emptyLocalSnapshot;
  let authUrl: string | undefined;
  let authError: string | undefined;
  if (remoteState === 'needs-login' && status.state === 'needs-login') {
    try {
      authUrl = validateAuthorizationURL(status.authUrl);
    } catch (error) {
      authError =
        error instanceof Error
          ? error.message
          : 'The authorization address is unavailable. Refresh to retry.';
    }
  }
  const localError =
    status.state === remoteState && status.error ? status.error : undefined;
  return {
    status,
    authUrl,
    authError,
    localError,
    loading: false,
  };
}

export function useLocalRemoteStatus({
  interactive,
  info,
  changing,
  hasConnectionError,
  diagnosticsOpen,
  revision,
  updatedAt,
}: LocalRemoteStatusOptions): LocalRemoteSnapshot {
  const [snapshot, setSnapshot] =
    useState<LocalRemoteSnapshot>(emptyLocalSnapshot);
  const remoteState = info?.remote.state;
  const needsFetch = needsLocalRemoteStatus({
    interactive,
    info,
    changing,
    hasConnectionError,
    diagnosticsOpen,
  });

  useEffect(() => {
    if (!needsFetch || !remoteState) {
      setSnapshot(emptyLocalSnapshot);
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(8000),
    ]);
    setSnapshot((previous) => beginLocalRemoteFetch(previous, remoteState));
    void connectionAPI
      .localStatus({ local: true }, signal)
      .then((status) => {
        if (controller.signal.aborted) return;
        signal.throwIfAborted();
        setSnapshot(deriveLocalRemoteSnapshot(remoteState, status));
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const message =
          error instanceof Error
            ? error.message
            : remoteState === 'needs-login'
              ? 'Could not load authorization. Refresh to retry.'
              : 'Could not load local status details. Refresh to retry.';
        setSnapshot((previous) => ({
          ...previous,
          ...(remoteState !== 'needs-login'
            ? { authUrl: undefined, authError: undefined }
            : { authError: message }),
          loading: false,
          error: message,
        }));
      });
    return () => controller.abort();
  }, [needsFetch, remoteState, revision, updatedAt]);

  if (!needsFetch) return emptyLocalSnapshot;
  if (
    remoteState !== 'needs-login' &&
    (snapshot.authUrl || snapshot.authError)
  ) {
    return { ...snapshot, authUrl: undefined, authError: undefined };
  }
  return snapshot;
}
