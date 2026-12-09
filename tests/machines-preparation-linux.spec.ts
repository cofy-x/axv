import type { Locator } from '@playwright/test';
import type { PreparationPlan } from '../apps/dashboard/src/shared/domains/machines/api';
import { activate, expect, launch, test } from './helpers';
import { refreshMachines } from './machines-helpers';
import {
  capture,
  fixture,
  host,
  makeJob,
  makePlan,
  recordCopiedText,
  reviewMac,
} from './machines-preparation-helpers';

test(
  'Linux VM setup guides the host owner from the detected unit state back to the connection check',
  { tag: '@vm-ui' },
  async ({ page, hasTouch }, info) => {
    await page.setViewportSize(
      hasTouch ? { width: 390, height: 844 } : { width: 1180, height: 820 },
    );
    const state = fixture('linux');
    state.executablePath = "/test/AXV's build!/one\\two/axv";
    const socket = '/run/axv-host/control.sock';
    state.check.localService = {
      socket,
      status: 'missing',
      systemdState: 'not_installed',
      detail: 'No listener is present on the default socket.',
    };
    const terminalInputs: Buffer[][] = [];
    await page.route('**/api/terminal/info', (route) =>
      route.fulfill({ json: { supported: true, shell: '/bin/sh' } }),
    );
    await page.routeWebSocket(
      (url) => url.pathname === '/api/terminal',
      (connection) => {
        const input: Buffer[] = [];
        terminalInputs.push(input);
        connection.onMessage((frame) => {
          if (Buffer.isBuffer(frame)) input.push(frame);
        });
        connection.send(JSON.stringify({ ready: true }));
      },
    );

    await launch(page, 'terminal');
    const terminals = page.locator('[data-app-id="terminal"]');
    await expect(terminals.getByTestId('terminal-status')).toHaveAttribute(
      'data-state',
      'connected',
    );
    await expect(
      terminals.getByText('VM service setup', { exact: true }),
    ).toHaveCount(0);
    const clipboard = await recordCopiedText(page);
    const manager = await host(page, state);
    const choose = (control: Locator) =>
      hasTouch ? control.tap() : control.click();
    const copyAndOpen = manager.getByRole('button', {
      name: 'Copy & Open Terminal',
      exact: true,
    });
    const openWithoutCopy = manager.getByRole('button', {
      name: 'Open Host Terminal',
      exact: true,
    });
    const copy = manager.getByRole('button', {
      name: 'Copy command',
      exact: true,
    });
    const startCommand = 'sudo axv daemon start --only vm';
    const installCommand = String.raw`sudo '/test/AXV'\''s build'\!'/one'\\'two/axv' host install-service --apply-sysctl`;
    const statusCommand = 'systemctl status axv-host.service --no-pager';
    const start = manager.getByText(startCommand, { exact: true });
    const status = manager.getByText(statusCommand, { exact: true });
    const setupGuide = manager.getByRole('link', {
      name: 'Linux VM setup guide',
    });
    const checkConnection = manager.getByRole('button', {
      name: 'Check connection',
      exact: true,
    });
    const inputs = () =>
      terminalInputs.map((input) => Buffer.concat(input).toString());

    const installInstruction =
      'The command installs Firecracker and the default Guest image, then starts axv-host.service.';

    async function openCleanShell(button: Locator) {
      const previousInputs = inputs();
      await choose(button);
      await expect(terminals).toHaveCount(previousInputs.length + 1);
      const shell = page.locator('[data-app-id="terminal"].is-active');
      await expect(shell.getByTestId('terminal-status')).toHaveAttribute(
        'data-state',
        'connected',
      );
      await expect(
        shell.getByText('VM service setup', { exact: true }),
      ).toHaveCount(0);
      await expect(
        shell.getByRole('link', { name: 'Linux VM setup guide' }),
      ).toHaveCount(0);
      await expect(
        shell.getByRole('button', { name: 'Copy command', exact: true }),
      ).toHaveCount(0);
      await expect.poll(inputs).toEqual([...previousInputs, '']);
      return shell;
    }

    async function pasteCopiedCommand(command: string) {
      const previousInputs = inputs();
      await clipboard.evaluate((root) =>
        root.removeAttribute('data-vm-clipboard'),
      );
      const shell = await openCleanShell(copyAndOpen);
      await expect(clipboard).toHaveAttribute('data-vm-clipboard', command);
      await choose(shell.getByRole('button', { name: 'Paste', exact: true }));
      await expect.poll(inputs).toEqual([...previousInputs, command]);
      await activate(page, manager, hasTouch);
    }

    await expect(
      manager.getByRole('heading', {
        name: 'Install the VM service',
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      manager.getByText(/built-in installer supports Linux amd64/),
    ).toBeVisible();
    await expect(copy).toHaveCount(0);
    await expect(copyAndOpen).toHaveCount(0);

    state.check.arch = 'amd64';
    const runningExecutable = state.executablePath;
    state.executablePath = '/test/newline\n/axv';
    await refreshMachines(page, hasTouch);
    await expect(
      manager.getByText(/could not identify a usable path/),
    ).toBeVisible();
    await expect(copy).toHaveCount(0);
    await expect(copyAndOpen).toHaveCount(0);
    state.executablePath = runningExecutable;
    await refreshMachines(page, hasTouch);
    await expect(copyAndOpen).toBeVisible();
    await expect(openWithoutCopy).toHaveCount(0);
    await expect(setupGuide).toBeVisible();
    await expect(copy).toBeEnabled();
    await expect(
      manager.getByText(installCommand, { exact: true }),
    ).toBeVisible();
    await expect(start).toHaveCount(0);
    await expect(manager).toContainText(installInstruction);
    await expect(status).toHaveCount(0);
    await expect(manager.getByRole('heading', { level: 2 })).toHaveText(
      'Install the VM service',
    );
    await expect(manager.getByText(socket, { exact: true })).toHaveCount(0);
    await expect(checkConnection).toBeInViewport({ ratio: 1 });
    await expect(copy).toBeInViewport({ ratio: 1 });
    const connectionActions = manager.locator('.machines-connection-actions');
    const [actionsBox, buttonBox] = await Promise.all([
      connectionActions.boundingBox(),
      checkConnection.boundingBox(),
    ]);
    expect(buttonBox!.y - actionsBox!.y).toBeGreaterThanOrEqual(8);
    await capture(page, info, 'preparation-linux-install');
    await choose(copy);
    await expect(clipboard).toHaveAttribute(
      'data-vm-clipboard',
      installCommand,
    );
    await expect(manager).toHaveClass(/is-active/);
    await expect(terminals).toHaveCount(1);
    await expect(
      manager.getByText(
        'Command copied. Paste and run it in the host terminal.',
        {
          exact: true,
        },
      ),
    ).toBeVisible();
    await pasteCopiedCommand(installCommand);

    const permission =
      'The AXV desktop account cannot read /etc/axv/host.json.';
    state.check.localService = {
      socket,
      status: 'permission_denied',
      systemdState: 'inactive',
      detail: permission,
    };
    await refreshMachines(page, hasTouch);
    await expect(
      manager.getByRole('heading', {
        name: 'Start the VM service',
        exact: true,
      }),
    ).toBeVisible();
    await expect(start).toBeVisible();
    await expect(manager.getByText(permission, { exact: true })).toBeVisible();
    await expect(copy).toBeEnabled();
    await expect(status).toHaveCount(0);
    await pasteCopiedCommand(startCommand);
    await expect(start).toBeVisible();

    for (const [systemdState, headline] of [
      ['failed', 'The VM service failed to start'],
      ['active', 'Check the VM service socket'],
    ] as const) {
      state.check.localService = {
        socket,
        status: 'missing',
        systemdState,
        detail: 'No listener is present on the default socket.',
      };
      await refreshMachines(page, hasTouch);
      await expect(
        manager.getByRole('heading', { name: headline, exact: true }),
      ).toBeVisible();
      await expect(status).toBeVisible();
      await expect(start).toHaveCount(0);
      await expect(copy).toBeEnabled();
    }
    await pasteCopiedCommand(statusCommand);
    await page.evaluate(() =>
      navigator.clipboard.writeText('Previous clipboard'),
    );
    await recordCopiedText(page, true);
    const beforeBlockedCopy = inputs();
    await choose(copyAndOpen);
    await expect(
      manager.getByRole('alert').filter({ hasText: /copy/i }),
    ).toBeVisible();
    await expect(manager).toHaveClass(/is-active/);
    await expect(terminals).toHaveCount(beforeBlockedCopy.length);
    await expect(status).toHaveCSS('user-select', /^(text|all)$/);
    await openCleanShell(openWithoutCopy);
    await expect(clipboard).toHaveAttribute(
      'data-vm-clipboard',
      'Previous clipboard',
    );
    await activate(page, manager, hasTouch);
    expect(state.writes).toHaveLength(0);
    state.blocked = true;
    await choose(checkConnection);
    await expect(manager.getByText(/default socket is missing/)).toBeVisible();
    state.check.localService = {
      status: 'ready',
      socket,
      detail: 'Service detected.',
    };
    await refreshMachines(page, hasTouch);
    await expect(
      manager.getByRole('heading', {
        name: 'Firecracker service detected',
        exact: true,
      }),
    ).toBeVisible();
    await capture(page, info, 'preparation-linux-ready');
    await expect(copyAndOpen).toHaveCount(0);
    await expect(openWithoutCopy).toHaveCount(0);
    state.blocked = false;
    const connect = manager.getByRole('button', {
      name: 'Connect',
      exact: true,
    });
    if (hasTouch) await connect.tap();
    else await connect.press('Enter');
    await expect(
      manager.getByRole('heading', { name: 'Connecting VM service' }),
    ).toBeVisible();
    await expect(copyAndOpen).toHaveCount(0);
    expect(state.writes.map(({ path, body }) => ({ path, body }))).toEqual([
      { path: '/preparation/plan', body: { socket } },
      { path: '/preparation/plan', body: { socket } },
      {
        path: '/preparation/jobs',
        body: {
          planId: state.plan!.id,
          confirmed: true,
          requestId: expect.any(String),
        },
      },
    ]);
  },
);

test('configured service review preserves existing locations and budgets', async ({
  page,
}) => {
  const state = fixture();
  state.check.configured = true;
  state.check.configurationSource = 'Existing profile configuration';
  state.runtimeError = 'The saved VM service could not be started.';
  const unavailable = {
    available: false,
    persistentVolumes: false,
    snapshots: false,
    guestExecution: false,
  };
  state.unavailableProviders = [
    { ...unavailable, provider: 'lima', reason: state.runtimeError },
    {
      ...unavailable,
      provider: 'firecracker',
      reason: 'The Firecracker executable is unavailable.',
    },
  ];
  const manager = await host(page, state);
  await manager.getByRole('button', { name: 'VM Host', exact: true }).click();
  const environment = manager.locator('.machines-environment');
  await expect(
    environment.getByText(state.runtimeError, { exact: true }),
  ).toHaveCount(1);
  await expect(
    environment.getByText('The Firecracker executable is unavailable.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    manager.getByLabel('VM storage directory', { exact: true }),
  ).toHaveCount(0);
  await manager.getByRole('button', { name: 'Review', exact: true }).click();
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0]!.body).toEqual(state.check.defaults);
  await expect(
    manager.getByText('No downloads are required for this plan.', {
      exact: true,
    }),
  ).toBeVisible();
  await manager
    .getByRole('button', { name: 'Start Service', exact: true })
    .click();
  await expect(
    manager.getByRole('heading', { name: 'Preparing virtual machines' }),
  ).toBeVisible();
  expect(state.job!.plan.request).toEqual(state.check.defaults);
});

test('a definitive failed plan can be reviewed again without silently retrying or changing its settings', async ({
  page,
}) => {
  const state = fixture();
  state.plan = makePlan(state, state.check.defaults);
  state.job = {
    ...makeJob(state, { requestId: 'failed-original' }),
    status: 'failed',
    revision: 3,
    canRetry: false,
    canCancel: false,
    error: {
      code: 'configuration_changed',
      message:
        'VM configuration changed after review. Existing settings were preserved.',
      retryable: false,
    },
  };
  const original = structuredClone(state.job);
  const manager = await host(page, state);
  await expect(
    manager.getByRole('heading', { name: 'Preparation failed' }),
  ).toBeVisible();
  await expect(
    manager.getByRole('button', { name: 'Retry', exact: true }),
  ).toHaveCount(0);
  await manager.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(
    manager.getByLabel('VM storage directory', { exact: true }),
  ).toHaveValue('/test/axv/compute');
  await manager.getByLabel('CPU budget', { exact: true }).fill('5');
  await reviewMac(manager);
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0]).toMatchObject({
    path: '/preparation/plan',
    body: { cpus: 5 },
  });
  expect(state.job).toEqual(original);
  await manager.getByRole('button', { name: 'Prepare', exact: true }).click();
  await expect(
    manager.getByRole('heading', { name: 'Preparing virtual machines' }),
  ).toBeVisible();
  expect(state.job!.id).not.toBe(original.id);
  expect(state.job!.plan.request.cpus).toBe(5);
  expect(
    state.writes.filter((write) => write.path.endsWith('/retry')),
  ).toHaveLength(0);
});

