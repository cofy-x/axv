import { request } from '../../shared/api/http';
import type {
  AppCapabilities,
  AppCatalog,
  AppDataExport,
  AppRecord,
  AppSessionResponse,
  BundleInspection,
  ServiceLaunchResult,
  UpsertServiceInput,
} from './types';

export const APP_STORE_HEADER = 'X-AXV-Apps-Store';
export const APP_GRANTS_HEADER = 'X-AXV-App-Grants';
export const APP_EXPECTED_GEN_HEADER = 'X-AXV-Expected-Generation';

function storeHeaders(
  storeId: string,
  extra?: Record<string, string>,
): Record<string, string> {
  return { [APP_STORE_HEADER]: storeId, ...extra };
}

function zipBlob(zipBytes: Uint8Array): Blob {
  const copy = new Uint8Array(zipBytes.byteLength);
  copy.set(zipBytes);
  return new Blob([copy], { type: 'application/zip' });
}

export const appsApi = {
  list: () => request<AppCatalog>('/apps'),

  inspect: (storeId: string, zipBytes: Uint8Array) =>
    request<BundleInspection>('/apps/inspect', {
      method: 'POST',
      headers: storeHeaders(storeId, { 'Content-Type': 'application/zip' }),
      body: zipBlob(zipBytes),
    }),

  install: (
    storeId: string,
    zipBytes: Uint8Array,
    grants: AppCapabilities,
    expectedGeneration?: number,
  ) =>
    request<{ app: AppRecord }>('/apps/install', {
      method: 'POST',
      headers: storeHeaders(storeId, {
        'Content-Type': 'application/zip',
        [APP_GRANTS_HEADER]: JSON.stringify(grants),
        ...(expectedGeneration !== undefined
          ? { [APP_EXPECTED_GEN_HEADER]: String(expectedGeneration) }
          : {}),
      }),
      body: zipBlob(zipBytes),
    }),

  update: (
    storeId: string,
    app: Pick<AppRecord, 'id' | 'generation'>,
    patch: { enabled?: boolean; grants?: AppCapabilities },
  ) =>
    request<{ app: AppRecord }>(`/apps/${encodeURIComponent(app.id)}`, {
      method: 'PUT',
      headers: storeHeaders(storeId),
      body: JSON.stringify({
        ...patch,
        expectedGeneration: app.generation,
      }),
    }),

  upsertService: (storeId: string, input: UpsertServiceInput) =>
    request<{ app: AppRecord }>('/apps/services', {
      method: 'POST',
      headers: storeHeaders(storeId),
      body: JSON.stringify(input),
    }),

  launchService: (storeId: string, id: string) =>
    request<ServiceLaunchResult>(`/apps/${encodeURIComponent(id)}/launch`, {
      method: 'POST',
      headers: storeHeaders(storeId),
      body: '{}',
    }),

  uninstall: (storeId: string, app: Pick<AppRecord, 'id' | 'generation'>) =>
    request<{ app: AppRecord }>(
      `/apps/${encodeURIComponent(app.id)}?generation=${app.generation}`,
      { method: 'DELETE', headers: storeHeaders(storeId) },
    ),

  exportData: (storeId: string, id: string) =>
    request<AppDataExport>(`/apps/${encodeURIComponent(id)}/data`, {
      headers: storeHeaders(storeId),
    }),

  purgeData: (storeId: string, app: Pick<AppRecord, 'id' | 'generation'>) =>
    request<{ app: AppRecord }>(
      `/apps/${encodeURIComponent(app.id)}/data?generation=${app.generation}`,
      { method: 'DELETE', headers: storeHeaders(storeId) },
    ),

  createSession: (
    storeId: string,
    app: Pick<AppRecord, 'id' | 'digest' | 'generation'>,
    clientId: string,
    windowId: string,
  ) =>
    request<AppSessionResponse>(
      `/apps/${encodeURIComponent(app.id)}/sessions`,
      {
        method: 'POST',
        headers: storeHeaders(storeId),
        body: JSON.stringify({
          digest: app.digest ?? '',
          generation: app.generation,
          clientId,
          windowId,
        }),
      },
    ),

  renewSession: (storeId: string, appId: string, sessionId: string) =>
    request<{ ok: boolean; expiresAt: string }>(
      `/apps/${encodeURIComponent(appId)}/sessions/${encodeURIComponent(sessionId)}/renew`,
      {
        method: 'POST',
        headers: storeHeaders(storeId),
        body: '{}',
      },
    ),

  rpc: <T = unknown>(
    storeId: string,
    appId: string,
    sessionId: string,
    method: string,
    params?: unknown,
  ) =>
    request<T>(
      `/apps/${encodeURIComponent(appId)}/sessions/${encodeURIComponent(sessionId)}/rpc`,
      {
        method: 'POST',
        headers: storeHeaders(storeId),
        body: JSON.stringify(
          params === undefined ? { method } : { method, params },
        ),
      },
    ),

  releaseSession: (storeId: string, appId: string, sessionId: string) =>
    request<{ ok: boolean }>(
      `/apps/${encodeURIComponent(appId)}/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE', headers: storeHeaders(storeId) },
    ),
};
