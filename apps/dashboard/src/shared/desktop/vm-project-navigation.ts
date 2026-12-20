import { useLayoutEffect } from 'react';
import type { DesktopAPI, DesktopWindow } from '@cofy-x/axv-nextstep';
import { machinesApi } from '../domains/machines/api';
import { computeStore } from '../domains/machines/compute-store';
import {
  guestTerminalRequests,
  openGuestTerminal,
} from '../domains/machines/open-terminal';
import {
  sameVMProjectVolume,
  vmProjectVolumeScope,
} from '../domains/machines/vm-project-volume';
import { vmProjectsAPI } from '../domains/projects/vm-api';
import type { VMProject, VMProjectBinding } from '../domains/projects/vm-api';
import { sameProjectBinding } from '../domains/projects/vm-project-binding';
import { codexSessions } from '../domains/codex/session-api';
import { vmCodexAPI } from '../domains/codex/vm-api';
import {
  openCodexNewVMSession,
  openCodexSession,
  openVMProject,
  openVMProjectVolume,
  openVMProjectsLauncher,
} from './app-launchers';

export interface VMFolder {
  hostId: string;
  machineId: string;
  machineName?: string;
  volumeId?: string;
  bootId?: string;
  projectPath: string;
  binding?: VMProjectBinding;
}

interface LaunchOptions {
  create?: boolean;
  isCurrent?: () => boolean;
}

export function projectDirectory(path: string) {
  if (path === '/projects' || path === '/projects/') return '';
  if (!path.startsWith('/projects/')) return;
  const relative = path.slice('/projects/'.length);
  if (
    relative
      .split('/')
      .some(
        (part) => !part || part === '.' || part === '..' || part.includes('\0'),
      )
  )
    return;
  return relative;
}

export function matchingProject(projects: VMProject[], folder: VMFolder) {
  const directory = projectDirectory(folder.projectPath);
  if (directory === undefined || !folder.volumeId) return;
  return projects
    .filter(
      ({ hostId, volumeId, root }) =>
        hostId === folder.hostId &&
        volumeId === folder.volumeId &&
        (!root || directory === root || directory.startsWith(root + '/')),
    )
    .sort((a, b) => b.root.length - a.root.length)[0];
}

function sameVM(a: VMFolder, b: VMFolder) {
  return (
    a.hostId === b.hostId &&
    a.machineId === b.machineId &&
    (!a.volumeId || !b.volumeId || a.volumeId === b.volumeId) &&
    (!a.bootId || !b.bootId || a.bootId === b.bootId)
  );
}

// Keep live targets local to one desktop. A restored layout alone cannot tell
// us whether an attached shell or Codex run is still running.
const targets = new WeakMap<DesktopAPI['openApp'], Map<string, VMFolder>>();

export function useVMFolderWindow(
  desktop: DesktopAPI,
  id: string,
  folder: VMFolder | undefined,
) {
  const { openApp } = desktop;
  useLayoutEffect(() => {
    if (!folder) return;
    const windows = targets.get(openApp) ?? new Map<string, VMFolder>();
    targets.set(openApp, windows);
    windows.set(id, folder);
    return () => {
      windows.delete(id);
    };
  }, [openApp, id, folder]);
}

export function findVMWindow(
  desktop: DesktopAPI,
  app: 'project-files' | 'codex' | 'guest-terminal',
  folder: VMFolder,
  live = targets.get(desktop.openApp),
) {
  const matches = (w: DesktopWindow) => {
    const other = live?.get(w.id);
    return (
      w.appId === app &&
      other &&
      sameVM(other, folder) &&
      other.projectPath === folder.projectPath
    );
  };
  const windows = desktop.windows.filter(matches);
  const order =
    desktop.workspaces.find((w) => w.id === desktop.currentWorkspaceId)
      ?.order ?? [];
  for (let i = order.length - 1; i >= 0; i--) {
    const match = windows.find((w) => w.id === order[i]);
    if (match) return match;
  }
  return windows.at(-1);
}

