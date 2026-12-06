import { initializeTestTemp } from '../lib/test-temp.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { createCodexFixture } from '../lib/codex-fixture.mjs';
import { createShellEnvironment } from '../lib/shell-fixture.mjs';
import { verifyProfileLog } from '../lib/profile-log-check.mjs';
import {
  binary,
  captureCommand,
  dispose,
  launchServer,
  project,
  scratch,
  stop,
} from '../lib/lib.mjs';
import {
  cloudflareDisabledSmoke,
  remoteDisabledSmoke,
} from './lib-smoke-remote.mjs';
import {
  codexSmoke,
  connectTerminal,
  resumedCodexSmoke,
  shellMarker,
  terminalSmoke,
} from './lib-smoke-terminal.mjs';

initializeTestTemp({ isolatedCache: true });

const executable = resolve(process.env.AXV_SMOKE_BINARY || binary);
const dir = await scratch();
let cleaning;
let codex;
let shellEnvironment;
const terminalSockets = new Set();
const servers = new Set();
const databaseIdentities = new Map();

function cleanup() {
  cleaning ??= (async () => {
    const errors = [];
    for (const session of terminalSockets) {
      try {
        session.socket.close();
      } catch (error) {
        errors.push(error);
      }
    }
    const results = await Promise.allSettled(
      [...servers].map((server) => stop(server.child)),
    );
    errors.push(
      ...results
        .filter((result) => result.status === 'rejected')
        .map((result) => result.reason),
    );
    try {
      await codex?.cleanup();
    } catch (error) {
      errors.push(error);
    }
    try {
      await dispose(errors.length ? undefined : dir);
    } catch (error) {
      errors.push(error);
    }
    if (errors.length)
      throw new AggregateError(
        errors,
        `Production smoke cleanup failed; retained ${dir}.`,
      );
  })();
  return cleaning;
}

for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    void cleanup().then(
      () => process.exit(1),
      (error) => {
        console.error(error);
        process.exit(1);
      },
    );
  });

async function start(options = {}) {
  const { env, ...settings } = options;
  const server = await launchServer({
    cwd: dir,
    profileHome: codex?.env.AXV_HOME || join(dir, 'axv-home'),
    dataDir: join(dir, 'data'),
    ...settings,
    executable,
    env: {
      ...shellEnvironment,
      AXV_WORKSPACE_DIR: join(dir, 'axv-home', 'workspace'),
      AXV_TMUX_SOCKET: `axv-test-${basename(dir)}`,
      ...codex?.env,
      ...env,
    },
  });
  servers.add(server);
  const bootstrap = await fetch(
    `${server.base}/api/bootstrap?clientId=smoke-binding`,
    {
      signal: AbortSignal.timeout(10_000),
    },
  );
  assert.equal(bootstrap.status, 200);
  databaseIdentities.set(server.base, (await bootstrap.json()).databaseId);
  return server;
}

function invoke(args, env = {}) {
  return captureCommand(executable, args, {
    cwd: dir,
    env: {
      ...process.env,
      AXV_COMPUTE_SOCKET: '',
      ADDR: '127.0.0.1:0',
      DATA_DIR: join(dir, 'unexpected-data'),
      AXV_HOME: join(dir, 'axv-home'),
      AXV_WORKSPACE_DIR: join(dir, 'axv-home', 'workspace'),
      AXV_TMUX_SOCKET: `axv-test-${basename(dir)}`,
      ...env,
    },
    timeout: 5000,
    allowFailure: true,
  });
}

function fetchBounded(url, options = {}) {
  const headers = new Headers(options.headers);
  const identity = databaseIdentities.get(new URL(url).origin);
  if (identity && !headers.has('X-AXV-Database-ID'))
    headers.set('X-AXV-Database-ID', identity);
  return fetch(url, {
    ...options,
    headers,
    signal: AbortSignal.timeout(10_000),
  });
}

