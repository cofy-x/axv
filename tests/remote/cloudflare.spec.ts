import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Route } from '@playwright/test';
import { bounds, dockEntry, expect, menuItem, test } from '../helpers/helpers';
import { showApplicationOnDesktop } from '../helpers/desktop-application-helpers';
import {
  address,
  choose,
  configuration,
  diagnosticsSummary,
  openCloudflare,
  panel,
  registerCloudflareBeforeEach,
  snapshot,
  stateLabel,
} from '../helpers/cloudflare-helpers';

registerCloudflareBeforeEach();

test('an enabled Cloudflare desktop icon opens one utility without polling while closed', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  let reads = 0;
  await page.route('**/api/connection', (route) => {
    reads++;
    return route.fulfill({ json: snapshot() });
  });
  await page.reload();
  await showApplicationOnDesktop(page, 'Cloudflare', touch);
  await choose(
    page
      .locator('[data-app-id="welcome"]')
      .getByRole('button', { name: /^Close / }),
    touch,
  );
  const canvas = page.getByRole('group', { name: 'Desktop icons' });
  const launcher = canvas.getByRole('button', {
    name: 'Cloudflare',
    exact: true,
  });
  await expect(launcher).toHaveAttribute(
    'data-icon-id',
    'application:cloudflare',
  );
  await expect(launcher).toBeInViewport();
  await expect(dockEntry(page, 'cloudflare')).toHaveCount(0);
  await page.waitForTimeout(5500);
  expect(reads).toBe(0);
  await launcher.click();
  await page.keyboard.press('Enter');
  await expect(panel(page)).toBeVisible();
  await expect(panel(page)).toHaveAttribute(
    'data-window-id',
    'cloudflare:main',
  );
  await choose(
    panel(page).getByRole('button', { name: /^Miniaturize / }),
    touch,
  );
  await expect(panel(page)).toBeHidden();
  if (touch) {
    await launcher.tap();
    await launcher.tap();
  } else await launcher.dblclick();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page)).toHaveCount(1);
  await expect(panel(page)).toHaveAttribute(
    'data-window-id',
    'cloudflare:main',
  );
});

test('first-time setup opens real local settings without enabling or reading diagnostics', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  let detailReads = 0;
  let configReads = 0;
  const writes: string[] = [];
  await page.route('**/api/connection', (route) =>
    route.fulfill({ json: snapshot(true, false) }),
  );
  await page.route('**/api/cloudflare/status', (route) => {
    detailReads++;
    return route.fulfill({ json: {} });
  });
  await page.route('**/api/cloudflare/config', (route) => {
    configReads++;
    return route.fulfill({ json: configuration() });
  });
  page.on('request', (request) => {
    if (request.method() === 'PUT')
      writes.push(new URL(request.url()).pathname);
  });
  await page.reload();
  await openCloudflare(page, touch);
  await expect(stateLabel(page)).toHaveText('Setup required');
  expect(configReads).toBe(0);
  const setup = panel(page).getByRole('button', {
    name: 'Open setup',
    exact: true,
  });
  if (touch) await setup.tap();
  else {
    await setup.focus();
    await page.keyboard.press('Enter');
  }
  await expect(
    panel(page).getByRole('tab', { name: 'Setup', exact: true }),
  ).toHaveAttribute('aria-selected', 'true');
  await expect(
    panel(page).getByRole('group', { name: 'Desktop access', exact: true }),
  ).toBeVisible();
  await expect(
    panel(page).getByLabel('Desktop origin', { exact: true }),
  ).toHaveValue(address);
  await expect(
    panel(page).getByRole('button', { name: 'Validate access', exact: true }),
  ).toBeEnabled();
  expect(configReads).toBe(1);
  expect(detailReads).toBe(0);
  expect(writes.filter((path) => path.startsWith('/api/cloudflare'))).toEqual(
    [],
  );
  const manual = panel(page)
    .locator('summary')
    .filter({ hasText: /^Manual setup guide$/ });
  await choose(manual, touch);
  const instructions = panel(page).getByRole('region', {
    name: 'Cloudflare setup guide',
    exact: true,
  });
  await expect(instructions).toBeVisible();
  await expect(instructions).toContainText('AXV_HOME/config.json');
  await expect(instructions).toContainText('127.0.0.1:3002');
  await choose(
    instructions.getByRole('button', { name: 'Close guide', exact: true }),
    touch,
  );
  await expect(instructions).toBeHidden();
});

