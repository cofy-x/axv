import { describe, expect, it, vi } from 'vitest';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { VMProject } from '../domains/projects/vm-api';
import { openCodexNewVMSession } from './app-launchers';
import {
  findVMWindow,
  matchingProject,
  projectDirectory,
} from './vm-project-navigation';

const folder = {
  hostId: 'host',
  machineId: 'vm',
  volumeId: 'disk',
  bootId: 'boot',
  projectPath: '/projects/api/src',
};

describe('VM project window routing', () => {
  it('requires an exact project mount and retains directory names verbatim', () => {
    expect(projectDirectory('/projects')).toBe('');
    expect(projectDirectory('/projects/ api /src ')).toBe(' api /src ');
    for (const path of [
      '/projects-old/api',
      '/tmp',
      'api',
      '/projects/../api',
      '/projects/a//b',
      '/projects/./api',
      '/projects/a\0b',
    ]) {
      expect(projectDirectory(path)).toBeUndefined();
    }
  });

  it('finds the deepest registered parent on the attached host volume only', () => {
    const root = { hostId: 'host', volumeId: 'disk', root: '' } as VMProject;
    const api = { ...root, root: 'api' };
    const projects = [
      root,
      api,
      { ...api, root: 'api/s' },
      { ...api, root: 'api/src', hostId: 'other' },
      { ...api, root: 'api/src', volumeId: 'other' },
    ];
    expect(matchingProject(projects, folder)).toBe(api);
    expect(
      matchingProject(projects, { ...folder, projectPath: '/projects/api-v2' }),
    ).toBe(root);
    expect(
      matchingProject(projects, { ...folder, volumeId: undefined }),
    ).toBeUndefined();
  });

  it('prefers the most recently raised live window and ignores mismatched or ended targets', () => {
    const order = ['older', 'latest', 'other', 'ended'];
    const desktop = {
      windows: order.map((id) => ({ id, appId: 'guest-terminal' })),
      currentWorkspaceId: 'one',
      workspaces: [{ id: 'one', order }],
    } as unknown as DesktopAPI;
    for (const key of [
      'hostId',
      'machineId',
      'bootId',
      'volumeId',
      'projectPath',
    ] as const) {
      const live = new Map([
        ['older', folder],
        ['latest', folder],
        ['other', { ...folder, [key]: 'other' }],
      ]);
      expect(findVMWindow(desktop, 'guest-terminal', folder, live)?.id).toBe(
        'latest',
      );
      expect(findVMWindow(desktop, 'codex', folder, live)).toBeUndefined();
    }
  });

  it('retargets the singleton Codex manager, including a subsequent request for the volume root', () => {
    const updateWindowState = vi.fn();
    const desktop = {
      openApp: () => 'codex:manager',
      updateWindowState,
    } as unknown as DesktopAPI;
    openCodexNewVMSession(desktop, {
      ...folder,
      projectId: 'api',
      projectPath: 'api/src',
    });
    openCodexNewVMSession(desktop, {
      hostId: 'another',
      machineId: 'another-vm',
      projectPath: '',
    });
    expect(updateWindowState).toHaveBeenLastCalledWith('codex:manager', {
      newVmRequest: expect.any(String),
      newVmHostId: 'another',
      newVmMachineId: 'another-vm',
      newVmProjectId: undefined,
      newVmProjectPath: '',
    });
    expect(updateWindowState.mock.calls[0][1].newVmRequest).not.toBe(
      updateWindowState.mock.calls[1][1].newVmRequest,
    );
  });
});
