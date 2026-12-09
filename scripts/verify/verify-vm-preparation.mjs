import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  binary,
  launchServer,
  root,
  scratch,
  spawnChild,
  stop,
} from '../lib/lib.mjs';
import { createPreparationHarness } from './lib-vm-preparation-harness.mjs';
import { verifyCLI } from './lib-vm-preparation-cli.mjs';

if (process.platform !== 'darwin')
  throw new Error('Native VM preparation verification requires macOS/VZ.');
const { values } = parseArgs({
  options: { yes: { type: 'boolean' }, executable: { type: 'string' } },
});
if (!values.yes)
  throw new Error(
    'Run with --yes to install pinned Lima and import a built AXV image bundle into an isolated profile and create temporary VMs for Web, CLI and SSH verification.',
  );

if (values.executable !== undefined) {
  assert.ok(
    isAbsolute(values.executable),
    '--executable requires an absolute path.',
  );
  assert.ok(
    (await stat(values.executable)).isFile(),
    '--executable must point to a regular file.',
  );
  await access(values.executable, constants.R_OK | constants.X_OK);
}

const imageBundle = process.env.AXV_VM_VERIFY_IMAGE_BUNDLE;
const preserveOnFailure = process.env.AXV_VM_VERIFY_KEEP_FAILURE === '1';
assert.ok(
  imageBundle && isAbsolute(imageBundle),
  'Set AXV_VM_VERIFY_IMAGE_BUNDLE to an absolute built Lima bundle manifest path.',
);
await access(imageBundle);
// Every artifact uses the shared test root; Lima alone needs a short socket path.
const dir = await scratch('axv-vm-');
const profile = join(dir, 'profile');
const runtimeTemporaryDirectory = join(dir, 'runtime-tmp');
const shortLimaRuntime = Buffer.byteLength(join(profile, 'lima')) > 41;
let limaDirectory;
try {
  limaDirectory = shortLimaRuntime
    ? await mkdtemp('/tmp/axv-lima-')
    : join(profile, 'lima');
} catch (error) {
  await rm(dir, { recursive: true, force: true });
  throw error;
}
console.log(`Owned verification directory: ${dir}`);
if (shortLimaRuntime)
  console.log(
    `Owned short Lima runtime directory (macOS socket-path limit): ${limaDirectory}`,
  );
const installDirectory = join(dir, 'go-bin');
const executable = join(installDirectory, 'axv');
const installSource = values.executable ? join(dir, 'candidate-axv') : binary;
const installEnvironment = {
  ...process.env,
  BINDIR: installDirectory,
  GOBIN: installDirectory,
};
const browserDirectory = join(dir, 'browser-bin');
const environment = {
  ...process.env,
  PATH: `${browserDirectory}:/usr/bin:/bin:/usr/sbin:/sbin`,
  AXV_HOME: profile,
  // Lima may reuse this environment after the verifier has preserved a failure.
  TMPDIR: runtimeTemporaryDirectory,
  GOTMPDIR: runtimeTemporaryDirectory,
  AXV_COMPUTE_SOCKET: '',
  AXV_WORKSPACE_DIR: '',
  AXV_TMUX_SOCKET: `axv-vm-${randomUUID()}`,
  DATA_DIR: '',
  ADDR: '127.0.0.1:0',
  PORT: '',
};
const state = {
  server: undefined,
  base: undefined,
  instanceId: undefined,
  databaseId: undefined,
  daemonStarted: false,
  machineId: undefined,
  createRequest: undefined,
  cliMachineId: undefined,
  cliCreateRequestId: undefined,
  hostId: undefined,
  echoServer: undefined,
};
let lastPhase;
let verificationFailed = false;

const harness = createPreparationHarness({
  dir,
  profile,
  limaDirectory,
  shortLimaRuntime,
  executable,
  installSource,
  installEnvironment,
  environment,
  root,
  state,
});
const {
  run,
  api,
  until,
  daemon,
  install,
  reopen,
  guestExec,
  discover,
  operation,
  machineAction,
  ready,
  cleanup,
} = harness;

for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    void cleanup().finally(() => process.exit(1));
  });

