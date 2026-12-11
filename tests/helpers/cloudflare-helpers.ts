import type { Locator, Page } from '@playwright/test';
import type { CloudflarePublication } from '../../apps/dashboard/src/features/cloudflare/types';
import { expect, menuItem, test } from './helpers';

export const address = 'https://workstation.example.com';

export const panel = (page: Page) => page.locator('[data-app-id="cloudflare"]');

export const stateLabel = (page: Page) =>
  panel(page).locator('.cloudflare-state');

export const diagnosticsSummary = (page: Page) =>
  panel(page)
    .locator('summary')
    .filter({ hasText: /^Diagnostics$/ });

export async function choose(target: Locator, touch = false) {
  if (touch) await target.tap();
  else await target.click();
}

export async function openCloudflare(page: Page, touch = false) {
  await choose(
    page.getByRole('button', { name: 'Workspace menu', exact: true }),
    touch,
  );
  await choose(menuItem(page, 'Applications'), touch);
  await choose(menuItem(page, 'Cloudflare'), touch);
  await expect(panel(page)).toBeVisible();
  await expect(panel(page)).toHaveAccessibleName('Cloudflare');
}

export async function cancelSetupReview(
  page: Page,
  opener: Locator,
  title: string,
  touch: boolean,
) {
  for (const method of ['enter', 'button'] as const) {
    await choose(opener, touch);
    const review = page.getByRole('dialog', { name: title, exact: true });
    const cancel = review.getByRole('button', { name: 'Cancel', exact: true });
    await expect(cancel).toHaveAttribute('data-default', 'true');
    await expect(cancel).toBeFocused();
    if (method === 'enter') await page.keyboard.press('Enter');
    else await choose(cancel, touch);
    await expect(review).toBeHidden();
    await expect(opener).toBeFocused();
  }
}

export function snapshot(local = true, configured = true) {
  return {
    local,
    remote: { enabled: false, supported: true, state: 'disabled' },
    cloudflare: {
      enabled: false,
      configured,
      state: 'disabled',
      url: undefined as string | undefined,
      message: '',
    },
  };
}

export function configuration() {
  return {
    instanceId: 'cf-instance',
    revision: 'revision-1',
    access: {
      enabled: false,
      listen: '127.0.0.1:3002',
      origin: address,
      issuer: 'https://team.cloudflareaccess.com',
      audience: 'desktop-aud',
      ownerSubject: 'owner-sub',
    },
    account: {
      configured: false,
      hasToken: false,
      accountId: '',
      zoneId: '',
      tunnelId: '',
      domain: '',
      listen: '127.0.0.1:3003',
      audience: '',
    },
  };
}

export function retainedPublication(
  visibility: 'owner' | 'public',
): CloudflarePublication {
  const generation = '0123456789abcdef0123456789abcdef';
  return {
    id: 'original-publication',
    requestId: 'original-request',
    name: 'editor',
    generation,
    domain: 'example.net',
    hostname: `editor-${generation}.example.net`,
    binding: {
      hostId: 'original-host',
      projectId: 'original-project',
      projectRevision: 1,
      volumeId: 'original-volume',
      volumeRevision: 2,
      machineId: 'original-vm',
      bootId: 'original-boot',
      instanceId: 'original-instance',
    },
    port: 3000,
    visibility,
    state: 'error',
    phase: 'ingress',
    cleanupPending: false,
    error: 'The original ingress update needs attention.',
    createdAt: '2026-10-24T00:00:00Z',
    updatedAt: '2026-10-24T00:00:00Z',
  };
}

export function registerCloudflareBeforeEach() {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/cloudflare/capabilities', (route) =>
      route.fulfill({
        json: { configure: true, publish: true, health: true, traffic: true },
      }),
    );
    await page.route('**/api/cloudflare/health*', (route) =>
      route.fulfill({
        json: {
          state: 'unconfigured',
          checkedAt: '2026-10-24T00:00:00Z',
          message: 'Account publishing is not configured.',
        },
      }),
    );
    await page.route('**/api/cloudflare/config', (route) =>
      route.fulfill({ json: configuration() }),
    );
    await page.route('**/api/cloudflare-publications', (route) =>
      route.fulfill({
        json: {
          instanceId: 'cf-instance',
          supported: false,
          domain: '',
          reason: 'Connect an account in Setup.',
          publications: [],
        },
      }),
    );
  });
}
