import {
  codeEditor,
  editVMFile,
  expectEditorText,
  replaceEditorText,
} from '../helpers/code-editor-helpers';
import type { Locator } from '@playwright/test';
import { actionMenu, activate, expect, test } from '../helpers/helpers';
import {
  browser,
  fixture,
  launcher,
  openProject,
  openProjectFile,
  originalBinding,
  project,
} from '../helpers/vm-project-files-helpers';

test('VM code observes agent changes read-only before explicit manual editing', async ({
  page,
}) => {
  const state = await fixture(page);
  const text = await openProject(page);
  await expect(text).toHaveAttribute('aria-readonly', 'true');
  await expect(text).not.toBeEditable();
  await expect(
    browser(page).getByRole('button', { name: 'Save', exact: true }),
  ).toHaveCount(0);
  await text.focus();
  await text.pressSequentially('MUST_NOT_EDIT_THE_AGENT_RESULT');
  await text.press('ControlOrMeta+s');
  await expectEditorText(text, 'Original VM file\n');
  expect(state.writes).toHaveLength(0);

  const agentResult = 'export const result = "written by agent";\n';
  state.externalWrite(agentResult, 'agent-file-sha256');
  await expectEditorText(text, agentResult);
  await expect(text).toHaveAttribute('aria-readonly', 'true');
  await expect(text).not.toBeEditable();
  await expect(
    browser(page).getByRole('button', { name: 'Save', exact: true }),
  ).toHaveCount(0);
  expect(state.bindingRequests).toBe(1);
  expect(state.fileBindings.length).toBeGreaterThan(0);
  for (const binding of state.fileBindings)
    expect(binding).toEqual(originalBinding);
  expect(state.writes).toHaveLength(0);

  await editVMFile(browser(page));
  const manualResult = 'export const result = "manual adjustment";\n';
  await replaceEditorText(text, manualResult);
  await browser(page)
    .getByRole('button', { name: 'Cancel', exact: true })
    .click();
  const discard = page.getByRole('dialog', {
    name: 'Discard unsaved changes?',
    exact: true,
  });
  await discard.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expectEditorText(text, manualResult);
  await expect(text).toBeEditable();
  expect(state.writes).toHaveLength(0);
  await browser(page)
    .getByRole('button', { name: 'Cancel', exact: true })
    .click();
  await discard.getByRole('button', { name: 'Discard', exact: true }).click();
  await expectEditorText(text, agentResult);
  await expect(text).not.toBeEditable();
  await expect(
    browser(page).getByRole('button', { name: 'Save', exact: true }),
  ).toHaveCount(0);
  expect(state.writes).toHaveLength(0);
  await editVMFile(browser(page));
  await replaceEditorText(text, manualResult);
  await browser(page)
    .getByRole('button', { name: 'Save', exact: true })
    .click();
  await expect.poll(() => state.writes.length).toBe(1);
  expect(state.writes[0]).toEqual({
    binding: originalBinding,
    path: 'main.ts',
    content: manualResult,
    expectedSha256: 'agent-file-sha256',
  });
});

test('development previews retain the reviewed environment and editor draft', async ({
  page,
}) => {
  await fixture(page);
  const registrations: unknown[] = [];
  const stops: string[] = [];
  const preview = {
    id: 'preview-original',
    projectId: project.id,
    port: 5173,
    binding: originalBinding,
    state: 'ready',
    url: 'http://127.0.0.1:24000/.axv-open/original-preview-capability',
  };
  let registered = false;
  let stopped = false;
  await page.route('**/api/project-previews/**', async (route) => {
    expect(route.request().headers()['x-axv-host-id']).toBe(project.hostId);
    if (route.request().url().endsWith('/stop')) {
      stops.push(route.request().url());
      stopped = true;
      return route.fulfill({ json: { ...preview, state: 'stopped' } });
    }
    if (route.request().method() === 'POST') {
      registrations.push(route.request().postDataJSON());
      registered = true;
      return route.fulfill({ status: 201, json: preview });
    }
    return route.fulfill({
      json: {
        instanceId: 'preview-manager-original',
        supported: true,
        previews: registered
          ? [{ ...preview, state: stopped ? 'stopped' : 'ready' }]
          : [],
      },
    });
  });
  const text = await openProject(page);
  await editVMFile(browser(page));
  await replaceEditorText(text, 'Unsaved work before preview');
  const panel = browser(page).locator('.vm-project-previews');
  await browser(page)
    .getByRole('tab', { name: 'Previews', exact: true })
    .click();
  await panel.getByLabel('Port').fill('5173');
  await panel.getByRole('button', { name: 'Add' }).click();
  const link = panel.getByRole('link', { name: 'Open' });
  await expect(link).toHaveAttribute('href', preview.url);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  expect(registrations).toEqual([
    {
      instanceId: 'preview-manager-original',
      requestId: expect.any(String),
      binding: originalBinding,
      port: 5173,
    },
  ]);
  await expectEditorText(text, 'Unsaved work before preview');
  await panel.getByRole('button', { name: 'Stop' }).click();
  await expect(link).toHaveCount(0);
  expect(stops[0]).toContain(
    `/api/project-previews/${project.id}/${preview.id}/stop`,
  );
  await expectEditorText(text, 'Unsaved work before preview');
});