async function json(base, path, method = 'GET', body) {
  const response = await fetchBounded(`${base}/api${path}`, {
    method,
    headers:
      body === undefined
        ? { Origin: base }
        : { Origin: base, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await response.json();
  assert.ok(
    response.ok,
    `${method} ${path}: ${response.status} ${JSON.stringify(value)}`,
  );
  return value;
}

async function until(check, description, details = () => '') {
  const deadline = Date.now() + 10_000;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, `Timed out: ${description}. ${details()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const ctx = {
  dir,
  getCodex: () => codex,
  terminalSockets,
  databaseIdentities,
  invoke,
  fetchBounded,
  json,
  until,
};

try {
  const invalidEnvironment = { ADDR: 'invalid', PORT: 'invalid' };
  for (const args of [
    ['help'],
    ['--help'],
    ['-h'],
    ['serve', '--help'],
    ['serve', '-h'],
  ]) {
    const result = await invoke(args, invalidEnvironment);
    assert.equal(result.code, 0);
    assert.match(result.stdout, new RegExp(`Usage:\\s+${project} `));
    assert.equal(result.stderr, '');
  }
  let expectedVersion = process.env.VERSION;
  if (expectedVersion === undefined) {
    try {
      const receipt = JSON.parse(
        await readFile(`${executable}.build.json`, 'utf8'),
      );
      if (typeof receipt.version === 'string' && receipt.version.trim())
        expectedVersion = receipt.version.trim();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  expectedVersion ??= 'dev';
  for (const args of [['version'], ['--version']]) {
    const result = await invoke(args, invalidEnvironment);
    assert.equal(result.code, 0);
    assert.equal(result.stdout, `${project} ${expectedVersion}\n`);
    assert.equal(result.stderr, '');
  }
  for (const args of [
    ['unknown'],
    ['--addr', '127.0.0.1:0'],
    ['version', 'extra'],
    ['serve', '--unknown'],
    ['serve', 'extra'],
    ['serve', '--addr'],
    ['serve', '--addr', ''],
    ['serve', '--data-dir', ' '],
    ['serve', '--addr', '--data-dir', 'unused'],
    ['serve', '--addr', 'invalid'],
  ]) {
    const result = await invoke(args);
    assert.equal(
      result.code,
      args.at(-1) === 'invalid' ? 1 : 2,
      `Expected failure for ${JSON.stringify(args)}`,
    );
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^error: /);
  }
  const invalidConfig = await invoke(['serve'], invalidEnvironment);
  assert.equal(invalidConfig.code, 1);
  assert.match(invalidConfig.stderr, /invalid listen address/);
  assert.deepEqual(
    await readdir(dir),
    [],
    'Information and invalid commands must not create data.',
  );

  shellEnvironment = await createShellEnvironment(dir);
  codex = await createCodexFixture(dir);
  const first = await start();
  await remoteDisabledSmoke(ctx, first.base);
  await cloudflareDisabledSmoke(ctx, first.base);
  const logPath = (await json(first.base, '/compute/environment')).logPath;
  assert.equal(
    typeof logPath,
    process.platform === 'win32' ? 'undefined' : 'string',
  );
  const duplicate = await invoke(['serve']);
  assert.equal(duplicate.code, 1);
  assert.match(duplicate.stderr, /desktop already running for this profile/);
  const collision = await invoke(
    [
      'serve',
      '--addr',
      new URL(first.base).host,
      '--data-dir',
      join(dir, 'collision-data'),
    ],
    { AXV_HOME: join(dir, 'collision-profile') },
  );
  assert.equal(collision.code, 1);
  assert.match(collision.stderr, /error: listen tcp/);
  assert.ok(!collision.stdout.includes('DESKTOP_READY'));
  assert.equal((await fetchBounded(`${first.base}/api/health`)).status, 200);
  const html = await (await fetchBounded(first.base)).text();
  assert.match(html, /<div id="root">/);
  assert.match(html, /rel="manifest"[^>]*crossorigin="use-credentials"/);
  const manifestResponse = await fetchBounded(
    `${first.base}/manifest.webmanifest`,
  );
  assert.equal(manifestResponse.status, 200);
  assert.match(
    manifestResponse.headers.get('content-type'),
    /^application\/manifest\+json/,
  );
  assert.equal(manifestResponse.headers.get('cache-control'), 'no-cache');
  const manifest = await manifestResponse.json();
  assert.deepEqual(
    [manifest.id, manifest.start_url, manifest.scope, manifest.display],
    ['/', '/', '/', 'standalone'],
  );
  assert.equal(manifest.name, 'AXV');
  assert.equal(manifest.short_name, 'AXV');
  assert.equal(manifest.description, 'A personal cloud workstation.');
  for (const [path, size] of [
    ['/icons/axv-192.png', 192],
    ['/icons/axv-512.png', 512],
    ['/icons/apple-touch-icon.png', 180],
  ]) {
    const icon = await fetchBounded(`${first.base}${path}`);
    assert.equal(icon.status, 200);
    assert.match(icon.headers.get('content-type'), /^image\/png/);
    assert.equal(icon.headers.get('cache-control'), 'no-cache');
    const bytes = Buffer.from(await icon.arrayBuffer());
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(bytes.readUInt32BE(16), size);
    assert.equal(bytes.readUInt32BE(20), size);
  }
  const oldClient = await fetch(`${first.base}/api/projects`, {
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(oldClient.status, 428);
  assert.equal((await oldClient.json()).code, 'database_identity_required');
  const asset = html.match(/src="([^"]+\.js)"/)?.[1];
  assert.ok(asset, 'Production HTML must reference a bundled script.');
  assert.equal((await fetchBounded(`${first.base}${asset}`)).status, 200);
  assert.equal(
    (await fetchBounded(`${first.base}/desktop/workbench`)).status,
    200,
  );
  const terminal = await terminalSmoke(ctx, first.base);
  const persistentCodex = await codexSmoke(ctx, first.base);
  const initial = await json(first.base, '/bootstrap?clientId=smoke-browser');
  assert.ok(initial.databaseId);
  const rootPath = join(dir, 'host-project');
  const file = 'README.md';
  const fileContent = 'Host project source.\n';
  await mkdir(rootPath);
  await writeFile(join(rootPath, file), fileContent);
  const { project: registeredProject } = await json(
    first.base,
    '/projects',
    'POST',
    {
      rootPath,
    },
  );
  assert.ok(registeredProject.id);
  const preferences = {
    wallpaper: 'dither',
    iconSnap: false,
    clock24Hour: false,
  };
  await json(first.base, '/preferences', 'PUT', preferences);
  const windowId = `project-files:${registeredProject.id}`;
  const layout = {
    version: 2,
    currentWorkspaceId: 'workspace-2',
    activeWindowId: windowId,
    icons: {},
    windows: [
      {
        id: windowId,
        appId: 'project-files',
        title: registeredProject.name,
        params: { projectId: registeredProject.id },
        workspaceId: 'workspace-2',
        sticky: false,
        minimized: false,
        x: 150,
        y: 80,
        width: 620,
        height: 410,
        shaded: false,
        zoomed: false,
        viewState: {},
      },
      {
        id: 'welcome:main',
        appId: 'welcome',
        title: 'Welcome',
        params: {},
        workspaceId: 'workspace-1',
        sticky: true,
        minimized: true,
        x: 80,
        y: 90,
        width: 700,
        height: 420,
        shaded: false,
        zoomed: false,
        viewState: {},
      },
      {
        id: 'appearance:main',
        appId: 'appearance',
        title: 'Preferences',
        params: {},
        workspaceId: 'workspace-2',
        sticky: false,
        minimized: false,
        x: 800,
        y: 90,
        width: 300,
        height: 400,
        shaded: false,
        zoomed: false,
        viewState: {},
      },
    ],
    workspaces: Array.from({ length: 4 }, (_, index) => ({
      id: `workspace-${index + 1}`,
      name: index === 1 ? 'Development' : `Workspace ${index + 1}`,
      order:
        index === 1
          ? [windowId, 'appearance:main', 'welcome:main']
          : ['welcome:main'],
      activeWindowId: index === 1 ? windowId : null,
      clip:
        index === 1
          ? [
              {
                id: 'favorite',
                appId: 'project-files',
                title: registeredProject.name,
                params: { projectId: registeredProject.id },
              },
            ]
          : [],
    })),
    dock: [
      { appId: 'project-files', pinned: true },
      { appId: 'appearance', pinned: true },
    ],
  };
  await json(first.base, '/layout', 'PUT', {
    clientId: 'smoke-browser',
    layout,
  });
  await stop(first.child);
  assert.equal(
    first.child.exitCode,
    0,
    'SIGTERM must shut the service down cleanly.',
  );
  if (terminal)
    await until(() => terminal.closed, 'server shutdown closes active PTY');
  if (persistentCodex) {
    const offline = persistentCodex.offline;
    // Only the isolated fixture's recorded pane is addressed. No desktop
    // service is running to observe or forward these provider transitions.
    await captureCommand(
      'tmux',
      [
        '-S',
        offline.tmuxSocket,
        'send-keys',
        '-t',
        offline.tmuxSession,
        '-l',
        'activity resolve\ractivity complete\r',
      ],
      { cwd: dir, timeout: 5000 },
    );
    await until(async () => {
      const pane = await captureCommand(
        'tmux',
        [
          '-S',
          offline.tmuxSocket,
          'capture-pane',
          '-p',
          '-t',
          offline.tmuxSession,
        ],
        { cwd: dir, timeout: 5000 },
      );
      return pane.stdout.includes('ACTIVITY complete');
    }, 'independent runner observes completion while the desktop is stopped');
  }
  const updatedProxy = 'http://next-fixture:next-password@127.0.0.1:17891';
  const updatedProxyEnvironment = Object.fromEntries(
    (codex?.proxyKeys || []).map((key) => [key, updatedProxy]),
  );
  const updatedNetworkDigest = createHash('sha256')
    .update((codex?.proxyKeys || []).map(() => updatedProxy).join('\0'))
    .digest('hex');
  const second = await start({
    args: ['serve', '--addr', '127.0.0.1:0', '--data-dir', join(dir, 'data')],
    env: {
      ...invalidEnvironment,
      DATA_DIR: join(dir, 'ignored-data'),
      ...updatedProxyEnvironment,
    },
  });
  await remoteDisabledSmoke(ctx, second.base);
  await cloudflareDisabledSmoke(ctx, second.base);
  await resumedCodexSmoke(
    ctx,
    second.base,
    persistentCodex,
    updatedNetworkDigest,
  );
  assert.ok(
    !(await readdir(dir)).includes('ignored-data'),
    'Explicit flags must override environment configuration.',
  );
  const saved = await json(
    second.base,
    `/projects/${registeredProject.id}/file?path=${file}`,
  );
  assert.equal(saved.content, fileContent);
  assert.equal(saved.projectId, registeredProject.id);
  const recovered = await json(
    second.base,
    '/bootstrap?clientId=smoke-browser',
  );
  assert.equal(recovered.databaseId, initial.databaseId);
  assert.deepEqual(recovered.preferences, preferences);
  assert.deepEqual(recovered.layout, layout);
  const other = await json(second.base, '/bootstrap?clientId=another-browser');
  assert.equal(other.layout, null, 'Client layouts must remain isolated.');
  const download = await fetchBounded(
    `${second.base}/api/projects/${registeredProject.id}/download?path=${file}`,
  );
  assert.equal(download.status, 200);
  assert.equal(await download.text(), fileContent);
  if (terminal) {
    const restarted = await connectTerminal(ctx, second.base);
    if (process.platform !== 'win32')
      await shellMarker(ctx, restarted, 'production-restarted-pty');
    restarted.socket.close();
    await until(() => restarted.closed, 'restarted terminal closes');
  }
  await stop(second.child);
  assert.equal(second.child.exitCode, 0);
  const logRecords = await verifyProfileLog(
    codex?.env.AXV_HOME || join(dir, 'axv-home'),
    {
      logPath,
      minimumDesktopStarts: 2,
      excluded: [
        'fixture-password',
        'next-password',
        'survives-restart',
        'production-pty-ready',
        fileContent.trim(),
      ],
    },
  );
  if (process.platform !== 'win32')
    assert.ok(
      logRecords.some(
        (record) =>
          record.event === 'service.diagnostic' &&
          /^host terminal process exited .*exit_code=17 signal=0 .*close_requested=false /u.test(
            record.message,
          ),
      ),
      'Host shell exit status must reach the private profile log.',
    );
  await codex?.verifyIsolation();
  console.log(
    'Production smoke passed: CLI help/version/errors, disabled Tailscale and Cloudflare status and CLI identity without node or connector state, local-only remote controls and strict mutation input, isolated global configuration, flag precedence, dynamic ports, listener failure, graceful shutdown with active PTYs, host shell input/output/resize/interrupt/session limits/restart, Host Codex workspace/project/tmux identity/redacted proxy diagnostics/environment refresh/idempotent creation and continuation/multiple clients/detach/reattach/session isolation/metadata/recent projects/termination/process and exact-event activity review persistence across service restart/approval resolution/history context in a new process/old-run isolation, embedded UI, independent cwd, database identity, host project access, preferences, workspace shortcuts, Dock, utility windows, and isolated client layouts across restart.',
  );
} catch (error) {
  console.error('Production smoke failed:', error);
  try {
    const diagnostics = await codex?.diagnostics();
    if (diagnostics) console.error(diagnostics);
  } catch (diagnosticError) {
    console.error('Production smoke diagnostics unavailable:', diagnosticError);
  }
  throw error;
} finally {
  await cleanup();
}
