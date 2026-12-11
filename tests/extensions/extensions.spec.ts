import { readFile } from 'node:fs/promises';
import type { Locator } from '@playwright/test';
import type {
  ExtensionCatalog,
  ExtensionData,
} from '../../apps/dashboard/src/features/extensions/types';
import {
  activate,
  expect,
  menuItem,
  persistedLayout,
  test,
} from '../helpers/helpers';
import { showApplicationOnDesktop } from '../helpers/desktop-application-helpers';
import {
  addItem,
  applicationAction,
  applicationRow,
  catalog,
  checklistFrame,
  checklistWindow,
  choose,
  expandAddPackage,
  extensionHeaders,
  id,
  installFixture,
  managerWindow,
  openChecklist,
  openManager,
  packageFixture,
  registerExtensionsBeforeEach,
  reloadChecklist,
  savedData,
  stageExample,
} from '../helpers/extensions-helpers';

registerExtensionsBeforeEach();

test('Application Manager keeps the directory first, preserves hidden package reviews and exposes secondary actions', async ({
  page,
  request,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  await page.route('**/api/extensions', async (route) => {
    const response = await route.fetch();
    const current = (await response.json()) as ExtensionCatalog;
    await route.fulfill({
      response,
      json: { ...current, apps: current.apps.filter((app) => app.id === id) },
    });
  });
  await page.reload();
  const manager = await openManager(page, touch);
  const add = manager.getByRole('button', { name: 'Add package', exact: true });
  const packageInput = manager.getByLabel('Extension package');
  await expect(manager.getByText('No extensions installed')).toBeVisible();
  await expect(add).toHaveAttribute('aria-expanded', 'false');
  await expect(packageInput).toBeHidden();
  const refresh = page.waitForResponse('**/api/extensions');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await (await refresh).finished();
  await expect(add).toHaveAttribute('aria-expanded', 'false');
  await expandAddPackage(page, touch);
  await packageInput.setInputFiles({
    name: 'checklist-review.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(await packageFixture('2.0.0'))),
  });
  const review = manager.locator('.applications-review');
  await expect(review).toContainText('2.0.0');
  await choose(add, touch);
  await expect(review).toBeHidden();
  await choose(add, touch);
  await expect(review).toBeVisible();
  await expect(review).toContainText('2.0.0');
  await choose(
    review.getByRole('button', { name: 'Cancel', exact: true }),
    touch,
  );
  await expect(review).toHaveCount(0);
  let releaseInstall = () => {};
  const installGate = new Promise<void>((resolve) => {
    releaseInstall = resolve;
  });
  let installObserved = false;
  await page.route('**/api/extensions/install', async (route) => {
    const response = await route.fetch();
    installObserved = true;
    await installGate;
    await route.fulfill({ response });
  });
  const installing = stageExample(page, touch);
  const workspaceMenu = page.getByRole('button', {
    name: 'Workspace menu',
    exact: true,
  });
  try {
    await expect.poll(() => installObserved).toBe(true);
    await expect(add).toBeFocused();
    await workspaceMenu.focus();
  } finally {
    releaseInstall();
    await installing;
    await page.unroute('**/api/extensions/install');
  }
  await expect(workspaceMenu).toBeFocused();
  await expect(packageInput).toBeHidden();
  await expect(add).toHaveAttribute('aria-expanded', 'false');
  const row = applicationRow(page);
  await expect(
    row.getByRole('button', { name: 'Open', exact: true }),
  ).toBeVisible();
  await expect(
    row.getByRole('button', { name: 'Disable', exact: true }),
  ).toHaveCount(0);
  await expect(
    row.getByRole('button', { name: 'Uninstall', exact: true }),
  ).toHaveCount(0);
  await expect(
    row.getByRole('checkbox', { name: 'Show Checklist on desktop' }),
  ).toBeVisible();
  const screenshot = info.outputPath('application-manager-directory.png');
  await manager.screenshot({ path: screenshot });
  await info.attach('application-manager-directory', {
    path: screenshot,
    contentType: 'image/png',
  });
  const more = row.getByRole('button', {
    name: `More actions for Checklist, ${id}`,
    exact: true,
  });
  await more.focus();
  await more.press('Enter');
  await expect(menuItem(page, 'Disable')).toBeVisible();
  await expect(menuItem(page, 'Export saved data')).toBeVisible();
  await expect(menuItem(page, 'Uninstall')).toBeVisible();
  const menuScreenshot = info.outputPath('application-manager-more.png');
  await page.screenshot({ path: menuScreenshot });
  await info.attach('application-manager-more', {
    path: menuScreenshot,
    contentType: 'image/png',
  });
  await page.keyboard.press('Escape');
  await expect(menuItem(page, 'Disable')).toBeHidden();
  const downloadReady = page.waitForEvent('download');
  await applicationAction(page, 'Export saved data', touch);
  const exported = JSON.parse(
    await readFile((await (await downloadReady).path())!, 'utf8'),
  ) as ExtensionData;
  expect(exported.value).toEqual((await savedData(request)).value);
});

test('an open application menu rejects a replaced store without changing its original installation', async ({
  page,
  request,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  await installFixture(request);
  await page.reload();
  const manager = await openManager(page, touch);
  const original = await catalog(request);
  const originalApp = original.apps.find((app) => app.id === id)!;
  const originalData = await savedData(request);
  await choose(
    applicationRow(page).getByRole('button', {
      name: `More actions for Checklist, ${id}`,
      exact: true,
    }),
    touch,
  );
  await expect(menuItem(page, 'Disable')).toBeVisible();
  await page.route('**/api/extensions', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      json: {
        storeId: 'b3a1a9cd-08b2-4bb2-90a3-a06cb3c8ca17',
        apps: [{ ...originalApp, title: 'Replacement Checklist' }],
      },
    });
  });
  let mutations = 0;
  page.on('request', (request) => {
    if (
      request.url().endsWith(`/api/extensions/${id}`) &&
      request.method() === 'PUT'
    )
      mutations++;
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(
    manager.getByRole('heading', {
      name: 'Replacement Checklist',
      exact: true,
    }),
  ).toBeVisible();
  await choose(menuItem(page, 'Disable'), touch);
  await expect(manager.locator('.app-error')).toContainText(
    'The application store changed',
  );
  expect(mutations).toBe(0);
  expect((await catalog(request)).apps.find((app) => app.id === id)).toEqual(
    originalApp,
  );
  expect(await savedData(request)).toEqual(originalData);
});

test('a stale application menu rejects a changed installation before prompting to discard its draft', async ({
  page,
  request,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  await installFixture(request);
  await page.reload();
  await openManager(page, touch);
  await openChecklist(page, touch);
  const text = 'Keep the draft when an old application menu becomes stale';
  await addItem(page, text, touch);
  const manager = await openManager(page, touch);
  const original = await catalog(request);
  const originalApp = original.apps.find((app) => app.id === id)!;
  const originalData = await savedData(request);
  await choose(
    applicationRow(page).getByRole('button', {
      name: `More actions for Checklist, ${id}`,
      exact: true,
    }),
    touch,
  );
  await expect(menuItem(page, 'Disable')).toBeVisible();
  const changed = await request.put(`/api/extensions/${id}`, {
    headers: extensionHeaders(original.storeId),
    data: { enabled: false, expectedGeneration: originalApp.generation },
  });
  expect(changed.ok()).toBeTruthy();
  const changedApp = (await catalog(request)).apps.find(
    (app) => app.id === id,
  )!;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(
    applicationRow(page).getByRole('button', { name: 'Enable', exact: true }),
  ).toBeVisible();
  await choose(menuItem(page, 'Disable'), touch);
  await expect(manager.locator('.app-error')).toContainText(
    /application.*changed/i,
  );
  await expect(
    page.getByRole('dialog', { name: 'Unsaved application data' }),
  ).toHaveCount(0);
  expect((await catalog(request)).apps.find((app) => app.id === id)).toEqual(
    changedApp,
  );
  expect(await savedData(request)).toEqual(originalData);
  await expect(checklistWindow(page).locator('.toolbar-caption')).toHaveText(
    'Unsaved changes',
  );
  await activate(page, checklistWindow(page), touch);
  const downloadReady = page.waitForEvent('download');
  await choose(
    checklistWindow(page).getByRole('button', {
      name: 'Export draft',
      exact: true,
    }),
    touch,
  );
  const exported = JSON.parse(
    await readFile((await (await downloadReady).path())!, 'utf8'),
  ) as { value: { items: { text: string }[] } };
  expect(exported.value.items[0]?.text).toBe(text);
});

test('Applications installs, saves, upgrades and removes an extension while preserving its data and window', async ({
  page,
  request,
}, info) => {
  test.setTimeout(90_000);
  const touch = info.project.use.hasTouch === true;
  const manager = await openManager(page, touch);
  await expect
    .poll(
      async () =>
        (await persistedLayout(page, request))?.dock.find(
          (entry: { appId: string; pinned: boolean }) =>
            entry.appId === 'applications',
        )?.pinned,
    )
    .toBe(false);
  await stageExample(page, touch, info);
  await openChecklist(page, touch);
  const retainedWindow =
    await checklistWindow(page).getAttribute('data-window-id');
  const frame = checklistFrame(page);
  await addItem(page, 'Review the application boundary', touch);
  await choose(frame.getByRole('button', { name: 'Save', exact: true }), touch);
  await expect(frame.getByRole('status')).toHaveText('Saved');
  const savedScreenshot = info.outputPath('checklist-saved.png');
  await checklistWindow(page).screenshot({ path: savedScreenshot });
  await info.attach('checklist-saved', {
    path: savedScreenshot,
    contentType: 'image/png',
  });
  await reloadChecklist(page, touch);
  await expect(frame.getByRole('textbox', { name: 'Item text' })).toHaveValue(
    'Review the application boundary',
  );
  await frame
    .getByRole('textbox', { name: 'Item text' })
    .fill('Keep this draft before disabling');
  await expect(checklistWindow(page).locator('.toolbar-caption')).toHaveText(
    'Unsaved changes',
  );
  await openManager(page, touch);
  await applicationAction(page, 'Disable', touch);
  const guard = page.getByRole('dialog', { name: 'Unsaved application data' });
  await expect(guard).toBeVisible();
  await choose(
    guard.getByRole('button', { name: 'Cancel', exact: true }),
    touch,
  );
  await expect(applicationRow(page)).toContainText('Enabled');
  await applicationAction(page, 'Disable', touch);
  await choose(guard.getByRole('button', { name: 'Save', exact: true }), touch);
  await expect(applicationRow(page)).toContainText('Disabled');
  await activate(page, checklistWindow(page), touch);
  await expect(checklistWindow(page)).toContainText(
    'This application is disabled',
  );
  await expect(checklistWindow(page).locator('iframe')).toHaveCount(0);
  await expect(checklistWindow(page)).toHaveAttribute(
    'data-window-id',
    retainedWindow!,
  );
  await openManager(page, touch);
  await choose(
    applicationRow(page).getByRole('button', { name: 'Enable', exact: true }),
    touch,
  );
  await reloadChecklist(page, touch);
  await expect(frame.getByRole('textbox', { name: 'Item text' })).toHaveValue(
    'Keep this draft before disabling',
  );
  await openManager(page, touch);
  await expandAddPackage(page, touch);
  await manager.getByLabel('Extension package').setInputFiles({
    name: 'checklist-2.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(await packageFixture('2.0.0'))),
  });
  await expect(manager.locator('.applications-review')).toContainText(
    '1.0.0 → 2.0.0',
  );
  await choose(
    manager.getByRole('button', { name: 'Replace package', exact: true }),
    touch,
  );
  await expect(applicationRow(page)).toContainText('2.0.0');
  await reloadChecklist(page, touch);
  await expect(frame.getByRole('textbox', { name: 'Item text' })).toHaveValue(
    'Keep this draft before disabling',
  );
  await openManager(page, touch);
  await applicationAction(page, 'Uninstall', touch);
  await choose(
    page
      .getByRole('dialog')
      .getByRole('button', { name: 'Uninstall', exact: true }),
    touch,
  );
  await expect(applicationRow(page)).toContainText('Uninstalled');
  const downloadReady = page.waitForEvent('download');
  await choose(
    applicationRow(page).getByRole('button', {
      name: 'Export saved data',
      exact: true,
    }),
    touch,
  );
  const download = await downloadReady;
  const exported = JSON.parse(
    await readFile((await download.path())!, 'utf8'),
  ) as {
    value: { items: { text: string }[] };
  };
  expect(exported.value.items[0]?.text).toBe(
    'Keep this draft before disabling',
  );
  await stageExample(page, touch);
  await reloadChecklist(page, touch);
  await expect(frame.getByRole('textbox', { name: 'Item text' })).toHaveValue(
    'Keep this draft before disabling',
  );
  await expect(checklistWindow(page)).toHaveAttribute(
    'data-window-id',
    retainedWindow!,
  );
  await openManager(page, touch);
  await applicationAction(page, 'Uninstall', touch);
  await choose(
    page
      .getByRole('dialog')
      .getByRole('button', { name: 'Uninstall', exact: true }),
    touch,
  );
  await expect(applicationRow(page)).toContainText('Uninstalled');
  await applicationAction(page, 'Delete data', touch);
  const deletion = page.getByRole('dialog', { name: 'Delete Checklist data?' });
  await expect(deletion).toContainText('This cannot be undone');
  await choose(
    deletion.getByRole('button', { name: 'Cancel', exact: true }),
    touch,
  );
  expect((await savedData(request)).value).not.toBeNull();
  await applicationAction(page, 'Delete data', touch);
  await choose(
    deletion.getByRole('button', { name: 'Delete data', exact: true }),
    touch,
  );
  await expect.poll(async () => (await savedData(request)).value).toBeNull();
});

test('application icons follow explicit desktop choices across reload, hiding and reinstall', async ({
  page,
  request,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  const managerIcon = page.locator('[data-icon-id="application:applications"]');
  const checklistIcon = page.locator(
    '[data-icon-id="application:extension.local.checklist"]',
  );
  await expect(managerIcon).toHaveCount(0);
  await showApplicationOnDesktop(page, 'Application Manager', touch);
  const welcome = page.locator('[data-app-id="welcome"]');
  await activate(page, welcome, touch);
  await choose(welcome.getByRole('button', { name: /^Close / }), touch);
  await expect(managerIcon).toBeVisible();
  await expect(checklistIcon).toHaveCount(0);
  const openIcon = async (icon: Locator) => {
    await icon.scrollIntoViewIfNeeded();
    if (touch) {
      await icon.tap();
      await icon.tap();
    } else await icon.dblclick();
  };
  await openIcon(managerIcon);
  const manager = managerWindow(page);
  await expect(manager).toBeVisible();
  await stageExample(page, touch);
  const installed = (await catalog(request)).apps.find((app) => app.id === id)!;
  expect(installed.icon).toBe('checklist');
  const originalData = await savedData(request);
  const checkbox = applicationRow(page).getByRole('checkbox', {
    name: 'Show Checklist on desktop',
  });
  await expect(checkbox).not.toBeChecked();
  await choose(checkbox, touch);
  await expect(checkbox).toBeChecked();
  await expect(checklistIcon).toBeVisible();
  await expect
    .poll(
      async () =>
        (await persistedLayout(page, request))?.desktopApplications?.[
          'extension.local.checklist'
        ],
    )
    .toBe(true);
  const managerScreenshot = info.outputPath('application-manager-icons.png');
  await manager.screenshot({ path: managerScreenshot });
  await info.attach('application-manager-icons', {
    path: managerScreenshot,
    contentType: 'image/png',
  });
  await choose(
    manager.getByRole('button', {
      name: 'Close Application Manager',
      exact: true,
    }),
    touch,
  );
  await choose(
    page.getByRole('button', { name: 'Workspace menu', exact: true }),
    touch,
  );
  await choose(menuItem(page, 'Arrange Icons'), touch);
  const positions = page.viewportSize()!.width < 600 ? 'compactIcons' : 'icons';
  await expect
    .poll(
      async () =>
        (await persistedLayout(page, request))?.[positions]?.[
          'application:extension.local.checklist'
        ],
    )
    .toBeTruthy();
  const recordedPosition = (await persistedLayout(page, request))[positions][
    'application:extension.local.checklist'
  ];
  await openIcon(checklistIcon);
  await expect(checklistFrame(page).getByLabel('New item')).toBeEnabled();
  await choose(
    checklistWindow(page).getByRole('button', {
      name: 'Close Checklist',
      exact: true,
    }),
    touch,
  );
  await checklistIcon.scrollIntoViewIfNeeded();
  const desktopScreenshot = info.outputPath('application-icons-desktop.png');
  await page.screenshot({ path: desktopScreenshot });
  await info.attach('application-icons-desktop', {
    path: desktopScreenshot,
    contentType: 'image/png',
  });
  await openIcon(managerIcon);
  await choose(checkbox, touch);
  await expect(checklistIcon).toHaveCount(0);
  const managerCheckbox = manager.getByRole('checkbox', {
    name: 'Show Application Manager on desktop',
  });
  await expect(managerCheckbox).toBeChecked();
  await choose(managerCheckbox, touch);
  await expect(managerIcon).toHaveCount(0);
  await expect(manager).toBeVisible();
  await expect
    .poll(
      async () => (await persistedLayout(page, request))?.desktopApplications,
    )
    .toMatchObject({ applications: false, 'extension.local.checklist': false });
  await page.reload();
  await expect(manager).toBeVisible();
  await expect(managerIcon).toHaveCount(0);
  await expect(checkbox).not.toBeChecked();
  await choose(checkbox, touch);
  await expect(checklistIcon).toBeVisible();
  await expect
    .poll(
      async () =>
        (await persistedLayout(page, request))?.[positions]?.[
          'application:extension.local.checklist'
        ],
    )
    .toEqual(recordedPosition);
  expect((await catalog(request)).apps.find((app) => app.id === id)).toEqual(
    installed,
  );
  expect(await savedData(request)).toEqual(originalData);
  await applicationAction(page, 'Uninstall', touch);
  await choose(
    page
      .getByRole('dialog', { name: 'Uninstall Checklist?' })
      .getByRole('button', { name: 'Uninstall', exact: true }),
    touch,
  );
  await expect(
    manager.getByRole('heading', {
      name: 'Uninstalled applications',
      exact: true,
    }),
  ).toBeVisible();
  await expect(checklistIcon).toBeVisible();
  await expect(
    manager.getByRole('checkbox', { name: 'Show Checklist on desktop' }),
  ).toBeChecked();
  await stageExample(page, touch);
  await expect(checkbox).toBeChecked();
  await expect(checklistIcon).toBeVisible();
  expect(await savedData(request)).toEqual(originalData);
});

test('Application Manager groups built-in apps, filters them and keeps internal panels collapsed', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  await page.route('**/api/extensions', async (route) => {
    const response = await route.fetch();
    const current = (await response.json()) as ExtensionCatalog;
    await route.fulfill({ response, json: { ...current, apps: [] } });
  });
  await page.reload();
  const manager = await openManager(page, touch);
  await expect(
    manager.getByRole('heading', { name: 'Workstation', exact: true }),
  ).toBeVisible();
  await expect(
    manager.getByRole('heading', { name: 'System & Remote', exact: true }),
  ).toBeVisible();
  await expect(
    manager.getByRole('button', { name: 'Open Codex', exact: true }),
  ).toBeVisible();
  const internalPanels = manager.locator('.applications-internal-panels');
  await expect(internalPanels).toBeVisible();
  await expect(internalPanels).not.toHaveAttribute('open', '');
  const filter = manager.getByRole('searchbox', {
    name: 'Filter built-in applications',
    exact: true,
  });
  await filter.fill('Tailscale');
  await expect(
    manager.getByRole('button', { name: 'Open Tailscale', exact: true }),
  ).toBeVisible();
  await expect(
    manager.getByRole('button', { name: 'Open Codex', exact: true }),
  ).toHaveCount(0);
  await choose(
    manager.getByRole('button', { name: 'Clear', exact: true }),
    touch,
  );
  await expect(
    manager.getByRole('button', { name: 'Open Codex', exact: true }),
  ).toBeVisible();
  await choose(
    manager.getByRole('button', {
      name: 'Open package installer',
      exact: true,
    }),
    touch,
  );
  await expect(manager.getByLabel('Extension package')).toBeVisible();
});
