import type { Locator, Request, WebSocket } from '@playwright/test';
import {
  activate,
  bounds,
  menuItem,
  persistedLayout,
  switchWorkspace,
} from '../helpers/helpers';
import { applicationMenu } from '../helpers/terminal-helpers';
import {
  codexOutput,
  codexRowMenu,
  codexWindow,
  configPath,
  defaultProjectPath,
  endCodex,
  expect,
  openCodexManager,
  openCodexEnvironment,
  openCodexFolderPicker,
  networkDigest,
  projectPath,
  readState,
  resumeCodex,
  runCodex,
  requestEndCodex,
  selectCodexProject,
  session,
  sessions,
  startCodex,
  startCodexInFolder,
  test,
} from '../helpers/codex-helpers';

test('New Session uses the default workspace immediately and exposes tmux details with redacted proxy diagnostics', async ({
  page,
  request,
}) => {
  const directoryRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/host/directories'))
      directoryRequests.push(request.url());
  });
  const manager = await openCodexManager(page);
  const applicationMenus = page.getByRole('navigation', {
    name: 'Application menus',
  });
  await expect(
    applicationMenus.getByRole('button', { name: 'Sessions', exact: true }),
  ).toBeVisible();
  await expect(
    applicationMenus.getByRole('button', { name: 'File', exact: true }),
  ).toHaveCount(0);
  await expect(
    applicationMenus.getByRole('button', { name: 'View', exact: true }),
  ).toHaveCount(0);
  await expect(manager.getByTestId('codex-default-project')).toHaveText(
    defaultProjectPath,
  );
  const defaultDetails = manager.locator('.codex-default-project');
  await expect(manager.getByTestId('codex-default-project-name')).toHaveText(
    defaultProjectPath.split('/').filter(Boolean).at(-1)!,
  );
  await expect(manager.getByTestId('codex-default-project')).toBeHidden();
  await defaultDetails.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(manager.getByTestId('codex-default-project')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(manager.getByTestId('codex-default-project')).toBeHidden();
  await expect(
    manager.getByLabel('Project directory', { exact: true }),
  ).toHaveCount(0);
  await expect(manager.locator('.codex-environment-notice')).toHaveCount(0);
  await expect(manager.getByTestId('codex-environment-status')).toContainText(
    'CLI ready',
  );
  const environment = await openCodexEnvironment(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(environment).not.toContainText('fixture-password');
  await expect(environment).toContainText(configPath);
  await expect(environment).toContainText('127.0.0.1:17890');
  const environmentId = await environment.getAttribute('data-window-id');
  await activate(
    page,
    page.locator('.ns-window:has([data-testid="codex-manager"])'),
  );
  await applicationMenu(page, 'Sessions');
  await menuItem(page, 'Environment').click();
  await expect(environment).toHaveCount(1);
  await expect(environment).toHaveAttribute('data-window-id', environmentId!);
  await environment.getByRole('button', { name: /^Close / }).click();
  const { window, id } = await startCodex(page, false, true);
  await expect(
    applicationMenus.getByRole('button', { name: 'Project', exact: true }),
  ).toBeVisible();
  expect(directoryRequests).toEqual([]);
  const current = await session(request, id);
  expect(current.projectPath).toBe(defaultProjectPath);
  expect(current.tmuxSession).toMatch(/^axv-codex-/);
  expect(current.tmuxSession.endsWith(current.runId)).toBeTruthy();
  expect(
    current.tmuxSocket.endsWith(`/${process.env.E2E_CODEX_TMUX_SOCKET}`),
  ).toBeTruthy();
  await expect(window).toHaveAttribute(
    'aria-label',
    `Codex · ${defaultProjectPath.split('/').filter(Boolean).at(-1)}`,
  );
  await expect(window.locator('.codex-primary-toolbar')).not.toContainText(
    'Host',
  );
  await expect(window.getByTestId('codex-run-id')).toHaveCount(0);
  await runCodex(window, 'network');
  await expect(codexOutput(window)).toContainText(`NETWORK ${networkDigest}`);
  const more = window.getByRole('button', {
    name: 'More Codex actions',
    exact: true,
  });
  await more.focus();
  await more.press('Enter');
  await expect(menuItem(page, 'Details')).toBeVisible();
  await expect(window.getByLabel('Codex terminal input')).not.toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.ns-menu-layer')).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowUp');
  await expect(menuItem(page, 'Details')).toHaveClass(/is-selected/);
  await page.keyboard.press('Enter');
  const details = page.getByRole('dialog', { name: 'Codex Session Details' });
  await expect(details).toContainText(current.projectPath);
  await expect(details).toContainText(current.runId);
  await expect(
    details.getByText('Terminal size', { exact: true }),
  ).toBeVisible();
  await expect(details.getByText(/^\d+ × \d+$/)).toBeVisible();
  await expect(
    details.getByText('Terminal connected', { exact: true }),
  ).toBeVisible();
  await expect(
    details.getByText(current.tmuxSession, { exact: true }),
  ).toBeVisible();
  await expect(details).toContainText(current.attachCommand);
  await expect(details).toContainText(current.tmuxSocket);
  await expect(
    details.getByRole('button', { name: 'Copy Command', exact: true }),
  ).toBeVisible();
  await expect(window.getByLabel('Codex terminal input')).not.toBeFocused();
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  await endCodex(page, window);
  await openCodexFolderPicker(page);
  const recent = manager.getByRole('button', {
    name: 'Recent Projects',
    exact: true,
  });
  if (await recent.count()) {
    await recent.click();
    await expect(
      page
        .getByRole('menu', { name: 'Recent Projects', exact: true })
        .getByRole('menuitem', {
          name: `${defaultProjectPath.split('/').at(-1)} ${defaultProjectPath.slice(0, defaultProjectPath.lastIndexOf('/'))}`,
          exact: true,
        }),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');
  } else
    await expect(
      manager.getByRole('region', { name: 'Recent projects', exact: true }),
    ).toHaveCount(0);
  await manager.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(
    manager.getByRole('button', { name: 'New in Folder', exact: true }),
  ).toBeFocused();
});

