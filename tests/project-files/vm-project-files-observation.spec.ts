import {
  codeEditor,
  copyEditorText,
  editVMFile,
  expectEditorText,
  replaceEditorText,
} from '../helpers/code-editor-helpers';
import {
  actionMenu,
  expect,
  menuItem,
  persistedLayout,
  switchWorkspace,
  test,
} from '../helpers/helpers';
import {
  blocksTabClose,
  browser,
  browserId,
  fileUpdates,
  fixture,
  launcher,
  openProject,
  originalBinding,
  project,
} from '../helpers/vm-project-files-helpers';

test('code editing keeps undo history and saves exact text against the newest acknowledged hash', async ({
  page,
}) => {
  const source = 'const answer = 41;\n// 草稿 🚀\n';
  const state = await fixture(page, true, source);
  await page.route('**/api/project-previews/**', (route) =>
    route.fulfill({
      json: {
        instanceId: 'editor-preview-instance',
        supported: true,
        previews: [],
      },
    }),
  );
  const text = await openProject(page, source);
  await editVMFile(browser(page));
  expect(await copyEditorText(text)).toBe(source);
  await text.press('ArrowLeft');
  await text.press('End');
  await text.press('ArrowLeft');
  await text.pressSequentially(' + 1');
  const firstEdit = 'const answer = 41 + 1;\n// 草稿 🚀\n';
  await expectEditorText(text, firstEdit);
  await browser(page)
    .getByRole('tab', { name: 'Previews', exact: true })
    .click();
  await expectEditorText(text, firstEdit);
  await text.evaluate((element) => (element as HTMLElement).focus());
  await expect(text).not.toBeFocused();
  await browser(page).getByRole('tab', { name: 'Files', exact: true }).click();
  await text.focus();
  await text.press('ControlOrMeta+z');
  await expectEditorText(text, source);
  await text.press('End');
  await text.press('ArrowLeft');
  await text.pressSequentially(' + 1');
  await expectEditorText(text, firstEdit);
  await text.press('ControlOrMeta+s');
  await expect.poll(() => state.writes.length).toBe(1);
  await expect(
    browser(page)
      .locator('.project-preview-heading')
      .getByRole('button', { name: 'Done', exact: true }),
  ).toBeVisible();
  expect(state.writes[0]).toEqual({
    binding: originalBinding,
    path: 'main.ts',
    content: firstEdit,
    expectedSha256: 'original-sha256',
  });
  expect(await copyEditorText(text)).toBe(firstEdit);
  await text.press('ArrowRight');
  await text.pressSequentially('// next edit');
  const secondEdit = `${firstEdit}// next edit`;
  await expectEditorText(text, secondEdit);
  await text.press('ControlOrMeta+s');
  await expect.poll(() => state.writes.length).toBe(2);
  await expect(
    browser(page)
      .locator('.project-preview-heading')
      .getByRole('button', { name: 'Done', exact: true }),
  ).toBeVisible();
  expect(state.writes[1]).toEqual({
    binding: originalBinding,
    path: 'main.ts',
    content: secondEdit,
    expectedSha256: 'saved-sha256-1',
  });
  await text.press('ControlOrMeta+z');
  await expectEditorText(text, firstEdit);
  await text.press('ControlOrMeta+s');
  await expect.poll(() => state.writes.length).toBe(3);
  expect(state.writes[2]).toEqual({
    binding: originalBinding,
    path: 'main.ts',
    content: firstEdit,
    expectedSha256: 'saved-sha256-2',
  });
});

