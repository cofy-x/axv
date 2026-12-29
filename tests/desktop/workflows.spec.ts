import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import type {
  Catalog,
  Definition,
  Run,
} from '../../apps/dashboard/src/features/workflows/types';
import {
  expect,
  test,
  choose,
  persistedLayout,
  actionMenu,
} from '../helpers/helpers';

const autoCheckLabel = 'Auto-approve checks for this run';

async function fixture(request: APIRequestContext, name?: string) {
  // The E2E launcher creates this private directory and removes it with its
  // isolated profile, after any remaining execution has stopped.
  const directory = await mkdtemp(
    join(process.env.TMPDIR!, 'workflow-project-'),
  );
  const rootPath = name ? join(directory, name) : directory;
  if (name) await mkdir(rootPath);
  await writeFile(
    join(rootPath, 'README.md'),
    'Keep the original example compatible.\n',
  );
  const response = await request.post('/api/projects', {
    headers: { Origin: process.env.E2E_BASE_URL! },
    data: { rootPath },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  const { project } = (await response.json()) as { project: { id: string } };
  return { id: project.id, rootPath };
}

async function localRepository(cwd: string) {
  const git = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)('git', args, {
      cwd,
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_OPTIONAL_LOCKS: '0',
      },
    });
    return stdout.trim();
  };
  await git('init', '-q');
  await git('config', 'user.name', 'Workflow fixture');
  await git('config', 'user.email', 'fixture@example.invalid');
  await git('add', 'README.md');
  await git('commit', '-qm', 'Protect the original example');
  return git;
}

async function capture(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(name + '.png');
  await page.screenshot({ path });
  await info.attach(name, { path, contentType: 'image/png' });
}

function ui(page: Page, touch: boolean) {
  const window = page.locator('[data-window-id="workflows:main"]');
  const click = (name: string) =>
    choose(window.getByRole('button', { name, exact: true }), touch);
  const tab = (name: string) =>
    choose(window.getByRole('tab', { name, exact: true }), touch);
  const open = async () => {
    await choose(
      page
        .locator('[data-app-id="welcome"]')
        .getByRole('button', { name: 'Workflows', exact: true }),
      touch,
    );
    await expect(window).toHaveClass(/is-active/);
  };
  const openProject = async (id: string) => {
    await open();
    await window
      .getByRole('combobox', { name: 'Project', exact: true })
      .selectOption(id);
  };
  const advanced = async (id: string) => {
    await openProject(id);
    await click('Advanced');
  };
  return { window, click, tab, openProject, advanced };
}