test('Codex selects a real project and preserves the same process through close, reopen and reload', async ({
  page,
  request,
}) => {
  const { window, id, runId } = await startCodexInFolder(page);
  expect((await session(request, id)).projectPath).toBe(projectPath);
  await runCodex(window, 'state retained-project-state');
  const original = await readState(window, 'before-close');
  expect(original.value).toBe('retained-project-state');
  await window.getByRole('button', { name: /^Close / }).click();
  await expect(window).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect
    .poll(async () => (await session(request, id)).connections)
    .toBe(0);
  expect((await session(request, id)).status).toBe('running');
  const manager = await openCodexManager(page);
  const row = manager.locator(
    `[data-session-id="${id}"][data-run-id="${runId}"]`,
  );
  const filters = manager.getByRole('group', {
    name: 'Session list',
    exact: true,
  });
  const unarchived = filters.getByRole('button', {
    name: 'Unarchived',
    exact: true,
  });
  const archived = filters.getByRole('button', {
    name: 'Archived',
    exact: true,
  });
  await expect(unarchived).toHaveAttribute('aria-pressed', 'true');
  await expect(archived).toHaveAttribute('aria-pressed', 'false');
  await archived.focus();
  await archived.press('Enter');
  await expect(archived).toHaveAttribute('aria-pressed', 'true');
  await expect(unarchived).toHaveAttribute('aria-pressed', 'false');
  await expect(archived).toBeFocused();
  await expect(row).toHaveCount(0);
  await unarchived.focus();
  await unarchived.press('Space');
  await expect(unarchived).toHaveAttribute('aria-pressed', 'true');
  await expect(archived).toHaveAttribute('aria-pressed', 'false');
  await expect(unarchived).toBeFocused();
  await expect(row.getByTestId('codex-session-project')).toHaveText(
    projectPath.split('/').filter(Boolean).at(-1)!,
  );
  await expect(row.getByTestId('codex-session-project')).toHaveAttribute(
    'title',
    projectPath,
  );
  await expect(
    row.getByRole('button', { name: 'Details', exact: true }),
  ).toHaveCount(0);
  const rowMenu = await codexRowMenu(page, row);
  await rowMenu.getByRole('menuitem', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Codex Session Details' });
  await expect(details).toContainText(runId);
  await expect(details).toContainText(projectPath);
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(
    row.getByRole('button', { name: /^More session actions for / }),
  ).toBeFocused();
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  const resumed = codexWindow(page, id, runId);
  await expect(resumed.getByTestId('codex-status')).toHaveAttribute(
    'data-state',
    'connected',
  );
  expect(await readState(resumed, 'after-close')).toEqual(original);
  await expect
    .poll(async () => JSON.stringify(await persistedLayout(page, request)))
    .toContain(id);
  await page.reload();
  await expect(resumed.getByTestId('codex-status')).toHaveAttribute(
    'data-state',
    'connected',
  );
  expect(await readState(resumed, 'after-reload')).toEqual(original);
  await endCodex(page, resumed);
  await expect
    .poll(async () => (await session(request, id)).status)
    .toBe('ended');
  await expect(resumed.getByTestId('codex-status')).toHaveAttribute(
    'data-state',
    'ended',
  );
});

test('Codex keeps separate sessions and lets multiple clients share one without taking it over', async ({
  page,
  request,
  browser,
}) => {
  const first = await startCodex(page);
  await runCodex(first.window, 'state first-project');
  const original = await readState(first.window, 'first');
  const second = await startCodex(page);
  const independent = await readState(second.window, 'second');
  expect(independent.pid).not.toBe(original.pid);
  expect(independent.value).toBe('initial');
  const context = await browser.newContext();
  try {
    const peer = await context.newPage();
    await peer.goto(process.env.E2E_BASE_URL!);
    const manager = await openCodexManager(peer);
    const firstRow = manager.locator(
      `[data-session-id="${first.id}"][data-run-id="${first.runId}"]`,
    );
    const secondRow = manager.locator(
      `[data-session-id="${second.id}"][data-run-id="${second.runId}"]`,
    );
    // Untitled sessions in the same project keep a short run reference so
    // their compact rows are distinguishable before opening either one.
    for (const [row, runId] of [
      [firstRow, first.runId],
      [secondRow, second.runId],
    ] as const) {
      await expect(row.getByTestId('codex-run-id')).toHaveText(
        `Run ${runId.slice(0, 8)}`,
      );
      await expect(row.getByTestId('codex-run-id')).toHaveAttribute(
        'title',
        runId,
      );
    }
    const rowMenu = await codexRowMenu(peer, firstRow);
    await rowMenu
      .getByRole('menuitem', { name: 'Details', exact: true })
      .click();
    const details = peer.getByRole('dialog', { name: 'Codex Session Details' });
    await expect(details).toContainText(first.runId);
    await expect(details).not.toContainText(second.runId);
    await expect(details).toContainText(defaultProjectPath);
    await details.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(
      firstRow.getByRole('button', { name: /^More session actions for / }),
    ).toBeFocused();
    await firstRow.getByRole('button', { name: 'Open', exact: true }).click();
    const peerWindow = codexWindow(peer, first.id, first.runId);
    await expect(peerWindow.getByTestId('codex-status')).toHaveAttribute(
      'data-state',
      'connected',
    );
    expect(await readState(peerWindow, 'peer')).toEqual(original);
    await expect
      .poll(async () => (await session(request, first.id)).connections)
      .toBe(2);
    await endCodex(page, second.window);
    await resumeCodex(page, first.id, first.runId);
    expect(await readState(first.window, 'unaffected')).toEqual(original);
    await endCodex(peer, peerWindow);
    await expect(first.window.getByTestId('codex-status')).toHaveAttribute(
      'data-state',
      'ended',
    );
  } finally {
    await context.close();
  }
});

test('Codex remains mounted while hidden and yields input to desktop navigation and end confirmation', async ({
  page,
}) => {
  const sockets: WebSocket[] = [];
  const frames: (string | Buffer)[] = [];
  page.on('websocket', (socket) => {
    if (!socket.url().includes('/api/host/codex/')) return;
    sockets.push(socket);
    socket.on('framesent', (frame) => frames.push(frame.payload));
  });
  const { window } = await startCodex(page);
  const input = window.getByLabel('Codex terminal input');
  await runCodex(window, 'state mounted');
  const before = await readState(window, 'before-hide');
  await window.getByRole('button', { name: /^Shade / }).click();
  await expect(input).not.toBeFocused();
  await window.getByRole('button', { name: /^Unshade / }).click();
  await window.getByRole('button', { name: /^Miniaturize / }).click();
  await expect(window).toBeHidden();
  await activate(page, window);
  await switchWorkspace(page, 2);
  await expect(window).toBeHidden();
  await expect(input).not.toBeFocused();
  await switchWorkspace(page, 1);
  expect(await readState(window, 'after-hide')).toEqual(before);
  expect(sockets).toHaveLength(1);
  await input.press('F10');
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(input).not.toBeFocused();
  await page.keyboard.press('Escape');
  const dialog = await requestEndCodex(page, window);
  const frameCount = frames.length;
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Alt+2');
  expect(frames).toHaveLength(frameCount);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(await readState(window, 'after-cancel')).toEqual(before);
});

test('Codex transmits Unicode paste and IME composition as exact UTF-8', async ({
  page,
  browserName,
}) => {
  const { window } = await startCodex(page);
  const input = window.getByLabel('Codex terminal input');
  await expect(input).toBeEditable();
  await input.focus();
  await input.pressSequentially('echo ');
  await input.evaluate((element) => {
    const clipboard = new DataTransfer();
    clipboard.setData('text/plain', '你好 ✓🙂');
    const event = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, 'clipboardData', { value: clipboard });
    element.dispatchEvent(event);
  });
  await input.press('Enter');
  await expect(codexOutput(window)).toContainText(
    'HEX e4bda0e5a5bd20e29c93f09f9982',
  );
  if (browserName === 'chromium') {
    await input.pressSequentially('echo ');
    const protocol = await page.context().newCDPSession(page);
    try {
      await protocol.send('Input.imeSetComposition', {
        text: '输入🙂',
        selectionStart: 4,
        selectionEnd: 4,
      });
      await protocol.send('Input.insertText', { text: '输入🙂' });
    } finally {
      await protocol.detach();
    }
    await expect(codexOutput(window)).toContainText('输入🙂');
    await input.press('Enter');
    await expect(codexOutput(window)).toContainText('HEX e8be93e585a5f09f9982');
  }
});

