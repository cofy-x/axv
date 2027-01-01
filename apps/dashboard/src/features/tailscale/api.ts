import { request } from '../../shared/api/http';
import type { ConnectionInfo, LocalRemoteStatus, RemoteInfo } from './types';

export function canAuthorize(info?: Pick<ConnectionInfo, 'local' | 'remote'>) {
  return info?.local === true && info.remote.state === 'needs-login';
}

export function validateAuthorizationURL(authUrl?: string) {
  if (!authUrl) return undefined;
  let url: URL;
  try {
    url = new URL(authUrl);
  } catch {
    throw new Error(
      'The authorization address is unavailable. Refresh to retry.',
    );
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'login.tailscale.com' ||
    url.port ||
    url.username ||
    url.password ||
    !/^https:\/\/login\.tailscale\.com\/a\/[A-Za-z0-9]+$/.test(authUrl)
  )
    throw new Error(
      'The authorization address is unavailable. Refresh to retry.',
    );
  return url.href;
}

export function readyURL(info?: ConnectionInfo) {
  if (info?.remote.state !== 'ready' || !info.remote.url) return undefined;
  try {
    const url = new URL(info.remote.url);
    if (
      url.protocol !== 'https:' ||
      !url.hostname.endsWith('.ts.net') ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/' ||
      url.href !== `${url.origin}/`
    )
      return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

export const connectionAPI = {
  status: (signal?: AbortSignal) =>
    request<ConnectionInfo>('/connection', { signal, cache: 'no-store' }),
  setEnabled(info: ConnectionInfo, enabled: boolean, signal?: AbortSignal) {
    if (!info.local || !info.remote.supported)
      return Promise.reject(
        new Error('Manage remote access on the computer running AXV.'),
      );
    return request<RemoteInfo>('/remote', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
      signal,
    });
  },
  async localStatus(
    info: Pick<ConnectionInfo, 'local'>,
    signal?: AbortSignal,
  ): Promise<LocalRemoteStatus | undefined> {
    // Remote viewers must never request the local status endpoint.
    if (info.local !== true) return undefined;
    return request<LocalRemoteStatus>('/remote/status', {
      signal,
      cache: 'no-store',
    });
  },
  async authorizationURL(
    info: Pick<ConnectionInfo, 'local' | 'remote'>,
    signal?: AbortSignal,
  ) {
    // Remote viewers must never request an enrollment capability.
    if (!canAuthorize(info)) return undefined;
    const status = await connectionAPI.localStatus(info, signal);
    if (!status || status.state !== 'needs-login' || !status.authUrl)
      return undefined;
    return validateAuthorizationURL(status.authUrl);
  },
};
