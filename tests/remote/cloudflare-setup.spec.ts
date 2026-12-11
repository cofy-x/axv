import { bounds, expect, test } from '../helpers/helpers';
import {
  address,
  cancelSetupReview,
  choose,
  configuration,
  openCloudflare,
  panel,
  registerCloudflareBeforeEach,
  snapshot,
} from '../helpers/cloudflare-helpers';

registerCloudflareBeforeEach();

test('Access validation and revision conflicts preserve drafts until explicit reload', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  const config = configuration();
  let savedOrigin = 'https://changed-elsewhere.example.com';
  const writes: unknown[] = [];
  let configReads = 0;
  await page.route('**/api/connection', (route) =>
    route.fulfill({ json: snapshot() }),
  );
  await page.route('**/api/cloudflare/config', (route) => {
    if (route.request().method() === 'PUT') {
      writes.push(route.request().postDataJSON());
      config.revision = 'revision-2';
      config.access.origin = savedOrigin;
      return route.fulfill({
        status: 409,
        json: {
          error: 'Configuration changed. Reload saved settings to continue.',
          code: 'configuration_conflict',
        },
      });
    }
    configReads++;
    return route.fulfill({ json: config });
  });
  await page.route('**/api/cloudflare/wizard', (route) => {
    expect(Object.keys(route.request().postDataJSON()).sort()).toEqual([
      'access',
      'accountId',
      'domain',
      'step',
      'tunnelId',
      'zoneId',
    ]);
    return route.fulfill({
      json: { ok: true, message: 'Desktop access settings are valid.' },
    });
  });
  await page.reload();
  await openCloudflare(page, touch);
  await choose(
    panel(page).getByRole('tab', { name: 'Setup', exact: true }),
    touch,
  );
  await choose(
    panel(page).getByRole('button', { name: 'Desktop access', exact: true }),
    touch,
  );
  const origin = panel(page).getByLabel('Desktop origin', { exact: true });
  await origin.fill('https://draft.example.com');
  await choose(
    panel(page).getByRole('button', { name: 'Validate access', exact: true }),
    touch,
  );
  await expect(
    panel(page).getByText('Desktop access settings are valid.', {
      exact: true,
    }),
  ).toBeVisible();
  const save = panel(page).getByRole('button', {
    name: 'Save settings',
    exact: true,
  });
  await cancelSetupReview(page, save, 'Save Cloudflare settings?', touch);
  await expect(origin).toHaveValue('https://draft.example.com');
  expect(writes).toEqual([]);
  await choose(save, touch);
  expect(writes).toEqual([]);
  await choose(
    page
      .getByRole('dialog')
      .getByRole('button', { name: 'Save settings', exact: true }),
    touch,
  );
  await expect(panel(page).getByRole('alert')).toContainText(
    'Configuration changed.',
  );
  await expect(origin).toHaveValue('https://draft.example.com');
  expect(writes).toEqual([
    expect.objectContaining({
      instanceId: 'cf-instance',
      expectedRevision: 'revision-1',
      access: expect.objectContaining({ origin: 'https://draft.example.com' }),
      tokenAction: 'keep',
    }),
  ]);
  await choose(
    panel(page).getByRole('tab', { name: 'Overview', exact: true }),
    touch,
  );
  await choose(
    panel(page).getByRole('tab', { name: 'Setup', exact: true }),
    touch,
  );
  await expect(origin).toHaveValue('https://draft.example.com');
  await expect(
    panel(page).getByText(/Saved settings changed elsewhere/),
  ).toBeVisible();
  const reload = panel(page).getByRole('button', {
    name: 'Reload saved settings',
    exact: true,
  });
  const readsBeforeCancel = configReads;
  await cancelSetupReview(page, reload, 'Replace unsaved settings?', touch);
  await expect(origin).toHaveValue('https://draft.example.com');
  // Each dismissed modal resumes one background observation, without reloading the draft.
  await expect.poll(() => configReads).toBe(readsBeforeCancel + 2);
  expect(writes).toHaveLength(1);
  savedOrigin = 'https://latest-saved.example.com';
  config.access.origin = savedOrigin;
  await choose(
    panel(page).getByRole('button', {
      name: 'Reload saved settings',
      exact: true,
    }),
    touch,
  );
  await choose(
    page.getByRole('button', { name: 'Reload settings', exact: true }),
    touch,
  );
  await expect(origin).toHaveValue(savedOrigin);
  await expect(
    panel(page).getByText('Settings reloaded.', { exact: true }),
  ).toBeVisible();
});

