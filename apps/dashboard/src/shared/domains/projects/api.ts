import { request as unboundRequest } from '../../api/http';
import {
  requestDesktop as request,
  requestDesktopBlob,
  desktopDatabase,
} from '../../api/desktop';

export interface Project {
  id: string;
  kind: 'host';
  name: string;
  rootPath: string;
  createdAt: string;
}

export interface ProjectFile {
  name: string;
  path: string;
  kind: 'file' | 'folder' | 'symlink';
  size: number;
  modifiedAt: string;
}

export interface ProjectContent {
  projectId: string;
  path: string;
  name: string;
  content: string;
  size: number;
}

export interface HostDirectories {
  path: string;
  parentPath: string | null;
  homePath: string;
  directories: { name: string; path: string }[];
  truncated: boolean;
}

export const projectsAPI = {
  directories: (path?: string, signal?: AbortSignal) =>
    unboundRequest<HostDirectories>(
      `/host/directories${path ? `?path=${encodeURIComponent(path)}` : ''}`,
      { signal },
    ),
  list: (signal?: AbortSignal) =>
    request<{ projects: Project[] }>('/projects', { signal }),
  register: (rootPath: string) =>
    request<{ project: Project }>('/projects', {
      method: 'POST',
      body: JSON.stringify({ rootPath }),
    }),
  delete: (id: string) =>
    request<{ deleted: boolean; project: Project }>(
      `/projects/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
  files: (id: string, path: string, cursor = '', signal?: AbortSignal) =>
    request<{
      project: Project;
      entries: ProjectFile[];
      nextCursor?: string;
      truncated?: boolean;
    }>(
      `/projects/${encodeURIComponent(id)}/files?${new URLSearchParams({ path, cursor })}`,
      { signal },
    ),
  read: (id: string, path: string, signal?: AbortSignal) =>
    request<ProjectContent>(
      `/projects/${encodeURIComponent(id)}/file?${new URLSearchParams({ path })}`,
      { signal },
    ),
  download: async (id: string, path: string) => {
    const blob = await requestDesktopBlob(
      `/projects/${encodeURIComponent(id)}/download?${new URLSearchParams({ path })}`,
    );
    desktopDatabase.assertActive();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    try {
      link.href = url;
      link.download = path.split('/').at(-1) || 'download';
      link.hidden = true;
      document.body.append(link);
      link.click();
    } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  },
};
