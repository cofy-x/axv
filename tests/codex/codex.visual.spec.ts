import {
  codexOutput,
  codexSessionAction,
  defaultProjectPath,
  expect,
  openCodexManager,
  openCodexEnvironment,
  openCodexFolderPicker,
  requestEndCodex,
  runCodex,
  selectCodexProject,
  session,
  startCodex,
  test,
} from '../helpers/codex-helpers';
import { terminalAction } from '../helpers/terminal-helpers';

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
]) {
  test(`Codex environment, session organization and project terminals at ${viewport.width}×${viewport.height}`, async ({
    page,
    request,
  }, info) => {
    await page.setViewportSize(viewport);
    await expect(
      page
        .locator('[data-app-id="welcome"]')
        .getByRole('button', { name: 'Refresh', exact: true }),
    ).toHaveCount(0);
    const capture = async (name: string) => {
      const path = info.outputPath(
        `${viewport.width}x${viewport.height}-${name}.png`,
      );
      await page.screenshot({ path, fullPage: true });
      await info.attach(name, { path, contentType: 'image/png' });
    };
    const manager = await openCodexManager(page);
    await expect(manager.getByTestId('codex-default-project')).toHaveText(
      defaultProjectPath,
    );
    await expect(manager.getByTestId('codex-default-project')).toBeHidden();
    await expect(manager.getByTestId('codex-default-project-name')).toHaveText(
      defaultProjectPath.split('/').filter(Boolean).at(-1)!,
    );
    await expect(
      manager.getByRole('button', { name: 'New Session', exact: true }),
    ).toBeInViewport();
    await capture('codex-manager');
    const environment = await openCodexEnvironment(page);
    await expect(
      environment.getByRole('button', { name: 'Refresh', exact: true }),
    ).toBeInViewport();
    expect(
      await environment.evaluate((element) =>
        [...element.querySelectorAll('.codex-environment-content')].every(
          (content) => content.scrollWidth <= content.clientWidth,
        ),
      ),
    ).toBe(true);
    await capture('codex-environment');
    await environment.getByRole('button', { name: /^Close / }).click();
    await selectCodexProject(page);
    await expect(
      manager.getByRole('button', {
        name: 'Start Here',
        exact: true,
      }),
    ).toBeInViewport();
    await capture('codex-project-picker');
    await manager.getByRole('button', { name: 'Cancel', exact: true }).click();
    const { window, id, runId } = await startCodex(page);
    await codexSessionAction(page, window, 'Rename');
    const rename = page.getByRole('dialog', { name: 'Rename Codex Session' });
    const name = 'Review project updates and next steps ✓';
    const sessionName = rename.getByLabel('Session name', { exact: true });
    await sessionName.fill(name);
    await sessionName.dispatchEvent('keydown', {
      key: 'Enter',
      isComposing: true,
    });
    await expect(sessionName).toBeFocused();
    await expect(
      rename.getByRole('button', { name: 'Rename', exact: true }),
    ).toBeInViewport();
    await capture('codex-rename-dialog');
    await rename.getByRole('button', { name: 'Rename', exact: true }).click();
    await expect(window).toHaveAttribute(
      'aria-label',
      `Codex · ${name} — ${defaultProjectPath.split('/').filter(Boolean).at(-1)}`,
    );
    await runCodex(window, 'inspect visual');
    await expect(codexOutput(window)).toContainText('STATE visual');
    await expect(
      window.getByRole('button', { name: /^Close / }),
    ).toBeInViewport();
    await expect(
      window.getByRole('button', { name: 'More Codex actions', exact: true }),
    ).toBeInViewport();
    await expect(
      window.getByRole('button', { name: 'Sessions', exact: true }),
    ).toBeInViewport();
    const scrollback = window.getByRole('group', {
      name: 'Codex scrollback',
      exact: true,
    });
    for (const label of ['Page Up', 'Page Down'])
      await expect(
        scrollback.getByRole('button', { name: label, exact: true }),
      ).toBeInViewport();
    const screen = (await window.getByTestId('codex-screen').boundingBox())!;
    const frame = (await window.boundingBox())!;
    expect(screen.height / frame.height).toBeGreaterThan(0.73);
    const pageUp = (await scrollback
      .getByRole('button', { name: 'Page Up', exact: true })
      .boundingBox())!;
    const connected = (await window.getByTestId('codex-status').boundingBox())!;
    expect(
      Math.abs(
        pageUp.y + pageUp.height / 2 - connected.y - connected.height / 2,
      ),
    ).toBeLessThanOrEqual(1);
    if (viewport.width >= 1024) {
      const sessions = (await window
        .getByRole('button', { name: 'Sessions', exact: true })
        .boundingBox())!;
      const activity = (await window
        .getByTestId('codex-activity')
        .boundingBox())!;
      expect(
        Math.abs(
          sessions.y + sessions.height / 2 - activity.y - activity.height / 2,
        ),
      ).toBeLessThanOrEqual(1);
    }
    await expect
      .poll(async () => {
        const host = (await window.getByTestId('codex-screen').boundingBox())!;
        const cells = (await window.locator('.xterm-screen').boundingBox())!;
        return Math.max(cells.width - host.width, cells.height - host.height);
      })
      .toBeLessThanOrEqual(1);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(viewport.width);
    await capture('codex-terminal');
    const more = window.getByRole('button', {
      name: 'More Codex actions',
      exact: true,
    });
    await more.click();
    for (const label of ['Project Files', 'Rename', 'End Session'])
      await expect(
        page
          .locator('.ns-menu-layer')
          .getByRole('menuitem', { name: label, exact: true }),
      ).toBeInViewport();
    await capture('codex-more-menu');
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await codexSessionAction(page, window, 'Details');
    const details = page.getByRole('dialog', { name: 'Codex Session Details' });
    const title = details.getByText('Codex Session Details', { exact: true });
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(details.getByText('Name', { exact: true })).toBeInViewport({
      ratio: 1,
    });
    await expect(
      details.getByRole('button', { name: 'Copy Command', exact: true }),
    ).toBeInViewport();
    await expect(
      details.getByRole('button', {
        name: 'Host Terminal',
        exact: true,
      }),
    ).toBeInViewport();
    await capture('codex-session-details');
    if (viewport.width === 390) {
      await page.setViewportSize({ width: 320, height: 568 });
      const close = details.getByRole('button', { name: 'Close', exact: true });
      await close.focus();
      await close.press('Tab');
      const body = details.locator('.ns-dialog-main');
      await expect(body).toBeFocused();
      await body.press('PageDown');
      await expect
        .poll(() => body.evaluate((el) => el.scrollTop))
        .toBeGreaterThan(0);
      await expect(title).toBeInViewport({ ratio: 1 });
      await expect(close).toBeInViewport({ ratio: 1 });
      await page.setViewportSize({ width: 568, height: 320 });
      await expect(title).toBeInViewport({ ratio: 1 });
      await expect(close).toBeInViewport({ ratio: 1 });
      await page.setViewportSize(viewport);
    }
    await details
      .getByRole('button', { name: 'Host Terminal', exact: true })
      .click();
    const terminal = page.locator('.ns-window[data-app-id="terminal"]');
    await expect(terminal.getByTestId('terminal-status')).toHaveAttribute(
      'data-state',
      'connected',
    );
    await expect(terminal).toHaveAccessibleName(
      `Terminal · ${defaultProjectPath.split('/').filter(Boolean).at(-1)}`,
    );
    await expect(
      terminal.getByRole('button', { name: /^Close / }),
    ).toBeInViewport();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(viewport.width);
    await capture('codex-project-terminal');
    await terminalAction(page, terminal, 'Details');
    const hostDetails = page.getByRole('dialog', {
      name: 'Host Terminal Details',
      exact: true,
    });
    await expect(hostDetails.getByTestId('terminal-project-path')).toHaveText(
      defaultProjectPath,
    );
    await expect(
      hostDetails.getByTestId('terminal-project-path'),
    ).toBeInViewport();
    await capture('codex-project-terminal-details');
    await hostDetails
      .getByRole('button', { name: 'Close', exact: true })
      .click();
    await terminal.getByRole('button', { name: /^Close / }).click();
    await page
      .getByRole('dialog', { name: 'End host shell?' })
      .getByRole('button', { name: 'End Session', exact: true })
      .click();
    await expect(terminal).toHaveCount(0);
    await openCodexManager(page);
    await openCodexFolderPicker(page);
    const recent = manager.getByRole('button', {
      name: 'Recent Projects',
      exact: true,
    });
    if (await recent.count()) {
      await recent.click();
      const menu = page.getByRole('menu', {
        name: 'Recent Projects',
        exact: true,
      });
      await expect(
        menu.getByRole('menuitem', {
          name: `${defaultProjectPath.split('/').at(-1)} ${defaultProjectPath.slice(0, defaultProjectPath.lastIndexOf('/'))}`,
          exact: true,
        }),
      ).toHaveCount(0);
      await capture('codex-recent-projects-menu');
      await page.keyboard.press('Escape');
      await expect(recent).toBeFocused();
    } else
      await expect(
        manager.getByRole('region', { name: 'Recent projects', exact: true }),
      ).toHaveCount(0);
    await capture('codex-folder-picker-default-excluded');
    await manager.getByRole('button', { name: 'Cancel', exact: true }).click();
    const row = manager.locator(`[data-session-id="${id}"]`);
    const rowAction = async (label: string, screenshot?: string) => {
      await row
        .getByRole('button', {
          name: `More session actions for ${name}, run ${runId.slice(0, 8)}`,
          exact: true,
        })
        .click();
      const menu = page.getByRole('menu', {
        name: `Run ${runId.slice(0, 8)} · ${name}`,
        exact: true,
      });
      await expect(menu).toBeVisible();
      if (screenshot) await capture(screenshot);
      await menu.getByRole('menuitem', { name: label, exact: true }).click();
    };
    await rowAction('Archive', 'codex-session-actions-menu');
    await expect(row).toHaveCount(0);
    await manager
      .getByRole('button', { name: 'Archived', exact: true })
      .click();
    await expect(row).toContainText(name);
    await expect(row.getByTestId('codex-session-project')).not.toContainText(
      'Archived',
    );
    await row.scrollIntoViewIfNeeded();
    await capture('codex-archived-sessions');
    await rowAction('Unarchive');
    await expect(row).toHaveCount(0);
    await manager
      .getByRole('button', { name: 'Unarchived', exact: true })
      .click();
    await row.getByRole('button', { name: 'Open', exact: true }).click();
    const dialog = await requestEndCodex(page, window);
    await expect(
      dialog.getByRole('button', { name: 'Cancel', exact: true }),
    ).toBeFocused();
    await expect(
      dialog.getByRole('button', { name: 'End Session', exact: true }),
    ).toBeInViewport();
    await capture('codex-end-dialog');
    await dialog
      .getByRole('button', { name: 'End Session', exact: true })
      .click();
    await expect(window.getByTestId('codex-status')).toHaveAttribute(
      'data-state',
      'ended',
    );
    const continueButton = window.getByRole('button', {
      name: 'Continue',
      exact: true,
    });
    await expect(continueButton).toBeEnabled();
    await expect(continueButton).toBeInViewport();
    await expect(
      window.getByRole('button', { name: 'Reconnect', exact: true }),
    ).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(viewport.width);
    await expect(window.getByTestId('codex-activity')).toHaveCount(0);
    await expect(
      window.getByText('Session ended.', { exact: true }),
    ).toHaveCount(0);
    await capture('codex-ended-run');
    await continueButton.click();
    const continuation = page.getByRole('dialog', {
      name: 'Continue Conversation?',
    });
    await expect(continuation).toContainText(defaultProjectPath);
    await expect(
      continuation.getByRole('button', {
        name: 'Continue',
        exact: true,
      }),
    ).toBeInViewport();
    await expect(
      continuation.getByRole('button', { name: 'Cancel', exact: true }),
    ).toBeInViewport();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(viewport.width);
    await capture('codex-continue-dialog');
    await continuation
      .getByRole('button', { name: 'Cancel', exact: true })
      .click();
    expect((await session(request, id)).runId).toBe(runId);
    expect((await session(request, id, runId)).status).toBe('ended');
    await openCodexManager(page);
    await expect(row).toHaveAttribute('data-run-id', runId);
    await expect(row).toContainText('Run ended');
    await expect(row.getByTestId('codex-activity')).toHaveCount(0);
    await expect(row).not.toContainText('Session ended.');
    await row.scrollIntoViewIfNeeded();
    await expect(
      row.getByRole('button', { name: 'Continue', exact: true }),
    ).toBeInViewport();
    await capture('codex-ended-sessions');
    await rowAction('Details');
    await expect(details).toContainText('Activity unavailable');
    await expect(details).toContainText('Session ended.');
    await details.getByRole('button', { name: 'Close', exact: true }).click();
  });
}