test('opening another file starts independent undo history after an explicit draft discard', async ({
  page,
  isMobile,
}) => {
  const state = await fixture(page);
  const other = 'const other = "B-only";\n';
  await page.route('**/api/compute/projects/*/files/list', async (route) => {
    return route.fulfill({
      json: {
        project,
        binding: originalBinding,
        entries: ['main.ts', 'other.ts'].map((path) => ({
          name: path,
          path,
          kind: 'file',
          size: 32,
          modifiedAt: project.createdAt,
        })),
      },
    });
  });
  await page.route('**/api/compute/projects/*/files/read', async (route) => {
    const data = route.request().postDataJSON();
    if (data.path !== 'other.ts') return route.fallback();
    return route.fulfill({
      json: {
        project,
        binding: originalBinding,
        path: data.path,
        content: other,
        sha256: 'other-file-sha256',
        size: other.length,
        modifiedAt: project.createdAt,
      },
    });
  });
  const text = await openProject(page);
  await editVMFile(browser(page));
  await text.focus();
  await text.press('ControlOrMeta+a');
  await text.press('ArrowRight');
  await page.keyboard.insertText('A-only draft');
  await expectEditorText(text, 'Original VM file\nA-only draft');
  if (isMobile)
    await browser(page)
      .getByRole('button', { name: 'Back', exact: true })
      .click();
  await browser(page)
    .getByRole('button', { name: 'other.ts', exact: true })
    .click();
  const discard = page.getByRole('dialog', {
    name: 'Discard unsaved changes?',
    exact: true,
  });
  await expect(discard).toBeVisible();
  await discard.getByRole('button', { name: 'Discard', exact: true }).click();
  await expectEditorText(text, other);
  await editVMFile(browser(page));
  await text.focus();
  await text.press('ControlOrMeta+z');
  await expectEditorText(text, other);
  expect(await copyEditorText(text)).toBe(other);
  await expect(
    browser(page).getByRole('button', { name: 'Save', exact: true }),
  ).toBeDisabled();
  expect(state.writes).toHaveLength(0);
});

test('an unavailable editor keeps CRLF source read-only until a reload restores editing', async ({
  page,
  request,
}) => {
  const source = 'const answer = 41;\r\n// Keep these CRLF separators.\r\n';
  const displayed = 'const answer = 41;\n// Keep these CRLF separators.\n';
  const state = await fixture(page, true, source);
  const chunk = '**/assets/CodeEditor-*.js';
  await page.route(chunk, (route) => route.abort('failed'));
  const projects = await launcher(page);
  await projects.getByRole('button', { name: /^VM repository ·/ }).click();
  await browser(page)
    .getByRole('button', { name: 'main.ts', exact: true })
    .click();
  const text = codeEditor(browser(page));
  await expect(browser(page).getByRole('alert')).toContainText(
    'Code editor unavailable. Text is read-only; reload AXV to retry.',
  );
  await expect(text).toHaveJSProperty('readOnly', true);
  await expect(text).not.toBeEditable();
  await expect(text).toHaveValue(displayed);
  await text.focus();
  await text.press('ControlOrMeta+a');
  await expect(text).toHaveJSProperty('selectionStart', 0);
  await expect(text).toHaveJSProperty('selectionEnd', displayed.length);
  await text.evaluate((element) => {
    element.addEventListener('paste', (event) => {
      element.setAttribute(
        'data-test-pasted-text',
        (event as ClipboardEvent).clipboardData?.getData('text/plain') || '',
      );
    });
  });
  await text.press('ControlOrMeta+c');
  await text.press('ControlOrMeta+v');
  await expect(text).toHaveAttribute('data-test-pasted-text', displayed);
  await text.pressSequentially('MUST_NOT_CHANGE_SOURCE');
  await expect(text).toHaveValue(displayed);
  await expect(
    browser(page).getByRole('button', { name: 'Save', exact: true }),
  ).toHaveCount(0);
  expect(state.writes).toHaveLength(0);
  expect(await blocksTabClose(page)).toBe(false);
  await expect
    .poll(async () =>
      (await persistedLayout(page, request))?.windows.some(
        (item: { id: string; viewState?: { file?: string } }) =>
          item.id === browserId && item.viewState?.file === 'main.ts',
      ),
    )
    .toBe(true);
  await page.unroute(chunk);
  await page.reload();
  await expectEditorText(text, displayed);
  await editVMFile(browser(page));
  await expect(text).toBeEditable();
  await text.focus();
  await text.press('ControlOrMeta+Home');
  await text.press('End');
  await text.press('ArrowLeft');
  await text.pressSequentially(' + 1');
  await text.press('ControlOrMeta+s');
  await expect.poll(() => state.writes.length).toBe(1);
  expect(state.writes[0]).toEqual({
    binding: originalBinding,
    path: 'main.ts',
    content: 'const answer = 41 + 1;\r\n// Keep these CRLF separators.\r\n',
    expectedSha256: 'original-sha256',
  });
});

