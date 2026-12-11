import {
  codeEditor,
  editVMFile,
  expectEditorText,
  replaceEditorText,
} from '../helpers/code-editor-helpers';
import {
  actionMenu,
  expect,
  persistedLayout,
  switchWorkspace,
  test,
} from '../helpers/helpers';
import {
  blocksTabClose,
  browser,
  browserId,
  fixture,
  openProject,
  originalBinding,
  project,
} from '../helpers/vm-project-files-helpers';

test('a delayed new-file response preserves navigation back to the original file', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'Desktop navigation generation acceptance.');
  const state = await fixture(page);
  const text = await openProject(page);
  const delayed = state.delayWrite();
  await actionMenu(page, browser(page), 'More VM project actions', 'New File');
  await page
    .getByRole('dialog')
    .getByRole('textbox', { name: 'Name', exact: true })
    .fill('late.ts');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'OK', exact: true })
    .click();
  await delayed.pending;
  await browser(page).getByRole('button', { name: 'src', exact: true }).click();
  await browser(page).getByRole('button', { name: 'Up', exact: true }).click();
  await browser(page)
    .getByRole('button', { name: 'main.ts', exact: true })
    .click();
  await expectEditorText(text, 'Original VM file\n');
  delayed.release();
  await expect(
    browser(page)
      .getByRole('status')
      .filter({ hasText: 'Created late.ts in VM.' }),
  ).toBeVisible();
  await expectEditorText(text, 'Original VM file\n');
  await expect(
    browser(page).locator('.project-preview-heading code'),
  ).toHaveText('main.ts');
  expect(state.writes[0]).toMatchObject({
    path: 'late.ts',
    expectedSha256: '',
    binding: originalBinding,
  });
});

test('a late new-file response cannot replace the file while its save is still in flight', async ({
  page,
  isMobile,
}) => {
  const state = await fixture(page);
  const text = await openProject(page);
  const creation = state.delayWrite();
  await actionMenu(
    page,
    browser(page),
    'More VM project actions',
    'New File',
    isMobile,
  );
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
  await replaceEditorText(text, 'The explicitly captured save\n');
  await expect(
    browser(page).getByRole('button', { name: 'Save', exact: true }),
  ).toBeEnabled();
  const save = state.delayWrite();
  await text.press('ControlOrMeta+s');
  await save.pending;
  // Returning to the old baseline clears dirty, but does not cancel the save.
  await replaceEditorText(text, 'Original VM file\n');
  creation.release();
  await expect(
    browser(page)
      .getByRole('status')
      .filter({ hasText: 'Created late.ts in VM.' }),
  ).toBeVisible();
  await expectEditorText(text, 'Original VM file\n');
  await expect(
    browser(page).locator('.project-preview-heading code'),
  ).toHaveText('main.ts');
  save.release();
  await expect(
    browser(page).getByRole('button', { name: 'Save', exact: true }),
  ).toBeEnabled();
  await expectEditorText(text, 'Original VM file\n');
  await text.press('ControlOrMeta+s');
  await expect.poll(() => state.writes.length).toBe(3);
  expect(state.writes).toEqual([
    {
      binding: originalBinding,
      path: 'late.ts',
      content: '',
      expectedSha256: '',
    },
    {
      binding: originalBinding,
      path: 'main.ts',
      content: 'The explicitly captured save\n',
      expectedSha256: 'original-sha256',
    },
    {
      binding: originalBinding,
      path: 'main.ts',
      content: 'Original VM file\n',
      expectedSha256: 'delayed-sha256',
    },
  ]);
});

