import { readFile } from 'node:fs/promises';
import type { ExtensionCatalog } from '../../apps/dashboard/src/features/extensions/types';
import { activate, expect, persistedLayout, test } from '../helpers/helpers';
import {
  addItem,
  applicationRow,
  catalog,
  checklistFrame,
  checklistWindow,
  choose,
  extensionHeaders,
  id,
  installFixture,
  openChecklist,
  openManager,
  registerExtensionsBeforeEach,
  savedData,
} from '../helpers/extensions-helpers';

registerExtensionsBeforeEach();

test('a browser reload offers explicit draft recovery before restoring the original unsaved list', async ({
  page,
  request,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  await installFixture(request);
  await page.reload();
  await openManager(page, touch);
  await openChecklist(page, touch);
  await addItem(page, 'Recover this unsaved item', touch);
  const windowId = await checklistWindow(page).getAttribute('data-window-id');
  await expect
    .poll(async () =>
      (await persistedLayout(page, request))?.windows.some(
        (window: { id: string }) => window.id === windowId,
      ),
    )
    .toBe(true);
  page.once('dialog', (dialog) => void dialog.accept());
  await page.reload();
  const checklist = checklistWindow(page);
  await expect(
    checklist.getByText('A draft was recovered', { exact: false }),
  ).toBeVisible();
  await expect(checklist.locator('iframe')).toHaveCount(0);
  await choose(
    checklist.getByRole('button', { name: 'Restore draft', exact: true }),
    touch,
  );
  const frame = checklistFrame(page);
  await expect(frame.getByRole('textbox', { name: 'Item text' })).toHaveValue(
    'Recover this unsaved item',
  );
  expect((await savedData(request)).value).toBeNull();
  await choose(frame.getByRole('button', { name: 'Save', exact: true }), touch);
  await expect(frame.getByRole('status')).toHaveText('Saved');
  await expect(checklist.locator('.toolbar-caption')).toHaveText('Saved');
});

test('Save preserves later typing and rejects a conflicting write until the user reloads saved data', async ({
  page,
  request,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  await installFixture(request);
  await page.reload();
  await openManager(page, touch);
  await openChecklist(page, touch);
  await addItem(page, 'Captured save snapshot', touch);
  let releaseSave = () => {};
  let saveObserved = false;
  const saveGate = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  await page.route(`**/api/extensions/${id}/sessions/*/rpc`, async (route) => {
    const body = route.request().postDataJSON() as { method: string };
    if (body.method !== 'storage.set') return route.continue();
    const response = await route.fetch();
    saveObserved = true;
    await saveGate;
    await route.fulfill({ response });
  });
  const frame = checklistFrame(page);
  try {
    await choose(
      frame.getByRole('button', { name: 'Save', exact: true }),
      touch,
    );
    await expect.poll(() => saveObserved).toBe(true);
    await frame
      .getByRole('textbox', { name: 'Item text' })
      .fill('Typing after the saved snapshot');
    await expect
      .poll(() =>
        page.evaluate(() =>
          Object.keys(localStorage).some(
            (key) =>
              key.startsWith('axv-extension-draft:') &&
              localStorage
                .getItem(key)
                ?.includes('Typing after the saved snapshot'),
          ),
        ),
      )
      .toBe(true);
  } finally {
    releaseSave();
  }
  await expect(frame.getByRole('status')).toHaveText('Unsaved changes');
  await expect(frame.getByRole('textbox', { name: 'Item text' })).toHaveValue(
    'Typing after the saved snapshot',
  );
  const firstSave = await savedData(request);
  expect(
    (firstSave.value as { items: { text: string }[] }).items[0]?.text,
  ).toBe('Captured save snapshot');
  const current = await catalog(request);
  const app = current.apps.find((item) => item.id === id)!;
  const created = await request.post(`/api/extensions/${id}/sessions`, {
    headers: extensionHeaders(current.storeId),
    data: {
      digest: app.digest,
      generation: app.generation,
      clientId: 'E2E-other-browser',
      windowId: 'E2E-other-window',
    },
  });
  expect(created.ok()).toBeTruthy();
  const { sessionId } = (await created.json()) as { sessionId: string };
  try {
    const written = await request.post(
      `/api/extensions/${id}/sessions/${sessionId}/rpc`,
      {
        headers: extensionHeaders(current.storeId),
        data: {
          method: 'storage.set',
          params: {
            expectedRevision: firstSave.revision,
            value: {
              schemaVersion: 1,
              items: [
                {
                  id: 'other-window',
                  text: 'Another window saved this',
                  done: false,
                },
              ],
              entry: '',
            },
          },
        },
      },
    );
    expect(written.ok()).toBeTruthy();
    await choose(
      frame.getByRole('button', { name: 'Save', exact: true }),
      touch,
    );
    await expect(
      frame.getByRole('alert').filter({ hasText: 'Save failed' }),
    ).toBeVisible();
    await expect(frame.getByRole('textbox', { name: 'Item text' })).toHaveValue(
      'Typing after the saved snapshot',
    );
    await expect(frame.getByRole('status')).toHaveText('Unsaved changes');
    await choose(
      frame.getByRole('button', { name: 'Reload saved', exact: true }),
      touch,
    );
    await choose(
      frame.getByRole('button', { name: 'Keep editing', exact: true }),
      touch,
    );
    await expect(frame.getByRole('textbox', { name: 'Item text' })).toHaveValue(
      'Typing after the saved snapshot',
    );
    await choose(
      frame.getByRole('button', { name: 'Reload saved', exact: true }),
      touch,
    );
    await choose(
      frame.getByRole('button', { name: 'Discard and reload', exact: true }),
      touch,
    );
    await expect(frame.getByRole('textbox', { name: 'Item text' })).toHaveValue(
      'Another window saved this',
    );
    await expect(frame.getByRole('status')).toHaveText('Saved');
  } finally {
    await request.delete(`/api/extensions/${id}/sessions/${sessionId}`, {
      headers: extensionHeaders(current.storeId),
    });
  }
});

test('Checklist rejects oversized edits while preserving accepted text, recovery and saved data', async ({
  page,
  request,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  await installFixture(request);
  await page.reload();
  await openManager(page, touch);
  await openChecklist(page, touch);
  await addItem(page, 'Previously saved item', touch);
  const frame = checklistFrame(page);
  await choose(frame.getByRole('button', { name: 'Save', exact: true }), touch);
  await expect(frame.getByRole('status')).toHaveText('Saved');
  const originalSaved = await savedData(request);
  const acceptedItem = 'Keep this accepted unsaved item';
  const acceptedEntry = 'Keep this accepted pending entry';
  const itemText = frame.getByRole('textbox', { name: 'Item text' });
  const entry = frame.getByLabel('New item');
  await itemText.fill(acceptedItem);
  await entry.fill(acceptedEntry);
  const acceptedRecovery = () =>
    page.evaluate(
      ({ item, pendingEntry }) => {
        for (const [key, raw] of Object.entries(localStorage)) {
          if (!key.startsWith('axv-extension-draft:') || !raw || raw === 'null')
            continue;
          const draft = JSON.parse(raw) as {
            value?: { items?: { text: string }[]; entry?: string };
          };
          if (
            draft.value?.items?.[0]?.text === item &&
            draft.value.entry === pendingEntry
          )
            return raw;
        }
        return '';
      },
      { item: acceptedItem, pendingEntry: acceptedEntry },
    );
  await expect.poll(acceptedRecovery).not.toBe('');
  const recovery = await acceptedRecovery();
  const acceptedValue = (
    JSON.parse(recovery) as {
      value: {
        schemaVersion: number;
        items: { id: string; text: string; done: boolean }[];
        entry: string;
      };
    }
  ).value;
  const targetBytes = 129 * 1024;
  const emptyEntry = { ...acceptedValue, entry: '' };
  const oversizedEntry = 'x'.repeat(
    targetBytes - Buffer.byteLength(JSON.stringify(emptyEntry)),
  );
  expect(
    Buffer.byteLength(JSON.stringify({ ...emptyEntry, entry: oversizedEntry })),
  ).toBe(targetBytes);
  await entry.fill(oversizedEntry);
  await expect(entry).toHaveValue(acceptedEntry);
  await expect(itemText).toHaveValue(acceptedItem);
  const error = frame.getByRole('alert').filter({ hasText: '128 KiB' });
  await expect(error).toBeVisible();
  await expect(error).toContainText('was not applied');
  expect(await acceptedRecovery()).toBe(recovery);
  expect(await savedData(request)).toEqual(originalSaved);
  const emptyItem = {
    ...acceptedValue,
    items: acceptedValue.items.map((item) => ({ ...item, text: '' })),
  };
  const oversizedItem = 'x'.repeat(
    targetBytes - Buffer.byteLength(JSON.stringify(emptyItem)),
  );
  expect(
    Buffer.byteLength(
      JSON.stringify({
        ...emptyItem,
        items: emptyItem.items.map((item) => ({
          ...item,
          text: oversizedItem,
        })),
      }),
    ),
  ).toBe(targetBytes);
  await itemText.fill(oversizedItem);
  await expect(itemText).toHaveValue(acceptedItem);
  await expect(entry).toHaveValue(acceptedEntry);
  await expect(error).toBeVisible();
  expect(await acceptedRecovery()).toBe(recovery);
  expect(await savedData(request)).toEqual(originalSaved);
  await expect(checklistWindow(page).locator('.toolbar-caption')).toHaveText(
    'Unsaved changes',
  );
  await entry.fill('Continue editing after the rejected change');
  await expect(error).toBeHidden();
  await itemText.fill('Normal edit after the rejected change');
  await choose(frame.getByRole('button', { name: 'Save', exact: true }), touch);
  await expect(frame.getByRole('status')).toHaveText('Saved');
  await expect(checklistWindow(page).locator('.toolbar-caption')).toHaveText(
    'Saved',
  );
  const saved = await savedData(request);
  expect(saved.revision).toBe(originalSaved.revision + 1);
  expect(saved.value).toMatchObject({
    items: [{ text: 'Normal edit after the rejected change' }],
    entry: 'Continue editing after the rejected change',
  });
});

test('a different application store retains the original window and its exportable unsaved draft', async ({
  page,
  request,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  const text = 'Retain this draft from the original application store';
  await installFixture(request);
  await page.reload();
  await openManager(page, touch);
  await openChecklist(page, touch);
  await addItem(page, text, touch);
  const win = checklistWindow(page);
  const retainedId = await win.getAttribute('data-window-id');
  const original = await catalog(request);
  const differentStoreId = 'b3a1a9cd-08b2-4bb2-90a3-a06cb3c8ca17';
  expect(original.storeId).not.toBe(differentStoreId);
  let replacementObserved = false;
  await page.route('**/api/extensions', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    replacementObserved = true;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ storeId: differentStoreId, apps: [] }),
    });
  });
  await expect
    .poll(async () => {
      if (!replacementObserved)
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      return replacementObserved;
    })
    .toBe(true);
  await expect(win).toHaveAttribute('data-window-id', retainedId!);
  await expect(win).toContainText('The application store changed');
  await expect(win.locator('iframe')).toHaveCount(0);
  await expect(win.locator('.toolbar-caption')).toHaveText('Unsaved changes');
  const downloadReady = page.waitForEvent('download');
  await choose(
    win.getByRole('button', { name: 'Export draft', exact: true }),
    touch,
  );
  const download = await downloadReady;
  const exported = JSON.parse(
    await readFile((await download.path())!, 'utf8'),
  ) as { value: { items: { text: string }[] } };
  expect(exported.value.items[0]?.text).toBe(text);
  await choose(
    win.getByRole('button', { name: 'Close Checklist', exact: true }),
    touch,
  );
  const guard = page.getByRole('dialog', { name: 'Unsaved application data' });
  await expect(guard).toBeVisible();
  await choose(
    guard.getByRole('button', { name: 'Cancel', exact: true }),
    touch,
  );
  await expect(guard).toBeHidden();
  await expect(win).toHaveAttribute('data-window-id', retainedId!);
  await expect(
    win.getByRole('button', { name: 'Export draft', exact: true }),
  ).toBeVisible();
});