test('the Codex Session menu ends the selected run without affecting another same-named window', async ({
  page,
  request,
}) => {
  const first = await startCodex(page);
  const second = await startCodex(page);
  expect(await second.window.getAttribute('aria-label')).toBe(
    await first.window.getAttribute('aria-label'),
  );
  const selectWindow = async (window: Locator) => {
    await page
      .getByRole('button', { name: 'Window Overview', exact: true })
      .click();
    await window.getByRole('button', { name: /^Switch to / }).click();
    await expect(window).toHaveClass(/is-active/);
  };
  const alive = await readState(second.window, 'other-window');
  await selectWindow(first.window);
  await applicationMenu(page, 'Session');
  const menu = page.getByRole('menu', { name: 'Session', exact: true });
  await menu
    .getByRole('menuitem', { name: 'End Session', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'End Codex session?' });
  expect((await session(request, first.id)).status).toBe('running');
  const [endRequest] = await Promise.all([
    page.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        new URL(request.url()).pathname.endsWith('/end'),
    ),
    dialog.getByRole('button', { name: 'End Session', exact: true }).click(),
  ]);
  expect(new URL(endRequest.url()).pathname).toBe(
    `/api/host/codex/sessions/${first.id}/runs/${first.runId}/end`,
  );
  await expect
    .poll(async () => (await session(request, first.id)).status)
    .toBe('ended');
  expect((await session(request, second.id)).status).toBe('running');
  await selectWindow(second.window);
  expect(await readState(second.window, 'still-running')).toEqual(alive);
  await selectWindow(first.window);
  await first.window.getByRole('button', { name: /^Close / }).click();
  await expect(menu).toHaveCount(0);
});