test('Project cycle edits prompts, commits locally and hands off to a fresh implementation', async ({
  page,
  request,
  hasTouch,
}, info) => {
  const project = await fixture(request, 'Example Handbook');
  const git = await localRepository(project.rootPath);
  const original = await git('rev-parse', 'HEAD');
  const { window, click, openProject } = ui(page, hasTouch);
  await openProject(project.id);
  await window
    .getByLabel('Project goal')
    .fill(
      'Add one example at a time. Preserve the original and improve the guide.',
    );
  await window.getByLabel('Iteration limit').fill('2');
  const commit = window.getByLabel('Commit verified changes locally');
  await expect(commit).toBeEnabled();
  await expect(commit).not.toBeChecked();
  await commit.check();
  await capture(page, info, 'project-settings');
  await click('Save & preview');
  const cycle = window.getByRole('group', { name: 'Cycle' });
  await expect(cycle.getByRole('button')).toHaveCount(6);
  await expect(
    cycle.getByRole('button', { name: 'Edit prompt for Local commit' }),
  ).toBeVisible();
  if (hasTouch) {
    const start = window.getByRole('button', { name: 'Start run' });
    // Check the hit area beyond the button's visible bevel.
    const hits = await start.evaluate((button) => {
      const box = button.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      return [-21, 21].map((offset) =>
        button.contains(document.elementFromPoint(x, y + offset)),
      );
    });
    expect(hits).toEqual([true, true]);
  }
  await capture(page, info, 'cycle');

  const implement = cycle.getByRole('button', {
    name: 'Edit prompt for Implement',
  });
  if (hasTouch) await implement.tap();
  else await implement.press('Enter');
  const prompt = window.getByLabel('Node prompt');
  await expect(prompt).toBeEditable();
  await capture(page, info, 'steps');
  const manual =
    'Use the public example in README.md as a compatibility requirement.';
  await prompt.fill(manual);
  const startRun = window.getByRole('button', { name: 'Start run' });
  await expect(startRun).toBeDisabled();
  await click('Back to cycle');
  await choose(
    page
      .getByRole('dialog', { name: 'Discard unsaved changes?' })
      .getByRole('button', { name: 'Cancel' }),
    hasTouch,
  );
  await expect(prompt).toHaveValue(manual);
  await click('Suggest with AI');
  await click('Discard suggestion');
  await expect(prompt).toHaveValue(manual);
  await click('Suggest with AI');
  await expect(
    window.getByRole('button', { name: 'Apply suggestion' }),
  ).toBeVisible();
  await capture(page, info, 'suggestion');
  await click('Apply suggestion');
  await expect(window.getByText('Saved for the next run')).toBeVisible();
  await expect(prompt).toHaveValue(/Check the public interface/);
  await expect(startRun).toBeEnabled();
  await click('Edit prompt for Refine rules');
  await expect(
    window.getByRole('button', {
      name: 'Edit prompt for Refine rules',
      pressed: true,
    }),
  ).toBeFocused();
  await prompt.fill('Keep one shared compatibility rule in AGENTS.md.');
  await click('Save prompt');
  await expect(window.getByText('Saved for the next run')).toBeVisible();
  await click('Back to cycle');
  await click('Start run');
  const dialog = page.getByRole('dialog', { name: 'Start workflow?' });
  await expect(dialog).toContainText(project.rootPath);
  await expect(dialog.getByLabel('Max iterations')).toHaveValue('2');
  await expect(dialog).toContainText('Verified local commits · No push');
  await expect(
    dialog.getByRole('checkbox', { name: autoCheckLabel }),
  ).toHaveCount(0);
  await expect(dialog.getByText(/Read-only review/)).toBeVisible();
  await capture(page, info, 'agent-review');
  const starting = page.waitForResponse((r) =>
    r.url().endsWith('/workflows/start'),
  );
  await choose(
    dialog.getByRole('button', { name: 'Authorize and start' }),
    hasTouch,
  );
  const started = (await (await starting).json()) as Run;
  await expect(cycle.locator('[aria-current="step"]')).toBeVisible();
  await expect
    .poll(async () => JSON.stringify(await persistedLayout(page, request)))
    .toContain(started.workflowId);
  await page.reload();
  await expect(
    window.getByRole('heading', { name: 'Check compatibility' }),
  ).toBeVisible();
  await capture(page, info, 'cycle-running');
  await click('Actual prompt');
  const actual = page.getByRole('dialog', { name: 'Actual prompt' });
  await expect(actual).toContainText('AXV host workflow');
  await expect(actual).toContainText('Keep existing examples usable.');
  await choose(actual.getByRole('button', { name: 'Close' }), hasTouch);
  const handoff = window.getByRole('group', { name: 'Handoff' });
  await expect(
    handoff.getByRole('heading', { name: 'Explain the example format' }),
  ).toBeVisible({ timeout: 35_000 });
  await expect(handoff).toContainText('Show a second example');
  await expect(
    handoff.getByRole('button', { name: 'View next prompt' }),
  ).toBeVisible();
  await expect(handoff).toContainText('Proposed topic · No further run');
  const iteration = handoff.getByRole('combobox', {
    name: 'Handoff iteration',
  });
  await iteration.selectOption('1');
  await expect(handoff).toContainText('Iteration 2 · Fresh context');
  await expect(handoff).toContainText('Check compatibility');
  await iteration.selectOption('2');
  await expect(
    window.getByRole('button', { name: 'Edit prompt for Write prompt' }),
  ).toBeInViewport({ ratio: 1 });
  await capture(page, info, 'cycle-handoff');
  const retrospective = handoff.getByText('Agent review · Retrospective');
  await choose(retrospective, hasTouch);
  await expect(handoff.getByText(/Document one shared rule/)).toBeVisible();
  await expect(handoff.getByText(/Refinement files · AGENTS.md/)).toBeVisible();
  await expect(
    handoff.getByText(/Both examples match the guide/),
  ).toBeVisible();
  await choose(retrospective, hasTouch);
  await click('View next prompt');
  await expect(
    window.getByText(/Document the format in README.md/),
  ).toBeVisible();

  await click('View full handoff');
  await expect(window.getByText(/Accepted baseline/)).toBeVisible();

  const response = await request.get('/api/workflows/runs/' + started.id);
  const run = (await response.json()) as Run;
  await verifyCycle(run, original, git);
});

