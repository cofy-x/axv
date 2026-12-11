import { expect, launch, test } from '../helpers/helpers';

const hostId = 'host-vm-codex-test';
const machineId = 'vm-dev-box';

function mockSession(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sess-vm-1',
    runId: 'run-vm-11112222',
    target: 'host',
    projectPath: '/projects/demo-app',
    title: 'VM refactor',
    metadataRevision: 1,
    tmuxSession: 'axv-codex-vm',
    tmuxSocket: '',
    attachCommand: 'tmux attach -t axv-codex-vm',
    status: 'running',
    createdAt: '2026-11-27T10:00:00Z',
    connections: 0,
    continuation: { state: 'active', activeRunId: 'run-vm-11112222' },
    activity: {
      observation: { instanceId: 'inst-vm-1', revision: 1 },
      state: 'idle',
      needsAttention: false,
    },
    ...overrides,
  };
}

test('unified Codex manager lists Host and VM sessions, installs VM Codex CLI, and starts a VM session', async ({
  page,
}) => {
  let installed = false;
  let installCalls = 0;
  const vmSessions: Record<string, unknown>[] = [
    mockSession({
      id: 'sess-vm-existing',
      runId: 'run-vm-existing1',
      title: 'Existing VM task',
    }),
  ];
  const hostSessions = [
    mockSession({
      id: 'sess-host-1',
      runId: 'run-host-1111',
      projectPath: '/tmp/host-repo',
      title: 'Host review',
    }),
  ];

  await page.route('**/api/host/codex/info', (route) =>
    route.fulfill({
      json: {
        supported: true,
        installed: true,
        ready: true,
        codexVersion: 'codex-cli 0.172.0',
        tmuxVersion: 'tmux 3.4',
        guidance: [],
        defaultProjectPath: '/tmp/host-repo',
        configPath: '/tmp/axv.json',
        network: { proxySource: 'direct' },
        vmProxy: {
          enabled: true,
          baseUrl: 'https://api.openai.com/v1',
          source: 'axv_env',
        },
      },
    }),
  );
  await page.route('**/api/host/codex/sessions', (route) =>
    route.fulfill({ json: { sessions: hostSessions } }),
  );
  await page.route('**/api/host/codex/projects', (route) =>
    route.fulfill({ json: { projects: [] } }),
  );
  await page.route('**/api/compute/machines', (route) =>
    route.fulfill({
      json: {
        machines: [
          {
            id: machineId,
            hostId,
            spec: {
              name: 'dev-box',
              provider: 'firecracker',
              imageId: 'axv-base',
              kind: 'development',
              resources: { cpus: 2, memoryMiB: 2048, diskGiB: 10 },
              projectGiB: 10,
              volumeId: 'vol-demo',
              retainVolume: true,
            },
            revision: 1,
            desired: 'running',
            status: 'running',
            ready: true,
            guestState: 'ready',
            guestCapabilities: ['exec', 'terminals', 'project-files', 'codex'],
            reserved: false,
            createdAt: '2026-11-27T09:00:00Z',
            updatedAt: '2026-11-27T09:00:00Z',
          },
        ],
      },
    }),
  );
  await page.route('**/api/compute/projects', (route) =>
    route.fulfill({
      json: {
        projects: [
          {
            id: 'proj-demo',
            hostId,
            kind: 'vm',
            name: 'demo-app',
            volumeId: 'vol-demo',
            root: 'demo-app',
            rootIdentity: 'id-demo',
            revision: 1,
            createdAt: '2026-11-27T09:00:00Z',
          },
        ],
      },
    }),
  );
  await page.route(
    `**/api/compute/machines/${machineId}/guest/codex/info`,
    (route) =>
      route.fulfill({
        json: {
          supported: true,
          installed,
          ready: installed,
          codexVersion: installed ? 'codex-cli 0.172.0' : '',
          tmuxVersion: 'tmux 3.4',
          reason: installed ? '' : 'The official Codex CLI is not installed.',
          guidance: [],
          defaultProjectPath: '/projects',
          configPath: '',
          network: { proxySource: 'direct' },
          authMode: 'proxy',
          hostProxyAvailable: true,
          fullAutoDefault: true,
          install: {
            state: installed ? 'succeeded' : 'idle',
            message: installed
              ? 'Official Codex CLI installed in ~/.local/bin/codex.'
              : '',
          },
        },
      }),
  );
  await page.route(
    `**/api/compute/machines/${machineId}/guest/codex/install`,
    (route) => {
      if (route.request().method() === 'POST') {
        installCalls++;
        installed = true;
        return route.fulfill({
          status: 202,
          json: {
            state: 'running',
            message: 'Installing official Codex CLI into VM root disk…',
          },
        });
      }
      return route.fulfill({
        json: {
          state: 'succeeded',
          message: 'Official Codex CLI installed in ~/.local/bin/codex.',
        },
      });
    },
  );
  await page.route(
    `**/api/compute/machines/${machineId}/guest/codex/sessions`,
    (route) => {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON() as {
          projectPath?: string;
        };
        const created = mockSession({
          id: 'sess-vm-new',
          runId: 'run-vm-new99999',
          projectPath: body.projectPath || '/projects/demo-app',
          title: 'demo-app',
        });
        vmSessions.unshift(created);
        return route.fulfill({ status: 201, json: { session: created } });
      }
      return route.fulfill({ json: { sessions: vmSessions } });
    },
  );
  await page.route(
    `**/api/compute/machines/${machineId}/guest/codex/sessions/sess-vm-new/runs/run-vm-new99999`,
    (route) => route.fulfill({ json: { session: vmSessions[0] } }),
  );

  await page.goto('/');
  await launch(page, 'codex');
  const manager = page.locator('.ns-window', {
    has: page.getByTestId('codex-manager'),
  });
  await expect(manager).toBeVisible();

  // Both Host and VM sessions appear with clear target badges.
  await expect(manager.getByText('Host review')).toBeVisible();
  await expect(manager.getByText('Existing VM task')).toBeVisible();
  await expect(manager.getByText('VM · dev-box')).toBeVisible();

  // Target filter switches cleanly between VM and Host.
  await manager.locator('[data-target-filter="vm"]').click();
  await expect(manager.getByText('Existing VM task')).toBeVisible();
  await expect(manager.getByText('Host review')).toHaveCount(0);
  await manager.locator('[data-target-filter="all"]').click();

  // Open New in VM panel, install CLI on demand, verify zero-credential proxy badge, and launch.
  await manager.getByRole('button', { name: 'New in VM' }).click();
  const picker = manager.getByTestId('codex-vm-picker');
  await expect(picker).toBeVisible();
  await expect(picker).toContainText('VM Full-Auto Sandbox');
  await expect(picker).toContainText('Zero-credential Host API Proxy');

  const startBtn = picker.getByRole('button', { name: 'Start in VM' });
  await expect(startBtn).toBeDisabled();

  await picker.getByRole('button', { name: 'Install Codex CLI in VM' }).click();
  await expect.poll(() => installCalls).toBe(1);
  await expect(startBtn).toBeEnabled({ timeout: 10_000 });

  await startBtn.click();

  // VM Codex session window opens with VM badge.
  const sessionWin = page.locator('.ns-window', {
    has: page.locator(
      '[data-testid="codex-session"][data-session-id="sess-vm-new"]',
    ),
  });
  await expect(sessionWin).toBeVisible();
  await expect(sessionWin.getByTestId('codex-target-badge')).toHaveText(
    'VM · dev-box',
  );
});