async function resolveFolder(folder: VMFolder) {
  const { hostId, machineId } = folder;
  const directory = projectDirectory(folder.projectPath);
  if (directory === undefined)
    throw new Error('The session is outside /projects.');
  if (folder.binding) {
    const { binding } = await vmProjectsAPI.binding(
      folder.binding.projectId,
      hostId,
    );
    if (!sameProjectBinding(binding, folder.binding))
      throw new Error(
        'The project changed. Reconnect before opening a session.',
      );
  }
  const inventory = computeStore.getSnapshot();
  const machine =
    (!inventory.error &&
      inventory.machines.find(
        (m) => m.hostId === hostId && m.id === machineId,
      )) ||
    (
      await machinesApi.machines(AbortSignal.timeout(15000), { hostId })
    ).machines.find((m) => m.hostId === hostId && m.id === machineId);
  if (!machine)
    throw new Error('The original VM is unavailable. Check Virtual Machines.');
  if (folder.volumeId && machine.spec.volumeId !== folder.volumeId) {
    throw new Error(
      'The project volume changed. Reopen the project on its current VM.',
    );
  }
  const machineName = machine.spec.name || folder.machineName || machineId;
  const volumeId = folder.volumeId || machine.spec.volumeId;
  return { ...folder, machineName, volumeId, directory };
}

export async function openFolderTerminal(
  desktop: DesktopAPI,
  folder: VMFolder,
  { create, isCurrent }: LaunchOptions = {},
) {
  const existing = !create && findVMWindow(desktop, 'guest-terminal', folder);
  if (existing) return desktop.focusWindow(existing.id);
  const target = await resolveFolder(folder);
  if (isCurrent && !isCurrent()) return;
  const { hostId, machineId, machineName, directory } = target;
  const session = await guestTerminalRequests.execute(
    machineId,
    hostId,
    directory || undefined,
  );
  if (isCurrent && !isCurrent()) return;
  openGuestTerminal(
    desktop,
    { hostId, id: machineId, spec: { name: machineName } },
    session,
    target,
  );
}

export async function openFolderCodex(
  desktop: DesktopAPI,
  folder: VMFolder,
  { create, isCurrent }: LaunchOptions = {},
) {
  const existing = !create && findVMWindow(desktop, 'codex', folder);
  if (existing) return desktop.focusWindow(existing.id);
  const target = await resolveFolder(folder);
  const info = await vmCodexAPI.info(target);
  if (isCurrent && !isCurrent()) return;
  if (!info.ready || info.authMode === 'none') {
    openCodexNewVMSession(desktop, {
      hostId: target.hostId,
      machineId: target.machineId,
      projectPath: target.directory,
    });
    return;
  }
  const session = await codexSessions(target).create(
    crypto.randomUUID(),
    target.projectPath,
  );
  if (!isCurrent || isCurrent()) openCodexSession(desktop, session, target);
}

function showFiles(desktop: DesktopAPI, id: string) {
  desktop.updateWindowState(id, { projectSection: 'files' });
  desktop.focusWindow(id);
}

export async function openFolderFiles(desktop: DesktopAPI, folder: VMFolder) {
  const current = findVMWindow(desktop, 'project-files', folder);
  if (current) return showFiles(desktop, current.id);
  const target = await resolveFolder(folder);

  const { hostId, machineId, volumeId, machineName, directory } = target;
  if (!volumeId) {
    openVMProjectsLauncher(desktop, { location: 'vm' });
    return;
  }
  const scope = { hostId, machineId, volumeId };
  const { projects } = await vmProjectsAPI.list(hostId);
  const project = matchingProject(projects, target);
  if (!project) {
    openVMProjectVolume(desktop, {
      ...scope,
      title: 'Projects · ' + machineName,
    });
    return;
  }
  const { binding } = await vmProjectsAPI.binding(project.id, hostId);
  if (
    !sameVMProjectVolume(scope, binding) ||
    (target.bootId && binding.bootId !== target.bootId)
  ) {
    throw new Error(
      'The VM or project volume changed. Reopen the project from Project Files.',
    );
  }
  const existing = desktop.windows.find(
    (w) =>
      w.appId === 'project-files' &&
      w.params.hostId === hostId &&
      w.params.vmProjectId === project.id,
  );
  if (existing) {
    const original = vmProjectVolumeScope(existing.params);
    const live = targets.get(desktop.openApp)?.get(existing.id);
    if (
      (original && !sameVMProjectVolume(scope, original)) ||
      (live && !sameVM(live, target))
    )
      throw new Error('This project is open on another VM.');
    return showFiles(desktop, existing.id);
  }
  const id = openVMProject(desktop, {
    hostId,
    projectId: project.id,
    scope,
    title: 'VM · ' + project.name,
  });
  const subfolder = directory.slice(project.root ? project.root.length + 1 : 0);
  if (id && subfolder)
    desktop.updateWindowState(id, (current) =>
      current.file || current.folder ? {} : { folder: subfolder },
    );
}