test('a configured but disabled entrypoint shows its origin address only in local diagnostics', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  let detailReads = 0;
  await page.route('**/api/connection', (route) =>
    route.fulfill({ json: snapshot() }),
  );
  await page.route('**/api/cloudflare/status', (route) => {
    detailReads++;
    return route.fulfill({
      json: {
        instanceId: 'disabled-fixture',
        ...snapshot().cloudflare,
        listen: '127.0.0.1:3002',
      },
    });
  });
  await page.reload();
  await openCloudflare(page, touch);
  await expect(stateLabel(page)).toHaveText('Off');
  await expect(
    panel(page).getByRole('button', { name: 'Enable', exact: true }),
  ).toBeEnabled();
  await expect(
    panel(page).getByText('Cloudflare access is configured but not enabled.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    panel(page).getByText('Listening locally', { exact: true }),
  ).toHaveCount(0);
  await expect(
    panel(page).getByRole('link', { name: address, exact: true }),
  ).toHaveCount(0);
  expect(detailReads).toBe(0);
  await choose(diagnosticsSummary(page), touch);
  await expect(
    panel(page).getByText('Origin address', { exact: true }),
  ).toBeVisible();
  await expect(
    panel(page).getByText('127.0.0.1:3002', { exact: true }),
  ).toBeVisible();
  await expect(stateLabel(page)).toHaveText('Off');
  await expect(
    panel(page).getByText('Configured address; the entrypoint is off.', {
      exact: true,
    }),
  ).toBeVisible();
  expect(detailReads).toBeGreaterThan(0);
});

test('local Cloudflare utility enables an entrypoint and confirms disabling only its connections', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  const state = snapshot(true, false);
  const writes: boolean[] = [];
  const pendingWrites: Route[] = [];
  let detailReads = 0;
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => undefined },
    }),
  );
  await page.route('**/api/connection', (route) =>
    route.fulfill({ json: state }),
  );
  await page.route('**/api/cloudflare/status', (route) => {
    detailReads++;
    return route.fulfill({
      json: {
        instanceId: 'cloudflare-fixture',
        ...state.cloudflare,
        listen: '127.0.0.1:3002',
      },
    });
  });
  await page.route('**/api/cloudflare', (route) => {
    expect(route.request().method()).toBe('PUT');
    const body = route.request().postDataJSON();
    expect(Object.keys(body)).toEqual(['enabled']);
    writes.push(body.enabled);
    pendingWrites.push(route);
  });
  await page.reload();
  await openCloudflare(page, touch);
  await expect(stateLabel(page)).toHaveText('Setup required');
  await expect(
    panel(page).getByRole('button', { name: 'Open setup', exact: true }),
  ).toBeVisible();
  const enable = panel(page).getByRole('button', {
    name: 'Enable',
    exact: true,
  });
  expect(detailReads).toBe(0);
  state.cloudflare.configured = true;
  await choose(
    panel(page).getByRole('button', { name: 'Refresh', exact: true }),
    touch,
  );
  await expect(enable).toBeEnabled();
  await choose(enable, touch);
  await expect.poll(() => pendingWrites.length).toBe(1);
  await expect(
    panel(page).getByText('Enabling…', { exact: true }),
  ).toBeVisible();
  await expect(enable).toBeDisabled();
  Object.assign(state.cloudflare, {
    enabled: true,
    state: 'listening',
    url: address,
  });
  await pendingWrites[0]!.fulfill({ json: state.cloudflare });
  await expect(stateLabel(page)).toHaveText('Listening locally');
  await expect(
    panel(page).getByText('Public access has not been verified.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(panel(page).locator('.cloudflare-status-dot')).not.toHaveClass(
    /is-ready/,
  );
  await choose(
    panel(page).getByRole('button', { name: 'Copy Desktop URL', exact: true }),
    touch,
  );
  await expect(
    panel(page).getByText('Desktop URL copied.', { exact: true }),
  ).toBeVisible();
  await choose(diagnosticsSummary(page), touch);
  await expect(
    panel(page).getByText('127.0.0.1:3002', { exact: true }),
  ).toBeVisible();
  expect(detailReads).toBeGreaterThan(0);
  const disable = panel(page).getByRole('button', {
    name: 'Disable',
    exact: true,
  });
  await choose(disable, touch);
  const confirmation = page.getByRole('dialog', {
    name: 'Disable Cloudflare access?',
    exact: true,
  });
  await expect(confirmation).toContainText(/host shells will end/);
  await expect(confirmation).toContainText(/Codex views will detach/);
  await expect(confirmation).toContainText(/Codex runs and VMs will continue/);
  await expect(confirmation).toContainText(
    /Local and Tailscale connections stay open/,
  );
  await choose(
    confirmation.getByRole('button', { name: 'Cancel', exact: true }),
    touch,
  );
  await expect(confirmation).toBeHidden();
  await expect(disable).toBeFocused();
  expect(writes).toEqual([true]);
  await choose(disable, touch);
  await choose(
    confirmation.getByRole('button', { name: 'Disable', exact: true }),
    touch,
  );
  await expect.poll(() => pendingWrites.length).toBe(2);
  await expect(
    panel(page).getByText('Disabling…', { exact: true }),
  ).toBeVisible();
  await expect(disable).toBeDisabled();
  Object.assign(state.cloudflare, {
    enabled: false,
    state: 'disabled',
    url: undefined,
  });
  await pendingWrites[1]!.fulfill({ json: state.cloudflare });
  await expect(stateLabel(page)).toHaveText('Off');
  expect(writes).toEqual([true, false]);
  await expect(
    panel(page).getByRole('link', { name: address, exact: true }),
  ).toHaveCount(0);
});