test('an invalid new-file name keeps its error visible without blocking clean file observation', async ({
  page,
  isMobile,
}) => {
  const state = await fixture(page);
  const text = await openProject(page);
  await actionMenu(
    page,
    browser(page),
    'More VM project actions',
    'New File',
    isMobile,
  );
  const dialog = page.getByRole('dialog');
  await dialog
    .getByRole('textbox', { name: 'Name', exact: true })
    .fill('bad/name');
  await dialog.getByRole('button', { name: 'OK', exact: true }).click();
  const error = browser(page).getByRole('alert');
  await expect(error).toContainText('Enter a single file or folder name.');
  await expectEditorText(text, 'Original VM file\n');
  expect(state.writes).toEqual([]);
  state.externalWrite(
    'Agent update after an unrelated create error\n',
    'agent-sha',
  );
  await expectEditorText(
    text,
    'Agent update after an unrelated create error\n',
  );
  await expect(error).toContainText('Enter a single file or folder name.');
  await expect(text).not.toBeEditable();
  await expect(
    browser(page).getByRole('button', { name: 'Save', exact: true }),
  ).toHaveCount(0);
  expect(state.bindingRequests).toBe(1);
  expect(state.writes).toEqual([]);
  for (const { binding, path } of state.reads) {
    expect(binding).toEqual(originalBinding);
    expect(path).toBe('main.ts');
  }
});

test('observing an external change preserves the draft recovery and original save expectation', async ({
  page,
}) => {
  const state = await fixture(page);
  const text = await openProject(page);
  await editVMFile(browser(page));
  await replaceEditorText(text, 'Keep this exact manual draft\n');
  const recovery = await page.evaluate(() =>
    Object.entries(sessionStorage).find(([key]) =>
      key.includes('axv-vm-project-draft'),
    ),
  );
  expect(recovery).toBeDefined();
  state.externalWrite('Agent changed this file\n', 'agent-change-sha256');
  await expect(fileUpdates(page)).toContainText(
    'File changed in VM. Draft kept.',
  );
  await expectEditorText(text, 'Keep this exact manual draft\n');
  expect(
    await page.evaluate(([key]) => sessionStorage.getItem(key), recovery!),
  ).toBe(recovery![1]);
  await browser(page)
    .getByRole('button', { name: 'Save', exact: true })
    .click();
  await expect(browser(page).getByRole('alert')).toContainText(
    'The file changed since it was read.',
  );
  await expect(fileUpdates(page)).toHaveCount(0);
  expect(state.writes).toEqual([
    {
      binding: originalBinding,
      path: 'main.ts',
      content: 'Keep this exact manual draft\n',
      expectedSha256: 'original-sha256',
    },
  ]);
  await expectEditorText(text, 'Keep this exact manual draft\n');
  expect(
    await page.evaluate(([key]) => sessionStorage.getItem(key), recovery!),
  ).toBe(recovery![1]);
  expect(await blocksTabClose(page)).toBe(true);
  expect(state.file('main.ts')).toEqual({
    content: 'Agent changed this file\n',
    sha256: 'agent-change-sha256',
  });

  state.failReads(
    503,
    'file_unavailable',
    'Guest read failed after the save conflict.',
  );
  await expect(fileUpdates(page)).toContainText(
    'Guest read failed after the save conflict.',
  );
  await expect(browser(page).getByRole('alert')).toContainText(
    'The file changed since it was read.',
  );
  await expectEditorText(text, 'Keep this exact manual draft\n');
  expect(
    await page.evaluate(([key]) => sessionStorage.getItem(key), recovery!),
  ).toBe(recovery![1]);

  state.setStale();
  await expect(fileUpdates(page)).toContainText(
    'The VM project binding changed.',
  );
  await expect(browser(page).getByRole('alert')).toContainText(
    'The file changed since it was read.',
  );
  await browser(page)
    .getByRole('button', { name: 'Reconnect', exact: true })
    .click();
  await page
    .getByRole('dialog', { name: 'Discard unsaved changes?', exact: true })
    .getByRole('button', { name: 'Cancel', exact: true })
    .click();
  await expectEditorText(text, 'Keep this exact manual draft\n');
  expect(state.bindingRequests).toBe(1);
  expect(state.writes).toHaveLength(1);
  expect(state.file('main.ts')).toEqual({
    content: 'Agent changed this file\n',
    sha256: 'agent-change-sha256',
  });
  expect(
    await page.evaluate(([key]) => sessionStorage.getItem(key), recovery!),
  ).toBe(recovery![1]);
});