test('the account wizard validates existing resources and saves a token only on explicit review', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  const config = configuration();
  const steps: string[] = [];
  const writes: Record<string, unknown>[] = [];
  const token = 'fixture-scoped-api-token';
  const leaked: string[] = [];
  page.on('request', (request) => {
    if (
      (request.postData() || '').includes(token) &&
      !['/api/cloudflare/wizard', '/api/cloudflare/config'].includes(
        new URL(request.url()).pathname,
      )
    )
      leaked.push(request.url());
  });
  await page.route('**/api/connection', (route) =>
    route.fulfill({ json: snapshot() }),
  );
  await page.route('**/api/cloudflare/config', (route) => {
    if (route.request().method() === 'PUT') {
      const value = route.request().postDataJSON();
      writes.push(value);
      Object.assign(config, {
        revision: 'revision-2',
        access: { ...value.access, enabled: false },
        account: { ...value.account, configured: true, hasToken: true },
      });
    }
    return route.fulfill({ json: config });
  });
  await page.route('**/api/cloudflare/wizard', (route) => {
    const value = route.request().postDataJSON();
    steps.push(value.step);
    expect(value.token).toBe(token);
    expect(value).not.toHaveProperty('listen');
    expect(value).not.toHaveProperty('audience');
    return route.fulfill({
      json: {
        ok: true,
        message: `${value.step} validated.`,
        accounts: [{ id: 'account-id', name: 'Personal account' }],
        zones: [{ id: 'zone-id', name: 'example.net' }],
        tunnels: [
          {
            id: 'tunnel-id',
            name: 'Workstation',
            status: 'healthy',
            remoteConfig: true,
          },
        ],
        warnings:
          value.step === 'tunnel' ? ['Run cloudflared separately.'] : [],
      },
    });
  });
  await page.reload();
  await openCloudflare(page, touch);
  await choose(
    panel(page).getByRole('tab', { name: 'Setup', exact: true }),
    touch,
  );
  await choose(
    panel(page).getByRole('button', { name: 'Connect account', exact: true }),
    touch,
  );
  await expect(
    panel(page).getByText('Not saved', { exact: true }),
  ).toBeHidden();
  await panel(page)
    .getByRole('combobox', { name: 'API token action', exact: true })
    .selectOption('replace');
  const tokenField = panel(page).getByLabel('Cloudflare API token', {
    exact: true,
  });
  await tokenField.fill(token);
  await expect(tokenField).toHaveAttribute('type', 'password');
  const next = panel(page).getByRole('button', {
    name: 'Validate and continue',
    exact: true,
  });
  await choose(next, touch);
  await panel(page)
    .getByRole('combobox', { name: 'Choose account', exact: true })
    .selectOption('account-id');
  await choose(next, touch);
  await panel(page)
    .getByRole('combobox', { name: 'Choose zone', exact: true })
    .selectOption('zone-id');
  await choose(next, touch);
  await panel(page)
    .getByRole('combobox', { name: 'Choose tunnel', exact: true })
    .selectOption('tunnel-id');
  await choose(next, touch);
  await panel(page)
    .getByLabel('Base domain', { exact: true })
    .fill('example.net');
  await choose(next, touch);
  await expect(
    panel(page).getByText('Step 6 of 6: Review', { exact: true }),
  ).toBeVisible();
  await expect(
    panel(page).getByRole('button', { name: 'Save settings', exact: true }),
  ).toHaveCount(1);
  await panel(page)
    .getByLabel('Apps application AUD (owner access)', { exact: true })
    .fill('apps-aud');
  expect(steps).toEqual(['token', 'account', 'zone', 'tunnel', 'domain']);
  expect(writes).toEqual([]);
  await choose(
    panel(page).getByRole('button', { name: 'Save settings', exact: true }),
    touch,
  );
  await expect(page.getByRole('dialog')).not.toContainText(token);
  await choose(
    page
      .getByRole('dialog')
      .getByRole('button', { name: 'Save settings', exact: true }),
    touch,
  );
  await expect(
    panel(page).getByText(/Settings saved. Enable desktop access/),
  ).toBeVisible();
  expect(writes).toEqual([
    expect.objectContaining({
      expectedRevision: 'revision-1',
      tokenAction: 'replace',
      token,
      account: expect.objectContaining({
        accountId: 'account-id',
        zoneId: 'zone-id',
        tunnelId: 'tunnel-id',
        domain: 'example.net',
        audience: 'apps-aud',
      }),
    }),
  ]);
  await expect(tokenField).toHaveCount(0);
  expect(
    await page.evaluate(() => JSON.stringify({ ...localStorage })),
  ).not.toContain(token);
  expect(leaked).toEqual([]);
});