test('control errors remain visible and refresh never replays a Cloudflare mutation', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  const state = snapshot();
  let fail = true;
  let detailReads = 0;
  const writes: boolean[] = [];
  await page.route('**/api/connection', (route) =>
    route.fulfill({ json: state }),
  );
  await page.route('**/api/cloudflare', (route) => {
    writes.push(route.request().postDataJSON().enabled);
    if (fail)
      return route.fulfill({
        status: 500,
        json: { error: 'Could not save Cloudflare access.' },
      });
    Object.assign(state.cloudflare, { enabled: true, state: 'starting' });
    return route.fulfill({ json: state.cloudflare });
  });
  await page.route('**/api/cloudflare/status', (route) => {
    detailReads++;
    return route.fulfill({
      json: {
        instanceId: 'error-fixture',
        ...state.cloudflare,
        listen: '127.0.0.1:3002',
        error: 'The configured origin address is already in use.',
      },
    });
  });
  await page.reload();
  await openCloudflare(page, touch);
  await choose(
    panel(page).getByRole('button', { name: 'Enable', exact: true }),
    touch,
  );
  await expect(panel(page).getByRole('alert')).toContainText(
    'Could not save Cloudflare access.',
  );
  await choose(
    panel(page).getByRole('button', { name: 'Refresh', exact: true }),
    touch,
  );
  expect(writes).toEqual([true]);
  Object.assign(state.cloudflare, {
    enabled: true,
    state: 'error',
    message: 'Check Cloudflare setup locally.',
  });
  await choose(
    panel(page).getByRole('button', { name: 'Refresh', exact: true }),
    touch,
  );
  await expect(stateLabel(page)).toHaveText('Needs attention');
  expect(detailReads).toBe(0);
  await choose(
    panel(page).getByRole('button', { name: 'View diagnostics', exact: true }),
    touch,
  );
  await expect(
    panel(page).getByText('The configured origin address is already in use.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(diagnosticsSummary(page).locator('..')).toHaveAttribute(
    'open',
    '',
  );
  expect(detailReads).toBeGreaterThan(0);
  expect(writes).toEqual([true]);
  fail = false;
  await choose(
    panel(page).getByRole('button', { name: 'Retry', exact: true }),
    touch,
  );
  await expect(stateLabel(page)).toHaveText('Starting');
  expect(writes).toEqual([true, true]);
});

test('remote Cloudflare viewers receive only the summary and address', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  const state = snapshot(false);
  Object.assign(state.cloudflare, {
    enabled: true,
    state: 'listening',
    url: address,
  });
  const protectedRequests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (
      [
        '/api/cloudflare',
        '/api/cloudflare/status',
        '/api/cloudflare/config',
        '/api/cloudflare/wizard',
        '/api/cloudflare/token',
      ].includes(path)
    )
      protectedRequests.push(path);
  });
  await page.route('**/api/connection', (route) =>
    route.fulfill({ json: state }),
  );
  await page.reload();
  await openCloudflare(page, touch);
  await expect(
    panel(page).getByRole('link', { name: address, exact: true }),
  ).toBeVisible();
  await expect(
    panel(page).getByText('Desktop URL', { exact: true }),
  ).toBeVisible();
  await expect(
    panel(page).getByText('Manage Cloudflare on the computer running AXV.', {
      exact: true,
    }),
  ).toBeVisible();
  for (const name of ['Enable', 'Disable', 'Retry'])
    await expect(
      panel(page).getByRole('button', { name, exact: true }),
    ).toHaveCount(0);
  await expect(diagnosticsSummary(page)).toHaveCount(0);
  await expect(
    panel(page).getByRole('button', { name: 'Open setup', exact: true }),
  ).toHaveCount(0);
  await expect(
    panel(page).getByRole('button', { name: 'View diagnostics', exact: true }),
  ).toHaveCount(0);
  await choose(
    panel(page)
      .locator('summary')
      .filter({ hasText: /^Help$/ }),
    touch,
  );
  await expect(
    panel(page).getByText(/your Access session expires/),
  ).toBeVisible();
  await expect(
    panel(page).getByText('Origin address', { exact: true }),
  ).toHaveCount(0);
  expect(protectedRequests).toEqual([]);
});