for (const firstReply of ['older', 'newer'] as const) {
  test(`overlapping new-file requests keep the latest selection when the ${firstReply} reply arrives first`, async ({
    page,
    isMobile,
  }) => {
    const state = await fixture(page);
    await openProject(page);
    const createFile = async (name: string) => {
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
        .fill(name);
      await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    };
    const older = state.delayWrite();
    await createFile('older.ts');
    await older.pending;
    const newer = state.delayWrite();
    await createFile('newer.ts');
    await newer.pending;
    const heading = browser(page).locator('.project-preview-heading code');
    try {
      if (firstReply === 'older') {
        older.release();
        await expect(
          browser(page)
            .getByRole('status')
            .filter({ hasText: 'Created older.ts in VM.' }),
        ).toBeVisible();
        await expect(heading).toHaveText('main.ts');
        newer.release();
      } else {
        newer.release();
        await expect(heading).toHaveText('newer.ts');
        older.release();
      }
      await expect(
        browser(page)
          .getByRole('status')
          .filter({
            hasText: `Created ${firstReply === 'older' ? 'newer' : 'older'}.ts in VM.`,
          }),
      ).toBeVisible();
      await expect(heading).toHaveText('newer.ts');
      await expect(codeEditor(browser(page))).toBeEditable();
      expect(state.writes).toEqual([
        {
          binding: originalBinding,
          path: 'older.ts',
          content: '',
          expectedSha256: '',
        },
        {
          binding: originalBinding,
          path: 'newer.ts',
          content: '',
          expectedSha256: '',
        },
      ]);
    } finally {
      older.release();
      newer.release();
    }
  });
}

test('a completed file creation preserves the location and input of an open naming dialog', async ({
  page,
  isMobile,
}) => {
  const state = await fixture(page);
  await openProject(page);
  const older = state.delayWrite();
  await actionMenu(
    page,
    browser(page),
    'More VM project actions',
    'New File',
    isMobile,
  );
  let dialog = page.getByRole('dialog');
  await dialog
    .getByRole('textbox', { name: 'Name', exact: true })
    .fill('older.ts');
  await dialog.getByRole('button', { name: 'OK', exact: true }).click();
  await older.pending;
  try {
    await actionMenu(
      page,
      browser(page),
      'More VM project actions',
      'New File',
      isMobile,
    );
    dialog = page.getByRole('dialog');
    const name = dialog.getByRole('textbox', { name: 'Name', exact: true });
    await name.fill('newer.ts');
    older.release();
    await expect(browser(page).locator('.project-feedback')).toHaveText(
      'Created older.ts in VM.',
    );
    await expect(
      browser(page).locator('.project-preview-heading code'),
    ).toHaveText('main.ts');
    await expect(name).toHaveValue('newer.ts');
    await expect(name).toBeFocused();
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(
      browser(page).locator('.project-preview-heading code'),
    ).toHaveText('newer.ts');
    await expect(codeEditor(browser(page))).toBeEditable();
    expect(state.writes).toEqual([
      {
        binding: originalBinding,
        path: 'older.ts',
        content: '',
        expectedSha256: '',
      },
      {
        binding: originalBinding,
        path: 'newer.ts',
        content: '',
        expectedSha256: '',
      },
    ]);
  } finally {
    older.release();
  }
});

test('a restored shaded VM project protects its draft before loading the editor', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await fixture(page);
  const text = await openProject(page);
  await editVMFile(browser(page));
  const draft = 'Keep this draft while the project is shaded.';
  await replaceEditorText(text, draft);
  await expectEditorText(text, draft);
  const hasDraft = () =>
    page.evaluate(
      (value) =>
        Object.entries(sessionStorage).some(
          ([key, record]) =>
            key.includes('axv-vm-project-draft') && record.includes(value),
        ),
      draft,
    );
  await expect.poll(hasDraft).toBe(true);
  await browser(page)
    .getByRole('button', { name: /^Shade / })
    .click();
  await expect
    .poll(async () =>
      (await persistedLayout(page, request))?.windows.some(
        (item: { id: string; shaded?: boolean }) =>
          item.id === browserId && item.shaded,
      ),
    )
    .toBe(true);
  const loaded = state.bindingRequests;
  page.once('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await expect(browser(page)).toHaveClass(/is-shaded/);
  await expect.poll(() => blocksTabClose(page)).toBe(true);

  const close = browser(page).getByRole('button', { name: /^Close / });
  const prompt = page.getByRole('dialog', {
    name: 'Close VM project?',
    exact: true,
  });
  await close.click();
  await prompt.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(browser(page)).toHaveClass(/is-shaded/);
  await close.click();
  await prompt.getByRole('button', { name: 'Keep Draft', exact: true }).click();
  await expect(browser(page)).toHaveCount(0);
  expect(state.bindingRequests).toBe(loaded);
  expect(await hasDraft()).toBe(true);
  expect(state.writes).toEqual([]);
});