test('a pending recovery claim cannot be rebound to a replacement application store', async ({
  page,
  request,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  await installFixture(request);
  const original = await catalog(request);
  await page.addInitScript(
    ({ storeId }) => {
      if (window.parent !== window) return;
      const control = window as Window & {
        __axvExtensionClaimPaused?: boolean;
        __axvReleaseExtensionClaim?: () => void;
        __axvExtensionLockEvidence?: {
          stableManager: boolean;
          targetClaims: number;
        };
      };
      const manager = navigator.locks;
      const prototype = Object.getPrototypeOf(manager) as LockManager;
      const nativeRequest = prototype.request;
      control.__axvExtensionLockEvidence = {
        stableManager: manager === navigator.locks,
        targetClaims: 0,
      };
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      control.__axvReleaseExtensionClaim = release;
      // Interpose the shared prototype so the later asynchronous claim uses this hook,
      // preserving the native receiver.
      Object.defineProperty(prototype, 'request', {
        ...Object.getOwnPropertyDescriptor(prototype, 'request'),
        value(
          this: LockManager,
          name: string,
          options: LockOptions | LockGrantedCallback<unknown>,
          callback?: LockGrantedCallback<unknown>,
        ) {
          const acquire = () =>
            Reflect.apply(
              nativeRequest,
              this,
              typeof options === 'function'
                ? [name, options]
                : [name, options, callback],
            ) as Promise<unknown>;
          let scope: unknown;
          try {
            scope = JSON.parse(name) as unknown;
          } catch {
            return acquire();
          }
          if (
            Array.isArray(scope) &&
            scope[0] === 'nextstep-draft' &&
            scope[1] === `extensions:${storeId}`
          ) {
            control.__axvExtensionClaimPaused = true;
            control.__axvExtensionLockEvidence!.targetClaims += 1;
            return gate.then(acquire);
          }
          return acquire();
        },
      });
    },
    { storeId: original.storeId },
  );
  const sessionRequests: string[] = [];
  page.on('request', (outgoing) => {
    if (
      outgoing.method() === 'POST' &&
      new URL(outgoing.url()).pathname === `/api/extensions/${id}/sessions`
    )
      sessionRequests.push(outgoing.headers()['x-axv-extension-store'] || '');
  });
  await page.reload();
  await openManager(page, touch);
  await choose(
    applicationRow(page).getByRole('button', { name: 'Open', exact: true }),
    touch,
  );
  const win = checklistWindow(page);
  const retainedId = await win.getAttribute('data-window-id');
  await expect(win).toContainText('Preparing application recovery');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as Window & { __axvExtensionClaimPaused?: boolean })
            .__axvExtensionClaimPaused === true,
      ),
    )
    .toBe(true);
  await info.attach('extension-recovery-lock-interposer', {
    contentType: 'application/json',
    body: JSON.stringify(
      await page.evaluate(
        () =>
          (
            window as Window & {
              __axvExtensionLockEvidence?: {
                stableManager: boolean;
                targetClaims: number;
              };
            }
          ).__axvExtensionLockEvidence,
      ),
    ),
  });
  const differentStoreId = 'eb8de9e4-10a5-49cd-aee4-4c998a8fe985';
  expect(original.storeId).not.toBe(differentStoreId);
  let replacementObserved = false;
  await page.route('**/api/extensions', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    replacementObserved = true;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...original, storeId: differentStoreId }),
    });
  });
  const replacement = page.waitForResponse(async (response) => {
    if (
      new URL(response.url()).pathname !== '/api/extensions' ||
      response.request().method() !== 'GET' ||
      !response.ok()
    )
      return false;
    const value = (await response.json()) as ExtensionCatalog;
    return value.storeId === differentStoreId;
  });
  await expect
    .poll(async () => {
      if (!replacementObserved)
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      return replacementObserved;
    })
    .toBe(true);
  await (await replacement).finished();
  // Let the catalog update commit while the original recovery claim is still held.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(win).toContainText('Preparing application recovery');
  await page.evaluate(() => {
    const release = (
      window as Window & { __axvReleaseExtensionClaim?: () => void }
    ).__axvReleaseExtensionClaim;
    if (!release)
      throw new Error('The application recovery claim was not paused.');
    release();
  });
  await expect(win).toHaveAttribute('data-window-id', retainedId!);
  await expect(win).toContainText('The application store changed');
  await expect(win.locator('iframe')).toHaveCount(0);
  expect(sessionRequests).toEqual([]);
});

