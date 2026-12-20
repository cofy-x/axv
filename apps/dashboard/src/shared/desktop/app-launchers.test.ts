import { describe, expect, it, vi } from 'vitest';
import type { DesktopAPI, DesktopWindow } from '@cofy-x/axv-nextstep';
import type { CodexSessionRecord } from '../domains/codex/api';
import type { Machine } from '../domains/machines/api';
import type { VMProjectBinding } from '../domains/projects/vm-api';
import {
  consumeRemoteAccessRequest,
  openCloudflarePublishing,
  openCodexEnvironment,
  openCodexSession,
  openGitHubReviewPullRequest,
  openGitHubReviewTarget,
  openMachineInspector,
  openNotificationHistory,
  openNotificationSettings,
  openRemoteAccessPreferences,
  openTerminalWindow,
} from './app-launchers';

function makeDesktop(windows: Partial<DesktopWindow>[] = []) {
  const openApp = vi.fn(() => 'win-1');
  const updateWindowState = vi.fn();
  const desktop = {
    windows,
    openApp,
    updateWindowState,
  } as unknown as DesktopAPI;
  return { desktop, openApp, updateWindowState };
}

describe('shared desktop app launchers', () => {
  it('tracks single-use remote access navigation requests per desktop openApp instance', () => {
    const first = makeDesktop();
    const second = makeDesktop();

    openRemoteAccessPreferences(first.desktop);
    expect(first.openApp).toHaveBeenCalledWith('appearance');

    expect(consumeRemoteAccessRequest(first.openApp, 'win-other')).toBe(false);
    expect(consumeRemoteAccessRequest(second.openApp, 'win-1')).toBe(false);
    expect(consumeRemoteAccessRequest(first.openApp, 'win-1')).toBe(true);
    expect(consumeRemoteAccessRequest(first.openApp, 'win-1')).toBe(false);
  });

  it('opens notification settings on the settings tab', () => {
    const { desktop, openApp, updateWindowState } = makeDesktop();
    openNotificationSettings(desktop);
    expect(openApp).toHaveBeenCalledWith('notifications');
    expect(updateWindowState).toHaveBeenCalledWith('win-1', {
      notificationTab: 'settings',
    });
  });

  it('returns the inbox to history even when a notification was open', () => {
    const { desktop, openApp, updateWindowState } = makeDesktop();
    openNotificationHistory(desktop);
    expect(openApp).toHaveBeenCalledWith('notifications');
    expect(updateWindowState).toHaveBeenCalledWith('win-1', {
      notificationTab: 'history',
      notificationReference: undefined,
    });
  });

  it('opens Cloudflare publishing with a cloned VM project binding and request ID', () => {
    const { desktop, openApp, updateWindowState } = makeDesktop();
    const binding: VMProjectBinding = {
      hostId: 'host-1',
      projectId: 'proj-1',
      projectRevision: 2,
      volumeId: 'vol-1',
      volumeRevision: 3,
      machineId: 'vm-1',
      bootId: 'boot-1',
      instanceId: 'inst-1',
    };
    const id = openCloudflarePublishing(desktop, { binding, port: 8080 });
    expect(id).toBe('win-1');
    expect(openApp).toHaveBeenCalledWith('cloudflare');
    const updater = updateWindowState.mock.calls[0][1] as (
      current: Record<string, unknown>,
    ) => Record<string, unknown>;
    const updated = updater({ existing: true });
    expect(updated).toMatchObject({
      existing: true,
      cloudflareTab: 'publishing',
      cloudflarePublishRequest: {
        id: expect.any(String),
        binding,
        port: 8080,
      },
    });
    expect(
      (updated.cloudflarePublishRequest as { binding: VMProjectBinding })
        .binding,
    ).not.toBe(binding);
  });

  it('opens host and project terminals with unique titles', () => {
    const { desktop, openApp } = makeDesktop([{ title: 'Terminal · repo' }]);
    openTerminalWindow(desktop, '/Users/dev/repo');
    expect(openApp).toHaveBeenCalledWith(
      'terminal',
      { sessionId: expect.any(String), projectPath: '/Users/dev/repo' },
      { title: 'Terminal · repo 2' },
    );
  });

  it('opens host and VM Codex sessions with distinct routing params and environment window', () => {
    const { desktop, openApp } = makeDesktop();
    const hostSession = {
      id: 'sess-1',
      runId: 'run-1',
      projectPath: '/tmp/app',
      title: 'Fix tests',
    } as CodexSessionRecord;
    openCodexSession(desktop, hostSession);
    expect(openApp).toHaveBeenLastCalledWith(
      'codex',
      { sessionId: 'sess-1', runId: 'run-1' },
      { title: 'Codex · Fix tests — app' },
    );

    const vmSession = {
      id: 'sess-2',
      runId: 'run-2',
      target: 'vm',
      hostId: 'host-1',
      machineId: 'vm-1',
      machineName: 'dev-vm',
      projectPath: '/projects/app',
      title: 'VM work',
    } as CodexSessionRecord;
    openCodexSession(desktop, vmSession);
    expect(openApp).toHaveBeenLastCalledWith(
      'codex',
      {
        sessionId: 'sess-2',
        runId: 'run-2',
        target: 'vm',
        hostId: 'host-1',
        machineId: 'vm-1',
        machineName: 'dev-vm',
      },
      { title: 'Codex (dev-vm) · VM work — app' },
    );

    openCodexEnvironment(desktop);
    expect(openApp).toHaveBeenLastCalledWith('codex-environment');
  });

  it('opens machine inspector with hostId, machineId, and machine title', () => {
    const { desktop, openApp } = makeDesktop();
    const machine = {
      id: 'vm-9',
      hostId: 'host-2',
      spec: { name: 'Builder VM' },
    } as Machine;
    openMachineInspector(desktop, machine);
    expect(openApp).toHaveBeenCalledWith(
      'machine-inspector',
      { hostId: 'host-2', machineId: 'vm-9' },
      { title: 'Builder VM — Inspector' },
    );
  });

  it('opens GitHub Review with the pull request payload and clears stale targets', () => {
    let viewState: Record<string, unknown> = {
      githubReviewTab: 'settings',
      githubReviewTarget: { repository: 'old/repo', number: 1, requestId: 'x' },
    };
    const updateWindowState = vi.fn(
      (
        _id: string,
        updater: (state: Record<string, unknown>) => Record<string, unknown>,
      ) => {
        viewState = updater(viewState);
      },
    );
    const desktop = {
      openApp: vi.fn(() => 'github-review:main'),
      updateWindowState,
    } as unknown as DesktopAPI;

    openGitHubReviewPullRequest(desktop, {
      repository: 'owner/repository',
      number: 12,
      url: 'https://github.com/owner/repository/pull/12',
      headSha: '1111111111111111111111111111111111111111',
    });

    expect(desktop.openApp).toHaveBeenCalledWith('github-review');
    expect(updateWindowState).toHaveBeenCalledOnce();
    expect(viewState.githubReviewTab).toBe('history');
    expect(viewState.githubReviewTarget).toBeUndefined();
    expect(viewState.githubReviewPullRequest).toMatchObject({
      repository: 'owner/repository',
      number: 12,
      url: 'https://github.com/owner/repository/pull/12',
      headSha: '1111111111111111111111111111111111111111',
    });
    expect(
      (viewState.githubReviewPullRequest as { requestId?: string }).requestId,
    ).toBeTruthy();
  });

  it('opens GitHub Review at a specific review target commit pair', () => {
    let viewState: Record<string, unknown> = { githubReviewTab: 'action' };
    const updateWindowState = vi.fn(
      (
        _id: string,
        updater: (state: Record<string, unknown>) => Record<string, unknown>,
      ) => {
        viewState = updater(viewState);
      },
    );
    const desktop = {
      openApp: vi.fn(() => 'github-review:main'),
      updateWindowState,
    } as unknown as DesktopAPI;

    openGitHubReviewTarget(desktop, {
      repository: 'owner/repository',
      number: 42,
      baseSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      headSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    });

    expect(desktop.openApp).toHaveBeenCalledWith('github-review');
    expect(updateWindowState).toHaveBeenCalledOnce();
    expect(viewState.githubReviewTab).toBe('history');
    expect(viewState.githubReviewTarget).toMatchObject({
      repository: 'owner/repository',
      number: 42,
      baseSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      headSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    });
    expect(
      (viewState.githubReviewTarget as { requestId?: string }).requestId,
    ).toBeTruthy();
  });
});