test('unreadable VM draft recovery is retained until explicit discard', async ({
  page,
  request,
  isMobile,
}) => {
  test.skip(isMobile, 'Desktop recovery corruption acceptance.');
  await fixture(page);
  const text = await openProject(page);
  await editVMFile(browser(page));
  await replaceEditorText(text, 'Recoverable text');
  const corrupt = '{"editor":{"text":"Keep this unknown record"}';
  const key = await page.evaluate((replacement) => {
    const key = Object.keys(sessionStorage).find((name) =>
      name.includes('axv-vm-project-draft'),
    );
    if (!key) throw new Error('Expected a VM project draft record.');
    sessionStorage.setItem(key, replacement);
    return key;
  }, corrupt);
  await expect
    .poll(async () =>
      (await persistedLayout(page, request))?.windows.some(
        (item: { id: string }) => item.id === browserId,
      ),
    )
    .toBe(true);
  page.on('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await expect(text).not.toBeEditable();
  expect(await blocksTabClose(page)).toBe(true);
  await expect(
    browser(page).getByRole('button', { name: 'Save', exact: true }),
  ).toHaveCount(0);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), key)).toBe(
    corrupt,
  );
  await browser(page)
    .getByRole('button', { name: 'Discard Recovery', exact: true })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Cancel', exact: true })
    .click();
  await expect(text).not.toBeEditable();
  expect(await page.evaluate((key) => sessionStorage.getItem(key), key)).toBe(
    corrupt,
  );
  await browser(page)
    .getByRole('button', { name: 'Discard Recovery', exact: true })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Discard', exact: true })
    .click();
  await expect(text).not.toBeEditable();
  expect(await blocksTabClose(page)).toBe(false);
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key), key),
  ).toBeNull();
  await editVMFile(browser(page));
  await replaceEditorText(text, 'New draft after explicit discard');
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key), key),
  ).toContain('New draft after explicit discard');
});

test('Keep Draft leaves the VM editor open when tab storage cannot save newer typing', async ({
  page,
}) => {
  const state = await fixture(page, true, '');
  const text = await openProject(page, '');
  const projectWindow = browser(page);
  await editVMFile(projectWindow);
  await text.pressSequentially('First draft');
  const [key, previous] = await page.evaluate(() => {
    const record = Object.entries(sessionStorage).find(([key]) =>
      key.includes('axv-vm-project-draft'),
    );
    if (!record) throw new Error('Expected a VM file draft.');
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === sessionStorage && key === record[0])
        throw new DOMException('Fixture storage full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
    return record;
  });
  expect(JSON.parse(previous).editor.text).toBe('First draft');
  await text.pressSequentially(' and newer typing');
  await expect(projectWindow.getByRole('alert')).toContainText(
    'Local draft recovery is unavailable.',
  );
  await projectWindow.getByRole('button', { name: /^Close / }).click();
  await page
    .getByRole('dialog', { name: 'Close VM project?' })
    .getByRole('button', { name: 'Keep Draft', exact: true })
    .click();
  await expectEditorText(text, 'First draft and newer typing');
  expect(await blocksTabClose(page)).toBe(true);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), key)).toBe(
    previous,
  );
  expect(state.writes).toEqual([]);
});

