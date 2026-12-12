import type { Machine } from '../machines/types';
import { computeHostHeaders } from '../../api/compute';
import { request } from '../../api/http';
import { codexReadSignal } from './api';
import { guestCodexPath, codexSessions } from './session-api';
import type { VMTarget } from './session-api';
import type { CodexInfo } from './api';

export interface GuestCodexInstallStatus {
  state: 'idle' | 'running' | 'succeeded' | 'failed';
  message?: string;
  updatedAt?: string;
}

export interface GuestCodexInfo extends CodexInfo {
  authMode: 'oauth' | 'api_key' | 'proxy' | 'none';
  hostProxyAvailable: boolean;
  hostProxyMode?: 'oauth' | 'api_key';
  codexSha256?: string;
  codexSource?: 'tools_disk' | 'local_bin' | 'system';
  hostBinaryAvailable?: boolean;
  hostCodexVersion?: string;
  hostCodexSha256?: string;
  updateAvailable?: boolean;
  fullAutoDefault: boolean;
  install: GuestCodexInstallStatus;
}

export const vmCodexAPI = {
  info: (target: VMTarget, signal?: AbortSignal) =>
    request<GuestCodexInfo>(`${guestCodexPath(target.machineId)}/info`, {
      headers: computeHostHeaders(target.hostId),
      signal: codexReadSignal(signal),
    }),
  install: (target: VMTarget) =>
    request<GuestCodexInstallStatus>(
      `${guestCodexPath(target.machineId)}/install`,
      {
        method: 'POST',
        headers: computeHostHeaders(target.hostId),
      },
    ),
  sync: (target: VMTarget) =>
    request<GuestCodexInstallStatus>(
      `${guestCodexPath(target.machineId)}/sync`,
      {
        method: 'POST',
        headers: computeHostHeaders(target.hostId),
      },
    ),
  installStatus: (target: VMTarget, signal?: AbortSignal) =>
    request<GuestCodexInstallStatus>(
      `${guestCodexPath(target.machineId)}/install`,
      {
        headers: computeHostHeaders(target.hostId),
        signal: codexReadSignal(signal),
      },
    ),
  terminalURL: (
    target: VMTarget,
    sessionId: string,
    runId: string,
    baseURL: string,
    cols: number,
    rows: number,
  ) => {
    const url = new URL(
      `/api${guestCodexPath(target.machineId)}/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}/terminal`,
      baseURL,
    );
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('cols', String(cols));
    url.searchParams.set('rows', String(rows));
    url.searchParams.set('hostId', target.hostId);
    return url.href;
  },
};

export function vmTargetFor(machine: Machine): VMTarget {
  return {
    hostId: machine.hostId,
    machineId: machine.id,
    machineName: machine.spec.name || machine.id,
  };
}

export function vmCodexTargets(machines: Machine[]) {
  return machines
    .filter(
      (machine) =>
        machine.status === 'running' &&
        machine.ready &&
        machine.guestCapabilities?.includes('codex'),
    )
    .map(vmTargetFor);
}

/** Each unavailable guest contributes an empty list while the other sources remain usable. */
export function listVMSessions(targets: VMTarget[], signal: AbortSignal) {
  return Promise.all(
    targets.map((target) =>
      codexSessions(target)
        .list(signal)
        .then((result) => result.sessions)
        .catch(() => []),
    ),
  );
}