test('a delayed observation cannot overwrite typing that began after the read started', async ({
  page,
}) => {
  const state = await fixture(page);
  const text = await openProject(page);
  state.externalWrite(
    'Agent result captured by a slow read\n',
    'slow-agent-sha',
  );
  const delayed = state.delayRead();
  try {
    await delayed.pending;
    const reads = state.reads.length;
    await page.waitForTimeout(2300);
    expect(state.reads).toHaveLength(reads);
    await editVMFile(browser(page));
    await replaceEditorText(text, 'Typing while the old read was pending\n');
    delayed.release();
    await expect(fileUpdates(page)).toContainText(
      'File changed in VM. Draft kept.',
    );
    await expectEditorText(text, 'Typing while the old read was pending\n');
    await browser(page)
      .getByRole('button', { name: 'Save', exact: true })
      .click();
    await expect.poll(() => state.writes.length).toBe(1);
    expect(state.writes[0]).toEqual({
      binding: originalBinding,
      path: 'main.ts',
      content: 'Typing while the old read was pending\n',
      expectedSha256: 'original-sha256',
    });
    await expectEditorText(text, 'Typing while the old read was pending\n');
  } finally {
    delayed.release();
  }
});

test('an observation started before saving cannot replace the acknowledged bytes or hash', async ({
  page,
}) => {
  const state = await fixture(page);
  const text = await openProject(page);
  await editVMFile(browser(page));
  await replaceEditorText(text, 'The snapshot being saved\n');
  const delayed = state.delayRead();
  try {
    await delayed.pending;
    await text.press('ControlOrMeta+s');
    await expect.poll(() => state.writes.length).toBe(1);
    await expect(
      browser(page)
        .locator('.project-preview-heading')
        .getByRole('button', { name: 'Done', exact: true }),
    ).toBeVisible();
    delayed.release();
    await expectEditorText(text, 'The snapshot being saved\n');
    const reads = state.reads.length;
    await expect.poll(() => state.reads.length).toBeGreaterThan(reads);
    await expectEditorText(text, 'The snapshot being saved\n');
    await replaceEditorText(text, 'A later manual adjustment\n');
    await expect(
      browser(page).getByRole('button', { name: 'Save', exact: true }),
    ).toBeEnabled();
    await text.press('ControlOrMeta+s');
    await expect.poll(() => state.writes.length).toBe(2);
    expect(state.writes).toEqual([
      {
        binding: originalBinding,
        path: 'main.ts',
        content: 'The snapshot being saved\n',
        expectedSha256: 'original-sha256',
      },
      {
        binding: originalBinding,
        path: 'main.ts',
        content: 'A later manual adjustment\n',
        expectedSha256: 'saved-sha256-1',
      },
    ]);
  } finally {
    delayed.release();
  }
});