test('narrow setup keeps the current step and original draft reachable across rotation', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  await page.route('**/api/connection', (route) =>
    route.fulfill({ json: snapshot() }),
  );
  await page.reload();
  await openCloudflare(page, touch);
  await choose(
    panel(page).getByRole('tab', { name: 'Setup', exact: true }),
    touch,
  );
  await choose(
    panel(page).getByRole('button', { name: 'Connect account', exact: true }),
    touch,
  );
  const token = panel(page).getByLabel('Cloudflare API token', { exact: true });
  await token.fill('retained-draft-token');
  const content = panel(page).locator('.cloudflare-content:visible');
  const next = panel(page).getByRole('button', {
    name: 'Validate and continue',
    exact: true,
  });
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 320, height: 568 },
    { width: 568, height: 320 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport);
    await content.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(
      panel(page).getByText('Step 1 of 6: Token', { exact: true }),
    ).toBeInViewport();
    const geometry = await content.evaluate((element) => ({
      width: element.clientWidth,
      scrollWidth: element.scrollWidth,
      height: element.clientHeight,
    }));
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width + 1);
    if (viewport.width === 568) expect(geometry.height).toBeGreaterThan(150);
    await next.scrollIntoViewIfNeeded();
    await expect(next).toBeInViewport();
    const button = await bounds(next);
    const area = await bounds(content);
    expect(button.y).toBeGreaterThanOrEqual(area.y - 1);
    expect(button.y + button.height).toBeLessThanOrEqual(
      area.y + area.height + 1,
    );
    await expect(token).toHaveValue('retained-draft-token');
    await expect(panel(page)).toHaveAttribute(
      'data-window-id',
      'cloudflare:main',
    );
  }
  await choose(
    panel(page).getByRole('button', { name: 'Close wizard', exact: true }),
    touch,
  );
  await expect(
    panel(page).getByText('Not saved', { exact: true }),
  ).toBeVisible();
  await choose(
    panel(page).getByRole('button', { name: 'Connect account', exact: true }),
    touch,
  );
  await expect(token).toHaveValue('retained-draft-token');
});