test('VM project actions reopen Projects without closing the draft', async ({
  page,
  isMobile,
}) => {
  await fixture(page);
  const text = await openProject(page);
  await editVMFile(browser(page));
  await replaceEditorText(text, 'Keep this project draft');
  const location = browser(page).locator('details.project-location');
  const details = location.locator('summary').filter({
    hasText: 'VM · Project root · Details',
  });
  const identity = location.getByText(project.id, { exact: true });
  await expect(identity).toHaveCount(1);
  await expect(identity).toBeHidden();
  await details.focus();
  await details.press('Enter');
  await expect(identity).toBeVisible();
  await details.press('Enter');
  await expect(identity).toBeHidden();
  const projects = page.locator('[data-window-id="project-files:projects"]');
  await activate(page, projects);
  await projects
    .getByRole('button', { name: 'Close Project Files', exact: true })
    .click();
  await expect(projects).toHaveCount(0);
  await activate(page, browser(page));
  await expect(
    browser(page).getByRole('button', { name: 'Reload file', exact: true }),
  ).toBeVisible();
  const choose = (target: Locator) =>
    isMobile ? target.tap() : target.click();
  await choose(
    browser(page).getByRole('button', { name: 'More VM project actions' }),
  );
  const menu = page.getByRole('menu', { name: /^VM repository ·/ });
  await expect(menu).toBeVisible();
  await expect(
    menu.getByRole('menuitem', { name: 'Reload', exact: true }),
  ).toHaveCount(0);
  await choose(menu.getByRole('menuitem', { name: 'Projects', exact: true }));
  await expect(projects).toBeVisible();
  await expectEditorText(text, 'Keep this project draft');
  await expect(text).not.toBeEditable();
  await projects.getByRole('tab', { name: 'VM', exact: true }).click();
  const saved = projects.getByRole('button', { name: /^VM repository ·/ });
  await expect(saved).toBeInViewport();
  await choose(saved);
  await expectEditorText(text, 'Keep this project draft');
  await expect(text).toBeEditable();
});