try {
  await mkdir(runtimeTemporaryDirectory, { mode: 0o700 });
  if (values.executable) {
    // Both installations must exercise the same candidate, even if the input path changes.
    await copyFile(values.executable, installSource);
    const { stdout } = await run(installSource, ['version']);
    const version = /^axv (\S+)$/.exec(stdout.trim());
    assert.ok(version, '--executable must report an AXV version.');
    installEnvironment.VERSION = version[1];
  }
  await install();
  await mkdir(browserDirectory, { mode: 0o700 });
  await writeFile(join(browserDirectory, 'open'), '#!/bin/sh\nexit 17\n', {
    mode: 0o700,
  });
  state.server = await launchServer({
    executable,
    cwd: dir,
    profileHome: profile,
    dataDir: join(profile, 'data'),
    env: environment,
  });
  state.base = state.server.base;
  const originalDesktop = await discover();
  await access(join(profile, 'data', 'axv.sqlite'));
  const desktopClient = '/api/bootstrap?clientId=preparation';
  ({ databaseId: state.databaseId } = await api(desktopClient));
  assert.ok(state.databaseId);
  const initial = await api('/api/compute/preparation/check');
  assert.equal(initial.configured, false);
  assert.equal((await api('/api/compute/info')).configured, false);
  const preferences = {
    wallpaper: 'dither',
    iconSnap: false,
    clock24Hour: true,
  };
  await api('/api/preferences', 'PUT', preferences);
  const planInput = {
    imageSource: 'bundle',
    imageBundle,
    storageRoot: profile,
    limaHome: limaDirectory,
    cpus: 2,
    memoryMiB: 4096,
    diskGiB: 64,
    machines: 2,
  };
  const plan = await api('/api/compute/preparation/plan', 'POST', planInput);
  assert.equal(plan.canStart, true, JSON.stringify(plan.checks));
  assert.ok(
    plan.downloads.some((item) => /lima/i.test(item.name)),
    'A fresh profile with a system-only PATH must plan private Lima installation using a verified cache hit or a download.',
  );
  console.log(
    'Native preparation plan:',
    JSON.stringify({ actions: plan.actions, downloads: plan.downloads }),
  );
  const request = {
    requestId: randomUUID(),
    planId: plan.id,
    confirmed: true,
  };
  const job = await api('/api/compute/preparation/jobs', 'POST', request);
  const duplicate = await api('/api/compute/preparation/jobs', 'POST', request);
  assert.equal(duplicate.id, job.id);
  const follower = spawnChild(executable, ['setup'], {
    cwd: dir,
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let followerOutput = '';
  follower.stdout.on('data', (data) => {
    followerOutput += data.toString();
  });
  follower.stderr.on('data', (data) => {
    followerOutput += data.toString();
  });
  await until(() => {
    if (follower.exitCode !== null) throw new Error(followerOutput);
    return followerOutput.includes(job.id);
  }, 'CLI follows the same Web preparation task');
  follower.kill('SIGINT');
  await until(
    () => follower.exitCode !== null || follower.signalCode !== null,
    'CLI detaches',
  );
  assert.notEqual(
    (await api(`/api/compute/preparation/jobs/${job.id}`)).status,
    'cancelled',
  );
  console.log(
    'CLI followed the same preparation task and detached without cancelling it.',
  );
  await until(
    async () => {
      const task = await api(`/api/compute/preparation/jobs/${job.id}`);
      if (task.phase !== lastPhase) {
        console.log(`Preparation: ${task.phase} (${task.status})`);
        lastPhase = task.phase;
      }
      if (['failed', 'interrupted', 'cancelled'].includes(task.status))
        throw new Error(`Preparation did not finish: ${JSON.stringify(task)}`);
      assert.equal(
        (await api('/api/runtime')).instanceId,
        originalDesktop.instanceId,
      );
      return task.status === 'succeeded' && task;
    },
    'private runtime, image and service preparation',
    30 * 60_000,
  );
  const environmentReady = await ready();
  state.hostId = environmentReady.runtime.hostId;
  assert.equal(
    (await api('/api/runtime')).instanceId,
    originalDesktop.instanceId,
  );
  const preparedDesktop = await api(desktopClient);
  assert.equal(preparedDesktop.databaseId, state.databaseId);
  assert.deepEqual(preparedDesktop.preferences, preferences);
  const hostConfig = JSON.parse(
    await readFile(join(profile, 'host.json'), 'utf8'),
  );
  assert.ok(hostConfig.lima.binary.startsWith(join(profile, 'tools', 'lima')));
  const info = await api('/api/compute/info');
  const image = info.images.find((item) => item.provider === 'lima');
  assert.ok(image, 'Verified setup must expose a native Lima image.');
  state.createRequest = {
    requestId: randomUUID(),
    start: true,
    spec: {
      name: `Preparation verification ${randomUUID().slice(0, 8)}`,
      provider: 'lima',
      imageId: image.id,
      kind: 'task',
      resources: {
        cpus: 2,
        memoryMiB: 2048,
        diskGiB: Math.max(10, image.minRootGiB || 0),
      },
      projectGiB: 2,
      retainVolume: false,
      ttlSeconds: 3600,
    },
  };
  const created = await api(
    '/api/compute/machines',
    'POST',
    state.createRequest,
  );
  state.machineId = created.machine.id;
  await operation(created.operation.id);
  const health = await api(
    `/api/compute/machines/${state.machineId}/guest/health`,
  );
  assert.equal(health.machineId, state.machineId);
  assert.ok(health.bootId);
  const volumeId = (await api(`/api/compute/machines/${state.machineId}`)).spec
    .volumeId;
  assert.ok(volumeId);
  const projectToken = randomUUID();
  await guestExec([
    'sh',
    '-c',
    'printf "%s" "$1" > axv-install-check.txt',
    'sh',
    projectToken,
  ]);
  console.log(`Created a ready native VM: ${state.machineId}`);

  await install();
  await reopen();
  assert.equal((await discover()).instanceId, originalDesktop.instanceId);
  assert.equal(await guestExec(['cat', 'axv-install-check.txt']), projectToken);
  assert.equal(
    (await api(`/api/compute/machines/${state.machineId}/guest/health`)).bootId,
    health.bootId,
    'Reinstallation must leave the foreground service and VM running.',
  );

  await stop(state.server.child);
  assert.equal(state.server.child.exitCode, 0);
  state.server = undefined;
  state.base = undefined;
  state.daemonStarted = true;
  await reopen();
  await discover();
  const daemonReady = await ready();
  assert.equal(daemonReady.runtime.hostId, environmentReady.runtime.hostId);
  assert.equal(
    (await api(`/api/compute/machines/${state.machineId}/guest/health`)).bootId,
    health.bootId,
    'Foreground shutdown and a new host must preserve the VM boot.',
  );
  await daemon('start');
  await daemon('restart');
  await discover();
  await ready();
  assert.equal(
    (await api(`/api/compute/machines/${state.machineId}`)).spec.volumeId,
    volumeId,
  );
  assert.equal(await guestExec(['cat', 'axv-install-check.txt']), projectToken);
  assert.equal(
    (await api(`/api/compute/machines/${state.machineId}/guest/health`)).bootId,
    health.bootId,
    'Desktop restart must preserve the VM and independent host.',
  );
  await machineAction('stop');
  await daemon('stop');
  state.base = undefined;
  await daemon('start');
  await discover();
  await ready();
  await until(async () => {
    const machine = await api(`/api/compute/machines/${state.machineId}`);
    assert.equal(machine.desired, 'stopped');
    return machine.status === 'stopped';
  }, 'a stopped VM remains stopped across service startup');
  const tasks = await api('/api/compute/preparation/check');
  assert.equal(tasks.activeJob, undefined);
  assert.equal(tasks.latestJob.id, job.id);
  await verifyCLI({ dir, profile, executable, state, harness }, info, image);
  console.log(
    'Native VM preparation passed: installed entry and default data, private Lima, verified image, live activation, CLI/Web task sharing, VM/guest creation, reinstall and restart preserving boot and project data, foreground ownership, daemon reuse and explicit VM startup.',
  );
} catch (error) {
  verificationFailed = true;
  throw error;
} finally {
  await cleanup(verificationFailed && preserveOnFailure);
}