async function verifyCycle(
  run: Run,
  original: string,
  git: Awaited<ReturnType<typeof localRepository>>,
) {
  expect(run.status).toBe('completed');
  expect(run.iterations).toHaveLength(2);
  const [first, second] = run.iterations;
  expect(first.start.revision).toBe(original);
  expect(first.nextObjective).toBe('Show a second example');
  expect(second.objective).toBe(first.nextObjective);
  expect(second.start).toEqual(first.end);
  for (const iteration of run.iterations) {
    const attempt = (id: string) =>
      iteration.attempts.find((a) => a.nodeId === id)!;
    const writer = attempt('work');
    expect(writer.prompt).toContain('Check the public interface');
    expect(writer.prompt).toContain(iteration.rationale);
    expect(attempt('improve').prompt).toContain(
      'Keep one shared compatibility rule',
    );
    expect(writer.thread).toBeTruthy();
    for (const id of ['improve', 'commit', 'next', 'handoff'])
      expect(attempt(id).thread).toBe(writer.thread);
    const checks = ['verify', 'review', 'retrospective', 'recheck'];
    const threads = checks.map((id) => attempt(id).thread);
    expect(new Set([writer.thread, ...threads]).size).toBe(5);
    expect(iteration.commit).toBe(iteration.end.revision);
    expect(iteration.commit).not.toBe(iteration.start.revision);
    expect(iteration.handoff).toContain(iteration.commit!);
  }
  const next = second.attempts[0];
  expect(next.nodeId).toBe('work');
  expect(first.attempts.map((a) => a.thread)).not.toContain(next.thread);
  expect(next.prompt).toContain(first.handoff);
  expect(await git('rev-parse', 'HEAD')).toBe(second.commit);
  expect(await git('rev-parse', 'HEAD^')).toBe(first.commit);
  expect(await git('rev-parse', 'HEAD^^')).toBe(original);
  expect(await git('status', '--porcelain')).toBe('');
  expect(await git('show', 'HEAD^:AGENTS.md')).toBe(
    'Preserve the first example.',
  );
  expect(await git('show', 'HEAD:workflow-example.txt')).toBe(
    'Compatible example\nAdditional example',
  );
  expect(await git('show', 'HEAD:AGENTS.md')).toBe(
    'Preserve all previous examples, one per line.',
  );
}

test('Project cycle offers AI prompts for every stage without Git or run authorization', async ({
  page,
  request,
  hasTouch,
}) => {
  const project = await fixture(request, 'Example Notes');
  const { window, click, openProject } = ui(page, hasTouch);
  await openProject(project.id);
  await window.getByLabel('Project goal').fill('Keep examples compatible.');
  await click('Design with AI');
  await expect(window.getByText('AI design for Example Notes')).toBeVisible();
  await expect(
    window.getByLabel('Commit verified changes locally'),
  ).toBeDisabled();
  await click('Save & preview');
  await expect(
    window.getByRole('button', { name: 'Edit prompt for Checkpoint' }),
  ).toBeVisible();
  const groups = {
    Implement: ['work', 'select'],
    'Verify & review': ['verify', 'review'],
    'Refine rules': ['improve', 'retrospective', 'recheck'],
    Checkpoint: ['commit'],
    'Next topic': ['next'],
    'Write prompt': ['handoff'],
  };
  const prompt = window.getByLabel('Node prompt');
  for (const [name, stages] of Object.entries(groups)) {
    await click('Edit prompt for ' + name);
    for (const nodeId of stages) {
      if (stages.length > 1)
        await window
          .getByRole('combobox', { name: 'Stage' })
          .selectOption(nodeId);
      const before = await prompt.inputValue();
      if (nodeId === 'work')
        expect(before).toBe('Add one example to workflow-example.txt.');
      const design = page.waitForRequest((r) =>
        r.url().endsWith('/workflows/design'),
      );
      await click('Suggest with AI');
      expect((await design).postDataJSON()).toMatchObject({
        projectId: project.id,
        nodeId,
      });
      await expect(prompt).toHaveValue(/Check the public interface/);
      await expect(
        window.getByRole('button', { name: 'Start run' }),
      ).toBeDisabled();
      await click('Discard suggestion');
      await expect(prompt).toHaveValue(before);
    }
  }
  const response = await request.get('/api/workflows');
  const { workflows } = (await response.json()) as Catalog;
  const saved = workflows.filter((w) => w.projectId === project.id);
  expect(saved).toHaveLength(1);
  expect(saved[0].version).toBe(1);
  expect(saved[0].latest).toBeFalsy();
  expect(saved[0].definition.objective).toBe('Keep examples compatible.');
});