test('dragging a Codex window sends distinct sizes and keeps its tmux terminal attached', async ({
  page,
}) => {
  const sockets: WebSocket[] = [];
  const sizes: string[] = [];
  page.on('websocket', (socket) => {
    if (!socket.url().includes('/api/host/codex/')) return;
    sockets.push(socket);
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return;
      const { resize } = JSON.parse(payload);
      if (resize) sizes.push(resize.join('x'));
    });
  });
  const { window } = await startCodex(page);
  await runCodex(window, 'lines');
  await expect(codexOutput(window)).toContainText('HISTORY 099');

  for (const [dx, dy] of [
    [180, 120],
    [-240, -160],
  ]) {
    const before = sizes.length;
    const { width } = await bounds(window);
    const corner = await bounds(window.locator('[data-resize="se"]'));
    const x = corner.x + corner.width / 2;
    const y = corner.y + corner.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 24 });
    await page.mouse.up();
    await expect
      .poll(async () => (await bounds(window)).width)
      .toBe(width + dx);
    await expect.poll(() => sizes.length).toBeGreaterThan(before);
    await runCodex(window, 'size');
    await expect(codexOutput(window)).toContainText(`SIZE ${sizes.at(-1)}`);
    const sent = sizes.slice(before);
    expect(sent).toHaveLength(new Set(sent).size);
  }
  expect(sockets).toHaveLength(1);
});

