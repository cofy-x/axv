import type { AppDefinition, DesktopAPI } from '@cofy-x/axv-nextstep';
import type { DesktopAttentionItem } from '../../shared/desktop/attention';
import { codexAttentionBadge } from '../../shared/desktop/attention';
import {
  openCodexSession,
  openCreateMachine,
  openGitHubReviewTarget,
  openHostProject,
  openMachineInspector,
  openNotificationHistory,
  openVMProject,
  openWorkflows,
} from '../../shared/desktop/app-launchers';
import {
  hasActivityAction,
  isVMSession,
  sessionCanContinue,
  sessionIsLive,
  sessionKey,
  sessionWindowTitle,
} from '../../shared/domains/codex/api';
import type { CodexSessionRecord } from '../../shared/domains/codex/api';
import type { ReviewJobSummary } from '../../shared/domains/github-review/inbox';
import { humanize } from '../../shared/domains/machines/presentation';
import type { Machine } from '../../shared/domains/machines/types';
import type { Project } from '../../shared/domains/projects/api';
import { projectLabel } from '../../shared/domains/projects/presentation';
import type { VMProject } from '../../shared/domains/projects/vm-api';
import type { QuickSwitcherItem } from './items';

const MAX_RECENT_CODEX = 5;

export function buildQuickSwitcherItems({
  apps,
  desktop,
  sessions,
  reviewJobs,
  attention = [],
  hostProjects,
  vmProjects,
  machines,
  onClose,
}: {
  apps: AppDefinition[];
  desktop: DesktopAPI;
  sessions: CodexSessionRecord[];
  reviewJobs: ReviewJobSummary[];
  attention?: DesktopAttentionItem[];
  hostProjects: Project[];
  vmProjects: VMProject[];
  machines: Machine[];
  onClose: () => void;
}): QuickSwitcherItem[] {
  const items: QuickSwitcherItem[] = [];
  const attentionSessionIds = new Set<string>();
  const liveSessions: CodexSessionRecord[] = [];
  const recentCandidates: CodexSessionRecord[] = [];

  for (const session of sessions) {
    const id = `${sessionKey(session)}:${session.runId}`;
    const needsAttention = hasActivityAction(session.activity);
    if (needsAttention) {
      attentionSessionIds.add(id);
      const vm = isVMSession(session);
      items.push({
        id: `codex-attention:${id}`,
        group: 'Action needed',
        title: sessionWindowTitle(session),
        subtitle: `${vm ? `VM · ${session.machineName || session.machineId}` : 'Host'} · ${session.projectPath}`,
        badge: codexAttentionBadge(session.activity?.state),
        keywords: `${session.projectPath} ${session.machineName || ''} ${session.activity?.state || ''}`,
        icon: 'companion',
        onSelect: () => {
          openCodexSession(desktop, session);
          onClose();
        },
      });
      continue;
    }
    if (session.archivedAt) continue;
    if (sessionIsLive(session)) liveSessions.push(session);
    else recentCandidates.push(session);
  }

  for (const item of attention) {
    if (item.kind !== 'workflow') continue;
    const { name, runId, node, iteration } = item.workflow;
    items.push({
      id: item.id,
      group: 'Action needed',
      title: name,
      subtitle: `Iteration ${iteration} · ${node}`,
      badge: item.badge,
      keywords: `workflow ${name} ${node}`,
      icon: 'checklist',
      onSelect: () => {
        openWorkflows(desktop, { runId });
        onClose();
      },
    });
  }

  const seenReviewKeys = new Set<string>();
  for (const job of reviewJobs) {
    if (job.status === 'stale') continue;
    const key = `${job.repository.toLowerCase()}#${job.number}:${job.baseSha}:${job.headSha}`;
    if (seenReviewKeys.has(key)) continue;
    seenReviewKeys.add(key);
    items.push({
      id: `github-review:${key}`,
      group: 'Action needed',
      title: `${job.repository} #${job.number}`,
      subtitle: job.title || 'Pull request review',
      badge: 'PR review',
      keywords: `${job.repository} #${job.number} ${job.title || ''} github review`,
      icon: 'code-review',
      onSelect: () => {
        openGitHubReviewTarget(desktop, job);
        onClose();
      },
    });
  }

  for (const win of desktop.windows) {
    const app = apps.find((item) => item.id === win.appId);
    const wsIndex = desktop.workspaces.findIndex(
      (ws) => ws.id === win.workspaceId,
    );
    const workspace = wsIndex >= 0 ? desktop.workspaces[wsIndex] : undefined;
    const wsLabel =
      workspace?.name.trim() ||
      (wsIndex >= 0 ? `Workspace ${wsIndex + 1}` : 'Workspace');
    const stateLabel =
      win.id === desktop.activeWindowId
        ? 'Active'
        : win.minimized
          ? 'Minimized'
          : win.shaded
            ? 'Shaded'
            : 'Open';
    items.push({
      id: `window:${win.id}`,
      group: 'Open windows',
      title: win.title,
      subtitle: wsLabel,
      badge: stateLabel,
      keywords: `${win.appId} ${app?.title || ''} ${wsLabel} window`,
      icon: app?.icon || 'workspace',
      iconSrc: app?.iconSrc,
      onSelect: () => {
        desktop.focusWindow(win.id);
        onClose();
      },
    });
  }

  for (const session of liveSessions) {
    const vm = isVMSession(session);
    items.push({
      id: `codex:${sessionKey(session)}:${session.runId}`,
      group: 'Codex',
      title: sessionWindowTitle(session),
      subtitle: `${vm ? `VM · ${session.machineName || session.machineId}` : 'Host'} · ${session.projectPath}`,
      badge: vm ? 'VM Codex' : 'Codex',
      keywords: `${session.projectPath} ${session.machineName || ''}`,
      icon: 'companion',
      onSelect: () => {
        openCodexSession(desktop, session);
        onClose();
      },
    });
  }

  const recentSessions = [...recentCandidates]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, MAX_RECENT_CODEX);
  for (const session of recentSessions) {
    const vm = isVMSession(session);
    const id = `${sessionKey(session)}:${session.runId}`;
    if (attentionSessionIds.has(id)) continue;
    items.push({
      id: `codex-recent:${id}`,
      group: 'Codex',
      title: sessionWindowTitle(session),
      subtitle: `${vm ? `VM · ${session.machineName || session.machineId}` : 'Host'} · ${session.projectPath}`,
      badge: sessionCanContinue(session) ? 'Can continue' : 'Recent',
      keywords: `${session.projectPath} ${session.machineName || ''} recent continue`,
      icon: 'companion',
      onSelect: () => {
        openCodexSession(desktop, session);
        onClose();
      },
    });
  }

  for (const machine of machines) {
    items.push({
      id: `vm:${machine.hostId}:${machine.id}`,
      group: 'Virtual Machines',
      title: machine.spec.name || machine.id,
      subtitle: `${humanize(machine.status)} · ${machine.spec.resources.cpus} CPU · ${machine.spec.resources.memoryMiB} MiB`,
      badge: 'VM',
      keywords: `${machine.id} ${machine.status} virtual machine`,
      icon: 'virtual-machine',
      onSelect: () => {
        openMachineInspector(desktop, machine);
        onClose();
      },
    });
  }

  for (const project of vmProjects) {
    items.push({
      id: `vm-project:${project.id}`,
      group: 'Projects',
      title: project.name,
      subtitle: project.root ? `/projects/${project.root}` : '/projects',
      badge: 'VM Project',
      keywords: `${project.root} vm project`,
      icon: 'project',
      onSelect: () => {
        openVMProject(desktop, {
          projectId: project.id,
          hostId: project.hostId,
          title: `VM · ${project.name}`,
        });
        onClose();
      },
    });
  }

  for (const project of hostProjects) {
    const label = projectLabel(project, hostProjects);
    items.push({
      id: `host-project:${project.id}`,
      group: 'Projects',
      title: label,
      subtitle: project.rootPath,
      badge: 'Host Project',
      keywords: `${project.rootPath} host project`,
      icon: 'folder',
      onSelect: () => {
        openHostProject(desktop, { projectId: project.id, title: label });
        onClose();
      },
    });
  }

  for (const app of apps) {
    if (app.launchable === false || app.unavailable) continue;
    items.push({
      id: `app:${app.id}`,
      group: 'Applications',
      title: app.title,
      subtitle: 'Open application',
      badge: 'App',
      keywords: app.id,
      icon: app.icon,
      iconSrc: app.iconSrc,
      onSelect: () => {
        if (app.launch) void app.launch(desktop);
        else desktop.openApp(app.id);
        onClose();
      },
    });
  }

  items.push(
    {
      id: 'action:new-codex',
      group: 'Actions',
      title: 'New Codex Session',
      subtitle: 'Open Codex to start a Host or VM session',
      badge: 'Action',
      keywords: 'codex agent start session',
      icon: 'companion',
      onSelect: () => {
        desktop.openApp('codex');
        onClose();
      },
    },
    {
      id: 'action:new-vm',
      group: 'Actions',
      title: 'New Virtual Machine',
      subtitle: 'Open Create VM wizard',
      badge: 'Action',
      keywords: 'create vm machine firecracker lima',
      icon: 'new-virtual-machine',
      onSelect: () => {
        openCreateMachine(desktop);
        onClose();
      },
    },
    {
      id: 'action:new-terminal',
      group: 'Actions',
      title: 'New Host Terminal',
      subtitle: 'Launch a fresh host shell',
      badge: 'Action',
      keywords: 'shell bash terminal',
      icon: 'terminal',
      onSelect: () => {
        desktop.launchApp('terminal');
        onClose();
      },
    },
    {
      id: 'action:github-review',
      group: 'Actions',
      title: 'Open GitHub Review',
      subtitle: 'Inspect pull request reviews and findings',
      badge: 'Action',
      keywords: 'github pr review findings',
      icon: 'code-review',
      onSelect: () => {
        desktop.openApp('github-review');
        onClose();
      },
    },
    {
      id: 'action:notifications',
      group: 'Actions',
      title: 'Open Notifications',
      subtitle: 'Review delivery history and alert settings',
      badge: 'Action',
      keywords: 'notifications web push alert',
      icon: 'notification-bell',
      onSelect: () => {
        openNotificationHistory(desktop);
        onClose();
      },
    },
  );

  return items;
}