async function openCheckAuthorization(
  page: Page,
  hasTouch: boolean,
  projectId: string,
  iterations: number,
  file = 'workflow-example.txt',
) {
  const { window, click, tab, openProject } = ui(page, hasTouch);
  await openProject(projectId);
  await window
    .getByLabel('Project goal')
    .fill('Preserve the original example.');
  await window.getByLabel('Iteration limit').fill(String(iterations));
  await click('Save & preview');
  await expect(window.getByRole('group', { name: 'Cycle' })).toBeVisible();
  await click('Advanced');
  await click('Edit');
  await tab('Limits');
  await window.getByLabel('Run a trusted check twice').check();
  const check = ['test', '-s', file];
  const criteria = 'The example must exist and contain text.';
  await window
    .getByLabel('Executable and arguments · one per line')
    .fill(check.join('\n'));
  await window.getByLabel('Acceptance criteria').fill(criteria);
  await click('Save workflow');
  const checks = ['Check implementation', 'Check refinement'];
  for (const name of checks) {
    const stage = window.locator('details').filter({ hasText: name });
    await choose(stage.locator('summary'), hasTouch);
    await expect(stage.getByText(criteria)).toBeVisible();
    await expect(stage.getByText('Required', { exact: true })).toBeVisible();
  }
  await click('Cycle');
  await click('Start run');
  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByText(JSON.stringify(check), { exact: true }),
  ).toHaveCount(1);
  await expect(dialog.getByText(/network and files outside/)).toBeVisible();
  await expect(dialog.getByText(/Includes retries/)).toHaveCount(0);
  for (const name of checks) await expect(dialog).toContainText(name);
  const automatic = dialog.getByRole('checkbox', { name: autoCheckLabel });
  await expect(automatic).toBeVisible();
  await expect(automatic).not.toBeChecked();
  return {
    window,
    click,
    openProject,
    dialog,
    automatic,
    checks,
    check,
    criteria,
  };
}

test('Project cycle repeats an owner check after refinement with separate approvals', async ({
  page,
  request,
  hasTouch,
}) => {
  const project = await fixture(request);
  const { window, click, dialog, checks, check, criteria, automatic } =
    await openCheckAuthorization(page, hasTouch, project.id, 1);
  const details = dialog.getByText('Run details', { exact: true });
  const stopRule = dialog.getByText(/AXV pauses if repairs stall/);
  await expect(stopRule).toBeHidden();
  await choose(details, hasTouch);
  await expect(stopRule).toBeVisible();
  await choose(details, hasTouch);
  await choose(automatic, hasTouch);
  await expect(dialog.getByText(/Includes retries and repairs/)).toBeVisible();
  await choose(automatic, hasTouch);
  await expect(automatic).not.toBeChecked();
  await expect(dialog.getByText(/Includes retries and repairs/)).toHaveCount(0);
  await choose(
    dialog.getByRole('button', { name: 'Authorize and start' }),
    hasTouch,
  );
  for (const name of checks) {
    await expect(
      window.getByText('Approve ' + name + ' before execution.'),
    ).toBeVisible();
    await click('Review check');
    await expect(dialog).toContainText(project.rootPath);
    await expect(dialog).toContainText(JSON.stringify(check));
    await expect(dialog).toContainText(criteria);
    await expect(dialog).toContainText(name);
    await expect(dialog.getByText(/network and files outside/)).toBeVisible();
    await choose(dialog.getByRole('button', { name: 'Cancel' }), hasTouch);
    await click('Review check');
    await choose(dialog.getByRole('button', { name: 'Run once' }), hasTouch);
  }
  await expect(window.getByText('Completed', { exact: true })).toBeVisible();
});