test('file observation pauses off the visible reading pane and resumes without reconnecting', async ({
  page,
  isMobile,
}) => {
  const state = await fixture(page);
  const text = await openProject(page);
  await expect.poll(() => state.reads.length).toBeGreaterThan(1);
  await switchWorkspace(page, 2);
  const hiddenReads = state.reads.length;
  state.externalWrite(
    'Updated while this workspace was hidden\n',
    'hidden-sha',
  );
  await page.waitForTimeout(2300);
  expect(state.reads).toHaveLength(hiddenReads);
  await expectEditorText(text, 'Original VM file\n');
  await switchWorkspace(page, 1);
  await expectEditorText(text, 'Updated while this workspace was hidden\n');
  if (isMobile) {
    await browser(page)
      .getByRole('button', { name: 'Back', exact: true })
      .click();
    const directoryReads = state.reads.length;
    state.externalWrite(
      'Updated while the directory was shown\n',
      'directory-sha',
    );
    await page.waitForTimeout(2300);
    expect(state.reads).toHaveLength(directoryReads);
    await browser(page)
      .getByRole('button', { name: 'main.ts', exact: true })
      .click();
    await expectEditorText(text, 'Updated while the directory was shown\n');
  }
  expect(state.bindingRequests).toBe(1);
  expect(await blocksTabClose(page)).toBe(false);
});

test('Terminal button opens a Guest Terminal using a volume-relative directory', async ({
  page,
}) => {
  await fixture(page);
  await openProject(page);
  const terminalPayloads: Array<Record<string, unknown>> = [];
  await page.route(
    `**/api/compute/machines/${originalBinding.machineId}/guest/terminals`,
    (route) => {
      if (route.request().method() === 'POST') {
        terminalPayloads.push(route.request().postDataJSON());
        return route.fulfill({
          json: {
            id: 'a'.repeat(32),
            machineId: originalBinding.machineId,
            bootId: originalBinding.bootId,
            directory: project.root,
            state: 'running',
            createdAt: '2026-11-27T00:00:00Z',
          },
        });
      }
      return route.fulfill({ json: { terminals: [] } });
    },
  );
  await browser(page)
    .getByRole('button', { name: 'Terminal', exact: true })
    .click();
  await expect.poll(() => terminalPayloads.length).toBe(1);
  expect(terminalPayloads[0]?.directory).toBe(project.root);
});

test('a visible file keeps observing while its VM Inspector window owns focus', async ({
  page,
  isMobile,
}) => {
  test.skip(
    isMobile,
    'Two visible desktop windows exercise independent focus.',
  );
  const state = await fixture(page);
  await page.route('**/api/compute/operations', (route) =>
    route.fulfill({ json: { operations: [] } }),
  );
  const text = await openProject(page);
  await browser(page)
    .getByRole('button', { name: 'VM Inspector', exact: true })
    .click();
  const inspector = page.getByRole('region', {
    name: 'Project VM — Inspector',
    exact: true,
  });
  await expect(inspector).toBeVisible();
  await expect(inspector).toHaveClass(/is-active/);
  await expect(text).toBeVisible();
  state.externalWrite(
    'Agent progress remains visible beside Inspector\n',
    'live-sha',
  );
  await expectEditorText(
    text,
    'Agent progress remains visible beside Inspector\n',
  );
  await expect(inspector).toHaveClass(/is-active/);
  await expect(text).not.toBeFocused();
  for (const { binding } of state.reads)
    expect(binding).toEqual(originalBinding);
  expect(state.writes).toHaveLength(0);
});