test('VM saves capture a snapshot and preserve newer typing and recovery after reload', async ({
  page,
  request,
  isMobile,
}) => {
  test.skip(
    isMobile,
    'Delayed snapshot acceptance is covered on desktop browsers.',
  );
  const state = await fixture(page);
  const text = await openProject(page);
  await editVMFile(browser(page));
  await replaceEditorText(text, 'Snapshot to save');
  const delayed = state.delayWrite();
  await browser(page)
    .getByRole('button', { name: 'Save', exact: true })
    .click();
  await delayed.pending;
  await replaceEditorText(text, 'Newer unsaved typing');
  delayed.release();
  await expect(
    browser(page)
      .getByRole('status')
      .filter({ hasText: 'Snapshot saved in VM' }),
  ).toBeVisible();
  await expectEditorText(text, 'Newer unsaved typing');
  expect(state.writes[0]).toMatchObject({
    content: 'Snapshot to save',
    expectedSha256: 'original-sha256',
    binding: originalBinding,
  });
  await expect
    .poll(async () =>
      (await persistedLayout(page, request))?.windows.some(
        (item: { id: string }) => item.id === browserId,
      ),
    )
    .toBe(true);
  page.on('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await expect(
    browser(page).getByRole('button', { name: 'Restore Draft', exact: true }),
  ).toBeVisible();
  expect(await blocksTabClose(page)).toBe(true);
  await browser(page)
    .getByRole('button', { name: 'Restore Draft', exact: true })
    .click();
  await expectEditorText(text, 'Newer unsaved typing');
  await browser(page)
    .getByRole('button', { name: 'Save', exact: true })
    .click();
  await expect(
    browser(page).getByRole('status').filter({ hasText: 'Saved in VM.' }),
  ).toBeVisible();
  expect(state.writes[1]).toMatchObject({
    content: 'Newer unsaved typing',
    expectedSha256: 'delayed-sha256',
    binding: originalBinding,
  });
  expect(await blocksTabClose(page)).toBe(false);
});

test('stale VM bindings and conflicts keep drafts until an explicit reconnect', async ({
  page,
  isMobile,
}, testInfo) => {
  if (isMobile) await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page);
  const text = await openProject(page);
  await editVMFile(browser(page));
  await replaceEditorText(text, 'Keep this draft');
  const editorImage = testInfo.outputPath('vm-project-editor.png');
  await browser(page).screenshot({ path: editorImage });
  await testInfo.attach('VM project editor', {
    path: editorImage,
    contentType: 'image/png',
  });
  await switchWorkspace(page, 2);
  await expect(text).not.toBeEditable();
  await expectEditorText(text, 'Keep this draft');
  await switchWorkspace(page, 1);
  await expect(text).toBeEditable();
  state.conflict();
  await browser(page)
    .getByRole('button', { name: 'Save', exact: true })
    .click();
  await expect(browser(page).getByRole('alert')).toContainText(
    'The file changed',
  );
  await expectEditorText(text, 'Keep this draft');
  expect(state.bindingRequests).toBe(1);
  await browser(page)
    .getByRole('button', { name: 'Reload', exact: true })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Cancel', exact: true })
    .click();
  await expectEditorText(text, 'Keep this draft');
  expect(state.bindingRequests).toBe(1);
  state.setStale();
  await browser(page)
    .getByRole('button', { name: 'Save', exact: true })
    .click();
  await expect(browser(page).getByRole('alert')).toContainText(
    'binding changed',
  );
  expect(state.writes).toHaveLength(1);
  expect(state.bindingRequests).toBe(1);
  await browser(page)
    .getByRole('button', { name: 'Reconnect', exact: true })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Cancel', exact: true })
    .click();
  await expectEditorText(text, 'Keep this draft');
  expect(state.bindingRequests).toBe(1);
  const beforeReplacement = state.fileBindings.length;
  state.replaceVM();
  await actionMenu(page, browser(page), 'More VM project actions', 'Reconnect');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Discard', exact: true })
    .click();
  await expectEditorText(text, 'Original VM file\n');
  await expect.poll(() => state.bindingRequests).toBe(2);
  await editVMFile(browser(page));
  await replaceEditorText(text, 'Replacement VM edit');
  await browser(page)
    .getByRole('button', { name: 'Save', exact: true })
    .click();
  await expect(
    browser(page).getByRole('status').filter({ hasText: 'Saved in VM.' }),
  ).toBeVisible();
  expect(state.writes.at(-1)?.binding).toMatchObject({
    machineId: 'replacement-machine',
    bootId: 'replacement-boot',
    volumeId: project.volumeId,
  });
  expect(
    state.fileBindings
      .slice(0, beforeReplacement)
      .every((item) => item.bootId === originalBinding.bootId),
  ).toBe(true);
  expect(
    state.fileBindings
      .slice(beforeReplacement)
      .every((item) => item.bootId === 'replacement-boot'),
  ).toBe(true);
});

