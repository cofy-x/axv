import { computeHostHeaders } from '../../api/compute';
import { request } from '../../api/http';
import type { ProjectFile } from './api';
import type { VMProjectBinding } from './vm-project-binding';

export type { VMProjectBinding } from './vm-project-binding';

export interface VMProject {
  id: string;
  hostId: string;
  kind: 'vm';
  name: string;
  volumeId: string;
  root: string;
  rootIdentity: string;
  revision: number;
  createdAt: string;
}

export interface VMProjectContent {
  project: VMProject;
  binding: VMProjectBinding;
  path: string;
  content: string;
  sha256: string;
  size: number;
  modifiedAt: string;
  unchanged?: boolean;
}

const base = '/compute/projects';
const projectPath = (id: string) => `${base}/${encodeURIComponent(id)}`;

function operation<T>(
  id: string,
  binding: VMProjectBinding,
  action: string,
  values: object,
  signal?: AbortSignal,
) {
  return request<T>(`${projectPath(id)}/files/${action}`, {
    method: 'POST',
    headers: computeHostHeaders(binding.hostId),
    body: JSON.stringify({ binding, ...values }),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
      : AbortSignal.timeout(30000),
  });
}

export const vmProjectsAPI = {
  list: (hostId: string, signal?: AbortSignal, generation?: number) =>
    request<{ projects: VMProject[] }>(base, {
      headers: computeHostHeaders(hostId, generation),
      cache: 'no-store',
      signal,
    }),
  register: (
    hostId: string,
    values: {
      requestId: string;
      volumeId: string;
      volumeRevision: number;
      machineId: string;
      root: string;
      name?: string;
    },
  ) =>
    request<{ project: VMProject }>(base, {
      method: 'POST',
      headers: computeHostHeaders(hostId),
      body: JSON.stringify(values),
      signal: AbortSignal.timeout(30000),
    }),
  binding: async (id: string, hostId: string, signal?: AbortSignal) => {
    const deadline = AbortSignal.timeout(30000);
    const read = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const result = await request<{
      project: VMProject;
      binding: VMProjectBinding;
    }>(`${projectPath(id)}/binding`, {
      headers: computeHostHeaders(hostId),
      signal: read,
    });
    read.throwIfAborted();
    return result;
  },
  files: (
    id: string,
    binding: VMProjectBinding,
    path: string,
    cursor = '',
    signal?: AbortSignal,
  ) =>
    operation<{
      project: VMProject;
      binding: VMProjectBinding;
      entries: ProjectFile[];
      nextCursor?: string;
      truncated?: boolean;
    }>(id, binding, 'list', { path, cursor }, signal),
  read: (
    id: string,
    binding: VMProjectBinding,
    path: string,
    signal?: AbortSignal,
    knownSha256?: string,
  ) =>
    operation<VMProjectContent>(
      id,
      binding,
      'read',
      knownSha256 ? { path, knownSha256 } : { path },
      signal,
    ),
  write: (
    id: string,
    binding: VMProjectBinding,
    path: string,
    content: string,
    expectedSha256: string,
  ) =>
    operation<VMProjectContent>(id, binding, 'write', {
      path,
      content,
      expectedSha256,
    }),
  mkdir: (id: string, binding: VMProjectBinding, path: string) =>
    operation<ProjectFile>(id, binding, 'mkdir', { path }),
  delete: (id: string, hostId: string, requestId: string, revision: number) =>
    request<{ deleted: boolean; project: VMProject }>(
      `${projectPath(id)}/delete`,
      {
        method: 'POST',
        headers: computeHostHeaders(hostId),
        body: JSON.stringify({ requestId, revision }),
        signal: AbortSignal.timeout(30000),
      },
    ),
};