test('an observed binding loss stops reads until the user explicitly reconnects', async ({
  page,
}) => {
  const state = await fixture(page);
  const text = await openProject(page);
  state.replaceVM();
  await expect(
    browser(page).getByRole('button', { name: 'Reconnect', exact: true }),
  ).toBeVisible();
  await expectEditorText(text, 'Original VM file\n');
  const rejectedReads = state.reads.length;
  await page.waitForTimeout(2300);
  expect(state.reads).toHaveLength(rejectedReads);
  expect(state.bindingRequests).toBe(1);
  for (const { binding } of state.reads)
    expect(binding).toEqual(originalBinding);
  await browser(page)
    .getByRole('button', { name: 'Reconnect', exact: true })
    .click();
  await expect.poll(() => state.bindingRequests).toBe(2);
  await expectEditorText(text, 'Original VM file\n');
  await expect
    .poll(() => state.reads.at(-1)?.binding.machineId)
    .toBe('replacement-machine');
  expect(state.reads.at(-1)?.binding).toMatchObject({
    machineId: 'replacement-machine',
    bootId: 'replacement-boot',
    instanceId: 'replacement-instance',
    volumeRevision: 6,
  });
});

test('observation failures and deletion retain the displayed code and can retry the original file', async ({
  page,
}) => {
  const state = await fixture(page);
  const text = await openProject(page);
  state.failReads(503, 'file_unavailable', 'Guest read temporarily failed.');
  await expect(fileUpdates(page)).toContainText(
    'Guest read temporarily failed.',
  );
  await expectEditorText(text, 'Original VM file\n');
  state.resumeReads();
  state.externalWrite(
    'Recovered without replacing the binding\n',
    'recovered-sha',
  );
  await browser(page)
    .getByRole('button', { name: 'Retry check', exact: true })
    .click();
  await expectEditorText(text, 'Recovered without replacing the binding\n');
  state.removeFile('main.ts');
  await expect(fileUpdates(page)).toContainText('The file was removed.');
  await expectEditorText(text, 'Recovered without replacing the binding\n');
  state.externalWrite('Recreated by an external process\n', 'recreated-sha');
  await browser(page)
    .getByRole('button', { name: 'Retry check', exact: true })
    .click();
  await expectEditorText(text, 'Recreated by an external process\n');
  expect(state.bindingRequests).toBe(1);
  for (const { binding } of state.reads)
    expect(binding).toEqual(originalBinding);
  expect(state.writes).toHaveLength(0);
});

test('a clean manual editor accepts a new external baseline without restoring obsolete undo history', async ({
  page,
}) => {
  const state = await fixture(page, true, 'export const initial = 1;\n');
  const text = await openProject(page, 'export const initial = 1;\n');
  await editVMFile(browser(page));
  await replaceEditorText(text, 'export const initial = 2;\n');
  await expect(
    browser(page).getByRole('button', { name: 'Save', exact: true }),
  ).toBeEnabled();
  await text.press('ControlOrMeta+s');
  await expect.poll(() => state.writes.length).toBe(1);
  await expect(
    browser(page)
      .locator('.project-preview-heading')
      .getByRole('button', { name: 'Done', exact: true }),
  ).toBeVisible();
  await text.press('ControlOrMeta+f');
  const search = browser(page).getByRole('textbox', {
    name: 'Find',
    exact: true,
  });
  await search.fill('initial');
  state.externalWrite(
    'export const agent = 3;\r\n// Keep CRLF after the external update.\r\n',
    'new-external-baseline-sha',
  );
  const displayed =
    'export const agent = 3;\n// Keep CRLF after the external update.\n';
  await expectEditorText(text, displayed);
  await expect(search).toHaveValue('initial');
  await expect(search).toBeFocused();
  await search.press('Escape');
  await expect(text).toBeEditable();
  await text.focus();
  await text.press('ControlOrMeta+z');
  await expectEditorText(text, displayed);
  await expect(
    browser(page).getByRole('button', { name: 'Save', exact: true }),
  ).toBeDisabled();
  await text.press('ControlOrMeta+Home');
  await text.press('End');
  await text.press('ArrowLeft');
  await text.pressSequentially(' + 1');
  await text.press('ControlOrMeta+s');
  await expect.poll(() => state.writes.length).toBe(2);
  expect(state.writes[1]).toEqual({
    binding: originalBinding,
    path: 'main.ts',
    content:
      'export const agent = 3 + 1;\r\n// Keep CRLF after the external update.\r\n',
    expectedSha256: 'new-external-baseline-sha',
  });
});