test('expired authorization preserves the desktop while a later status refresh recovers', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  const state = snapshot(false);
  Object.assign(state.cloudflare, {
    enabled: true,
    state: 'listening',
    url: address,
  });
  let expired = false;
  const writes: string[] = [];
  await page.route('**/api/connection', (route) =>
    expired
      ? route.fulfill({
          status: 401,
          contentType: 'text/html',
          body: 'Cloudflare Access authorization required.',
        })
      : route.fulfill({ json: state }),
  );
  page.on('request', (request) => {
    if (
      request.method() === 'PUT' &&
      new URL(request.url()).pathname === '/api/cloudflare'
    )
      writes.push(request.method());
  });
  await page.reload();
  await openCloudflare(page, touch);
  await expect(stateLabel(page)).toHaveText('Listening locally');
  let navigations = 0;
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navigations++;
  });
  const refresh = panel(page).getByRole('button', {
    name: 'Refresh',
    exact: true,
  });
  expired = true;
  await choose(refresh, touch);
  await expect(stateLabel(page)).toHaveText('Unknown');
  await expect(panel(page).getByRole('alert')).toContainText(
    'Authorization is required. Restore access, then retry.',
  );
  await expect(
    panel(page).getByRole('link', { name: address, exact: true }),
  ).toHaveCount(0);
  await expect(panel(page)).toHaveAttribute(
    'data-window-id',
    'cloudflare:main',
  );
  expect(navigations).toBe(0);
  expect(writes).toEqual([]);
  expired = false;
  await choose(refresh, touch);
  await expect(stateLabel(page)).toHaveText('Listening locally');
  await expect(
    panel(page).getByRole('link', { name: address, exact: true }),
  ).toBeVisible();
  await expect(panel(page).getByRole('alert')).toHaveCount(0);
  expect(navigations).toBe(0);
  expect(writes).toEqual([]);
});

test('failed status hides a stale address and inactive windows stop polling without disabling', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  const state = snapshot();
  Object.assign(state.cloudflare, {
    enabled: true,
    state: 'listening',
    url: address,
  });
  let failed = false;
  let reads = 0;
  let detailReads = 0;
  const writes: string[] = [];
  await page.route('**/api/connection', (route) => {
    reads++;
    return failed
      ? route.fulfill({
          status: 503,
          json: { error: 'Connection status unavailable.' },
        })
      : route.fulfill({ json: state });
  });
  await page.route('**/api/cloudflare/status', (route) => {
    detailReads++;
    return route.fulfill({
      json: {
        instanceId: 'fixture',
        ...state.cloudflare,
        listen: '127.0.0.1:3002',
      },
    });
  });
  page.on('request', (request) => {
    if (
      request.method() === 'PUT' &&
      new URL(request.url()).pathname === '/api/cloudflare'
    )
      writes.push(request.method());
  });
  await page.reload();
  expect(reads).toBe(0);
  await openCloudflare(page, touch);
  await expect(stateLabel(page)).toHaveText('Listening locally');
  failed = true;
  await choose(
    panel(page).getByRole('button', { name: 'Refresh', exact: true }),
    touch,
  );
  await expect(stateLabel(page)).toHaveText('Unknown');
  await expect(
    panel(page).getByText(
      'Showing previous details. Current connection state is unknown.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    panel(page).getByRole('link', { name: address, exact: true }),
  ).toHaveCount(0);
  await expect(
    panel(page).getByRole('button', { name: 'Disable', exact: true }),
  ).toBeDisabled();
  failed = false;
  await choose(
    panel(page).getByRole('button', { name: 'Refresh', exact: true }),
    touch,
  );
  await expect(stateLabel(page)).toHaveText('Listening locally');
  await choose(diagnosticsSummary(page), touch);
  await expect(
    panel(page).getByText('127.0.0.1:3002', { exact: true }),
  ).toBeVisible();
  await choose(
    panel(page).getByRole('button', { name: /^Miniaturize / }),
    touch,
  );
  await expect(panel(page)).toBeHidden();
  const hidden = { reads, detailReads };
  await page.waitForTimeout(5500);
  expect({ reads, detailReads }).toEqual(hidden);
  expect(writes).toEqual([]);
  await openCloudflare(page, touch);
  await expect(panel(page)).toHaveAttribute(
    'data-window-id',
    'cloudflare:main',
  );
  await expect(stateLabel(page)).toHaveText('Listening locally');
  await choose(panel(page).getByRole('button', { name: /^Close / }), touch);
  expect(writes).toEqual([]);
});

