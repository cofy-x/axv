import { expect } from '@playwright/test';
import { test } from '../helpers/helpers';
import {
  buildTestAppZip,
  cleanupApps,
  installAppZip,
  openApplicationManager,
} from '../helpers/apps-helpers';

const PROBE_ID = 'local.sandbox-probe';

test.describe('Apps sandbox isolation', () => {
  test.beforeEach(async ({ request, baseURL }) => {
    await cleanupApps(request, baseURL!, [PROBE_ID]);
  });

  test.afterEach(async ({ request, baseURL }) => {
    await cleanupApps(request, baseURL!, [PROBE_ID]);
  });

  test('runs in an opaque origin, blocks inline scripts, blocks desktop API fetches, and denies ungranted capabilities', async ({
    page,
    request,
    baseURL,
  }) => {
    const probeZip = buildTestAppZip({
      'axv-app.json': JSON.stringify({
        schemaVersion: 2,
        apiVersion: 2,
        id: PROBE_ID,
        title: 'Sandbox Probe',
        version: '1.0.0',
        capabilities: { storage: true },
      }),
      'index.html': `<!doctype html>
<html>
  <body>
    <pre id="out">pending</pre>
    <script>window.__inlineRan = true;</script>
    <script src="./_axv/sdk.js"></script>
    <script type="module" src="./probe.js"></script>
  </body>
</html>`,
      'probe.js': `
async function run() {
  await axv.ready;
  let parentBlocked = false;
  try {
    void window.parent.document.title;
  } catch {
    parentBlocked = true;
  }
  let apiBlocked = false;
  try {
    const res = await fetch('/api/bootstrap?clientId=evil');
    apiBlocked = !res.ok;
  } catch {
    apiBlocked = true;
  }
  let httpDenied = false;
  try {
    await axv.http.fetch('https://example.com');
  } catch {
    httpDenied = true;
  }
  const report = {
    origin: window.origin,
    inlineRan: !!window.__inlineRan,
    parentBlocked,
    apiBlocked,
    httpDenied,
  };
  document.getElementById('out').textContent = JSON.stringify(report);
}
void run();
`,
    });

    await installAppZip(request, baseURL!, probeZip, { storage: true });
    await page.goto('/');

    const manager = await openApplicationManager(page);
    const row = manager.locator('.applications-row', { hasText: PROBE_ID });
    await row.getByRole('button', { name: 'Open', exact: true }).click();

    const appWindow = page
      .locator('.ns-window', { hasText: 'Sandbox Probe' })
      .last();
    await expect(appWindow).toBeVisible();
    const out = appWindow.frameLocator('iframe').locator('#out');
    await expect(out).not.toHaveText('pending');

    const report = JSON.parse((await out.textContent()) || '{}') as {
      origin: string;
      inlineRan: boolean;
      parentBlocked: boolean;
      apiBlocked: boolean;
      httpDenied: boolean;
    };
    expect(report.origin).toBe('null');
    expect(report.inlineRan).toBe(false);
    expect(report.parentBlocked).toBe(true);
    expect(report.apiBlocked).toBe(true);
    expect(report.httpDenied).toBe(true);
  });
});