test('automatic observation does not replace an unchanged document during native IME composition', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Native IME composition requires CDP.');
  const source = '输：原始内容\n';
  const state = await fixture(page, true, source);
  const text = await openProject(page, source);
  await editVMFile(browser(page));
  await text.focus();
  await text.press('ControlOrMeta+Home');
  await text.press('Shift+ArrowRight');
  const protocol = await page.context().newCDPSession(page);
  try {
    await protocol.send('Input.imeSetComposition', {
      text: '输',
      selectionStart: 1,
      selectionEnd: 1,
    });
    await expectEditorText(text, source);
    state.externalWrite(
      'Agent changed the file during composition\n',
      'ime-sha',
    );
    await page.waitForTimeout(2300);
    await expectEditorText(text, source);
    await protocol.send('Input.insertText', { text: '输' });
    await expectEditorText(text, 'Agent changed the file during composition\n');
    expect(state.writes).toHaveLength(0);
    expect(await blocksTabClose(page)).toBe(false);
  } finally {
    await protocol.detach();
  }
});

test('an unchanged native composition guards replacement and resumes observation after cancellation', async ({
  page,
  browserName,
  isMobile,
}) => {
  test.skip(browserName !== 'chromium', 'Native IME composition requires CDP.');
  test.skip(isMobile, 'Desktop navigation and window-close acceptance.');
  const source = '输：原始内容\n';
  const state = await fixture(page, true, source);
  const text = await openProject(page, source);
  const creation = state.delayWrite();
  await actionMenu(page, browser(page), 'More VM project actions', 'New File');
  await page
    .getByRole('dialog')
    .getByRole('textbox', { name: 'Name', exact: true })
    .fill('late.ts');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'OK', exact: true })
    .click();
  await creation.pending;
  await editVMFile(browser(page));
  await text.focus();
  await text.press('ControlOrMeta+Home');
  await text.press('Shift+ArrowRight');
  const protocol = await page.context().newCDPSession(page);
  try {
    await protocol.send('Input.imeSetComposition', {
      text: '输',
      selectionStart: 1,
      selectionEnd: 1,
    });
    await expectEditorText(text, source);
    expect(await blocksTabClose(page)).toBe(true);
    await expect(
      browser(page).getByRole('button', { name: 'Reload file', exact: true }),
    ).toBeDisabled();
    await expect(
      browser(page).getByRole('button', { name: 'src', exact: true }),
    ).toBeDisabled();
    await browser(page)
      .getByRole('button', { name: 'Close VM · VM repository', exact: true })
      .click();
    await expect(browser(page)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // The close button blurs the editor, which may naturally settle the IME.
    // Start a fresh composition before testing a late asynchronous response.
    await text.focus();
    await text.press('ControlOrMeta+Home');
    await text.press('Shift+ArrowRight');
    await protocol.send('Input.imeSetComposition', {
      text: '输',
      selectionStart: 1,
      selectionEnd: 1,
    });
    await expect(
      browser(page).getByRole('button', { name: 'Reload file', exact: true }),
    ).toBeDisabled();
    creation.release();
    await expect(
      browser(page)
        .getByRole('status')
        .filter({ hasText: 'Created late.ts in VM.' }),
    ).toBeVisible();
    await expect(
      browser(page).locator('.project-preview-heading code'),
    ).toHaveText('main.ts');
    await protocol.send('Input.insertText', { text: '输' });
    await expect(
      browser(page).getByRole('button', { name: 'Reload file', exact: true }),
    ).toBeEnabled();
    await text.focus();
    await text.press('ControlOrMeta+Home');
    // Cancelling an inserted preedit restores the exact clean baseline.
    await protocol.send('Input.imeSetComposition', {
      text: '临',
      selectionStart: 1,
      selectionEnd: 1,
    });
    await expectEditorText(text, '临输：原始内容\n');
    const reads = state.reads.length;
    state.externalWrite('Agent version after IME cancellation\n', 'cancel-sha');
    await page.waitForTimeout(2300);
    await expectEditorText(text, '临输：原始内容\n');
    expect(state.reads).toHaveLength(reads);
    await text.press('Escape');
    // Deliver the platform's cancellation through Chromium's native IME API.
    await protocol.send('Input.imeSetComposition', {
      text: '',
      selectionStart: 0,
      selectionEnd: 0,
    });
    await expectEditorText(text, 'Agent version after IME cancellation\n');
    await expect(
      browser(page).getByRole('button', { name: 'Reload file', exact: true }),
    ).toBeEnabled();
    expect(await blocksTabClose(page)).toBe(false);
    expect(state.writes).toEqual([
      {
        binding: originalBinding,
        path: 'late.ts',
        content: '',
        expectedSha256: '',
      },
    ]);
  } finally {
    creation.release();
    await protocol.detach();
  }
});