test('the real server exposes a read-only review before preparation is confirmed', async ({
  page,
}) => {
  const starts: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      new URL(request.url()).pathname === '/api/compute/preparation/jobs'
    )
      starts.push(request.postData() || '');
  });
  await launch(page, 'machines');
  const manager = page.locator('[data-window-id="machines:main"]');
  const linux = process.platform === 'linux';
  if (linux) {
    await manager.getByRole('button', { name: 'Edit connection' }).click();
    await manager.getByLabel('Read connection from').selectOption('socket');
    await manager
      .getByLabel('Local service socket')
      .fill('/run/axv-host/control.sock');
  }
  const review = manager.getByRole('button', {
    name: linux ? 'Check connection' : 'Review',
    exact: true,
  });
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/compute/preparation/plan',
    ),
    review.click(),
  ]);
  expect(response.ok()).toBe(true);
  if (linux) {
    const plan: PreparationPlan = await response.json();
    const connect = manager.getByRole('button', {
      name: 'Connect',
      exact: true,
    });
    if (plan.canStart) {
      await expect(connect).toBeEnabled();
      await expect(
        manager.getByText('Connection verified', { exact: true }),
      ).toBeVisible();
    } else {
      const blocked = plan.checks.find((check) => check.status === 'blocked');
      expect(blocked).toBeDefined();
      if (
        blocked!.id === 'local_service' &&
        blocked!.code === 'missing' &&
        plan.request.socket === '/run/axv-host/control.sock'
      ) {
        await expect(
          manager.getByText(
            'Connection checked. The default socket is missing.',
            { exact: true },
          ),
        ).toBeVisible();
        await manager
          .getByRole('button', { name: 'Diagnostics', exact: true })
          .click();
        const dialog = page.getByRole('dialog', { name: 'VM Diagnostics' });
        await expect(
          dialog.getByText(blocked!.detail, { exact: true }),
        ).toBeVisible();
        await dialog
          .getByRole('button', { name: 'Close', exact: true })
          .click();
      } else {
        await expect(
          manager.getByText(blocked!.detail, { exact: true }),
        ).toBeVisible();
      }
      await expect(connect).toHaveCount(0);
      await expect(review).toBeEnabled();
    }
  } else {
    await expect(
      manager.getByRole('heading', { name: 'Review VM preparation' }),
    ).toBeVisible({ timeout: 30000 });
    await expect(
      manager.getByRole('heading', { name: 'Actions', exact: true }),
    ).toBeVisible();
    await expect(
      manager.getByRole('button', { name: /^(Prepare|Connect)$/ }),
    ).toBeVisible();
  }
  expect(starts).toEqual([]);
});