test('New in VM panel stays stable without re-fetching or disabling VM Project on Refresh and Re-check', async ({
  page,
}) => {
  let machinePolls = 0;
  let infoReads = 0;
  let projectReads = 0;
  let releaseRecheck = () => {};
  let holdRecheck = false;

  await page.route('**/api/host/codex/info', (route) =>
    route.fulfill({
      json: {
        supported: true,
        installed: true,
        ready: true,
        codexVersion: 'codex-cli 0.172.0',
        tmuxVersion: 'tmux 3.4',
        guidance: [],
        defaultProjectPath: '/tmp/host-repo',
        configPath: '/tmp/axv.json',
        network: { proxySource: 'direct' },
      },
    }),
  );
  await page.route('**/api/host/codex/sessions', (route) =>
    route.fulfill({ json: { sessions: [] } }),
  );
  await page.route('**/api/host/codex/projects', (route) =>
    route.fulfill({ json: { projects: [] } }),
  );
  await page.route('**/api/compute/machines', (route) => {
    machinePolls++;
    return route.fulfill({
      json: {
        machines: [
          {
            id: machineId,
            hostId,
            spec: {
              name: 'dev-box',
              provider: 'firecracker',
              imageId: 'axv-base',
              kind: 'development',
              resources: { cpus: 2, memoryMiB: 2048, diskGiB: 10 },
              projectGiB: 10,
              volumeId: 'vol-demo',
              retainVolume: true,
            },
            revision: 1,
            desired: 'running',
            status: 'running',
            ready: true,
            guestState: 'ready',
            guestCapabilities: ['exec', 'terminals', 'project-files', 'codex'],
            reserved: false,
            createdAt: '2026-11-27T09:00:00Z',
            updatedAt: '2026-11-27T09:00:00Z',
          },
        ],
      },
    });
  });
  await page.route('**/api/compute/projects', (route) => {
    projectReads++;
    return route.fulfill({
      json: {
        projects: [
          {
            id: 'proj-demo',
            hostId,
            kind: 'vm',
            name: 'demo-app',
            volumeId: 'vol-demo',
            root: 'demo-app',
            rootIdentity: 'id-demo',
            revision: 1,
            createdAt: '2026-11-27T09:00:00Z',
          },
        ],
      },
    });
  });
  await page.route(
    `**/api/compute/machines/${machineId}/guest/codex/info`,
    async (route) => {
      infoReads++;
      if (holdRecheck) {
        await new Promise<void>((resolve) => {
          releaseRecheck = resolve;
        });
      }
      await route.fulfill({
        json: {
          supported: true,
          installed: true,
          ready: true,
          codexVersion: 'codex-cli 0.172.0',
          tmuxVersion: 'tmux 3.4',
          reason: '',
          guidance: [],
          defaultProjectPath: '/projects',
          configPath: '',
          network: { proxySource: 'direct' },
          authMode: 'oauth',
          hostProxyAvailable: false,
          fullAutoDefault: true,
          install: { state: 'idle', message: '' },
        },
      });
    },
  );
  await page.route(
    `**/api/compute/machines/${machineId}/guest/codex/sessions`,
    (route) => route.fulfill({ json: { sessions: [] } }),
  );

  await page.goto('/');
  await launch(page, 'codex');
  const manager = page.locator('.ns-window', {
    has: page.getByTestId('codex-manager'),
  });
  await manager.getByRole('button', { name: 'New in VM' }).click();
  const picker = manager.getByTestId('codex-vm-picker');
  const statusCard = picker.getByTestId('codex-vm-status');
  const projectSelect = picker.getByRole('combobox', { name: 'VM Project' });
  await expect(statusCard).toBeVisible();
  await expect(projectSelect).toBeEnabled();
  expect(infoReads).toBe(1);
  expect(projectReads).toBe(1);

  const initialBox = await statusCard.boundingBox();
  expect(initialBox).not.toBeNull();

  // Trigger manual refreshes and wait for at least 2 additional machine polls.
  const pollsBefore = machinePolls;
  const refreshButton = manager.getByRole('button', {
    name: 'Refresh',
    exact: true,
  });
  await refreshButton.click();
  await expect.poll(() => machinePolls).toBeGreaterThanOrEqual(pollsBefore + 1);
  await refreshButton.click();
  await expect.poll(() => machinePolls).toBeGreaterThanOrEqual(pollsBefore + 2);

  // Unchanged VM inventory must never re-fetch VM details or disable VM Project.
  expect(infoReads).toBe(1);
  expect(projectReads).toBe(1);
  await expect(projectSelect).toBeEnabled();
  const afterRefreshBox = await statusCard.boundingBox();
  expect(Math.abs(afterRefreshBox!.y - initialBox!.y)).toBeLessThanOrEqual(1);

  // Manual Re-check VM refreshes in place without disabling VM Project or shifting layout.
  holdRecheck = true;
  await picker.getByRole('button', { name: 'Re-check VM' }).click();
  await expect.poll(() => infoReads).toBe(2);
  await expect(
    picker.getByRole('button', { name: 'Checking…' }),
  ).toBeDisabled();
  await expect(projectSelect).toBeEnabled();
  await expect(
    picker.getByText('Checking Codex CLI and authentication in VM…'),
  ).toHaveCount(0);
  const duringRecheckBox = await statusCard.boundingBox();
  expect(Math.abs(duringRecheckBox!.y - initialBox!.y)).toBeLessThanOrEqual(1);

  releaseRecheck();
  await expect(
    picker.getByRole('button', { name: 'Re-check VM' }),
  ).toBeEnabled();
});