test('token rotation keeps enabled access and unrelated unsaved settings', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  const state = snapshot();
  state.cloudflare.enabled = true;
  state.cloudflare.state = 'listening';
  state.cloudflare.url = address;
  const config = configuration();
  config.access.enabled = true;
  config.account.hasToken = true;
  const writes: unknown[] = [];
  const events: string[] = [];
  await page.route('**/api/connection', (route) =>
    route.fulfill({ json: state }),
  );
  await page.route('**/api/cloudflare/config', (route) =>
    route.fulfill({ json: config }),
  );
  await page.route('**/api/cloudflare/wizard', (route) => {
    events.push('validate');
    expect(route.request().postDataJSON()).toEqual({
      step: 'token',
      token: 'replacement-fixture-token',
    });
    return route.fulfill({ json: { ok: true, message: 'Token valid.' } });
  });
  await page.route('**/api/cloudflare/token', (route) => {
    events.push('rotate');
    writes.push(route.request().postDataJSON());
    config.revision = 'rotated-revision';
    return route.fulfill({ json: config });
  });
  await page.reload();
  await openCloudflare(page, touch);
  await choose(
    panel(page).getByRole('tab', { name: 'Setup', exact: true }),
    touch,
  );
  await choose(
    panel(page).getByRole('button', { name: 'Desktop access', exact: true }),
    touch,
  );
  const origin = panel(page).getByLabel('Desktop origin', { exact: true });
  await origin.fill('https://unsaved.example.com');
  await expect(
    panel(page).getByRole('button', { name: 'Save settings', exact: true }),
  ).toBeDisabled();
  await choose(
    panel(page).getByRole('button', { name: 'App publishing', exact: true }),
    touch,
  );
  await choose(
    panel(page).getByRole('button', { name: 'Rotate token', exact: true }),
    touch,
  );
  await panel(page)
    .getByLabel('Replacement API token', { exact: true })
    .fill('replacement-fixture-token');
  const rotate = panel(page).getByRole('button', {
    name: 'Validate and rotate token',
    exact: true,
  });
  await cancelSetupReview(page, rotate, 'Rotate Cloudflare API token?', touch);
  await expect(
    panel(page).getByLabel('Replacement API token', { exact: true }),
  ).toHaveValue('replacement-fixture-token');
  expect(events).toEqual([]);
  expect(writes).toEqual([]);
  await choose(rotate, touch);
  expect(events).toEqual([]);
  expect(writes).toEqual([]);
  await choose(
    page
      .getByRole('dialog')
      .getByRole('button', { name: 'Rotate token', exact: true }),
    touch,
  );
  await expect.poll(() => writes.length).toBe(1);
  expect(events).toEqual(['validate', 'rotate']);
  await choose(
    panel(page).getByRole('button', { name: 'Desktop access', exact: true }),
    touch,
  );
  await expect(origin).toHaveValue('https://unsaved.example.com');
  await expect(
    panel(page).getByText('Unsaved settings', { exact: true }),
  ).toBeVisible();
  expect(writes).toEqual([
    {
      instanceId: 'cf-instance',
      expectedRevision: 'revision-1',
      token: 'replacement-fixture-token',
    },
  ]);
  await expect(
    panel(page).getByLabel('Replacement API token', { exact: true }),
  ).toHaveCount(0);
});

test('remote owners can inspect safe features without privileged configuration requests', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  const protectedRequests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (
      [
        '/api/cloudflare/config',
        '/api/cloudflare/wizard',
        '/api/cloudflare/token',
        '/api/cloudflare/status',
      ].includes(path)
    )
      protectedRequests.push(path);
  });
  await page.route('**/api/connection', (route) =>
    route.fulfill({ json: snapshot(false) }),
  );
  await page.route('**/api/cloudflare/capabilities', (route) =>
    route.fulfill({
      json: { configure: false, publish: true, health: true, traffic: true },
    }),
  );
  await page.route('**/api/cloudflare/traffic*', (route) =>
    route.fulfill({
      json: {
        supported: false,
        reason: 'Analytics are not available on this plan.',
        since: '2026-10-23T00:00:00Z',
        until: '2026-10-24T00:00:00Z',
        requests: 0,
        bytes: 0,
        cachedRequests: 0,
        series: [],
      },
    }),
  );
  await page.reload();
  await openCloudflare(page, touch);
  await choose(
    panel(page).getByRole('tab', { name: 'Setup', exact: true }),
    touch,
  );
  await expect(
    panel(page).getByText(/Configure Cloudflare on the computer running AXV/),
  ).toBeVisible();
  await expect(
    panel(page).getByLabel('Desktop origin', { exact: true }),
  ).toHaveCount(0);
  await choose(
    panel(page).getByRole('tab', { name: 'Traffic', exact: true }),
    touch,
  );
  await expect(
    panel(page).getByText('Analytics are not available on this plan.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(panel(page).getByRole('table')).toHaveCount(0);
  await panel(page)
    .getByRole('combobox', { name: 'Time range', exact: true })
    .selectOption('720');
  await expect(
    panel(page).getByText('Analytics are not available on this plan.', {
      exact: true,
    }),
  ).toBeVisible();
  expect(protectedRequests).toEqual([]);
});
