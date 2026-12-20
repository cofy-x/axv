import type { ReviewSnapshot } from '../../apps/dashboard/src/features/github-review/types';
import { expect, switchWorkspace, test } from '../helpers/helpers';
import { answerReviewRead } from '../helpers/github-review-fixtures';
import { openTerminal, output, run } from '../helpers/terminal-helpers';

test('Quick Switcher trigger fits cleanly on one line inside the top bar', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const header = page.locator('.ns-desktop-status');
  const trigger = header.getByRole('button', { name: 'Quick Switcher' });
  await expect(trigger).toBeVisible();

  const headerBox = (await header.boundingBox())!;
  const triggerBox = (await trigger.boundingBox())!;
  const labelBox = (await trigger
    .locator('.desktop-quick-switcher-label')
    .boundingBox())!;
  const kbdBox = (await trigger.locator('kbd').boundingBox())!;

  expect(triggerBox.y).toBeGreaterThanOrEqual(headerBox.y);
  expect(triggerBox.y + triggerBox.height).toBeLessThanOrEqual(
    headerBox.y + headerBox.height,
  );
  // Label and keycap sit horizontally side by side on a single row.
  expect(kbdBox.x).toBeGreaterThanOrEqual(labelBox.x + labelBox.width);
  expect(Math.abs(kbdBox.y - labelBox.y)).toBeLessThan(6);
  expect(triggerBox.width).toBeGreaterThan(50);

  await trigger.click();
  await expect(page.getByTestId('quick-switcher')).toBeVisible();
  await page.keyboard.press('Escape');
});

test('Quick Switcher opens via Ctrl+K, filters items, and launches apps', async ({
  page,
}) => {
  await page.keyboard.press('Control+k');
  const switcher = page.getByTestId('quick-switcher');
  await expect(switcher).toBeVisible();

  const search = switcher.getByRole('searchbox', { name: 'Search workspace' });
  await expect(search).toBeFocused();
  await search.fill('Project Files');
  await page.keyboard.press('Enter');

  await expect(switcher).toHaveCount(0);
  await expect(page.locator('[data-app-id="project-files"]')).toBeVisible();
});

test('Quick Switcher keeps one highlighted option and keyboard focus inside the dialog', async ({
  page,
}) => {
  const trigger = page.getByRole('button', { name: 'Quick Switcher' });
  await trigger.focus();
  await trigger.press('Enter');
  const panel = page.getByRole('dialog', { name: 'Quick Switcher' });
  const search = panel.getByRole('searchbox');
  await expect(search).toBeFocused();
  const options = panel.getByRole('option');
  const first = options.first();
  const second = options.nth(1);
  await expect(first).toHaveAccessibleName(/Welcome Workspace 1 Active$/);
  await first.hover();
  await search.press('ArrowDown');
  await expect(second).toHaveAttribute('aria-selected', 'true');
  await expect(search).toHaveAttribute(
    'aria-activedescendant',
    (await second.getAttribute('id'))!,
  );
  expect(
    await first.evaluate((el) => getComputedStyle(el).backgroundColor),
  ).not.toBe(
    await second.evaluate((el) => getComputedStyle(el).backgroundColor),
  );
  await search.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await expect(search).toBeFocused();
  await search.fill('no-such-workspace-window');
  await expect(search).not.toHaveAttribute('aria-activedescendant', /.+/);
  await search.press('Tab');
  const close = panel.getByRole('button', { name: 'Close' });
  await expect(close).toBeFocused();
  await close.press('Tab');
  await expect(search).toBeFocused();
  await search.press('Escape');
  await expect(trigger).toBeFocused();
});

test('Quick Switcher preserves Ctrl+K for terminal shell and opens via Ctrl+Shift+K', async ({
  page,
}) => {
  test.skip(process.platform === 'win32', 'Uses POSIX shell commands.');
  const terminal = await openTerminal(page);
  await run(terminal, 'echo SWITCHER_TERM_READY');
  await expect(output(terminal)).toContainText('SWITCHER_TERM_READY');

  // Plain Ctrl+K inside a focused terminal stays with the shell.
  await page.keyboard.press('Control+k');
  await expect(page.getByTestId('quick-switcher')).toHaveCount(0);

  // Ctrl+Shift+K opens Quick Switcher even when terminal is focused.
  await page.keyboard.press('Control+Shift+K');
  await expect(page.getByTestId('quick-switcher')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('quick-switcher')).toHaveCount(0);
});