test('New in VM surfaces Host OAuth Zero-Credential Proxy, auto-syncs CLI on Start in VM, and supports Update CLI', async ({
  page,
}) => {
  const callOrder: string[] = [];
  let synced = false;

  await page.route('**/api/host/codex/info', (route) =>
    route.fulfill({
      json: {
        supported: true,
        installed: true,
        ready: true,
        codexVersion: 'codex-cli 0.172.0',
        tmuxVersion: 'tmux 3.4',
        guidance: [],
        defaultProjectPath: '/tmp/host-repo',
        configPath: '/tmp/axv.json',
        network: { proxySource: 'direct' },
        vmProxy: {
          enabled: true,
          mode: 'oauth',
          baseUrl: 'https://chatgpt.com/backend-api',
          source: 'host_oauth',
        },
      },
    }),
  );
  await page.route('**/api/host/codex/sessions', (route) =>
    route.fulfill({ json: { sessions: [] } }),
  );
  await page.route('**/api/host/codex/projects', (route) =>
    route.fulfill({ json: { projects: [] } }),
  );
  await page.route('**/api/compute/machines', (route) =>
    route.fulfill({
      json: {
        machines: [
          {
            id: machineId,
            hostId,
            spec: {
              name: 'dev-box',
              provider: 'firecracker',
              imageId: 'axv-base',
              kind: 'development',
              resources: { cpus: 2, memoryMiB: 2048, diskGiB: 10 },
              projectGiB: 10,
              volumeId: 'vol-demo',
              retainVolume: true,
            },
            revision: 1,
            desired: 'running',
            status: 'running',
            ready: true,
            guestState: 'ready',
            guestCapabilities: ['exec', 'terminals', 'project-files', 'codex'],
            reserved: false,
            createdAt: '2026-11-27T09:00:00Z',
            updatedAt: '2026-11-27T09:00:00Z',
          },
        ],
      },
    }),
  );
  await page.route('**/api/compute/projects', (route) =>
    route.fulfill({ json: { projects: [] } }),
  );
  await page.route(
    `**/api/compute/machines/${machineId}/guest/codex/info`,
    (route) =>
      route.fulfill({
        json: {
          supported: true,
          installed: synced,
          ready: synced,
          codexVersion: synced ? 'codex-cli 0.172.0' : '',
          codexSource: synced ? 'tools_disk' : undefined,
          hostBinaryAvailable: true,
          hostCodexVersion: 'codex-cli 0.172.0',
          updateAvailable: synced,
          tmuxVersion: 'tmux 3.4',
          reason: synced ? '' : 'The official Codex CLI is not installed.',
          guidance: [],
          defaultProjectPath: '/projects',
          configPath: '',
          network: { proxySource: 'direct' },
          authMode: 'proxy',
          hostProxyAvailable: true,
          hostProxyMode: 'oauth',
          fullAutoDefault: true,
          install: { state: 'idle', message: '' },
        },
      }),
  );
  await page.route(
    `**/api/compute/machines/${machineId}/guest/codex/sync`,
    (route) => {
      callOrder.push('sync');
      synced = true;
      return route.fulfill({
        json: {
          state: 'succeeded',
          message: 'Codex CLI synced from host cache to ~/.local/bin/codex.',
        },
      });
    },
  );
  const createdSession = mockSession({
    id: 'sess-vm-autosync',
    runId: 'run-vm-autosync1',
    title: 'projects',
  });
  await page.route(
    `**/api/compute/machines/${machineId}/guest/codex/sessions`,
    (route) => {
      if (route.request().method() === 'POST') {
        callOrder.push('create');
        return route.fulfill({
          status: 201,
          json: { session: createdSession },
        });
      }
      return route.fulfill({ json: { sessions: [] } });
    },
  );
  await page.route(
    `**/api/compute/machines/${machineId}/guest/codex/sessions/sess-vm-autosync/runs/run-vm-autosync1`,
    (route) => route.fulfill({ json: { session: createdSession } }),
  );

  await page.goto('/');
  await launch(page, 'codex');
  const manager = page.locator('.ns-window', {
    has: page.getByTestId('codex-manager'),
  });
  await manager.getByRole('button', { name: 'New in VM' }).click();
  const picker = manager.getByTestId('codex-vm-picker');
  await expect(picker).toContainText(
    'Zero-credential Host OAuth Proxy (no tokens in VM)',
  );
  await expect(picker).toContainText('Auto-sync from host (codex-cli 0.172.0)');

  // Start in VM is enabled immediately when host cache can auto-sync.
  const startBtn = picker.getByRole('button', { name: 'Start in VM' });
  await expect(startBtn).toBeEnabled();
  await startBtn.click();

  await expect.poll(() => callOrder).toEqual(['sync', 'create']);
  const sessionWin = page.locator('.ns-window', {
    has: page.locator(
      '[data-testid="codex-session"][data-session-id="sess-vm-autosync"]',
    ),
  });
  await expect(sessionWin).toBeVisible();
  await sessionWin.getByRole('button', { name: /^Close / }).click();
  await expect(sessionWin).toHaveCount(0);

  // Re-opening New in VM shows shared read-only disk badge and optional Update CLI action.
  await manager.getByRole('button', { name: 'New in VM' }).click();
  await expect(picker).toContainText('Shared read-only disk');
  const updateBtn = picker.getByRole('button', { name: 'Update CLI' });
  await expect(updateBtn).toBeVisible();
  await updateBtn.click();
  await expect.poll(() => callOrder).toEqual(['sync', 'create', 'sync']);
});

