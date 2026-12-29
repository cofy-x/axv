import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { isVMSession, sessionWindowTitle } from '../domains/codex/api';
import type { CodexSessionRecord } from '../domains/codex/api';
import type { ReviewTarget } from '../domains/github-review/inbox';
import type { Machine } from '../domains/machines/api';
import type { VMProjectBinding } from '../domains/projects/vm-api';

// The stable opener scopes transient navigation to one desktop instance.
const remoteAccessRequests = new WeakMap<DesktopAPI['openApp'], string>();

export function openRemoteAccessPreferences(desktop: DesktopAPI) {
  const windowId = desktop.openApp('appearance');
  if (windowId) remoteAccessRequests.set(desktop.openApp, windowId);
}

export function consumeRemoteAccessRequest(
  openApp: DesktopAPI['openApp'],
  windowId: string,
) {
  if (remoteAccessRequests.get(openApp) !== windowId) return false;
  remoteAccessRequests.delete(openApp);
  return true;
}

export function openNotificationSettings(desktop: DesktopAPI) {
  const id = desktop.openApp('notifications');
  desktop.updateWindowState(id, { notificationTab: 'settings' });
}

export function openNotificationHistory(desktop: DesktopAPI) {
  const id = desktop.openApp('notifications');
  desktop.updateWindowState(id, {
    notificationTab: 'history',
    notificationReference: undefined,
  });
}

export interface CloudflarePublishTarget {
  binding: VMProjectBinding;
  port: number;
}

export function openCloudflarePublishing(
  desktop: DesktopAPI,
  target: CloudflarePublishTarget,
) {
  const id = desktop.openApp('cloudflare');
  desktop.updateWindowState(id, (current) => ({
    ...current,
    cloudflareTab: 'publishing',
    cloudflarePublishRequest: {
      id: crypto.randomUUID(),
      binding: { ...target.binding },
      port: target.port,
    },
  }));
  return id;
}

export function openTerminalWindow(desktop: DesktopAPI, projectPath?: string) {
  const titles = new Set(desktop.windows.map((window) => window.title));
  const project = projectPath?.split(/[\\/]/).filter(Boolean).at(-1);
  const baseTitle =
    projectPath === undefined
      ? 'Terminal'
      : `Terminal · ${project || projectPath || 'Project'}`;
  let number = 1;
  let title = baseTitle;
  while (titles.has(title)) title = `${baseTitle} ${++number}`;
  const params = {
    sessionId: crypto.randomUUID(),
    ...(projectPath === undefined ? {} : { projectPath }),
  };
  return desktop.openApp('terminal', params, { title });
}

export function openCodexSession(
  desktop: DesktopAPI,
  session: CodexSessionRecord,
  scope?: { volumeId?: string; bootId?: string },
) {
  return openCodexSessionTarget(desktop, {
    sessionId: session.id,
    runId: session.runId,
    ...(isVMSession(session)
      ? {
          volumeId: scope?.volumeId,
          bootId: scope?.bootId,
          hostId: session.hostId!,
          machineId: session.machineId!,
          machineName: session.machineName || session.machineId!,
        }
      : {}),
    title: sessionWindowTitle(session),
  });
}

export function openCodexSessionTarget(
  desktop: DesktopAPI,
  target: {
    sessionId: string;
    runId: string;
    hostId?: string;
    machineId?: string;
    machineName?: string;
    volumeId?: string;
    bootId?: string;
    title?: string;
  },
) {
  const isVM = !!target.hostId && !!target.machineId;
  return desktop.openApp(
    'codex',
    isVM
      ? {
          sessionId: target.sessionId,
          runId: target.runId,
          target: 'vm',
          ...(target.volumeId && { volumeId: target.volumeId }),
          ...(target.bootId && { bootId: target.bootId }),
          hostId: target.hostId!,
          machineId: target.machineId!,
          machineName: target.machineName || target.machineId!,
        }
      : { sessionId: target.sessionId, runId: target.runId },
    target.title ? { title: target.title } : undefined,
  );
}

export function openCodexNewVMSession(
  desktop: DesktopAPI,
  target: {
    hostId?: string;
    machineId: string;
    projectId?: string;
    projectPath?: string;
  },
) {
  const id = desktop.openApp('codex');
  // The manager is a singleton. Its original window params don't change on reopen.
  desktop.updateWindowState(id, {
    newVmRequest: crypto.randomUUID(),
    newVmHostId: target.hostId,
    newVmMachineId: target.machineId,
    newVmProjectId: target.projectId,
    newVmProjectPath: target.projectPath,
  });
  return id;
}

