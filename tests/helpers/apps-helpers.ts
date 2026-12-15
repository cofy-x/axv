import { expect } from '@playwright/test';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { buildZipArchive } from '../../apps/dashboard/src/features/apps/zip-builder';
import type {
  AppCapabilities,
  AppCatalog,
  AppRecord,
} from '../../apps/dashboard/src/features/apps/types';
import { menuItem } from './helpers';

export const APP_STORE_HEADER = 'X-AXV-Apps-Store';

export function buildTestAppZip(
  files: Record<string, string | Uint8Array>,
): Buffer {
  return Buffer.from(buildZipArchive(files));
}

export async function listApps(
  request: APIRequestContext,
): Promise<AppCatalog> {
  const response = await request.get('/api/apps');
  expect(response.ok()).toBe(true);
  return (await response.json()) as AppCatalog;
}

export async function installAppZip(
  request: APIRequestContext,
  baseURL: string,
  zipBuffer: Buffer,
  grants?: AppCapabilities,
  expectedGeneration?: number,
  devReload?: boolean,
): Promise<{ storeId: string; app: AppRecord }> {
  const catalog = await listApps(request);
  const headers: Record<string, string> = {
    Origin: new URL(baseURL).origin,
    'Content-Type': 'application/zip',
    [APP_STORE_HEADER]: catalog.storeId,
  };
  if (grants) {
    headers['X-AXV-App-Grants'] = JSON.stringify(grants);
  }
  if (expectedGeneration !== undefined) {
    headers['X-AXV-Expected-Generation'] = String(expectedGeneration);
  }
  if (devReload) {
    headers['X-AXV-App-Dev'] = '1';
  }
  const response = await request.post('/api/apps/install', {
    headers,
    data: zipBuffer,
  });
  expect(
    response.ok(),
    `install failed: ${response.status()} ${await response.text()}`,
  ).toBe(true);
  const body = (await response.json()) as { app: AppRecord };
  return { storeId: catalog.storeId, app: body.app };
}

export async function cleanupApps(
  request: APIRequestContext,
  baseURL: string,
  ids: string[],
) {
  const origin = new URL(baseURL).origin;
  for (const id of ids) {
    const catalog = await listApps(request);
    const app = catalog.apps.find((candidate) => candidate.id === id);
    if (!app) continue;
    let generation = app.generation;
    if (app.installed) {
      const del = await request.delete(
        `/api/apps/${encodeURIComponent(id)}?generation=${generation}`,
        {
          headers: {
            Origin: origin,
            [APP_STORE_HEADER]: catalog.storeId,
          },
        },
      );
      if (del.ok()) {
        const body = (await del.json()) as { app: AppRecord };
        generation = body.app.generation;
      }
    }
    await request.delete(
      `/api/apps/${encodeURIComponent(id)}/data?generation=${generation}`,
      {
        headers: {
          Origin: origin,
          [APP_STORE_HEADER]: catalog.storeId,
        },
      },
    );
  }
}

export async function openApplicationManager(page: Page): Promise<Locator> {
  const existing = page.getByRole('region', {
    name: 'Application Manager',
    exact: true,
  });
  if (await existing.isVisible()) return existing;
  await page
    .getByRole('button', { name: 'Workspace menu', exact: true })
    .click();
  await menuItem(page, 'Applications').click();
  await page
    .getByRole('menu', { name: 'Applications', exact: true })
    .getByRole('menuitem', { name: 'Application Manager', exact: true })
    .click();
  await expect(existing).toBeVisible();
  return existing;
}
