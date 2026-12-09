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
) {
  return desktop.openApp(
    'codex',
    isVMSession(session)
      ? {
          sessionId: session.id,
          runId: session.runId,
          target: 'vm',
          hostId: session.hostId!,
          machineId: session.machineId!,
          machineName: session.machineName || session.machineId!,
        }
      : { sessionId: session.id, runId: session.runId },
    { title: sessionWindowTitle(session) },
  );
}

export function openCodexEnvironment(desktop: DesktopAPI) {
  return desktop.openApp('codex-environment');
}

export function openMachineInspector(desktop: DesktopAPI, machine: Machine) {
  return desktop.openApp(
    'machine-inspector',
    { hostId: machine.hostId, machineId: machine.id },
    { title: `${machine.spec.name} — Inspector` },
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
