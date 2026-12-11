import { expectEditorText } from '../helpers/code-editor-helpers';
import {
  expect,
  menuItem,
  persistedLayout,
  switchWorkspace,
  test,
} from '../helpers/helpers';
import {
  binding,
  expectSelectedAttempt,
  fixture,
  openTasks,
  output,
  result,
  selectTask,
  taskWindowId,
  tasksWindow,
} from '../helpers/vm-project-tasks-helpers';

test('task workspace comparison shows a realistic build and a new command', async ({
  page,
}, testInfo) => {
  const build = result('build4b9c', 'pnpm run build');
  const tests = result('tests8d2a', 'pnpm test', 'succeeded');
  build.task.createdAt = build.attempt.createdAt = '2026-10-20T09:42:00Z';
  tests.task.createdAt = tests.attempt.createdAt = '2026-10-20T09:38:00Z';
  tests.attempt.exitCode = 0;
  const buildOutput = [
    '> task-repository@1.0.0 build /workspace/repo',
    '> tsc -b && vite build',
    '',
    'vite v7.2.0 building client environment for production...',
    'transforming...',
    '✓ 248 modules transformed.',
    'rendering chunks...',
    'computing gzip size...',
    'dist/index.html                   0.48 kB │ gzip:  0.31 kB',
    'dist/assets/index-4ba93c.css      14.62 kB │ gzip:  3.54 kB',
    'dist/assets/index-7ad08f.js      186.43 kB │ gzip: 58.21 kB',
    '',
    'Checking generated assets...',
  ].join('\n');
  await fixture(page, [build, tests], { logText: buildOutput });
  await openTasks(page);
  const panel = tasksWindow(page);
  await selectTask(page, 'pnpm run build');
  await expect(panel.getByLabel('Task output')).toHaveText(buildOutput);
  const overview = testInfo.outputPath('vm-task-overview.png');
  await panel.screenshot({ path: overview });
  await testInfo.attach('VM task overview comparison', {
    path: overview,
    contentType: 'image/png',
  });
  await panel.getByRole('button', { name: 'New Task', exact: true }).click();
  await panel
    .getByRole('textbox', { name: 'Shell command', exact: true })
    .fill('pnpm install --frozen-lockfile && pnpm test');
  const composer = testInfo.outputPath('vm-task-compose.png');
  await panel.screenshot({ path: composer });
  await testInfo.attach('VM task composer comparison', {
    path: composer,
    contentType: 'image/png',
  });
});