test('two real tabs isolate drafts for one retained window and recover a stale draft without rebasing it', async ({
  page,
  request,
  context,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  const firstText = 'Unsaved Checklist A belongs to the first tab';
  const secondText = 'Unsaved Checklist B belongs to the second tab';
  await installFixture(request);
  await page.reload();
  await openManager(page, touch);
  await openChecklist(page, touch);
  await addItem(page, firstText, touch);
  const windowId = await checklistWindow(page).getAttribute('data-window-id');
  const originalRevision = (await savedData(request)).revision;
  await expect
    .poll(async () =>
      (await persistedLayout(page, request))?.windows.some(
        (window: { id: string }) => window.id === windowId,
      ),
    )
    .toBe(true);
  const storedDrafts = () =>
    page.evaluate(() =>
      Object.entries(localStorage)
        .filter(
          ([key, raw]) =>
            key.startsWith('axv-extension-draft:') && raw && raw !== 'null',
        )
        .map(([key, raw]) => ({
          key,
          draft: JSON.parse(raw) as {
            expectedRevision: number;
            value: { items: { text: string }[] };
          },
        })),
    );
  await expect
    .poll(async () =>
      (await storedDrafts()).some(
        ({ draft }) => draft.value.items[0]?.text === firstText,
      ),
    )
    .toBe(true);
  const firstDraft = (await storedDrafts()).find(
    ({ draft }) => draft.value.items[0]?.text === firstText,
  )!;
  expect(firstDraft.draft.expectedRevision).toBe(originalRevision);
  const clone = await page.evaluate(() => ({
    supported: !!navigator.locks,
    entries: Object.entries(sessionStorage),
    clientId: localStorage.getItem('nextstep-browser-id'),
  }));
  const other = await context.newPage();
  const { monitorRuntimeErrors } = await import('../helpers/runtime-errors');
  const otherRuntime = await monitorRuntimeErrors(other);
  try {
    if (clone.supported)
      await other.addInitScript((entries: [string, string][]) => {
        if (window.parent !== window) return;
        const seeded = 'axv-e2e-extension-session-cloned';
        if (sessionStorage.getItem(seeded)) return;
        // A duplicated tab begins with copied sessionStorage. A reload then
        // retains the second tab's independently claimed identity.
        for (const [key, value] of entries) sessionStorage.setItem(key, value);
        sessionStorage.setItem(seeded, 'true');
      }, clone.entries);
    await other.goto('/');
    await expect(checklistWindow(other)).toHaveCount(1);
    await expect(checklistWindow(other)).toHaveAttribute(
      'data-window-id',
      windowId!,
    );
    expect(
      await other.evaluate(() => localStorage.getItem('nextstep-browser-id')),
    ).toBe(clone.clientId);
    await activate(other, checklistWindow(other), touch);
    await expect(checklistFrame(other).getByLabel('New item')).toBeEnabled();
    await addItem(other, secondText, touch);
    await expect
      .poll(async () =>
        (await storedDrafts()).some(
          ({ draft }) => draft.value.items[0]?.text === secondText,
        ),
      )
      .toBe(true);
    const secondDraft = (await storedDrafts()).find(
      ({ draft }) => draft.value.items[0]?.text === secondText,
    )!;
    expect(secondDraft.key).not.toBe(firstDraft.key);
    expect(secondDraft.draft.expectedRevision).toBe(originalRevision);
    await expect(
      checklistFrame(page).getByRole('textbox', { name: 'Item text' }),
    ).toHaveValue(firstText);
    await page.bringToFront();
    await activate(page, checklistWindow(page), touch);
    await choose(
      checklistFrame(page).getByRole('button', { name: 'Save', exact: true }),
      touch,
    );
    await expect(checklistFrame(page).getByRole('status')).toHaveText('Saved');
    const saved = await savedData(request);
    expect((saved.value as { items: { text: string }[] }).items[0]?.text).toBe(
      firstText,
    );
    expect(saved.revision).toBeGreaterThan(originalRevision);
    expect(
      (await storedDrafts()).find(({ key }) => key === secondDraft.key),
    ).toEqual(secondDraft);
    await expect(
      checklistFrame(other).getByRole('textbox', { name: 'Item text' }),
    ).toHaveValue(secondText);
    await other.bringToFront();
    other.once('dialog', (dialog) => void dialog.accept());
    await other.reload();
    const recovered = checklistWindow(other);
    await expect(
      recovered.getByText('A draft was recovered', { exact: false }),
    ).toBeVisible();
    await expect(recovered.locator('iframe')).toHaveCount(0);
    await choose(
      recovered.getByRole('button', { name: 'Restore draft', exact: true }),
      touch,
    );
    const secondFrame = checklistFrame(other);
    await expect(
      secondFrame.getByRole('textbox', { name: 'Item text' }),
    ).toHaveValue(secondText);
    await expect(recovered.locator('.toolbar-caption')).toHaveText(
      'Unsaved changes',
    );
    const restoredDraft = (await storedDrafts()).find(
      ({ draft }) => draft.value.items[0]?.text === secondText,
    )!;
    expect(restoredDraft.draft.expectedRevision).toBe(originalRevision);
    const conflict = other.waitForResponse(
      (response) =>
        response.url().includes(`/api/extensions/${id}/sessions/`) &&
        response.url().endsWith('/rpc') &&
        response.request().postData()?.includes('"storage.set"') === true &&
        response.status() === 409,
    );
    await choose(
      secondFrame.getByRole('button', { name: 'Save', exact: true }),
      touch,
    );
    expect((await conflict).status()).toBe(409);
    await expect(
      secondFrame.getByRole('alert').filter({ hasText: 'Save failed' }),
    ).toBeVisible();
    await expect(
      secondFrame.getByRole('textbox', { name: 'Item text' }),
    ).toHaveValue(secondText);
    await expect(secondFrame.getByRole('status')).toHaveText('Unsaved changes');
    expect((await savedData(request)).value).toEqual(saved.value);
    expect(
      (await storedDrafts()).find(
        ({ draft }) => draft.value.items[0]?.text === secondText,
      )?.draft.expectedRevision,
    ).toBe(originalRevision);
    await choose(
      recovered.getByRole('button', { name: 'Reload', exact: true }),
      touch,
    );
    const reconnectDialog = other.getByRole('dialog', {
      name: 'Reload application?',
      exact: true,
    });
    await expect(reconnectDialog).toBeVisible();
    const reconnected = other.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/extensions/${id}/sessions`) &&
        response.request().method() === 'POST' &&
        response.ok(),
    );
    await choose(
      reconnectDialog.getByRole('button', { name: 'Keep draft', exact: true }),
      touch,
    );
    await reconnected;
    await expect(secondFrame.getByLabel('New item')).toBeEnabled();
    await expect(
      secondFrame.getByRole('textbox', { name: 'Item text' }),
    ).toHaveValue(secondText);
    await expect(recovered.locator('.toolbar-caption')).toHaveText(
      'Unsaved changes',
    );
    expect(
      (await storedDrafts()).find(
        ({ draft }) => draft.value.items[0]?.text === secondText,
      )?.draft.expectedRevision,
    ).toBe(originalRevision);
    const keptConflict = other.waitForResponse(
      (response) =>
        response.url().includes(`/api/extensions/${id}/sessions/`) &&
        response.url().endsWith('/rpc') &&
        response.request().postData()?.includes('"storage.set"') === true &&
        response.status() === 409,
    );
    await choose(
      secondFrame.getByRole('button', { name: 'Save', exact: true }),
      touch,
    );
    const rejected = await keptConflict;
    expect(rejected.status()).toBe(409);
    expect(rejected.url()).not.toBe((await conflict).url());
    await expect(
      secondFrame.getByRole('alert').filter({ hasText: 'Save failed' }),
    ).toBeVisible();
    await expect(
      secondFrame.getByRole('textbox', { name: 'Item text' }),
    ).toHaveValue(secondText);
    await expect(secondFrame.getByRole('status')).toHaveText('Unsaved changes');
    expect(await savedData(request)).toEqual(saved);
    expect(
      (await storedDrafts()).find(
        ({ draft }) => draft.value.items[0]?.text === secondText,
      )?.draft.expectedRevision,
    ).toBe(originalRevision);
    expect(otherRuntime.errors).toEqual([]);
  } finally {
    otherRuntime.dispose();
    await other.close({ runBeforeUnload: false });
  }
  await page.bringToFront();
  await expect(checklistWindow(page)).toBeVisible();
  await expect(
    checklistFrame(page).getByRole('textbox', { name: 'Item text' }),
  ).toHaveValue(firstText);
  await expect(checklistFrame(page).getByRole('status')).toHaveText('Saved');
});