test('a lost start response recovers a job that finished before its first poll', async ({
  page,
}) => {
  const state = fixture();
  state.loseStartResponse = true;
  state.instantCancel = true;
  const manager = await host(page, state);
  await reviewMac(manager);
  await manager.getByRole('button', { name: 'Prepare', exact: true }).click();
  await expect(
    manager.getByRole('button', {
      name: 'Retry Original Request',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    manager.getByRole('heading', { name: 'Preparation cancelled' }),
  ).toBeVisible();
  await manager
    .getByRole('button', { name: 'Retry Original Request', exact: true })
    .click();
  await expect(
    manager.getByRole('button', {
      name: 'Retry Original Request',
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    manager.getByRole('button', {
      name: 'Prepare',
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    manager.getByRole('button', { name: 'Settings', exact: true }),
  ).toBeEnabled();
  expect(state.writes[2]).toEqual(state.writes[1]);
  expect(state.job!.id).toBe('job-shared-preparation');
});

test('an existing Linux service is connected without offering to start it', async ({
  page,
}) => {
  const state = fixture('linux');
  state.check.configured = true;
  state.check.defaults = { socket: '/run/existing/axv-control.sock' };
  const manager = await host(page, state);
  await manager.getByRole('button', { name: 'VM Host', exact: true }).click();
  await manager.getByRole('button', { name: 'Review', exact: true }).click();
  expect(state.writes[0]!.body).toEqual(state.check.defaults);
  await expect(
    manager.getByRole('button', { name: 'Start Service', exact: true }),
  ).toHaveCount(0);
  await expect(
    manager.getByRole('button', { name: 'Connect', exact: true }),
  ).toBeEnabled();
  await expect(
    manager.locator('dt').filter({
      hasText: /^(VM storage|Lima state|Resource limits|Required Lima)$/,
    }),
  ).toHaveCount(0);
});