test('native composition settles across a desktop menu and preserves newer input during a save', async ({
  page,
  browserName,
  isMobile,
}) => {
  test.skip(browserName !== 'chromium', 'Native IME composition requires CDP.');
  test.skip(isMobile, 'Desktop menu focus transition acceptance.');
  const state = await fixture(page, true, 'x\n');
  const text = await openProject(page, 'x\n');
  await editVMFile(browser(page));
  await text.focus();
  await text.press('ControlOrMeta+Home');
  await text.press('Shift+ArrowRight');
  const protocol = await page.context().newCDPSession(page);
  try {
    await protocol.send('Input.imeSetComposition', {
      text: '组',
      selectionStart: 1,
      selectionEnd: 1,
    });
    await expectEditorText(text, '组\n');
    await text.evaluate((element) => {
      const context = (
        element as HTMLElement & { editContext?: EventTarget | null }
      ).editContext;
      const target = context || element;
      target.addEventListener(
        'compositionend',
        () => {
          const menu = document.querySelector<HTMLButtonElement>(
            'button[aria-label="Workspace menu"]',
          );
          if (!menu) throw new Error('Expected the desktop workspace menu.');
          menu.click();
        },
        { once: true },
      );
    });
    await protocol.send('Input.insertText', { text: '终' });
    await expect(menuItem(page, 'Applications')).toBeVisible();
    await expectEditorText(text, '终\n');
    await expect(text).not.toBeEditable();
    await text.evaluate((element) => (element as HTMLElement).focus());
    await expect(text).not.toBeFocused();
    await page.keyboard.insertText('blocked');
    await expectEditorText(text, '终\n');
    await page.keyboard.press('Escape');
    await expect(menuItem(page, 'Applications')).toHaveCount(0);
    await expect(text).toBeEditable();
    const saveButton = browser(page).getByRole('button', {
      name: 'Save',
      exact: true,
    });
    await expect(saveButton).toBeEnabled();
    const save = state.delayWrite();
    await text.press('ControlOrMeta+s');
    await save.pending;
    await text.press('ControlOrMeta+Home');
    await text.press('Shift+ArrowRight');
    await protocol.send('Input.imeSetComposition', {
      text: '续',
      selectionStart: 1,
      selectionEnd: 1,
    });
    await protocol.send('Input.insertText', { text: '续' });
    await expectEditorText(text, '续\n');
    save.release();
    await expect(saveButton).toBeEnabled();
    await expectEditorText(text, '续\n');
    await text.press('ControlOrMeta+s');
    await expect.poll(() => state.writes.length).toBe(2);
    expect(state.writes).toEqual([
      {
        binding: originalBinding,
        path: 'main.ts',
        content: '终\n',
        expectedSha256: 'original-sha256',
      },
      {
        binding: originalBinding,
        path: 'main.ts',
        content: '续\n',
        expectedSha256: 'delayed-sha256',
      },
    ]);
  } finally {
    await protocol.detach();
  }
});
