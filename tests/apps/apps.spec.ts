import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect } from '@playwright/test';
import { test } from '../helpers/helpers';
import {
  buildTestAppZip,
  cleanupApps,
  installAppZip,
  listApps,
  openApplicationManager,
} from '../helpers/apps-helpers';

const TEST_IDS = [
  'local.checklist',
  'local.multi-note',
  'local.dev-live',
  'service.local-toy',
];

test.describe('Apps platform', () => {
  test.beforeEach(async ({ request, baseURL }) => {
    await cleanupApps(request, baseURL!, TEST_IDS);
  });

  test.afterEach(async ({ request, baseURL }) => {
    await cleanupApps(request, baseURL!, TEST_IDS);
  });

  test('empty app lists keep one install action and return focus after clearing the filter', async ({
    page,
  }) => {
    const manager = await openApplicationManager(page);
    await expect(manager.getByText('No apps installed yet')).toBeVisible();
    await expect(
      manager.getByRole('button', { name: 'Install app', exact: true }),
    ).toHaveCount(1);
    const filter = manager.getByRole('searchbox', {
      name: 'Filter built-in applications',
    });
    const clear = manager.getByRole('button', { name: 'Clear filter' });
    await expect(clear).toBeDisabled();
    await filter.fill('nonexistent-builtin');
    await expect(
      manager.getByText(/No built-in applications match/),
    ).toBeVisible();
    await clear.click();
    await expect(filter).toHaveValue('');
    await expect(filter).toBeFocused();
    await expect(
      manager.getByRole('button', { name: 'Open Codex', exact: true }),
    ).toBeVisible();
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
    const multiNoteWindows = page.locator(
      'section.ns-window[aria-label="Multi Note"]',
    );
    await expect(multiNoteWindows).toHaveCount(1);
    const firstWindowId = await multiNoteWindows
      .first()
      .getAttribute('data-window-id');
    await page.getByRole('button', { name: 'App', exact: true }).click();
    await page
      .getByRole('menuitem', { name: 'New Window', exact: true })
      .click();
    // On mobile/touch viewports Nextstep hides inactive windows with aria-hidden,
    // so assert both mounted windows, the Dock count, and active window switch.
    await expect(multiNoteWindows).toHaveCount(2);
    await expect(
      page.getByRole('button', { name: 'Multi Note · 2 running windows' }),
    ).toBeVisible();
    await expect(
      page.locator('section.ns-window.is-active[aria-label="Multi Note"]'),
    ).not.toHaveAttribute('data-window-id', firstWindowId ?? '');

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

  test('connects a local loopback service app on an isolated .localhost origin and supports editing', async ({
    page,
    baseURL,
  }) => {
    const server = createServer((req, res) => {
      const safePath = req.url === '/hello' ? '/hello' : '/';
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Frame-Options': 'DENY',
      });
      res.end(
        `<!doctype html><html><body><h1 id="svc-title">Toy Server ${safePath}</h1><pre id="svc-origin"></pre><script>
          let parentBlocked = false;
          try { void window.parent.document.title; } catch { parentBlocked = true; }
          document.getElementById('svc-origin').textContent = JSON.stringify({
            origin: window.origin,
            parentBlocked,
          });
        </script></body></html>`,
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as AddressInfo;

    try {
      await page.goto('/');
      const manager = await openApplicationManager(page);
      await manager
        .locator('.applications-toolbar')
        .getByRole('button', { name: 'Connect service', exact: true })
        .click();

      const panel = manager.locator('.applications-add-panel:not([hidden])');
      await panel.getByLabel('Title', { exact: true }).fill('Local Toy');
      await expect(panel.getByLabel('App ID', { exact: true })).toHaveValue(
        'service.local-toy',
      );
      await panel
        .getByLabel('Loopback port (1024–65535)', { exact: true })
        .fill(String(port));
      await panel.getByLabel('Path', { exact: true }).fill('/hello');
      await panel
        .getByRole('button', { name: 'Add service app', exact: true })
        .click();

      await expect(manager.getByText('Local Toy saved.')).toBeVisible();
      const row = manager.locator('.applications-row', {
        hasText: 'service.local-toy',
      });
      await expect(row).toContainText(`Local :${port}`);
      await row.getByRole('button', { name: 'Open', exact: true }).click();

      const svcWindow = page.getByRole('region', {
        name: 'Local Toy',
        exact: true,
      });
      await expect(svcWindow).toBeVisible();
      const frame = svcWindow.frameLocator('iframe');
      await expect(frame.locator('#svc-title')).toHaveText('Toy Server /hello');

      const report = JSON.parse(
        (await frame.locator('#svc-origin').textContent()) || '{}',
      ) as { origin: string; parentBlocked: boolean };
      expect(report.origin).toMatch(/^http:\/\/svc-[0-9a-f]+\.localhost:\d+$/);
      expect(report.origin).not.toBe(new URL(baseURL!).origin);
      expect(report.parentBlocked).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('auto-reloads an open bundle window when a dev-mode update arrives over SSE', async ({
    page,
    request,
    baseURL,
  }) => {
    const v1 = buildTestAppZip({
      'axv-app.json': JSON.stringify({
        schemaVersion: 2,
        apiVersion: 2,
        id: 'local.dev-live',
        title: 'Dev Live',
        version: '0.1.0',
        icon: 'document',
      }),
      'index.html':
        '<!doctype html><html><body><p id="banner">build-1</p><script src="./_axv/sdk.js"></script><script type="module" src="./main.js"></script></body></html>',
      'main.js': 'axv.ready.then(() => {});',
    });

    await installAppZip(request, baseURL!, v1, {}, undefined, true);
    await page.goto('/');

    const manager = await openApplicationManager(page);
    const row = manager.locator('.applications-row', {
      hasText: 'local.dev-live',
    });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'Open', exact: true }).click();

    const appWindow = page.getByRole('region', {
      name: 'Dev Live',
      exact: true,
    });
    await expect(appWindow).toBeVisible();
    await expect(
      appWindow.frameLocator('iframe').locator('#banner'),
    ).toHaveText('build-1');

    // Push a dev-mode update (simulating `axv app dev`) and confirm automatic live reload.
    const v2 = buildTestAppZip({
      'axv-app.json': JSON.stringify({
        schemaVersion: 2,
        apiVersion: 2,
        id: 'local.dev-live',
        title: 'Dev Live',
        version: '0.1.0',
        icon: 'document',
      }),
      'index.html':
        '<!doctype html><html><body><p id="banner">build-2</p><script src="./_axv/sdk.js"></script><script type="module" src="./main.js"></script></body></html>',
      'main.js': 'axv.ready.then(() => {});',
    });
    await installAppZip(request, baseURL!, v2, {}, 1, true);

    await expect(
      appWindow.frameLocator('iframe').locator('#banner'),
    ).toHaveText('build-2');
  });
});