test('Project cycle runs both checks across two iterations with one grant while closed', async ({
  page,
  request,
  hasTouch,
}) => {
  const project = await fixture(request);
  const { window, click, openProject, dialog, automatic } =
    await openCheckAuthorization(page, hasTouch, project.id, 1);
  const budget = dialog.getByRole('group', { name: 'Run budget' });
  await budget.getByLabel('Max iterations').selectOption('2');
  await budget.getByLabel('Total time').selectOption('7200');
  await budget.getByLabel('Shared repairs').selectOption('5');
  await choose(automatic, hasTouch);
  await expect(automatic).toBeChecked();
  await expect(dialog.getByText(/Includes retries and repairs/)).toBeVisible();
  const starting = page.waitForResponse('**/api/workflows/start');
  await choose(
    dialog.getByRole('button', { name: 'Authorize and start' }),
    hasTouch,
  );
  const started = (await (await starting).json()) as Run;
  expect(started.autoChecks).toBe(true);
  expect(started.budget).toEqual({ iterations: 2, seconds: 7200, repairs: 5 });
  expect(started.definition.limits.iterations).toBe(1);
  await click('Close Workflows');
  await expect(window).toHaveCount(0);

  const path = '/api/workflows/runs/' + started.id;
  await expect
    .poll(
      async () => {
        const summary = await request.get(path + '/summary');
        return (await summary.json()).status;
      },
      { timeout: 35_000 },
    )
    .toBe('completed');
  const run = (await (await request.get(path)).json()) as Run;
  expect(run.autoChecks).toBe(true);
  expect(run.iterations).toHaveLength(2);
  for (const iteration of run.iterations) {
    const commands = iteration.attempts.filter((a) => a.thread === 'command');
    expect(commands.map((a) => [a.nodeId, a.status])).toEqual([
      ['test', 'passed'],
      ['retest', 'passed'],
    ]);
  }

  await openProject(project.id);
  await expect(window.getByText('Completed', { exact: true })).toBeVisible();
  await click('Start run');
  await expect(automatic).toBeVisible();
  await expect(automatic).not.toBeChecked();
  await expect(budget.getByLabel('Max iterations')).toHaveValue('1');
  await expect(budget.getByLabel('Shared repairs')).toHaveValue('8');
  await choose(dialog.getByRole('button', { name: 'Cancel' }), hasTouch);
});

test('Cycle changes approach and asks for guidance when a real host check keeps failing', async ({
  page,
  request,
  hasTouch,
}, info) => {
  const project = await fixture(request, 'Example Handbook');
  const { window, click, dialog, automatic } = await openCheckAuthorization(
    page,
    hasTouch,
    project.id,
    2,
    'missing-example.txt',
  );
  await capture(page, info, 'manual-check');
  await choose(automatic, hasTouch);
  await expect(dialog.getByLabel('Total time')).toHaveValue('14400');
  await expect(dialog.getByLabel('Shared repairs')).toHaveValue('8');
  await expect(automatic).toBeInViewport({ ratio: 1 });
  await expect(
    dialog.getByText(/Includes retries and repairs/),
  ).toBeInViewport();
  await capture(page, info, 'run-budget');
  const starting = page.waitForResponse('**/api/workflows/start');
  await choose(
    dialog.getByRole('button', { name: 'Authorize and start' }),
    hasTouch,
  );
  const started = (await (await starting).json()) as Run;
  await expect(
    window.getByRole('status').filter({ hasText: 'Needs input' }),
  ).toBeVisible({
    timeout: 25000,
  });
  await expect(window.getByText('Repairs 3 / 8')).toBeVisible();
  await expect(
    window.getByText(/No progress after changing approach/),
  ).toBeVisible();
  const run = (await (
    await request.get('/api/workflows/runs/' + started.id)
  ).json()) as Run;
  expect(run.status).toBe('input');
  expect(run.failures).toBe(0);
  expect(
    run.iterations[0].attempts
      .filter((a) => a.nodeId === 'test')
      .map((a) => a.repair),
  ).toEqual(['repair', 'repeat', 'change', 'stalled']);
  await capture(page, info, 'stalled-repairs');
  await click('Review run');
  await expect(
    window.getByRole('button', { name: 'Submit input' }),
  ).toBeDisabled();
});