test('Codex wheel scrolling moves tmux history without sending arrow keys to its composer', async ({
  page,
}) => {
  const binary: (string | Buffer)[] = [];
  page.on('websocket', (socket) => {
    if (socket.url().includes('/api/host/codex/'))
      socket.on('framesent', (frame) => {
        if (Buffer.isBuffer(frame.payload)) binary.push(frame.payload);
      });
  });
  const { window } = await startCodex(page);
  await runCodex(window, 'lines');
  await expect(codexOutput(window)).toContainText('HISTORY 099');
  await expect(codexOutput(window)).not.toContainText('HISTORY 030');
  const before = binary.length;
  const screen = window.locator('.xterm-screen');
  await screen.hover();
  await page.mouse.wheel(0, -1400);
  await expect(codexOutput(window)).not.toContainText('HISTORY 099');
  await expect(codexOutput(window)).toContainText(/HISTORY 0[0-7]\d/);
  expect(binary.slice(before)).toHaveLength(0);
  // Typing must leave copy mode and reach the CLI; accidental wheel-generated
  // Up keys would have recalled "lines" and corrupt this command.
  expect((await readState(window, 'after-scroll')).value).toBe('initial');
});

test('closing the Codex picker cancels pending directory loading and reopening ignores its stale response', async ({
  page,
}) => {
  const manager = await openCodexFolderPicker(page);
  await expect(
    manager.getByRole('button', { name: 'Go', exact: true }),
  ).toBeEnabled();
  let delayedRequest: Request | undefined;
  let canceled = false;
  let releaseResponse = () => {};
  let responseFinished = () => {};
  const responseHeld = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  const responseReleased = new Promise<void>((resolve) => {
    responseFinished = resolve;
  });
  page.on('requestfailed', (request) => {
    if (request === delayedRequest) canceled = true;
  });
  await page.route('**/api/host/directories?*', async (route) => {
    if (
      new URL(route.request().url()).searchParams.get('path') !== projectPath ||
      delayedRequest
    ) {
      await route.continue();
      return;
    }
    delayedRequest = route.request();
    const response = await route.fetch();
    await responseHeld;
    try {
      await route.fulfill({ response });
    } finally {
      responseFinished();
    }
  });
  try {
    await manager
      .getByLabel('Project directory', { exact: true })
      .fill(projectPath);
    await manager.getByRole('button', { name: 'Go', exact: true }).click();
    await expect.poll(() => !!delayedRequest).toBe(true);
    await expect(
      manager.getByLabel('Project directory', { exact: true }),
    ).toBeEditable();
    for (const name of ['Go', 'Home', 'Up', 'Start Here'])
      await expect(
        manager.getByRole('button', { name, exact: true }),
      ).toBeDisabled();
    await expect(manager.getByLabel('Host folders')).toHaveAttribute(
      'aria-busy',
      'true',
    );
    await manager.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(
      manager.getByLabel('Project directory', { exact: true }),
    ).toHaveCount(0);
    const reopened = await openCodexFolderPicker(page);
    await expect(
      reopened.getByRole('button', { name: 'Go', exact: true }),
    ).toBeEnabled();
    const selected = `${projectPath}/nested`;
    await reopened
      .getByLabel('Project directory', { exact: true })
      .fill(selected);
    await reopened.getByRole('button', { name: 'Go', exact: true }).click();
    await expect(reopened.getByText('No subfolders.')).toBeVisible();
    releaseResponse();
    await responseReleased;
    await expect.poll(() => canceled).toBe(true);
    await expect(
      reopened.getByLabel('Project directory', { exact: true }),
    ).toHaveValue(selected);
    await expect(reopened.getByTestId('codex-directory-context')).toHaveCount(
      0,
    );
    await expect(
      reopened.getByRole('button', {
        name: 'Start Here',
        exact: true,
      }),
    ).toBeEnabled();
    await expect(
      reopened.getByRole('button', { name: 'Open folder nested', exact: true }),
    ).toHaveCount(0);
    await expect(reopened.getByRole('alert')).toHaveCount(0);
  } finally {
    releaseResponse();
  }
});

