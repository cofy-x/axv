import { readFile } from 'node:fs/promises';
import type {
  APIRequestContext,
  Locator,
  Page,
  TestInfo,
} from '@playwright/test';
import type {
  ExtensionCatalog,
  ExtensionData,
  ExtensionManifest,
  ExtensionPackage,
} from '../../apps/dashboard/src/features/extensions/types';
import {
  actionMenu,
  activate,
  expect,
  loadWelcomeDesktop,
  menuItem,
  test,
} from './helpers';

export const id = 'local.checklist';

export const extensionHeaders = (storeId: string) => ({
  Origin: new URL(process.env.E2E_BASE_URL!).origin,
  'X-AXV-Extension-Store': storeId,
});

export const managerWindow = (page: Page) =>
  page.locator('[data-app-id="applications"]');

export const checklistWindow = (page: Page) =>
  page.locator('[data-app-id="extension.local.checklist"]');

export const checklistFrame = (page: Page) =>
  checklistWindow(page).frameLocator('iframe');

export async function choose(target: Locator, touch: boolean) {
  if (touch) await target.tap();
  else await target.click();
}

export async function packageFixture(
  version = '1.0.0',
): Promise<ExtensionPackage> {
  const manifest = JSON.parse(
    await readFile(
      new URL(
        '../../examples/extensions/checklist/manifest.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as ExtensionManifest;
  const sdk = await readFile(
    new URL('../../examples/extensions/sdk.js', import.meta.url),
    'utf8',
  );
  const template = await readFile(
    new URL('../../examples/extensions/checklist/index.html', import.meta.url),
    'utf8',
  );
  return {
    manifest: { ...manifest, version },
    html: template.replace('/* AXV_EXTENSION_SDK */', () => sdk),
  };
}

export async function catalog(request: APIRequestContext) {
  const response = await request.get('/api/extensions');
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as ExtensionCatalog;
}

export async function savedData(
  request: APIRequestContext,
  expectedStoreId?: string,
) {
  const storeId = expectedStoreId ?? (await catalog(request)).storeId;
  const response = await request.get(`/api/extensions/${id}/data`, {
    headers: extensionHeaders(storeId),
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as ExtensionData;
}

export async function installFixture(request: APIRequestContext) {
  const current = await catalog(request);
  const previous = current.apps.find((app) => app.id === id);
  const response = await request.post('/api/extensions/install', {
    headers: extensionHeaders(current.storeId),
    data: {
      package: await packageFixture(),
      expectedGeneration: previous?.generation,
    },
  });
  expect(response.ok()).toBeTruthy();
}

export async function openManager(page: Page, touch: boolean) {
  const manager = managerWindow(page);
  if (await manager.count()) {
    await activate(page, manager, touch);
  } else {
    await choose(
      page.getByRole('button', { name: 'Workspace menu', exact: true }),
      touch,
    );
    await choose(menuItem(page, 'Applications'), touch);
    await choose(menuItem(page, 'Application Manager'), touch);
  }
  await expect(manager).toBeVisible();
  return manager;
}

export function applicationRow(page: Page) {
  return managerWindow(page)
    .locator('.applications-row')
    .filter({
      has: page.getByRole('heading', { name: 'Checklist', exact: true }),
    });
}

export async function expandAddPackage(page: Page, touch: boolean) {
  const add = managerWindow(page).getByRole('button', {
    name: 'Add package',
    exact: true,
  });
  if ((await add.getAttribute('aria-expanded')) !== 'true')
    await choose(add, touch);
  await expect(
    managerWindow(page).getByLabel('Extension package'),
  ).toBeVisible();
}

export async function applicationAction(
  page: Page,
  label: string,
  touch: boolean,
) {
  await actionMenu(
    page,
    applicationRow(page),
    `More actions for Checklist, ${id}`,
    label,
    touch,
  );
}

export async function stageExample(
  page: Page,
  touch: boolean,
  info?: TestInfo,
) {
  const manager = managerWindow(page);
  await expandAddPackage(page, touch);
  await choose(
    manager.getByRole('button', { name: 'Install Checklist', exact: true }),
    touch,
  );
  await expect(
    manager.getByRole('heading', { name: 'Review Checklist', exact: true }),
  ).toBeVisible();
  await expect(manager.locator('.applications-review')).toContainText(
    'Private application storage',
  );
  if (info) {
    await manager.locator('.applications-review').scrollIntoViewIfNeeded();
    const screenshot = info.outputPath('application-manager-review.png');
    await manager.screenshot({ path: screenshot });
    await info.attach('application-manager-review', {
      path: screenshot,
      contentType: 'image/png',
    });
  }
  await choose(
    manager.getByRole('button', { name: 'Install', exact: true }),
    touch,
  );
  await expect(applicationRow(page)).toContainText('Enabled');
}

export async function openChecklist(page: Page, touch: boolean) {
  await choose(
    applicationRow(page).getByRole('button', { name: 'Open', exact: true }),
    touch,
  );
  await expect(checklistWindow(page)).toBeVisible();
  await expect(checklistFrame(page).getByLabel('New item')).toBeEnabled();
}

export async function addItem(page: Page, text: string, touch: boolean) {
  const frame = checklistFrame(page);
  await frame.getByLabel('New item').fill(text);
  await choose(frame.getByRole('button', { name: 'Add', exact: true }), touch);
  await expect(frame.getByRole('textbox', { name: 'Item text' })).toHaveValue(
    text,
  );
  await expect(checklistWindow(page).locator('.toolbar-caption')).toHaveText(
    'Unsaved changes',
  );
}

export async function reloadChecklist(page: Page, touch: boolean) {
  await activate(page, checklistWindow(page), touch);
  await choose(
    checklistWindow(page).getByRole('button', { name: 'Reload', exact: true }),
    touch,
  );
  await expect(checklistFrame(page).getByLabel('New item')).toBeEnabled();
}

export function registerExtensionsBeforeEach() {
  test.beforeEach(async ({ page, request }) => {
    const current = await catalog(request);
    const app = current.apps.find((item) => item.id === id);
    if (!app) return;
    if (app.installed) {
      const response = await request.delete(
        `/api/extensions/${id}?generation=${app.generation}`,
        { headers: extensionHeaders(current.storeId) },
      );
      expect(response.ok()).toBeTruthy();
    }
    const data = await savedData(request, current.storeId);
    const response = await request.delete(
      `/api/extensions/${id}/data?revision=${data.revision}`,
      { headers: extensionHeaders(current.storeId) },
    );
    expect(response.ok()).toBeTruthy();
    // The desktop fixture loads before this cleanup; start from the cleaned catalog.
    await loadWelcomeDesktop(page, true);
  });
}