test('Workflows designs, approves, runs and inspects a fresh project after reconnecting', async ({
  page,
  request,
  hasTouch,
}, info) => {
  const project = await fixture(request);
  const { window, click, tab, advanced } = ui(page, hasTouch);
  await advanced(project.id);
  await click('New workflow');
  await window
    .getByRole('combobox', { name: 'Host project', exact: true })
    .selectOption(project.id);
  await window
    .getByLabel('Long-term objective')
    .fill('Protect our public example while improving it.');
  await capture(page, info, 'create');
  await click('Design with AI');
  await expect(
    window.getByRole('heading', { name: 'Incremental improvements' }),
  ).toBeVisible();
  await tab('Nodes');
  await click('Preview prompt');
  await expect(window.getByText('Preview before run data')).toBeVisible();
  await window.getByText('Improve with AI', { exact: true }).click();
  await window
    .getByLabel('Requested change')
    .fill('Add a concrete compatibility check.');
  await click('Suggest changes');
  await click('Apply to this node');
  await expect(window.getByLabel('Node name')).toHaveValue('Refined stage');
  await window.getByLabel('Require my approval before this node').check();
  await capture(page, info, 'nodes');
  await click('Save workflow');
  await expect(window.getByRole('button', { name: 'Start run' })).toBeVisible();
  await capture(page, info, 'saved');
  await click('Start run');
  const dialog = page.getByRole('dialog', { name: 'Start workflow?' });
  await expect(dialog).toContainText(project.rootPath);
  await capture(page, info, 'authorization');
  const start = page.waitForResponse((r) =>
    r.url().endsWith('/workflows/start'),
  );
  await choose(
    dialog.getByRole('button', { name: 'Authorize and start' }),
    hasTouch,
  );
  const run = (await (await start).json()) as Run;
  await expect(
    window.getByRole('button', { name: 'Approve node' }),
  ).toBeVisible();
  await capture(page, info, 'approval');
  await expect
    .poll(async () => JSON.stringify(await persistedLayout(page, request)))
    .toContain(run.id);
  await page.reload();
  await click('Approve node');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Approve node' })
    .click();
  await expect(window.getByRole('button', { name: 'Pause' })).toBeVisible();
  await capture(page, info, 'running');
  await page.reload();
  await expect(window.getByText('Completed', { exact: true })).toBeVisible({
    timeout: 20000,
  });
  await capture(page, info, 'completed');
  await tab('Evidence');
  await expect(window.getByText('Actual prompt', { exact: true })).toHaveCount(
    6,
  );
  await window.getByText('Produce changes', { exact: true }).click();
  await expect(
    window.getByText('workflow-example.txt · 19 bytes', { exact: true }),
  ).toBeVisible();
  expect(
    await readFile(join(project.rootPath, 'workflow-example.txt'), 'utf8'),
  ).toBe('Compatible example\n');
  await click('Check artifacts');
  await expect(window.getByText('Verified', { exact: true })).toBeVisible();
  await tab('Handoff');
  await expect(window.getByLabel('Handoff prompt')).toHaveValue(
    /Check the next example/,
  );
  await capture(page, info, 'handoff');
  await click('Back to workflow');
  await expect(window.getByRole('tab', { name: 'Runs' })).toBeVisible();
  await actionMenu(page, window, 'More', 'Save as template', hasTouch);
  await expect(window.getByText(/Reusable workflow saved/)).toBeVisible();
});