test('Preferences opens the same Cloudflare utility and controls fit desktop and narrow screens', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  const state = snapshot();
  Object.assign(state.cloudflare, {
    enabled: true,
    state: 'listening',
    url: address,
  });
  let reads = 0;
  await page.route('**/api/connection', (route) => {
    reads++;
    return route.fulfill({ json: state });
  });
  await page.reload();
  await expect(dockEntry(page, 'cloudflare')).toHaveCount(0);
  expect(reads).toBe(0);
  await choose(
    page.getByRole('button', { name: 'Workspace menu', exact: true }),
    touch,
  );
  await choose(menuItem(page, 'Preferences'), touch);
  const preferences = page.locator('[data-app-id="appearance"]');
  await expect(
    preferences.getByText('Preferences', { exact: true }),
  ).toHaveCount(1);
  const group = (name: string) =>
    preferences.getByRole('group', { name, exact: true });
  const wallpaper = group('Wallpaper');
  const desktop = group('Desktop');
  const remoteAccess = group('Remote access');
  await expect(remoteAccess).toContainText('Active');
  await expect(remoteAccess).toContainText('Disabled');
  expect(reads).toBe(1);
  const tailscaleButton = remoteAccess.getByRole('button', {
    name: 'Open Tailscale',
    exact: true,
  });
  const cloudflareButton = remoteAccess.getByRole('button', {
    name: 'Open Cloudflare',
    exact: true,
  });
  const notificationsButton = group('Notifications').getByRole('button', {
    name: 'Open Notifications',
    exact: true,
  });
  await expect(tailscaleButton).toHaveText('Open Tailscale');
  await expect(cloudflareButton).toHaveText('Open Cloudflare');
  await expect(notificationsButton).toHaveText('Open');
  for (const viewport of [
    { width: 742, height: 852 },
    { width: 320, height: 568 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(preferences).toBeInViewport({ ratio: 1 });
    await expect(preferences.getByRole('status')).toBeHidden();
    let previousBottom = 0;
    for (const name of [
      'Wallpaper',
      'Desktop',
      'Remote access',
      'Notifications',
    ]) {
      const section = group(name);
      await expect(
        section.getByRole('heading', { name, exact: true }),
      ).toBeInViewport({ ratio: 1 });
      await expect(section).toBeInViewport({ ratio: 1 });
      const rect = await bounds(section);
      expect(rect.y).toBeGreaterThanOrEqual(previousBottom);
      previousBottom = rect.y + rect.height;
    }
    for (const control of [
      ...['Slate', 'Dither', 'Solid Gray'].map((name) =>
        wallpaper.getByRole('button', { name, exact: true }),
      ),
      ...['Snap icons to grid', '24-hour clock'].map((name) =>
        desktop.getByRole('checkbox', { name, exact: true }),
      ),
      desktop.getByRole('button', { name: 'Arrange Icons', exact: true }),
      tailscaleButton,
      cloudflareButton,
      notificationsButton,
    ])
      await expect(control).toBeInViewport({ ratio: 1 });
    const name = `${viewport.width}x${viewport.height}-preferences`;
    const path = info.outputPath(`${name}.png`);
    await page.screenshot({ path });
    await info.attach(name, { path, contentType: 'image/png' });
  }
  await choose(tailscaleButton, touch);
  const tailscale = page.locator('[data-app-id="remote-access"]');
  await expect(tailscale).toHaveAttribute(
    'data-window-id',
    'remote-access:main',
  );
  await choose(tailscale.getByRole('button', { name: /^Close / }), touch);
  await choose(cloudflareButton, touch);
  await expect(panel(page)).toHaveAttribute(
    'data-window-id',
    'cloudflare:main',
  );
  await expect(stateLabel(page)).toHaveText('Listening locally');
  const captureDir = join(
    process.env.AXV_TEST_TMPDIR || '.data/test',
    'cloudflare-ui',
  );
  await mkdir(captureDir, { recursive: true, mode: 0o700 });
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
    { width: 320, height: 720 },
  ]) {
    await page.setViewportSize(viewport);
    const refresh = panel(page).getByRole('button', {
      name: 'Refresh',
      exact: true,
    });
    await expect(refresh).toBeInViewport();
    await expect(
      panel(page).getByRole('button', { name: /^Close / }),
    ).toBeInViewport();
    const frame = await bounds(panel(page));
    expect(frame.x).toBeGreaterThanOrEqual(0);
    expect(frame.x + frame.width).toBeLessThanOrEqual(viewport.width);
    await panel(page).screenshot({
      path: join(captureDir, `${info.project.name}-${viewport.width}.png`),
    });
    const heading = panel(page).getByRole('heading', {
      name: 'Desktop access',
      exact: true,
    });
    const before = await bounds(heading);
    await choose(refresh, touch);
    await expect(stateLabel(page)).toHaveText('Listening locally');
    const after = await bounds(heading);
    expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
  }
  await choose(
    panel(page).getByRole('button', { name: /^Miniaturize / }),
    touch,
  );
  await openCloudflare(page, touch);
  await expect(panel(page)).toHaveAttribute(
    'data-window-id',
    'cloudflare:main',
  );
  await expect(panel(page)).toHaveCount(1);
});