test('task overview keeps secondary actions and detailed output metadata out of the main workflow', async ({
  page,
}) => {
  const item = result('compact-build', 'pnpm run build');
  const state = await fixture(page, [item]);
  const editor = await openTasks(page);
  const panel = tasksWindow(page);
  await selectTask(page, /pnpm run build/);
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  await expect(panel.getByLabel('Attempt status', { exact: true })).toHaveText(
    'running · Attempt 1',
  );
  await expect(
    panel.getByRole('combobox', { name: 'Attempt', exact: true }),
  ).toHaveCount(0);
  for (const name of ['First', 'Previous', 'Next'])
    await expect(panel.getByRole('button', { name, exact: true })).toHaveCount(
      0,
    );
  await expect(
    panel.getByRole('button', { name: 'Latest', exact: true }),
  ).toBeVisible();
  await expect(panel.getByText(/^Bytes /)).toBeHidden();
  await expect(
    panel.getByRole('button', { name: 'Project Files', exact: true }),
  ).toHaveCount(0);
  await expect(
    panel.getByRole('button', { name: 'Reconnect VM', exact: true }),
  ).toHaveCount(0);
  const more = panel.getByRole('button', {
    name: 'More task actions',
    exact: true,
  });
  await more.click();
  await expect(menuItem(page, 'Reconnect VM')).toBeVisible();
  await expect(menuItem(page, 'Project Files')).toBeVisible();
  await expect(menuItem(page, 'Task Help')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  const readsBeforeReconnect = state.bindingReads;
  await more.click();
  await menuItem(page, 'Reconnect VM').click();
  await expect.poll(() => state.bindingReads).toBe(readsBeforeReconnect + 1);
  await more.click();
  await menuItem(page, 'Task Help').click();
  const help = page.getByRole('dialog');
  await expect(help).toContainText('/bin/sh -lc');
  await expect(help).toContainText('browser');
  await page.keyboard.press('Escape');
  await expect(help).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.click();
  await menuItem(page, 'Task Help').click();
  await help.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(help).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.click();
  await menuItem(page, 'Project Files').click();
  await expect(editor).toBeVisible();
  await expect(editor).toBeEditable();
  await expectEditorText(editor, 'Keep unsaved file typing');
  await expect(panel).toHaveCount(1);
});

test('a finished single-page attempt shows its result without paging or follow controls', async ({
  page,
}) => {
  const item = result('finished-build', 'pnpm test', 'succeeded');
  item.attempt.exitCode = 0;
  await fixture(page, [item]);
  await openTasks(page);
  const panel = tasksWindow(page);
  await selectTask(page, /pnpm test/);
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  await expect(panel.getByLabel('Attempt status', { exact: true })).toHaveText(
    'succeeded · Attempt 1 · Exit 0',
  );
  for (const name of ['First', 'Previous', 'Next', 'Latest'])
    await expect(panel.getByRole('button', { name, exact: true })).toHaveCount(
      0,
    );
  await expect(
    panel.getByRole('button', { name: 'Retry Task', exact: true }),
  ).toBeVisible();
  await panel.getByText('Execution details', { exact: true }).click();
  await expect(panel.getByText(/^Bytes /)).toContainText(
    `Bytes 0–${Buffer.byteLength(output)} of ${Buffer.byteLength(output)}`,
  );
});

test('project tasks preserve file drafts, submit an exact VM command and recover results after reload', async ({
  page,
  request,
}, testInfo) => {
  const state = await fixture(page, [], { logChunkBytes: 5 });
  const editor = await openTasks(page);
  const panel = tasksWindow(page);
  await panel
    .getByRole('textbox', { name: 'Shell command', exact: true })
    .fill('npm test && npm run build');
  await panel.getByText('Execution options', { exact: true }).click();
  await panel.getByLabel('Memory limit (MiB)', { exact: true }).fill('32');
  await panel.getByRole('button', { name: 'Run in VM', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('Check task limits');
  expect(state.submissions).toHaveLength(0);
  await panel.getByLabel('Memory limit (MiB)', { exact: true }).fill('256');
  await panel.getByText('Execution options', { exact: true }).click();
  await panel.getByRole('button', { name: 'Run in VM', exact: true }).click();
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  await expect(
    panel.getByRole('region', { name: 'Task results', exact: true }),
  ).toBeFocused();
  expect(state.submissions).toEqual([
    expect.objectContaining({
      binding,
      spec: expect.objectContaining({
        argv: ['/bin/sh', '-lc', 'npm test && npm run build'],
        limits: {
          cpus: 1,
          memoryMiB: 256,
          maxProcesses: 64,
          timeoutSeconds: 900,
          maxLogBytes: 1 << 20,
        },
      }),
    }),
  ]);
  await expectEditorText(editor, 'Keep unsaved file typing');
  await expect(editor).not.toBeEditable();
  expect(
    await page.evaluate(
      () =>
        (window as typeof window & { taskLogExecuted?: boolean })
          .taskLogExecuted,
    ),
  ).toBeUndefined();
  const screenshot = testInfo.outputPath('vm-project-tasks.png');
  await panel.screenshot({ path: screenshot });
  await testInfo.attach('VM project tasks', {
    path: screenshot,
    contentType: 'image/png',
  });
  const [accepted] = state.values.values();
  await expect
    .poll(async () =>
      (await persistedLayout(page, request))?.windows.some(
        (item: {
          id: string;
          viewState: { taskId?: string; attemptId?: string };
        }) =>
          item.id === taskWindowId &&
          item.viewState.taskId === accepted.task.id &&
          item.viewState.attemptId === accepted.attempt.id,
      ),
    )
    .toBe(true);
  page.on('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  expect(state.submissions).toHaveLength(1);
});

test('cancellation stops only the selected task while another task continues', async ({
  page,
}) => {
  const first = result('first', 'npm test');
  const second = result('second', 'npm run build');
  const state = await fixture(page, [first, second]);
  await openTasks(page);
  const panel = tasksWindow(page);
  await selectTask(page, /npm run build/);
  await panel
    .getByRole('button', { name: 'Cancel Attempt', exact: true })
    .evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
  await page
    .getByRole('dialog', { name: 'Cancel attempt 1?', exact: true })
    .getByRole('button', { name: 'Cancel Attempt', exact: true })
    .click();
  await expect.poll(() => state.cancellations.length).toBe(1);
  await expect(
    page.getByRole('dialog', { name: 'Cancel attempt 1?', exact: true }),
  ).toHaveCount(0);
  expect(state.cancellations).toEqual([
    { taskId: 'second', attemptId: 'second-attempt-1', binding },
  ]);
  expect(first.attempt.status).toBe('running');
  expect(second.attempt.status).toBe('cancelled');
  await expectSelectedAttempt(panel, 'second-attempt-1');
});

test('a late cancel confirmation cannot target a replacement attempt', async ({
  page,
}) => {
  const item = result('first', 'npm test');
  const state = await fixture(page, [item]);
  await openTasks(page);
  const panel = tasksWindow(page);
  await selectTask(page, /npm test/);
  await panel
    .getByRole('button', { name: 'Cancel Attempt', exact: true })
    .click();
  const original = item.attempt;
  original.status = 'succeeded';
  item.attempt = {
    ...original,
    id: 'replacement-attempt',
    number: 2,
    status: 'running',
    binding: { ...binding, bootId: 'replacement-boot' },
  };
  item.attempts.push(item.attempt);
  item.task.currentAttemptId = item.attempt.id;
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Cancel Attempt', exact: true })
    .click();
  await expect.poll(() => state.cancellations.length).toBe(1);
  expect(state.cancellations).toEqual([
    { taskId: 'first', attemptId: original.id, binding },
  ]);
  expect(item.attempt.status).toBe('running');
  expect(original.status).toBe('succeeded');
  await expectSelectedAttempt(panel, original.id);
});

test('task polling pauses when hidden and keeps cached logs after connection and host failures', async ({
  page,
}) => {
  const state = await fixture(page, [result('first', 'npm test')]);
  await openTasks(page);
  const panel = tasksWindow(page);
  await selectTask(page, /npm test/);
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  await panel.getByRole('button', { name: 'New Task', exact: true }).click();
  const command = panel.getByRole('textbox', {
    name: 'Shell command',
    exact: true,
  });
  await command.fill('Preserve the next command draft');
  await command.evaluate((element) =>
    (element as HTMLTextAreaElement).setSelectionRange(5, 13),
  );
  const composer = panel.getByRole('form', { name: 'New task', exact: true });
  await composer.getByText('Execution options', { exact: true }).click();
  await composer.getByText('Execution environment', { exact: true }).click();
  await composer.evaluate((element) => {
    element.scrollTop = 80;
  });
  const scrollTop = await composer.evaluate((element) => element.scrollTop);
  expect(scrollTop).toBeGreaterThan(0);
  await switchWorkspace(page, 2);
  const hiddenReads = state.reads;
  await page.waitForTimeout(2300);
  expect(state.reads).toBe(hiddenReads);
  await switchWorkspace(page, 1);
  await expect(command).toHaveValue('Preserve the next command draft');
  expect(
    await command.evaluate((element) => [
      (element as HTMLTextAreaElement).selectionStart,
      (element as HTMLTextAreaElement).selectionEnd,
    ]),
  ).toEqual([5, 13]);
  await expect
    .poll(() => composer.evaluate((element) => element.scrollTop))
    .toBeCloseTo(scrollTop, 0);
  await panel.getByRole('button', { name: 'New Task', exact: true }).click();
  state.offline();
  await panel.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText(
    'Task controller unavailable',
  );
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  await expect(
    panel.getByText('Last known task data.', { exact: false }),
  ).toBeVisible();
  state.online();
  state.changeHost();
  await panel.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('The VM host changed');
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  expect(state.queriedHosts.every((id) => id === binding.hostId)).toBe(true);
});

test('a lost submission response survives a hidden task window reload and recovers once', async ({
  page,
  request,
  hasTouch,
}) => {
  const state = await fixture(page);
  await openTasks(page, { fileDraft: false });
  const panel = tasksWindow(page);
  state.loseSubmission();
  await panel
    .getByRole('textbox', { name: 'Shell command', exact: true })
    .fill('npm ci');
  await panel.getByRole('button', { name: 'Run in VM', exact: true }).click();
  await expect(
    panel.getByRole('button', { name: 'Recover Submission', exact: true }),
  ).toBeEnabled();
  await switchWorkspace(page, 2, hasTouch);
  await expect
    .poll(async () => {
      const layout = await persistedLayout(page, request);
      return (
        layout?.currentWorkspaceId === layout?.workspaces[1]?.id &&
        layout?.windows.some((item: { id: string }) => item.id === taskWindowId)
      );
    })
    .toBe(true);
  const loaded = state.bindingReads;
  page.once('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await expect(panel).toHaveCount(1);
  await expect(panel).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      }),
    )
    .toBe(true);
  expect(state.bindingReads).toBe(loaded);
  await switchWorkspace(page, 1, hasTouch);
  await panel
    .getByRole('button', { name: 'Recover Submission', exact: true })
    .click();
  await expect(panel.getByLabel('Task output')).toHaveText(output);
  expect(state.submissions).toHaveLength(1);
  expect(state.values.size).toBe(1);
  expect(state.submissions[0].binding).toEqual(binding);
});

test('a pending dismissal keeps a newer submission record', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page);
  await openTasks(page);
  const panel = tasksWindow(page);
  state.loseSubmission();
  await panel
    .getByRole('textbox', { name: 'Shell command', exact: true })
    .fill('npm ci');
  await panel.getByRole('button', { name: 'Run in VM', exact: true }).click();
  await panel
    .getByRole('button', { name: 'Dismiss Recovery', exact: true })
    .click();
  const dialog = page.getByRole('dialog', {
    name: 'Dismiss submission recovery?',
    exact: true,
  });
  await expect(dialog).toBeVisible();
  const { key, raw } = await page.evaluate(() => {
    const key = Object.keys(sessionStorage).find((name) =>
      name.startsWith('["axv-vm-task-submission",'),
    )!;
    const previous = JSON.parse(sessionStorage.getItem(key)!);
    const raw = JSON.stringify({
      ...previous,
      requestId: 'later-task-submission',
      spec: { ...previous.spec, argv: ['/bin/sh', '-lc', 'npm run check'] },
    });
    sessionStorage.setItem(key, raw);
    return { key, raw };
  });
  await dialog.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), key)).toBe(
    raw,
  );
  const recovery = panel.getByRole('region', {
    name: 'Unconfirmed task submission',
  });
  await recovery.getByText('Submission details', { exact: true }).click();
  await expect(recovery).toContainText('later-task-submission');
  await expect(recovery).toContainText('npm run check');
  const recover = recovery.getByRole('button', {
    name: 'Recover Submission',
    exact: true,
  });
  await expect(recover).toBeEnabled();
  await expect(recover).toBeInViewport({ ratio: 0.95 });
  await expect(
    panel.getByRole('textbox', { name: 'Shell command', exact: true }),
  ).toHaveValue('npm ci');
  expect(state.submissions).toHaveLength(1);
});