test('a failed session sort keeps the VM picker available and recovers on refresh', async ({
  page,
}) => {
  let valid = false;
  const session = mockSession({ title: 'VM conversation' });
  await page.route('**/api/host/codex/sessions', (route) =>
    route.fulfill({ json: { sessions: [] } }),
  );
  await page.route('**/api/compute/machines', (route) =>
    route.fulfill({
      json: {
        machines: [
          {
            id: machineId,
            hostId,
            spec: { name: 'dev-box' },
            status: 'running',
            ready: true,
            guestCapabilities: ['codex'],
          },
        ],
      },
    }),
  );
  await page.route(
    `**/api/compute/machines/${machineId}/guest/codex/sessions`,
    (route) =>
      route.fulfill({
        json: {
          sessions: valid
            ? [session]
            : [
                { ...session, createdAt: null },
                { ...session, id: 'second', createdAt: null },
              ],
        },
      }),
  );
  await page.goto('/');
  await launch(page, 'codex');
  const manager = page.getByTestId('codex-manager');
  const error = manager
    .getByRole('alert')
    .filter({ hasText: 'Session activity may be outdated.' });
  await expect(error).toBeVisible();
  await expect(
    manager.getByRole('button', { name: 'New in VM' }),
  ).toBeEnabled();

  valid = true;
  await manager.getByRole('button', { name: 'Refresh' }).click();
  await expect(
    manager.getByText('VM conversation', { exact: true }),
  ).toBeVisible();
  await expect(error).toHaveCount(0);
});