test('Codex reports a missing dependency and refreshes availability without starting a process', async ({
  page,
  request,
}) => {
  const response = await request.get('/api/host/codex/info');
  const available = (await response.json()) as Record<string, unknown>;
  await page.route('**/api/host/codex/info', (route) =>
    route.fulfill({
      json: {
        ...available,
        ready: false,
        reason: 'Install tmux with brew install tmux, then refresh.',
        tmuxPath: undefined,
        tmuxVersion: undefined,
      },
    }),
  );
  await page.reload();
  await expect(
    page.locator('[data-app-id="welcome"]').getByRole('button', {
      name: 'Codex',
      exact: true,
    }),
  ).toHaveCount(1);
  const manager = await openCodexManager(page);
  await expect(manager).toContainText('Install tmux');
  await expect(
    manager.getByRole('button', { name: 'New Session', exact: true }),
  ).toBeDisabled();
  expect(
    (await sessions(request)).filter((item) => item.status === 'running'),
  ).toHaveLength(0);
  await page.unroute('**/api/host/codex/info');
  await manager
    .locator('.codex-environment-notice')
    .getByRole('button', { name: 'Environment', exact: true })
    .click();
  const environment = page.locator('[data-app-id="codex-environment"]');
  await environment
    .getByRole('button', { name: 'Refresh', exact: true })
    .click();
  await expect(environment.getByRole('status')).toHaveText('CLI ready');
  await environment.getByRole('button', { name: /^Close / }).click();
  await expect(manager.locator('.codex-environment-notice')).toHaveCount(0);
  await expect(manager.getByTestId('codex-environment-status')).toContainText(
    'CLI ready',
  );
  await expect(
    manager.getByRole('button', { name: 'New Session', exact: true }),
  ).toBeEnabled();
});

test('Codex marks natural exit final and does not create a replacement session', async ({
  page,
  request,
}) => {
  const { window, id } = await startCodex(page);
  const count = (await sessions(request)).length;
  await runCodex(window, 'exit');
  await expect(window.getByTestId('codex-status')).toHaveAttribute(
    'data-state',
    'ended',
  );
  await expect
    .poll(async () => (await session(request, id)).status)
    .toBe('ended');
  await page.reload();
  await expect(window.getByTestId('codex-status')).toHaveAttribute(
    'data-state',
    'ended',
  );
  expect((await sessions(request)).length).toBe(count);
});