test('slow diagnostics finish across summary polls and collapse cancels pending details', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  const state = snapshot();
  const pending: Route[] = [];
  let summaryReads = 0;
  await page.route('**/api/connection', (route) => {
    summaryReads++;
    return route.fulfill({ json: state });
  });
  await page.route('**/api/cloudflare/status', (route) => {
    pending.push(route);
  });
  await page.reload();
  await openCloudflare(page, touch);
  const details = diagnosticsSummary(page);
  await choose(details, touch);
  await expect.poll(() => pending.length).toBe(1);
  await page.waitForTimeout(6000);
  expect(summaryReads).toBeGreaterThanOrEqual(2);
  expect(pending).toHaveLength(1);
  const diagnostics = {
    instanceId: 'slow-diagnostics',
    ...state.cloudflare,
    listen: '127.0.0.1:3002',
  };
  await pending[0]!.fulfill({ json: diagnostics });
  await expect(
    panel(page).getByText('slow-diagnostics', { exact: true }),
  ).toBeVisible();
  const refresh = panel(page).getByRole('button', {
    name: 'Refresh',
    exact: true,
  });
  await expect(refresh).toBeEnabled();
  await choose(refresh, touch);
  await expect.poll(() => pending.length).toBe(2);
  await expect(
    panel(page).getByText('slow-diagnostics', { exact: true }),
  ).toBeVisible();
  await pending[1]!.fulfill({
    status: 503,
    json: { error: 'Could not refresh diagnostics.' },
  });
  await expect(panel(page).getByRole('alert')).toContainText(
    'Could not refresh diagnostics.',
  );
  await expect(
    panel(page).getByText(/Showing previous diagnostics/),
  ).toBeVisible();
  await expect(refresh).toBeEnabled();
  await choose(refresh, touch);
  await expect.poll(() => pending.length).toBe(3);
  const cancelled = page.waitForEvent('requestfailed', {
    predicate: (request) =>
      new URL(request.url()).pathname === '/api/cloudflare/status',
  });
  await choose(details, touch);
  await cancelled;
  await expect(
    panel(page).getByText('Origin address', { exact: true }),
  ).toBeHidden();
  await choose(details, touch);
  await expect.poll(() => pending.length).toBe(4);
  await pending[2]!.fulfill({
    json: { ...diagnostics, instanceId: 'obsolete-diagnostics' },
  });
  await pending[3]!.fulfill({
    json: { ...diagnostics, instanceId: 'current-diagnostics' },
  });
  await expect(
    panel(page).getByText('current-diagnostics', { exact: true }),
  ).toBeVisible();
  await expect(
    panel(page).getByText('obsolete-diagnostics', { exact: true }),
  ).toHaveCount(0);
  await expect(panel(page).getByRole('alert')).toHaveCount(0);
});
