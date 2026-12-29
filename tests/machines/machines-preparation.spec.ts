import type { Locator } from '@playwright/test';
import { bounds, expect, launch, menuItem, test } from '../helpers/helpers';
import { applicationMenu } from '../helpers/desktop-application-helpers';
import { refreshMachines } from '../helpers/machines-helpers';
import {
  capture,
  fixture,
  host,
  recordCopiedText,
  reviewMac,
} from '../helpers/machines-preparation-helpers';

test('unconfigured VM menus keep setup visible and unavailable views disabled', async ({
  page,
  hasTouch,
}) => {
  const manager = await host(page, fixture());
  await expect(
    manager.getByRole('heading', { name: 'Enable virtual machines' }),
  ).toBeVisible();
  const views = manager.getByRole('group', { name: 'VM views', exact: true });
  await expect(
    views.getByRole('button', { name: 'VM Host', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(views.getByRole('button')).toHaveCount(1);
  const steps = manager.getByRole('list', { name: 'Setup steps', exact: true });
  await expect(steps.getByRole('listitem')).toHaveText([
    '1. Settings',
    '2. Review',
    '3. Prepare',
  ]);
  await expect(steps.locator('[aria-current="step"]')).toHaveText(
    '1. Settings',
  );
  await applicationMenu(page, 'View', hasTouch);
  await expect(menuItem(page, 'VM Host')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  for (const label of ['VMs', 'Volumes', 'Images', 'Activity']) {
    const view = menuItem(page, label);
    await expect(view).toHaveAttribute('title', 'Set up VM Host first');
    await expect(view).toBeDisabled();
    await expect(view).toHaveAttribute('aria-checked', 'false');
  }
  await menuItem(page, 'VM Host').click();
  await expect(
    manager.getByRole('heading', { name: 'Enable virtual machines' }),
  ).toBeVisible();
});

test('macOS preparation reviews before changes, preserves drafts and resumes one background job', async ({
  page,
}, info) => {
  const state = fixture();
  const manager = await host(page, state);
  await expect(
    manager.getByRole('combobox', { name: 'Image source', exact: true }),
  ).toHaveValue('ubuntu-base');
  await expect(
    manager.getByLabel('Custom bundle manifest', { exact: true }),
  ).toHaveCount(0);
  const storage = manager.getByLabel('VM storage directory', { exact: true });
  await expect(storage).toHaveValue('/test/axv/compute');
  expect(state.writes).toEqual([]);
  await storage.fill('/test/Selected VM storage');
  await manager.getByLabel('CPU budget', { exact: true }).fill('6');
  const before = state.checks;
  await expect
    .poll(() => state.checks, { timeout: 12000 })
    .toBeGreaterThan(before);
  await expect(storage).toHaveValue('/test/Selected VM storage');
  await expect(manager.getByLabel('CPU budget', { exact: true })).toHaveValue(
    '6',
  );
  await capture(page, info, 'preparation-settings');
  await reviewMac(manager);
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0]).toMatchObject({
    path: '/preparation/plan',
    instance: state.check.instanceId,
    body: { storageRoot: '/test/Selected VM storage', cpus: 6 },
  });
  await expect(
    manager.getByRole('link', {
      name: 'https://example.test/lima-2.2.1-Darwin-arm64.tar.gz',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    manager.getByText('Size not yet known', { exact: true }),
  ).toBeVisible();
  await manager.getByText('SHA-256', { exact: true }).first().click();
  await expect(
    manager.getByText('a'.repeat(64), { exact: true }),
  ).toBeVisible();
  await capture(page, info, 'preparation-review');
  await manager
    .getByRole('button', { name: 'Prepare', exact: true })
    .dblclick();
  await expect(
    manager.getByRole('heading', { name: 'Preparing virtual machines' }),
  ).toBeVisible();
  expect(
    state.writes.filter((write) => write.path === '/preparation/jobs'),
  ).toHaveLength(1);
  expect(state.writes[1]!.body).toMatchObject({
    planId: state.plan!.id,
    confirmed: true,
  });
  await expect(
    manager.getByRole('progressbar', {
      name: 'Download runtime and image progress',
    }),
  ).toHaveAttribute('value', String(4 * 1024 * 1024));
  await capture(page, info, 'preparation-progress');
  await manager
    .getByRole('button', { name: 'Close Virtual Machines', exact: true })
    .click();
  await expect(manager).toHaveCount(0);
  await launch(page, 'machines');
  await expect(
    manager.getByRole('heading', { name: 'Preparing virtual machines' }),
  ).toBeVisible();
  await page.reload();
  await expect(
    manager.getByRole('heading', { name: 'Preparing virtual machines' }),
  ).toBeVisible();
  expect(
    state.writes.filter((write) => write.path === '/preparation/jobs'),
  ).toHaveLength(1);

  state.job = {
    ...state.job!,
    status: 'failed',
    revision: 3,
    canRetry: true,
    canCancel: false,
    error: {
      code: 'download_failed',
      message: 'Download interrupted. Verified files remain cached.',
      retryable: true,
    },
  };
  await expect(
    manager.getByRole('heading', { name: 'Preparation failed' }),
  ).toBeVisible();
  await expect(manager.getByRole('alert')).toContainText(
    'Download interrupted.',
  );
  await manager.getByRole('button', { name: 'Retry', exact: true }).click();
  expect(state.writes.at(-1)).toMatchObject({
    path: '/preparation/jobs/job-shared-preparation/retry',
    body: { expectedRevision: 3 },
  });
  await expect(
    manager.getByText('Running · Downloads · Attempt 2', { exact: true }),
  ).toBeVisible();
  state.check.configured = true;
  state.job = {
    ...state.job!,
    revision: 5,
    committed: true,
    canCancel: false,
    phase: 'activation',
  };
  await expect(
    manager.getByRole('button', { name: 'Cancel', exact: true }),
  ).toBeDisabled();
  state.ready = true;
  state.job = {
    ...state.job!,
    revision: 6,
    status: 'succeeded',
    phase: 'ready',
    result: 'ready',
    steps: state.job!.steps.map((step) => ({ ...step, status: 'succeeded' })),
  };
  await expect(
    manager.getByRole('heading', { name: 'VM service connected' }),
  ).toBeVisible();
  await expect(
    manager.getByRole('button', { name: 'New VM', exact: true }),
  ).toBeEnabled();
  await capture(page, info, 'preparation-ready');
  await manager.getByRole('button', { name: 'New VM', exact: true }).click();
  await expect(
    page
      .locator('[data-window-id="machine-create:main"]')
      .getByRole('button', { name: 'Create & Start', exact: true }),
  ).toBeEnabled();
});

test('lost start responses retain the exact request and cancellation only affects that job', async ({
  page,
}) => {
  const state = fixture();
  state.loseStartResponse = true;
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
    manager.getByRole('button', { name: 'Cancel', exact: true }),
  ).toBeDisabled();
  const original = state.writes[1]!;
  await manager
    .getByRole('button', { name: 'Retry Original Request', exact: true })
    .click();
  await expect(
    manager.getByRole('button', {
      name: 'Retry Original Request',
      exact: true,
    }),
  ).toHaveCount(0);
  expect(state.writes[2]).toEqual(original);
  await manager.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(state.writes.at(-1)).toMatchObject({
    path: '/preparation/jobs/job-shared-preparation/cancel',
    body: { expectedRevision: 1 },
  });
  await expect(
    manager.getByText(
      'Preparation cancelled. Verified downloads are kept for the next attempt.',
      { exact: true },
    ),
  ).toBeVisible();
  await manager.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(
    manager.getByLabel('VM storage directory', { exact: true }),
  ).toHaveValue('/test/axv/compute');
});

test(
  'Linux diagnoses local access before connecting an administrator-managed service',
  { tag: '@vm-ui' },
  async ({ page, hasTouch }, info) => {
    const state = fixture('linux');
    const socket = '/run/axv-host/control.sock';
    state.check.localService = {
      status: 'missing',
      socket,
      detail: 'No listener is present on the default socket.',
    };
    await page.setViewportSize({ width: 320, height: 568 });
    const clipboard = await recordCopiedText(page);
    const manager = await host(page, state);
    const choose = (control: Locator) =>
      hasTouch ? control.tap() : control.click();
    const heading = manager.getByRole('heading', { level: 2 });
    await expect(heading).toHaveText('Check the VM service');
    await expect(heading).toBeInViewport();
    await expect(manager.getByText(socket, { exact: true })).toHaveCount(0);
    await expect(
      manager.getByRole('list', { name: 'Setup steps', exact: true }),
    ).toHaveCount(0);
    await expect(
      manager.locator('.machines-toolbar').getByRole('button', {
        name: 'VM Host',
      }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(
      manager.getByLabel('VM storage directory', { exact: true }),
    ).toHaveCount(0);
    const edit = manager.getByRole('button', {
      name: 'Edit connection',
      exact: true,
    });
    const source = manager.getByRole('combobox', {
      name: 'Read connection from',
      exact: true,
    });
    const checkConnection = manager.getByRole('button', {
      name: 'Check connection',
      exact: true,
    });
    const connect = manager.getByRole('button', {
      name: 'Connect',
      exact: true,
    });
    const command = 'systemctl status axv-host.service --no-pager';
    const copyCommand = manager.getByRole('button', {
      name: 'Copy command',
      exact: true,
    });
    const openTerminal = manager.getByRole('button', {
      name: 'Copy & Open Terminal',
      exact: true,
    });
    const diagnostics = manager.getByRole('button', {
      name: 'Diagnostics',
      exact: true,
    });
    await expect(edit).toBeInViewport();
    await expect(checkConnection).toBeInViewport();
    await expect(source).toBeHidden();
    await expect(
      manager.getByText('Technical details', { exact: true }),
    ).toHaveCount(0);
    await expect(manager.getByText(command, { exact: true })).toBeInViewport();
    await expect(openTerminal).toBeEnabled();
    await expect(
      manager.getByRole('link', { name: 'Linux VM setup guide', exact: true }),
    ).toBeVisible();
    expect(state.writes).toEqual([]);
    await capture(page, info, 'preparation-linux-default-connection');
    await choose(copyCommand);
    await expect(clipboard).toHaveAttribute('data-vm-clipboard', command);

    await diagnostics.press('Enter');
    const diagnosticDialog = page.getByRole('dialog', {
      name: 'VM Diagnostics',
      exact: true,
    });
    await expect(
      diagnosticDialog.locator('.ns-dialog-main > .ns-pixel-icon'),
    ).toHaveCount(0);
    await expect(
      diagnosticDialog.getByText(socket, { exact: true }),
    ).toBeVisible();
    await expect(diagnosticDialog).toContainText('/test/axv/config.json');
    await expect(diagnosticDialog).toContainText('/test/axv/logs/daemon.log');
    const copyDiagnostics = diagnosticDialog.getByRole('button', {
      name: 'Copy diagnostics',
      exact: true,
    });
    await expect(copyDiagnostics).toBeInViewport({ ratio: 1 });
    await expect(
      diagnosticDialog.getByRole('button', { name: 'Close', exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await capture(page, info, 'preparation-linux-diagnostics');
    await choose(copyDiagnostics);
    await expect(clipboard).toHaveAttribute(
      'data-vm-clipboard',
      /\/test\/axv\/logs\/daemon\.log/,
    );
    await page.keyboard.press('Escape');
    await expect(diagnosticDialog).toBeHidden();
    await expect(diagnostics).toBeFocused();
    expect(state.writes).toEqual([]);

    const previousChecks = state.checks;
    state.check.localService = {
      status: 'ready',
      socket,
      detail: 'The default Firecracker service is available.',
    };
    await refreshMachines(page, hasTouch);
    const ready = manager.getByRole('heading', {
      name: 'Firecracker service detected',
    });
    await expect(ready).toBeInViewport();
    await expect(ready).toHaveAttribute('aria-live', 'polite');
    await expect(connect).toBeInViewport({ ratio: 1 });
    await expect(edit).toBeInViewport({ ratio: 1 });
    await expect(diagnostics).toBeInViewport({ ratio: 1 });
    const [statusBox, connectBox, editBox, diagnosticsBox] = await Promise.all([
      bounds(ready),
      bounds(connect),
      bounds(edit),
      bounds(diagnostics),
    ]);
    expect(connectBox.y).toBeGreaterThan(statusBox.y + statusBox.height);
    expect(editBox.y).toBeGreaterThanOrEqual(connectBox.y);
    expect(diagnosticsBox.y).toBeGreaterThanOrEqual(connectBox.y);
    await expect(manager.getByText(socket, { exact: true })).toBeVisible();
    await expect(
      manager.getByText('Linux · arm64', { exact: true }),
    ).toHaveCount(0);
    await expect(
      manager.getByText(state.check.localService.detail, { exact: true }),
    ).toHaveCount(0);
    await capture(page, info, 'preparation-linux-ready');
    await choose(diagnostics);
    await expect(
      diagnosticDialog.getByText(socket, { exact: true }),
    ).toBeVisible();
    await diagnosticDialog
      .getByRole('button', { name: 'Close', exact: true })
      .click();
    await expect(diagnostics).toBeFocused();
    await expect(copyCommand).toHaveCount(0);
    await expect(openTerminal).toHaveCount(0);
    expect(state.checks).toBeGreaterThan(previousChecks);
    expect(state.writes).toEqual([]);

    await expect(connect).toBeEnabled();
    await expect(checkConnection).toHaveCount(0);

    const cancel = manager.getByRole('button', { name: 'Cancel', exact: true });
    await edit.press('Enter');
    await expect(source).toBeFocused();
    await expect(manager.getByText(socket, { exact: true })).toHaveCount(0);
    await source.selectOption('configuration');
    await expect(
      manager.getByLabel('Local service configuration', { exact: true }),
    ).toHaveValue('/etc/axv/host.json');
    await expect(connect).toHaveCount(0);
    await choose(cancel);
    await expect(source).toBeHidden();
    await expect(edit).toBeFocused();
    await expect(manager.getByText(socket, { exact: true })).toBeVisible();
    await expect(connect).toBeEnabled();
    expect(state.writes).toHaveLength(0);

    await choose(edit);
    await source.selectOption('socket');
    const customSocket = '/run/team/axv-control.sock';
    const socketInput = manager.getByLabel('Local service socket', {
      exact: true,
    });
    await socketInput.fill(customSocket);
    await expect(connect).toHaveCount(0);
    const beforeCustomCheck = state.checks;
    state.check.localService = {
      status: 'missing',
      socket,
      detail: 'No listener is present on the default socket.',
    };
    await refreshMachines(page, hasTouch);
    await expect.poll(() => state.checks).toBeGreaterThan(beforeCustomCheck);
    await expect(socketInput).toHaveValue(customSocket);
    state.blocked = true;
    await choose(checkConnection);
    await expect.poll(() => state.writes.length).toBe(1);
    expect(state.writes[0]!.path).toBe('/preparation/plan');
    expect(state.writes[0]!.body).toEqual({ socket: customSocket });
    await expect(
      manager.getByText('Permission denied opening the local service socket.', {
        exact: false,
      }),
    ).toBeVisible();
    await expect(source).toBeHidden();
    await expect(manager.getByText(customSocket, { exact: true })).toHaveCount(
      1,
    );
    await expect(copyCommand).toHaveCount(0);
    await expect(openTerminal).toHaveCount(0);
    await expect(connect).toHaveCount(0);
    await expect(
      manager.getByRole('heading', { name: 'Downloads', exact: true }),
    ).toHaveCount(0);
    await expect(
      manager
        .locator('dt')
        .filter({ hasText: /^(VM storage|Lima state|Resource limits)$/ }),
    ).toHaveCount(0);
    await capture(page, info, 'preparation-linux-permissions');
    state.blocked = false;
    await choose(checkConnection);
    await expect(connect).toBeEnabled();
    expect(
      state.writes.filter((write) => write.path === '/preparation/jobs'),
    ).toHaveLength(0);
    await choose(connect);
    await expect(
      manager.getByRole('heading', {
        name: 'Connecting VM service',
        exact: true,
      }),
    ).toBeVisible();
    expect(
      state.writes.filter((write) => write.path === '/preparation/jobs'),
    ).toMatchObject([{ body: { planId: state.plan!.id } }]);
    expect(state.plan!.downloads).toEqual([]);
  },
);
