import { expect, persistedLayout, test } from '../helpers/helpers';
import {
  binding,
  expectSelectedAttempt,
  filesWindow,
  fixture,
  openTasks,
  output,
  result,
  selectTask,
  taskWindowId,
  tasksWindow,
} from '../helpers/vm-project-tasks-helpers';

test('unknown attempts are not retried and finished attempts require explicit confirmation', async ({
  page,
}) => {
  const item = result('first', 'npm test', 'unknown');
  const state = await fixture(page, [item]);
  await openTasks(page);
  const panel = tasksWindow(page);
  await selectTask(page, /npm test/);
  await expect(
    panel.getByRole('button', { name: 'Retry Task', exact: true }),
  ).toBeDisabled();
  await expect(
    panel.getByText('The original execution could not be verified.', {
      exact: false,
    }),
  ).toBeVisible();
  item.attempt.status = 'interrupted';
  item.attempt.reason = 'The original VM stopped.';
  await panel.getByRole('button', { name: 'Refresh', exact: true }).click();
  await panel.getByRole('button', { name: 'Retry Task', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Retry task?' })).toContainText(
    `VM “${binding.machineId}”`,
  );
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Cancel', exact: true })
    .click();
  expect(state.retries).toHaveLength(0);
  await panel.getByRole('button', { name: 'Retry Task', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Retry', exact: true })
    .click();
  await expect.poll(() => state.retries.length).toBe(1);
  expect(state.retries[0]).toMatchObject({
    binding,
    requestId: expect.any(String),
  });
  await expectSelectedAttempt(panel, 'first-attempt-2');
});

test('missing selected attempt history never substitutes the current execution', async ({
  page,
}) => {
  const item = result('first', 'npm test');
  const state = await fixture(page, [item]);
  await openTasks(page);
  const panel = tasksWindow(page);
  await selectTask(page, /npm test/);
  await expectSelectedAttempt(panel, item.attempt.id);
  const replacement = { ...item.attempt, id: 'replacement-attempt', number: 2 };
  item.attempt = replacement;
  item.attempts = [replacement];
  item.task.currentAttemptId = replacement.id;
  await panel.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText(
    'The selected attempt is unavailable',
  );
  await expect(
    panel.getByRole('button', { name: 'Cancel Attempt', exact: true }),
  ).toHaveCount(0);
  await expect(
    panel.getByRole('combobox', { name: 'Attempt', exact: true }),
  ).toHaveValue('');
  expect(state.cancellations).toEqual([]);
  await panel
    .getByRole('combobox', { name: 'Attempt', exact: true })
    .selectOption(replacement.id);
  await expect(
    panel.getByRole('button', { name: 'Cancel Attempt', exact: true }),
  ).toBeEnabled();
  await expectSelectedAttempt(panel, replacement.id);
});

test('a lost retry response recovers its exact attempt after reload without launching again', async ({
  page,
  request,
}) => {
  const item = result('first', 'npm test', 'interrupted');
  const state = await fixture(page, [item]);
  await openTasks(page);
  const panel = tasksWindow(page);
  await selectTask(page, /npm test/);
  state.loseRetry();
  await panel.getByRole('button', { name: 'Retry Task', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Retry', exact: true })
    .click();
  await expect(
    panel.getByRole('button', { name: 'Recover Submission', exact: true }),
  ).toBeEnabled();
  expect(state.retries).toHaveLength(1);
  const accepted = item.attempt;
  accepted.status = 'succeeded';
  const later = {
    ...accepted,
    id: 'later-attempt',
    number: 3,
    requestId: 'later-request',
    status: 'running',
  };
  item.attempts.push(later);
  item.attempt = later;
  item.task.currentAttemptId = later.id;
  await expect
    .poll(async () =>
      (await persistedLayout(page, request))?.windows.some(
        (value: { id: string }) => value.id === taskWindowId,
      ),
    )
    .toBe(true);
  page.on('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await panel
    .getByRole('button', { name: 'Recover Submission', exact: true })
    .click();
  await expectSelectedAttempt(panel, accepted.id);
  await expect(
    panel.getByRole('button', { name: 'Recover Submission', exact: true }),
  ).toHaveCount(0);
  expect(state.retries).toHaveLength(1);
  expect(item.attempts).toHaveLength(3);
  expect(state.submissions).toHaveLength(0);
  expect(accepted.binding).toEqual(binding);
});

test('delayed restored history does not move focus away from command typing', async ({
  page,
  request,
}) => {
  const state = await fixture(page, [result('first', 'npm test')]);
  await openTasks(page);
  const panel = tasksWindow(page);
  await selectTask(page, /npm test/);
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  await expect
    .poll(async () =>
      (await persistedLayout(page, request))?.windows.some(
        (value: { id: string; viewState: { taskId?: string } }) =>
          value.id === taskWindowId && value.viewState.taskId === 'first',
      ),
    )
    .toBe(true);
  state.pauseList();
  page.on('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await panel.getByRole('button', { name: 'New Task', exact: true }).click();
  const command = panel.getByRole('textbox', {
    name: 'Shell command',
    exact: true,
  });
  await command.fill('Continue editing the next command');
  state.resumeList();
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  await expect(command).toHaveValue('Continue editing the next command');
  await expect(command).toBeFocused();
});

test('deferred task history focus respects a newly activated window', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await fixture(page, [result('first', 'npm test')]);
  const editor = await openTasks(page);
  const panel = tasksWindow(page);
  const bounds = (await panel.boundingBox())!;
  const edge = (await panel.locator('[data-resize="e"]').boundingBox())!;
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 550, edge.y + edge.height / 2);
  await page.mouse.up();
  await selectTask(page, /npm test/);
  const back = panel.getByRole('button', {
    name: 'Back to Tasks',
    exact: true,
  });
  await expect(back).toBeVisible();
  const frames = await back.evaluate((element) => {
    const callbacks: FrameRequestCallback[] = [];
    const original = window.requestAnimationFrame;
    window.requestAnimationFrame = (callback) => {
      callbacks.push(callback);
      return 0;
    };
    try {
      (element as HTMLButtonElement).click();
    } finally {
      window.requestAnimationFrame = original;
    }
    (
      window as Window & { flushTaskFocusFrames?: () => void }
    ).flushTaskFocusFrames = () => {
      for (const callback of callbacks) callback(performance.now());
    };
    return callbacks.length;
  });
  expect(frames).toBeGreaterThan(0);
  await filesWindow(page).dispatchEvent('pointerdown');
  await expect(editor).toBeEditable();
  await editor.focus();
  await expect(editor).toBeFocused();
  await page.evaluate(() => {
    const scope = window as Window & { flushTaskFocusFrames?: () => void };
    scope.flushTaskFocusFrames?.();
    delete scope.flushTaskFocusFrames;
  });
  await expect(editor).toBeFocused();
  await expect(
    panel.getByRole('navigation', { name: 'Project tasks' }),
  ).not.toBeFocused();
});

test('accepted work opens its results and New Task restores the command draft', async ({
  page,
}, testInfo) => {
  const state = await fixture(page);
  await openTasks(page);
  const panel = tasksWindow(page);
  const command = panel.getByRole('textbox', {
    name: 'Shell command',
    exact: true,
  });
  await command.fill('npm test && npm run build');
  for (const label of [
    'Directory in project',
    'Timeout (seconds)',
    'CPU limit',
    'Memory limit (MiB)',
    'Process limit',
    'Log limit (KiB)',
  ])
    await expect(panel.getByLabel(label, { exact: true })).toBeHidden();
  await panel.getByText('Execution options', { exact: true }).click();
  await panel.getByLabel('Directory in project', { exact: true }).fill('web');
  await panel.getByLabel('Timeout (seconds)', { exact: true }).fill('1200');
  await panel.getByLabel('CPU limit', { exact: true }).fill('2');
  await panel.getByLabel('Memory limit (MiB)', { exact: true }).fill('768');
  await panel.getByLabel('Process limit', { exact: true }).fill('96');
  await panel.getByLabel('Log limit (KiB)', { exact: true }).fill('2048');
  const environment = panel.getByText('Execution environment', { exact: true });
  await environment.click();
  const identities = environment.locator('..');
  for (const identity of [
    binding.hostId,
    binding.projectId,
    binding.volumeId,
    binding.machineId,
    binding.bootId,
    binding.instanceId,
  ])
    await expect(identities).toContainText(identity);
  await panel.getByText('Execution options', { exact: true }).click();
  const submit = panel.getByRole('button', { name: 'Run in VM', exact: true });
  await expect(submit).toBeEnabled();
  const composerScreenshot = testInfo.outputPath('vm-task-composer.png');
  await panel.screenshot({ path: composerScreenshot });
  await testInfo.attach('VM task composer', {
    path: composerScreenshot,
    contentType: 'image/png',
  });
  await submit.click();
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  await expect(command).toBeHidden();
  await expect(
    panel.getByRole('button', { name: 'Cancel Attempt', exact: true }),
  ).toBeInViewport();
  expect(state.submissions).toHaveLength(1);
  expect(state.submissions[0].spec).toMatchObject({
    argv: ['/bin/sh', '-lc', 'npm test && npm run build'],
    directory: 'web',
    limits: {
      timeoutSeconds: 1200,
      cpus: 2,
      memoryMiB: 768,
      maxProcesses: 96,
      maxLogBytes: 2048 * 1024,
    },
  });
  await panel.getByRole('button', { name: 'New Task', exact: true }).click();
  await expect(command).toBeVisible();
  await expect(command).toHaveValue('npm test && npm run build');
  await panel.getByText('Execution options', { exact: true }).click();
  await expect(
    panel.getByLabel('Directory in project', { exact: true }),
  ).toHaveValue('web');
  await expect(
    panel.getByLabel('Timeout (seconds)', { exact: true }),
  ).toHaveValue('1200');
  await expect(
    panel.getByLabel('Memory limit (MiB)', { exact: true }),
  ).toHaveValue('768');
  await command.fill('npm run lint');
  await panel.getByRole('button', { name: 'New Task', exact: true }).click();
  await expect(command).toBeHidden();
  await panel.getByRole('button', { name: 'New Task', exact: true }).click();
  await expect(command).toHaveValue('npm run lint');
  expect(state.submissions).toHaveLength(1);
});

test('narrow task results keep output and cancellation reachable with a way back to history', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page, [
    result('first', 'npm test'),
    result('second', 'npm run build'),
  ]);
  await openTasks(page);
  const panel = tasksWindow(page);
  await selectTask(page, /npm test/);
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  await expect(
    panel.getByRole('navigation', { name: 'Project tasks' }),
  ).toBeHidden();
  const cancel = panel.getByRole('button', {
    name: 'Cancel Attempt',
    exact: true,
  });
  const back = panel.getByRole('button', {
    name: 'Back to Tasks',
    exact: true,
  });
  await expect(cancel).toBeInViewport();
  await expect(back).toBeInViewport();
  const screenshot = testInfo.outputPath('vm-task-narrow-results.png');
  await panel.screenshot({ path: screenshot });
  await testInfo.attach('VM task narrow results', {
    path: screenshot,
    contentType: 'image/png',
  });
  await back.click();
  const navigation = panel.getByRole('navigation', {
    name: 'Project tasks',
  });
  await expect(navigation).toBeVisible();
  await expect(navigation).toBeFocused();
  await navigation.getByRole('button', { name: /npm run build/ }).click();
  await expectSelectedAttempt(panel, 'second-attempt-1');
  await expect(cancel).toBeInViewport();
  const bounds = await cancel.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);

  await page.setViewportSize({ width: 318, height: 420 });
  const surface = panel.locator('.vm-project-tasks');
  await expect
    .poll(() => surface.evaluate((element) => element.clientWidth))
    .toBeLessThanOrEqual(310);
  expect(
    await surface.evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    ),
  ).toBeLessThanOrEqual(1);

  async function expectContainedContent() {
    const bounds = (await surface.boundingBox())!;
    const overflowing = await surface.locator('*:visible').evaluateAll(
      (elements, bounds) =>
        elements
          .map((item) => ({
            element: `${item.tagName}.${item.className}`,
            left: item.getBoundingClientRect().left,
            right: item.getBoundingClientRect().right,
          }))
          .filter(
            (item) =>
              item.left < bounds.x - 1 ||
              item.right > bounds.x + bounds.width + 1,
          ),
      bounds,
    );
    expect(overflowing).toEqual([]);
  }

  await expectContainedContent();
  const details = panel.getByText('Execution details', { exact: true });
  await details.click();
  await expectContainedContent();
  await details.click();
  await expectSelectedAttempt(panel, 'second-attempt-1');
  await cancel.scrollIntoViewIfNeeded();
  await cancel.focus();
  await expect(cancel).toBeFocused();
  await expect(cancel).toBeInViewport();
  await page.keyboard.press('Tab');
  const logs = panel.getByLabel('Task output');
  await expect(logs).toBeFocused();
  await page.keyboard.press('Tab');
  const latest = panel.getByRole('button', { name: 'Latest', exact: true });
  await expect(latest).toBeFocused();
  await latest.scrollIntoViewIfNeeded();
  await expect(latest).toBeInViewport();
  const compactScreenshot = testInfo.outputPath('vm-task-compact-results.png');
  await panel.screenshot({ path: compactScreenshot });
  await testInfo.attach('VM task compact results', {
    path: compactScreenshot,
    contentType: 'image/png',
  });
  await expect(back).toBeInViewport();
  await back.focus();
  await expect(back).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(navigation).toBeVisible();
  await expect(navigation).toBeFocused();
});

test('identical commands have distinct history labels and refreshing keeps their order', async ({
  page,
}) => {
  const older = result('older001', 'npm test');
  const newer = result('newer002', 'npm test');
  older.task.createdAt = older.attempt.createdAt = '2026-10-20T08:00:00Z';
  newer.task.createdAt = newer.attempt.createdAt = '2026-10-20T09:00:00Z';
  await fixture(page, [older, newer]);
  await openTasks(page);
  const panel = tasksWindow(page);
  const back = panel.getByRole('button', {
    name: 'Back to Tasks',
    exact: true,
  });
  const navigation = panel.getByRole('navigation', {
    name: 'Project tasks',
    includeHidden: true,
  });
  const rows = navigation.locator('button');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('older001');
  await expect(rows.nth(1)).toContainText('newer002');
  // Loading the first task list makes the compact Back action available.
  // Decide which pane to open only after that response has populated the rows.
  if (await back.isVisible()) await back.click();
  await expect(navigation).toBeVisible();
  await rows.nth(0).click();
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  older.attempt.status = 'failed';
  older.attempt.reason = 'The test command failed.';
  await panel.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(rows.filter({ hasText: 'older001' })).toContainText('failed');
  await expect(rows.nth(0)).toContainText('older001');
  await expect(rows.nth(0)).toContainText('failed');
  await expect(rows.nth(1)).toContainText('newer002');
  await expectSelectedAttempt(panel, older.attempt.id);
});

test('large task logs page to the final result and Latest follows running output as plain text', async ({
  page,
}) => {
  const item = result('build', 'npm run build');
  const initial =
    'FIRST BUILD LINE\n' +
    'Compiling project modules and dependencies.\n'.repeat(9000) +
    'CURRENT BUILD TAIL\n';
  const finalLine =
    'FINAL ERROR: the production build failed\n<script>window.longTaskLogExecuted=true</script>\n';
  const state = await fixture(page, [item], { logText: initial });
  await openTasks(page);
  const panel = tasksWindow(page);
  await selectTask(page, /npm run build/);
  const logs = panel.getByLabel('Task output');
  await expect(logs).toContainText('FIRST BUILD LINE');
  await expect(logs).not.toContainText('CURRENT BUILD TAIL');
  await panel.getByRole('button', { name: 'Latest', exact: true }).click();
  await expect(logs).toContainText('CURRENT BUILD TAIL');
  await expect
    .poll(() => logs.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  const nextOutput = initial + 'NEW BUILD PROGRESS\n';
  state.setOutput(item.task.id, nextOutput);
  await panel.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(logs).toContainText('NEW BUILD PROGRESS');
  await panel.getByRole('button', { name: 'First', exact: true }).click();
  await expect(logs).toContainText('FIRST BUILD LINE');
  await expect
    .poll(() => logs.evaluate((element) => element.scrollTop))
    .toBe(0);
  await logs.evaluate((element) => {
    element.scrollTop = 120;
  });
  const earlierPageScroll = await logs.evaluate((element) => element.scrollTop);
  expect(earlierPageScroll).toBeGreaterThan(0);
  state.setOutput(
    item.task.id,
    nextOutput.replace('FIRST BUILD LINE', 'FIRST BUILD LINE REFRESHED') +
      finalLine,
  );
  item.attempt.status = 'failed';
  item.attempt.exitCode = 1;
  await panel.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(
    panel.getByRole('region', { name: 'Task results', exact: true }),
  ).toContainText('failed');
  await expect(logs).toContainText('FIRST BUILD LINE REFRESHED');
  await expect
    .poll(() => logs.evaluate((element) => element.scrollTop))
    .toBeCloseTo(earlierPageScroll, 0);
  await expect(logs).not.toContainText('FINAL ERROR');
  await panel.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(logs).not.toContainText('FIRST BUILD LINE');
  await expect(logs).not.toContainText('FINAL ERROR');
  await panel.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(logs).toContainText('FIRST BUILD LINE');
  await panel.getByRole('button', { name: 'Latest', exact: true }).click();
  await expect(logs).toContainText(finalLine.trim());
  expect(
    Buffer.byteLength((await logs.textContent()) || ''),
  ).toBeLessThanOrEqual(128 * 1024);
  expect(state.logRequests.every((request) => request.limit <= 65536)).toBe(
    true,
  );
  expect(
    state.logRequests.some((request) => request.offset >= 128 * 1024),
  ).toBe(true);
  expect(
    await page.evaluate(
      () =>
        (window as typeof window & { longTaskLogExecuted?: boolean })
          .longTaskLogExecuted,
    ),
  ).toBeUndefined();
});

test('Latest toggles following a short running log without showing paging controls', async ({
  page,
}) => {
  await fixture(page, [result('short-log', 'npm test')]);
  await openTasks(page);
  const panel = tasksWindow(page);
  await selectTask(page, /npm test/);
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  const latest = panel.getByRole('button', { name: 'Latest', exact: true });
  for (const name of ['First', 'Previous', 'Next'])
    await expect(panel.getByRole('button', { name, exact: true })).toHaveCount(
      0,
    );
  await latest.click();
  await expect(latest).toHaveAttribute('aria-pressed', 'true');
  await latest.click();
  await expect(latest).toHaveAttribute('aria-pressed', 'false');
  await expect(panel.getByLabel('Task output')).toHaveText(output);
});

test('an unavailable output page keeps the displayed page and can return to its cached start', async ({
  page,
}) => {
  const logText =
    'FIRST RETAINED PAGE\n' +
    'Compiler output.\n'.repeat(12000) +
    'SECOND PAGE END\n';
  const state = await fixture(page, [result('large-log', 'npm run build')], {
    logText,
  });
  await openTasks(page);
  const panel = tasksWindow(page);
  await selectTask(page, /npm run build/);
  const logs = panel.getByLabel('Task output');
  await expect(logs).toContainText('FIRST RETAINED PAGE');
  const retained = await logs.textContent();
  state.offline();
  await panel.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText(
    'Task controller unavailable.',
  );
  await expect(logs).toHaveText(retained!);
  await expect(
    panel.getByText('Requested page unavailable', { exact: false }),
  ).toBeVisible();
  await panel.getByText('Execution details', { exact: true }).click();
  await expect(panel.getByText(/Bytes 0–131072 of /)).toBeVisible();
  await panel.getByText('Execution details', { exact: true }).click();
  await panel.getByRole('button', { name: 'First', exact: true }).click();
  await expect(logs).toHaveText(retained!);
  await expect(
    panel.getByText('Requested page unavailable', { exact: false }),
  ).toHaveCount(0);
  state.online();
  await panel.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(logs).toContainText('SECOND PAGE END');
  await expect(logs).not.toContainText('FIRST RETAINED PAGE');
});

test('cancellation identifies its command and keeps a failed request visible beside retained output', async ({
  page,
}) => {
  const command = 'npm run build -- --target=production';
  const item = result('build', command);
  const state = await fixture(page, [item]);
  state.failCancellation();
  await openTasks(page);
  const panel = tasksWindow(page);
  await selectTask(page, command);
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  await panel
    .getByRole('button', { name: 'Cancel Attempt', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Cancel attempt 1?' });
  await expect(dialog).toContainText(command);
  await dialog
    .getByRole('button', { name: 'Cancel Attempt', exact: true })
    .click();
  const error = panel.getByRole('alert').filter({
    hasText: 'Cancellation could not reach the original VM.',
  });
  await expect(error).toBeInViewport();
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  expect(item.attempt.status).toBe('running');
  expect(state.cancellations).toEqual([
    { taskId: 'build', attemptId: 'build-attempt-1', binding },
  ]);
});