function sampleReviewSnapshot(account = 'reviewer'): ReviewSnapshot {
  const updatedAt = '2026-12-07T10:00:00Z';
  const baseSha = 'a'.repeat(40);
  const headSha = 'b'.repeat(40);
  return {
    reviewAccount: account,
    config: {
      repositories: ['example/service'],
      publishRepositories: [],
      intervalMinutes: 15,
      dailyLimit: 20,
      revision: 1,
      enabled: true,
    },
    github: { available: true, connected: true, account },
    codex: { available: true, connected: true, account },
    budget: { used: 1, resetsAt: updatedAt },
    jobs: [
      {
        repository: 'example/service',
        number: 88,
        title: 'Validate edge token refresh',
        baseSha,
        headSha,
        source: 'requested',
        status: 'analyzed',
        updatedAt,
        findings: [
          {
            path: 'auth.go',
            line: 24,
            severity: 'high',
            title: 'Missing lock around refresh',
            body: 'Concurrent callers can race.',
          },
        ],
        candidates: [
          {
            id: 'cand-1',
            trackId: 'track-1',
            index: 0,
            status: 'pending',
            note: '',
            revision: 1,
          },
        ],
      },
    ],
  };
}

test('Top-bar attention pill hides at zero and deep-links to a single actionable PR', async ({
  page,
}) => {
  await expect(page.getByTestId('desktop-attention-trigger')).toHaveCount(0);

  const reviewSnapshot = sampleReviewSnapshot();
  await page.route('**/api/github-review**', async (route) => {
    if (await answerReviewRead(route, reviewSnapshot)) return;
    await route.fulfill({ json: reviewSnapshot });
  });

  await page.reload();
  const pill = page.getByTestId('desktop-attention-trigger');
  await expect(pill).toBeVisible();
  await expect(pill).toContainText('1 review');

  await pill.click();
  const reviewWindow = page.locator('[data-app-id="github-review"]');
  await expect(reviewWindow).toBeVisible();
  await expect(
    reviewWindow.getByRole('heading', { name: 'Validate edge token refresh' }),
  ).toBeVisible();
});

test('Top-bar attention pill opens filtered Quick Switcher for multiple items and Show all reaches open windows', async ({
  page,
}) => {
  const reviewSnapshot = sampleReviewSnapshot();
  await page.route('**/api/github-review**', async (route) => {
    if (await answerReviewRead(route, reviewSnapshot)) return;
    await route.fulfill({ json: reviewSnapshot });
  });
  await page.route('**/api/host/codex/info', (route) =>
    route.fulfill({
      json: {
        supported: true,
        installed: true,
        ready: true,
        guidance: [],
        defaultProjectPath: '/tmp',
        configPath: '/tmp/config.toml',
        network: { proxySource: 'direct' },
      },
    }),
  );
  await page.route('**/api/host/codex/sessions', (route) =>
    route.fulfill({
      json: {
        sessions: [
          {
            id: 'codex-attn-1',
            runId: 'run-attn-1',
            title: 'Fix auth middleware',
            projectPath: '/work/api',
            status: 'running',
            createdAt: '2026-12-07T10:05:00Z',
            metadataRevision: 1,
            activity: {
              state: 'waiting_approval',
              needsAttention: true,
              updatedAt: '2026-12-07T10:05:00Z',
              observation: { instanceId: 'inst-1', revision: 1 },
            },
          },
        ],
      },
    }),
  );

  await page.reload();
  await openTerminal(page);
  await switchWorkspace(page, 2);

  const pill = page.getByTestId('desktop-attention-trigger');
  await expect(pill).toBeVisible();
  await expect(pill).toContainText('2 attention');

  const header = page.locator('.ns-desktop-status');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(() =>
        header.evaluate((bar) => {
          const buttons = bar.querySelectorAll('button');
          const last = buttons[buttons.length - 1]!.getBoundingClientRect();
          const status = bar
            .querySelector('[role=status]')!
            .getBoundingClientRect();
          return (
            bar.scrollWidth <= bar.clientWidth && last.right <= status.left
          );
        }),
      )
      .toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await pill.click();
  const switcher = page.getByTestId('quick-switcher');
  await expect(switcher).toBeVisible();
  await expect(switcher.getByRole('status')).toContainText(
    'Showing action needed (2)',
  );
  await expect(switcher).toContainText('Fix auth middleware');
  await expect(switcher).toContainText('example/service #88');
  await expect(switcher).not.toContainText('Open windows');

  const showAll = switcher.getByRole('button', { name: 'Show all' });
  await showAll.focus();
  await showAll.press('Enter');
  await expect(switcher).toContainText('Open windows');
  await switcher
    .getByRole('searchbox', { name: 'Search workspace' })
    .fill('Workspace 1');
  await page.keyboard.press('Enter');

  await expect(switcher).toHaveCount(0);
  await expect(page.locator('[data-app-id="terminal"]').last()).toBeVisible();
});