test('lost preview replies recover the original registration after reload', async ({
  page,
  request,
}) => {
  await fixture(page);
  const registrations: unknown[] = [];
  const preview = {
    id: 'preview-recovered',
    projectId: project.id,
    port: 5173,
    binding: originalBinding,
    state: 'ready',
    url: 'http://recovered.localhost:24001/.axv-open/token',
  };
  await page.route('**/api/project-previews/**', async (route) => {
    if (route.request().method() === 'POST') {
      registrations.push(route.request().postDataJSON());
      if (registrations.length === 1)
        return route.fulfill({
          status: 503,
          json: {
            code: 'unavailable',
            error: 'Registration response was lost.',
          },
        });
      return route.fulfill({ status: 201, json: preview });
    }
    return route.fulfill({
      json: {
        instanceId: 'preview-original-instance',
        supported: true,
        previews: registrations.length ? [preview] : [],
      },
    });
  });
  await openProject(page);
  let panel = browser(page).locator('.vm-project-previews');
  await browser(page)
    .getByRole('tab', { name: 'Previews', exact: true })
    .click();
  await panel.getByRole('button', { name: 'Add' }).click();
  await expect(panel.getByRole('alert')).toContainText('response was lost');
  await expect
    .poll(async () =>
      (await persistedLayout(page, request))?.windows.some(
        (item: { id: string }) => item.id === browserId,
      ),
    )
    .toBe(true);
  await page.reload();
  panel = browser(page).locator('.vm-project-previews');
  await browser(page)
    .getByRole('tab', { name: 'Previews', exact: true })
    .click();
  await panel.getByRole('button', { name: 'Recover' }).click();
  await expect(panel.getByRole('link', { name: 'Open' })).toHaveAttribute(
    'href',
    preview.url,
  );
  expect(registrations).toHaveLength(2);
  expect(registrations[1]).toEqual(registrations[0]);
  await expect(panel.getByRole('button', { name: 'Recover' })).toHaveCount(0);
});

test('preview recovery never substitutes a restarted manager instance', async ({
  page,
  request,
}) => {
  await fixture(page);
  const registrations: Array<{ instanceId: string }> = [];
  let instanceId = 'preview-manager-before';
  await page.route('**/api/project-previews/**', async (route) => {
    if (route.request().method() === 'POST') {
      const registration = route.request().postDataJSON();
      registrations.push(registration);
      return route.fulfill({
        status: 409,
        json: {
          code: 'preview_instance_changed',
          error: 'The original AXV preview instance is unavailable.',
        },
      });
    }
    return route.fulfill({
      json: { instanceId, supported: true, previews: [] },
    });
  });
  await openProject(page);
  let panel = browser(page).locator('.vm-project-previews');
  await browser(page)
    .getByRole('tab', { name: 'Previews', exact: true })
    .click();
  await panel.getByRole('button', { name: 'Add' }).click();
  await expect(panel.getByRole('alert')).toContainText(
    'original AXV preview instance',
  );
  instanceId = 'preview-manager-after';
  await expect
    .poll(async () =>
      (await persistedLayout(page, request))?.windows.some(
        (item: { id: string }) => item.id === browserId,
      ),
    )
    .toBe(true);
  await page.reload();
  panel = browser(page).locator('.vm-project-previews');
  await browser(page)
    .getByRole('tab', { name: 'Previews', exact: true })
    .click();
  await panel.getByRole('button', { name: 'Recover' }).click();
  await expect(panel.getByRole('alert')).toContainText(
    'original AXV preview instance',
  );
  expect(registrations).toHaveLength(2);
  expect(registrations[1]).toEqual(registrations[0]);
  expect(registrations[1].instanceId).toBe('preview-manager-before');
});

test('remote preview availability is visible and registration stays disabled', async ({
  page,
}) => {
  await fixture(page);
  await page.route('**/api/project-previews/**', async (route) =>
    route.fulfill({
      json: {
        instanceId: 'local-instance',
        supported: false,
        reason: 'Open the local desktop to register previews.',
        previews: [],
      },
    }),
  );
  await openProject(page);
  const panel = browser(page).locator('.vm-project-previews');
  await browser(page)
    .getByRole('tab', { name: 'Previews', exact: true })
    .click();
  await expect(panel.getByRole('status')).toContainText('local desktop');
  await expect(panel.getByRole('button', { name: 'Add' })).toBeDisabled();
});