test('narrow VM project Back returns focus to the selected file', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  const text = await openProject(page);
  await editVMFile(browser(page));
  await replaceEditorText(text, 'Keep the selected file draft');
  await page.setViewportSize({ width: 320, height: 736 });
  const toolbar = browser(page).locator('.project-browser-toolbar');
  await expect
    .poll(() =>
      toolbar.evaluate((bar) => {
        const [actions, navigation] = Array.from(bar.children, (child) =>
          child.getBoundingClientRect(),
        );
        return (
          navigation.bottom <= actions.bottom + 1 &&
          bar.scrollWidth <= bar.clientWidth
        );
      }),
    )
    .toBe(true);
  await expect(browser(page).locator('.ns-status')).toContainText(
    'Unsaved changes',
  );
  await browser(page)
    .getByRole('button', { name: 'Back', exact: true })
    .click();
  await expect(
    browser(page).getByRole('button', { name: 'main.ts', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(text).toBeVisible();
  await expectEditorText(text, 'Keep the selected file draft');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(
    browser(page).getByRole('region', { name: 'VM project file editor' }),
  ).toBeFocused();
});

test('selecting the same VM file retries a failed read', async ({ page }) => {
  const state = await fixture(page);
  state.failNextRead(
    503,
    'project_unavailable',
    'Transient guest file read failure.',
  );
  const text = await openProjectFile(page);
  await expect(browser(page).getByRole('alert')).toContainText(
    'Transient guest file read failure.',
  );
  const back = browser(page).getByRole('button', { name: 'Back', exact: true });
  if (await back.isVisible()) await back.click();
  await browser(page)
    .getByRole('button', { name: 'main.ts', exact: true })
    .click();
  await expectEditorText(text, 'Original VM file\n');
  await expect(browser(page).getByRole('alert')).toHaveCount(0);
});

test('VM file recovery retries the original read and offers explicit reconnect for a changed binding', async ({
  page,
}) => {
  const state = await fixture(page);
  state.failNextRead(
    503,
    'project_unavailable',
    'The guest could not read this file.',
  );
  const text = await openProjectFile(page);
  await expect(
    browser(page).getByRole('button', { name: 'Reconnect', exact: true }),
  ).toHaveCount(0);
  await expect(
    browser(page).getByRole('button', { name: 'Reload', exact: true }),
  ).toHaveCount(0);
  await expect(browser(page).getByRole('alert')).toContainText(
    'The guest could not read this file.',
  );
  await browser(page)
    .getByRole('button', { name: 'Retry', exact: true })
    .click();
  await expectEditorText(text, 'Original VM file\n');
  await expect(
    browser(page).getByRole('region', { name: 'VM project file editor' }),
  ).toBeFocused();
  expect(state.reads.slice(0, 2)).toEqual([
    { binding: originalBinding, path: 'main.ts' },
    { binding: originalBinding, path: 'main.ts' },
  ]);
  expect(state.bindingRequests).toBe(1);

  // Recovery follows the code and operation, independently of message wording.
  state.failNextRead(
    409,
    'binding_changed',
    'The selected environment is unavailable.',
  );
  await expect(
    browser(page).getByRole('button', { name: 'Reconnect', exact: true }),
  ).toBeVisible();
  await expect(
    browser(page).getByRole('button', { name: 'Retry', exact: true }),
  ).toHaveCount(0);
  await browser(page)
    .getByRole('button', { name: 'Reconnect', exact: true })
    .click();
  await expectEditorText(text, 'Original VM file\n');
  expect(state.bindingRequests).toBe(2);
});

test('recreating the removed selected VM file opens its new contents', async ({
  page,
}) => {
  const state = await fixture(page);
  const text = await openProject(page);
  state.removeFile('main.ts');
  await actionMenu(page, browser(page), 'More VM project actions', 'New File');
  const dialog = page.getByRole('dialog');
  await dialog
    .getByRole('textbox', { name: 'Name', exact: true })
    .fill('main.ts');
  await dialog.getByRole('button', { name: 'OK', exact: true }).click();
  await expectEditorText(text, '');
  expect(state.writes).toEqual([
    expect.objectContaining({
      path: 'main.ts',
      content: '',
      expectedSha256: '',
      binding: originalBinding,
    }),
  ]);
});

test('VM project registration retains host controls, exact root bytes and the reviewed volume revision', async ({
  page,
  isMobile,
}, testInfo) => {
  test.skip(
    isMobile,
    'Desktop registration; narrow editing is covered separately.',
  );
  const state = await fixture(page, false);
  const projects = await launcher(page);
  await projects.getByRole('tab', { name: 'Host', exact: true }).click();
  await expect(
    projects.getByLabel('Host project directory', { exact: true }),
  ).toBeVisible();
  await expect(
    projects.getByRole('button', { name: 'Open', exact: true }),
  ).toBeDisabled();
  await projects.getByRole('tab', { name: 'VM', exact: true }).click();
  await projects
    .getByRole('combobox', { name: 'Project volume', exact: true })
    .selectOption(project.volumeId);
  await projects.getByLabel('Directory', { exact: true }).fill(' repo ');
  const launcherImage = testInfo.outputPath('vm-project-registration.png');
  await projects.screenshot({ path: launcherImage });
  await testInfo.attach('VM project registration', {
    path: launcherImage,
    contentType: 'image/png',
  });
  await projects.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(browser(page)).toBeVisible();
  expect(state.registrations).toEqual([
    expect.objectContaining({
      volumeId: project.volumeId,
      volumeRevision: 4,
      machineId: originalBinding.machineId,
      root: ' repo ',
      requestId: expect.any(String),
    }),
  ]);
  await expect(
    browser(page).getByRole('button', {
      name: 'linked (symlink)',
      exact: true,
    }),
  ).toBeDisabled();
  await actionMenu(page, browser(page), 'More VM project actions', 'New File');
  await page
    .getByRole('dialog')
    .getByRole('textbox', { name: 'Name', exact: true })
    .fill('new.ts');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'OK', exact: true })
    .click();
  await expectEditorText(codeEditor(browser(page)), '');
  expect(state.writes[0]).toMatchObject({
    path: 'new.ts',
    content: '',
    expectedSha256: '',
    binding: originalBinding,
  });
});
