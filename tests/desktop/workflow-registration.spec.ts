import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { choose, expect, test } from '../helpers/helpers';

test('Cycle opens a host folder in place without starting a run', async ({
  page,
  hasTouch,
}) => {
  const directory = await mkdtemp(join(process.env.TMPDIR!, 'Workshop test-'));
  // Other tests can already have registered projects in the shared desktop.
  let empty = true;
  await page.route('**/api/projects', async (route) => {
    if (empty && route.request().method() === 'GET')
      await route.fulfill({ json: { projects: [] } });
    else await route.continue();
  });
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/workflows'))
      writes.push(request.url());
  });

  await choose(
    page
      .locator('[data-app-id="welcome"]')
      .getByRole('button', { name: 'Workflows', exact: true }),
    hasTouch,
  );
  const cycle = page.locator('[data-window-id="workflows:main"]');
  const button = (name: string) =>
    cycle.getByRole('button', { name, exact: true });
  const path = cycle.getByLabel('Host project directory');
  const selector = cycle.getByRole('combobox', {
    name: 'Project',
    exact: true,
  });
  await expect(path).toBeVisible();
  await expect(cycle).not.toContainText('Unavailable project');
  await expect(button('Open')).toBeDisabled();
  await path.fill('relative-folder');
  await choose(button('Open'), hasTouch);
  await expect(cycle.getByRole('alert')).toContainText(
    'absolute project directory',
  );
  await expect(path).toHaveValue('relative-folder');

  await path.fill(directory);
  await expect(cycle.getByRole('alert')).toHaveCount(0);
  await choose(button('Choose Folder'), hasTouch);
  await expect(cycle.getByLabel('Folder path')).toHaveValue(directory);
  await choose(button('Use Folder'), hasTouch);
  await expect(button('Choose Folder')).toBeFocused();
  await expect(path).toHaveValue(directory);
  empty = false;
  await choose(button('Open'), hasTouch);
  await expect(cycle.getByLabel('Project goal')).toBeVisible();
  await expect(selector).toHaveAttribute('title', directory);
  await expect(
    page.locator('[data-window-id="project-files:projects"]'),
  ).toHaveCount(0);

  const selected = await selector.inputValue();
  await selector.selectOption({ label: 'Register a project…' });
  await expect(path).toHaveValue('');
  await expect(selector).toHaveValue('');
  await selector.selectOption(selected);
  await expect(selector).toHaveAttribute('title', directory);
  await expect(cycle.getByLabel('Project goal')).toBeVisible();
  expect(writes).toEqual([]);
});

test('Cycle retains the requested model across design, prompt editing and authorization', async ({
  page,
  request,
  hasTouch,
}) => {
  const rootPath = await mkdtemp(join(process.env.TMPDIR!, 'model-selection-'));
  const result = await request.post('/api/projects', {
    headers: { Origin: process.env.E2E_BASE_URL! },
    data: { rootPath },
  });
  const { project } = await result.json();
  await page.route('**/api/workflows/models', (route) =>
    route.fulfill({
      json: {
        models: [
          { id: 'example', name: 'Example model', efforts: ['high', 'ultra'] },
          { id: 'basic', name: 'Basic model', efforts: [] },
        ],
      },
    }),
  );
  await choose(
    page
      .locator('[data-app-id="welcome"]')
      .getByRole('button', { name: 'Workflows', exact: true }),
    hasTouch,
  );
  const cycle = page.locator('[data-window-id="workflows:main"]');
  const click = (name: string) =>
    choose(cycle.getByRole('button', { name, exact: true }), hasTouch);
  const menu = (name: string) =>
    cycle.getByRole('combobox', { name, exact: true });
  await menu('Project').selectOption(project.id);
  await cycle.getByLabel('Project goal').fill('Improve the examples.');
  await menu('Model').selectOption('example');
  await menu('Reasoning').selectOption('ultra');
  await menu('Model').selectOption('basic');
  await expect(menu('Reasoning')).toHaveValue('');
  await expect(menu('Reasoning')).toBeDisabled();
  await menu('Model').selectOption('example');
  await menu('Reasoning').selectOption('high');
  const settings = { model: 'example', reasoningEffort: 'high' };
  const design = page.waitForRequest('**/api/workflows/design');
  await click('Design with AI');
  expect((await design).postDataJSON()).toMatchObject(settings);
  await expect(
    cycle.getByRole('status').filter({ hasText: 'AI design' }),
  ).toBeVisible();
  await cycle.getByLabel('Project goal').fill('Preserve existing examples.');
  await expect(cycle.getByText(/AI design for/)).toHaveCount(0);
  await click('Save & preview');
  await click('Edit prompt for Implement');
  const suggestion = page.waitForRequest('**/api/workflows/design');
  await click('Suggest with AI');
  expect((await suggestion).postDataJSON().definition).toMatchObject(settings);
  await click('Apply suggestion');
  await click('Back to cycle');
  await click('Start run');
  const dialog = page.getByRole('dialog', { name: 'Start workflow?' });
  await expect(dialog).toContainText('example');
  await expect(dialog).toContainText('high');
  await expect(dialog).toContainText('No host commands');
  await choose(dialog.getByRole('button', { name: 'Cancel' }), hasTouch);
  await click('Project workflow settings');
  await expect(menu('Model')).toHaveValue('example');
  await expect(menu('Reasoning')).toHaveValue('high');
});
