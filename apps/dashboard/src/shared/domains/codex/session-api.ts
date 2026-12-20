import { computeHostHeaders } from '../../api/compute';
import { requestDesktop } from '../../api/desktop';
import { AXV_HEADERS } from '../../api/headers';
import { request } from '../../api/http';
import { codexReadSignal, hostCodexPath, isVMSession } from './api';
import type { CodexMetadataPatch, CodexSessionRecord } from './api';

export interface VMTarget {
  hostId: string;
  machineId: string;
  machineName: string;
}

export function tagVMSession(
  session: CodexSessionRecord,
  target: VMTarget,
): CodexSessionRecord {
  return {
    ...session,
    // Older guest images and saved runs describe their own CLI as the host CLI.
    ...(session.reason && {
      reason: session.reason.replace('the host CLI', 'the VM CLI'),
    }),
    target: 'vm',
    hostId: target.hostId,
    machineId: target.machineId,
    machineName: target.machineName,
    fullAuto: true,
  };
}

export function guestCodexPath(machineId: string) {
  return `/compute/machines/${encodeURIComponent(machineId)}/guest/codex`;
}

class CodexSessions {
  private readonly path: string;

  private readonly target: VMTarget | null;

  constructor(target: VMTarget | null) {
    this.target = target && { ...target };
    this.path = `${target ? guestCodexPath(target.machineId) : hostCodexPath}/sessions`;
  }

  private send<T>(suffix: string, init: RequestInit, databaseId?: string) {
    const path = this.path + suffix;
    if (this.target)
      return request<T>(path, {
        ...init,
        headers: computeHostHeaders(this.target.hostId),
      });
    return requestDesktop<T>(path, {
      ...init,
      ...(databaseId
        ? { headers: { [AXV_HEADERS.databaseId]: databaseId } }
        : {}),
    });
  }

  private async session(
    suffix: string,
    init: RequestInit,
    databaseId?: string,
  ) {
    const { session } = await this.send<{ session: CodexSessionRecord }>(
      suffix,
      init,
      databaseId,
    );
    return this.target ? tagVMSession(session, this.target) : session;
  }

  async list(signal?: AbortSignal) {
    const result = await this.send<{ sessions: CodexSessionRecord[] }>('', {
      signal: codexReadSignal(signal),
    });
    const target = this.target;
    if (!target) return result;
    return {
      sessions: Array.isArray(result.sessions)
        ? result.sessions.map((item) => tagVMSession(item, target))
        : [],
    };
  }

  get(id: string, signal?: AbortSignal) {
    return this.session(`/${encodeURIComponent(id)}`, {
      signal: this.target ? codexReadSignal(signal) : signal,
    });
  }

  getRun(id: string, runId: string, signal?: AbortSignal) {
    return this.session(runPath(id, runId), {
      signal: codexReadSignal(signal),
    });
  }

  create(requestId: string, projectPath?: string, databaseId?: string) {
    return this.session(
      '',
      { method: 'POST', body: JSON.stringify({ requestId, projectPath }) },
      databaseId,
    );
  }

  end(id: string, runId: string) {
    return this.session(`${runPath(id, runId)}/end`, { method: 'POST' });
  }

  reviewActivity(id: string, runId: string, eventId: string) {
    return this.session(`${runPath(id, runId)}/activity/review`, {
      method: 'POST',
      body: JSON.stringify({ eventId }),
      signal: codexReadSignal(),
    });
  }

  resume(
    id: string,
    requestId: string,
    expectedRunId: string,
    databaseId?: string,
  ) {
    return this.session(
      `/${encodeURIComponent(id)}/resume`,
      { method: 'POST', body: JSON.stringify({ requestId, expectedRunId }) },
      databaseId,
    );
  }

  update(id: string, patch: CodexMetadataPatch) {
    return this.session(`/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }
}

function runPath(id: string, runId: string) {
  return `/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}`;
}

export const hostCodexSessions = new CodexSessions(null);

export function codexSessions(target: VMTarget | null) {
  return target ? new CodexSessions(target) : hostCodexSessions;
}

export function codexTargetAPI(session: CodexSessionRecord) {
  if (!isVMSession(session)) return hostCodexSessions;
  return codexSessions({
    hostId: session.hostId,
    machineId: session.machineId,
    machineName: session.machineName || session.machineId,
  });
}