export function openCodexHostFolder(desktop: DesktopAPI, projectPath: string) {
  const id = desktop.openApp('codex');
  desktop.updateWindowState(id, {
    newHostFolderRequest: crypto.randomUUID(),
    newHostFolderPath: projectPath,
  });
  return id;
}

export function openCodexEnvironment(desktop: DesktopAPI) {
  return desktop.openApp('codex-environment');
}

export function openCreateMachine(desktop: DesktopAPI) {
  return desktop.openApp('machine-create');
}

export function openMachineInspectorTarget(
  desktop: DesktopAPI,
  target: { hostId: string; machineId: string; title: string },
) {
  return desktop.openApp(
    'machine-inspector',
    { hostId: target.hostId, machineId: target.machineId },
    { title: target.title },
  );
}

export function openMachineInspector(desktop: DesktopAPI, machine: Machine) {
  return openMachineInspectorTarget(desktop, {
    hostId: machine.hostId,
    machineId: machine.id,
    title: `${machine.spec.name} — Inspector`,
  });
}

export function openHostProject(
  desktop: DesktopAPI,
  target: { projectId: string; title: string },
) {
  return desktop.openApp(
    'project-files',
    { projectId: target.projectId },
    { title: target.title },
  );
}

export function openVMProjectsLauncher(
  desktop: DesktopAPI,
  options?: { location?: 'vm' },
) {
  return desktop.openApp(
    'project-files',
    options?.location ? { projectLocation: options.location } : {},
  );
}

export function openVMProject(
  desktop: DesktopAPI,
  target: {
    hostId: string;
    projectId: string;
    title: string;
    scope?: { machineId: string; volumeId: string };
  },
) {
  return desktop.openApp(
    'project-files',
    {
      vmProjectId: target.projectId,
      hostId: target.hostId,
      ...(target.scope && {
        machineId: target.scope.machineId,
        vmProjectVolumeId: target.scope.volumeId,
      }),
    },
    { title: target.title },
  );
}

export function openVMProjectTasks(
  desktop: DesktopAPI,
  target: { hostId: string; projectId: string; title: string },
) {
  return desktop.openApp(
    'project-files',
    { hostId: target.hostId, vmTasksProjectId: target.projectId },
    { title: target.title },
  );
}

export function openVMProjectVolume(
  desktop: DesktopAPI,
  target: {
    hostId: string;
    machineId: string;
    volumeId: string;
    title: string;
    initialMode?: string;
  },
) {
  return desktop.openApp(
    'project-files',
    {
      hostId: target.hostId,
      machineId: target.machineId,
      vmProjectVolumeId: target.volumeId,
      ...(target.initialMode ? { initialMode: target.initialMode } : {}),
    },
    { title: target.title },
  );
}

export interface GitHubReviewPullRequestLink {
  repository: string;
  number: number;
  url: string;
  headSha?: string;
}

export function openGitHubReviewPullRequest(
  desktop: DesktopAPI,
  request: GitHubReviewPullRequestLink,
) {
  const id = desktop.openApp('github-review');
  if (!id) return;
  desktop.updateWindowState(id, (state) => {
    const next: Record<string, unknown> = {
      ...state,
      githubReviewTab: 'history',
      githubReviewPullRequest: {
        repository: request.repository,
        number: request.number,
        url: request.url,
        ...(request.headSha ? { headSha: request.headSha } : {}),
        requestId: crypto.randomUUID(),
      },
    };
    delete next.githubReviewTarget;
    return next;
  });
}

export function openGitHubReviewTarget(
  desktop: DesktopAPI,
  target: ReviewTarget,
) {
  const id = desktop.openApp('github-review');
  if (!id) return;
  desktop.updateWindowState(id, (state) => ({
    ...state,
    githubReviewTab: 'history',
    githubReviewTarget: {
      repository: target.repository,
      number: target.number,
      baseSha: target.baseSha,
      headSha: target.headSha,
      requestId: crypto.randomUUID(),
    },
  }));
}

export function openWorkflows(
  desktop: DesktopAPI,
  target: { projectId: string } | { runId: string },
) {
  return desktop.openApp('workflows', target);
}