test('Codex keeps setup discoverable before installation without starting a process', async ({
  page,
  request,
}) => {
  const response = await request.get('/api/host/codex/info');
  const available = (await response.json()) as Record<string, unknown>;
  await page.route('**/api/host/codex/info', (route) =>
    route.fulfill({
      json: {
        ...available,
        installed: false,
        ready: false,
        codexPath: undefined,
        codexVersion: undefined,
        reason: 'Codex is not installed on this host.',
        guidance: [
          'Install the official CLI with npm install -g @openai/codex, then check again.',
        ],
      },
    }),
  );
  await page.reload();
  const welcome = page.locator('[data-app-id="welcome"]');
  const welcomeLauncher = welcome.getByRole('button', {
    name: 'Codex',
    exact: true,
  });
  await activate(page, welcome);
  await expect(
    welcome.getByRole('button', { name: 'Refresh', exact: true }),
  ).toHaveCount(0);
  await expect(welcomeLauncher).toBeVisible();
  await expect(page.locator('[data-dock-app="codex"]')).toBeVisible();
  await expect(
    page.getByRole('group', { name: 'Desktop icons' }).getByRole('button', {
      name: 'Codex',
      exact: true,
      includeHidden: true,
    }),
  ).toHaveCount(0);
  await page
    .getByRole('button', { name: 'Workspace menu', exact: true })
    .click();
  await menuItem(page, 'Applications').click();
  await expect(menuItem(page, 'Codex')).toBeVisible();
  await menuItem(page, 'Codex').click();
  const manager = page.getByTestId('codex-manager');
  await expect(manager).toBeVisible();
  await expect(manager).toContainText('Codex is not installed on this host.');
  await expect(
    manager.getByRole('button', { name: 'New Session', exact: true }),
  ).toBeDisabled();
  expect(
    (await sessions(request)).filter((item) => item.status === 'running'),
  ).toHaveLength(0);
  await page.unroute('**/api/host/codex/info');
  await page.reload();
  await activate(page, welcome);
  await expect(welcomeLauncher).toBeVisible();
  await welcomeLauncher.click();
  await expect(manager).toBeVisible();
  await expect(manager.getByTestId('codex-environment-status')).toContainText(
    'CLI ready',
  );
  await expect(
    manager.getByRole('button', { name: 'New Session', exact: true }),
  ).toBeEnabled();
  await openCodexManager(page);
  expect(
    (await sessions(request)).filter((item) => item.status === 'running'),
  ).toHaveLength(0);
});

test('retrying a lost Codex creation response opens the original session instead of starting another process', async ({
  page,
  request,
}) => {
  const manager = await selectCodexProject(page);
  const requestIds: string[] = [];
  let firstSessionId = '';
  let firstRunId = '';
  await page.route('**/api/host/codex/sessions', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    const body = route.request().postDataJSON() as { requestId: string };
    requestIds.push(body.requestId);
    if (requestIds.length === 1) {
      const response = await route.fetch();
      expect(response.ok()).toBeTruthy();
      const current = (await response.json()).session;
      firstSessionId = current.id as string;
      firstRunId = current.runId as string;
      await route.abort('failed');
    } else await route.continue();
  });
  await manager
    .getByRole('button', { name: 'Start Here', exact: true })
    .click();
  await expect(manager.getByRole('alert')).toBeVisible();
  await expect(
    manager.getByRole('button', { name: 'Start Here', exact: true }),
  ).toBeEnabled();
  await manager
    .getByRole('button', { name: 'Start Here', exact: true })
    .click();
  await expect.poll(() => requestIds.length).toBe(2);
  expect(requestIds[1]).toBe(requestIds[0]);
  const window = codexWindow(page, firstSessionId, firstRunId);
  await expect(window.getByTestId('codex-status')).toHaveAttribute(
    'data-state',
    'connected',
  );
  expect((await readState(window, 'creation-retry')).value).toBe('initial');
  expect(
    (await sessions(request))
      .filter((item) => item.status === 'running')
      .map((item) => item.id),
  ).toEqual([firstSessionId]);
});