test('Workflows preserves unsaved edits and rejects a stale browser update', async ({
  page,
  request,
  hasTouch,
}, info) => {
  const project = await fixture(request);
  const { window, click, tab, advanced } = ui(page, hasTouch);
  await advanced(project.id);
  await click('New workflow');
  await window
    .getByRole('combobox', { name: 'Host project', exact: true })
    .selectOption(project.id);
  await window
    .getByLabel('Long-term objective')
    .fill('Keep the example working.');
  await click('Create manually');
  const title = 'Design ' + 'long '.repeat(18) + 'name';
  await window.getByLabel('Workflow name').fill(title);
  await tab('Nodes');
  await click('Add node');
  await click('Move down');
  await click('Remove');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Remove' })
    .click();
  const draft = 'A lengthy project-specific prompt. '.repeat(80);
  await window.getByLabel('Prompt template').fill(draft);
  await click('Cancel');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Cancel' })
    .click();
  await expect(window.getByLabel('Prompt template')).toHaveValue(draft);
  const saving = page.waitForResponse(
    (r) =>
      r.url().endsWith('/api/workflows') && r.request().method() === 'POST',
  );
  await click('Save workflow');
  const saved = await (await saving).json();
  await click('Edit');
  await window.getByLabel('Workflow name').fill('Unsaved revision');
  const other = await request.post('/api/workflows', {
    headers: { Origin: process.env.E2E_BASE_URL! },
    data: { ...saved, reason: 'Concurrent change' },
  });
  expect(other.ok(), await other.text()).toBeTruthy();
  await click('Save workflow');
  await expect(window.getByRole('alert').first()).toContainText(/changed/);
  await expect(window.getByLabel('Workflow name')).toHaveValue(
    'Unsaved revision',
  );
  await capture(page, info, 'stale-draft');
});

test('Workflows retains ownership across window closure, recovery and pause', async ({
  page,
  request,
  hasTouch,
}, info) => {
  const project = await fixture(request);
  const catalog = await request.get('/api/workflows');
  const { templates } = (await catalog.json()) as { templates: Definition[] };
  const name = 'Check input ' + project.id.slice(0, 6);
  const definition = {
    ...templates[0],
    name,
    nodes: [
      {
        ...templates[0].nodes[0],
        id: 'check',
        name: 'Check required input',
        kind: 'command',
        context: 'fresh',
        command: ['sh', '-c', 'echo checking-input && sleep 5'],
        prompt: '',
        inputs: ['expected.txt'],
        timeout: 20,
      },
    ],
  };
  const create = await request.post('/api/workflows', {
    headers: { Origin: process.env.E2E_BASE_URL! },
    data: { projectId: project.id, enabled: true, definition },
  });
  expect(create.ok(), await create.text()).toBeTruthy();
  const { window, click, advanced } = ui(page, hasTouch);
  await advanced(project.id);
  await choose(
    window
      .getByRole('list', { name: 'Project workflows' })
      .getByRole('button', { name: new RegExp(name) }),
    hasTouch,
  );
  await click('Start run');
  const dialog = page.getByRole('dialog', { name: 'Start workflow?' });
  await expect(dialog).toContainText(
    '["sh","-c","echo checking-input && sleep 5"]',
  );
  await choose(
    dialog.getByRole('button', { name: 'Authorize and start' }),
    hasTouch,
  );
  await expect(window.getByRole('button', { name: 'Retry' })).toBeVisible();
  await capture(page, info, 'blocked');
  await click('Close Workflows');
  await expect(window).toHaveCount(0);
  await advanced(project.id);
  await choose(
    window
      .getByRole('list', { name: 'Project workflows' })
      .getByRole('button', { name: new RegExp(name) }),
    hasTouch,
  );
  await click('Open run');
  await writeFile(join(project.rootPath, 'expected.txt'), 'Restored input\n');
  await click('Retry');
  await expect(
    window.getByRole('button', { name: 'Accept and recover' }),
  ).toBeVisible();
  await capture(page, info, 'recovery');
  await click('Accept and recover');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Accept and recover' })
    .click();
  await expect(
    window.getByText('Executing Check required input.', { exact: true }),
  ).toBeVisible();
  await expect(window.locator('.wf-stage-meta')).toContainText('Check output');
  await expect(window.locator('.wf-stage')).not.toContainText('checking-input');
  await click('Pause');
  await expect(window.getByRole('button', { name: 'Resume' })).toBeVisible();
  await capture(page, info, 'paused');
  await click('Resume');
  await expect(window.getByText('Completed', { exact: true })).toBeVisible();
});
