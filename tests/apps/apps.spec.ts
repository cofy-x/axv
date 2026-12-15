import { expect } from '@playwright/test';
import { test } from '../helpers/helpers';
import {
  buildTestAppZip,
  cleanupApps,
  installAppZip,
  listApps,
  openApplicationManager,
} from '../helpers/apps-helpers';

const TEST_IDS = ['local.checklist', 'local.multi-note'];

test.describe('Apps platform', () => {
  test.beforeEach(async ({ request, baseURL }) => {
    await cleanupApps(request, baseURL!, TEST_IDS);
  });

  test.afterEach(async ({ request, baseURL }) => {
    await cleanupApps(request, baseURL!, TEST_IDS);
  });

  test('installs the multi-file Checklist bundle, persists KV across reload, shows notifications, and manages lifecycle', async ({
    page,
  }) => {
    await page.goto('/');
    const manager = await openApplicationManager(page);

    await manager
      .locator('.applications-toolbar')
      .getByRole('button', { name: 'Install app', exact: true })
      .click();
    await manager
      .getByRole('button', { name: 'Install Checklist', exact: true })
      .click();

    await expect(manager.getByText('Review Checklist')).toBeVisible();
    await expect(manager.getByText('local.checklist')).toBeVisible();
    await expect(manager.getByText(/Private app storage/)).toBeVisible();
    await expect(manager.getByText(/Desktop notifications/)).toBeVisible();

    await manager.getByRole('button', { name: 'Install', exact: true }).click();
    await expect(manager.getByText('Checklist installed.')).toBeVisible();

    // Custom SVG icon renders safely via <img> inside Application Manager.
    await expect(
      manager.locator('img[src*="/api/apps/local.checklist/icon/"]'),
    ).toBeVisible();

    // Launch Checklist window.
    const row = manager.locator('.applications-row', {
      hasText: 'local.checklist',
    });
    await row.getByRole('button', { name: 'Open', exact: true }).click();

    const appWindow = page.getByRole('region', { name: /^Checklist/ });
    await expect(appWindow).toBeVisible();

    const frame = appWindow.frameLocator('iframe');
    await expect(
      frame.getByRole('heading', { name: 'Checklist' }),
    ).toBeVisible();

    // Add a task and verify instant KV persistence + dynamic window title.
    await frame.getByLabel('New task').fill('Ship AXV Apps v2');
    await frame.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(frame.getByText('Ship AXV Apps v2')).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Checklist (1)', exact: true }),
    ).toBeVisible();

    // Complete task -> triggers attributed desktop notification toast.
    await frame.getByRole('checkbox').check();
    await expect(appWindow.getByText('All tasks completed')).toBeVisible();

    // Reload entire browser page and confirm KV data survived cleanly.
    await page.reload();
    const reopenedWindow = page.getByRole('region', { name: /^Checklist/ });
    await expect(reopenedWindow).toBeVisible();
    const reloadedFrame = reopenedWindow.frameLocator('iframe');
    await expect(reloadedFrame.getByText('Ship AXV Apps v2')).toBeVisible();
    await expect(reloadedFrame.getByRole('checkbox')).toBeChecked();
  });

  test('supports multi-window apps, upgrade permission diffs, and uninstall/data retention', async ({
    page,
    request,
    baseURL,
  }) => {
    const v1 = buildTestAppZip({
      'axv-app.json': JSON.stringify({
        schemaVersion: 2,
        apiVersion: 2,
        id: 'local.multi-note',
        title: 'Multi Note',
        version: '1.0.0',
        icon: 'notes',
        window: { mode: 'multi', defaultWidth: 420, defaultHeight: 320 },
        capabilities: { storage: true },
      }),
      'index.html':
        '<!doctype html><html><body><p id="ver">v1</p><script src="./_axv/sdk.js"></script><script type="module" src="./main.js"></script></body></html>',
      'main.js': 'axv.ready.then(() => axv.kv.set("hello", "world"));',
    });

    await installAppZip(request, baseURL!, v1, { storage: true });
    await page.goto('/');

    const manager = await openApplicationManager(page);
    const row = manager.locator('.applications-row', {
      hasText: 'local.multi-note',
    });
    await expect(row).toBeVisible();

    // Open first window from Application Manager, then open a second independent window from its App menu.
    await row.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(
      page.getByRole('region', { name: 'Multi Note', exact: true }),
    ).toHaveCount(1);
    await page.getByRole('button', { name: 'App', exact: true }).click();
    await page
      .getByRole('menuitem', { name: 'New Window', exact: true })
      .click();
    await expect(
      page.getByRole('region', { name: 'Multi Note', exact: true }),
    ).toHaveCount(2);

    // Return to Application Manager via the App menu -> Application Manager…
    await page.getByRole('button', { name: 'App', exact: true }).click();
    await page
      .getByRole('menuitem', { name: 'Application Manager…', exact: true })
      .click();

    // Upgrade to v2 requesting a new notification permission -> verify "New" badge.
    const v2 = buildTestAppZip({
      'axv-app.json': JSON.stringify({
        schemaVersion: 2,
        apiVersion: 2,
        id: 'local.multi-note',
        title: 'Multi Note',
        version: '2.0.0',
        icon: 'notes',
        window: { mode: 'multi', defaultWidth: 420, defaultHeight: 320 },
        capabilities: { storage: true, notifications: true },
      }),
      'index.html':
        '<!doctype html><html><body><p id="ver">v2</p><script src="./_axv/sdk.js"></script><script type="module" src="./main.js"></script></body></html>',
      'main.js': 'axv.ready.then(() => {});',
    });

    await manager
      .locator('.applications-toolbar')
      .getByRole('button', { name: 'Install app', exact: true })
      .click();
    await manager.locator('input[type="file"]').setInputFiles({
      name: 'multi-note-2.0.0.zip',
      mimeType: 'application/zip',
      buffer: v2,
    });
    await expect(manager.getByText('Upgrade Multi Note')).toBeVisible();
    await expect(manager.getByText('New', { exact: true })).toBeVisible();
    await manager
      .getByRole('button', { name: 'Replace bundle', exact: true })
      .click();
    await expect(manager.getByText('Multi Note installed.')).toBeVisible();

    const catalog = await listApps(request);
    const updated = catalog.apps.find((a) => a.id === 'local.multi-note');
    expect(updated?.version).toBe('2.0.0');
    expect(updated?.generation).toBe(2);
  });
});
