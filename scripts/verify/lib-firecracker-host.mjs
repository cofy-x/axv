import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { scratch } from '../lib/lib.mjs';
import {
  hostJSON,
  machineJSONArguments,
  requiredGuestCapabilities,
  runAcceptanceCommand,
} from './lib-firecracker-options.mjs';

export async function createFirecrackerContext(options, arch, bundle) {
  const directory = await scratch('fc-');
  const profile = join(directory, 'profile');
  // The per-machine jail and its vsock path must remain below the Unix limit.
  let shortRuntime;
  try {
    shortRuntime = await mkdtemp('/tmp/axv-fc-');
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  const configPath = join(directory, 'host.json');
  const socket = join(shortRuntime, 'socket', 'control.sock');
  const dataDir = join(shortRuntime, 'd');
  const runtimeTemporaryDirectory = join(directory, 'runtime-tmp');
  const pinnedFirecracker = join(directory, 'fc');
  const pinnedJailer = join(directory, 'jailer');
  const runId = randomUUID();
  const unit = `axv-fc-test-${runId}.service`;
  const unitDescription = `AXV native acceptance ${runId}`;
  const executable = join(directory, 'axv');
  const env = {
    ...process.env,
    AXV_HOME: profile,
    AXV_COMPUTE_SOCKET: socket,
    AXV_IMAGE_BUNDLE: '',
    AXV_WORKSPACE_DIR: '',
    DATA_DIR: '',
    ADDR: '',
    PORT: '',
    TMPDIR: runtimeTemporaryDirectory,
    GOTMPDIR: runtimeTemporaryDirectory,
  };
  const config = {
    dataDir,
    socket,
    capacity: {
      cpus: Math.min(4096, Math.max(2, availableParallelism())),
      memoryMiB: 4096,
      diskGiB: 48,
      machines: 4,
      workers: 2,
    },
    firecracker: {
      binary: pinnedFirecracker,
      jailer: pinnedJailer,
      version: options.version,
      uid: options.uid,
      gid: options.gid,
      subnet: options.subnet,
      dns: options.dns,
      cgroupParent: `system.slice/${unit}`,
    },
    images: [
      {
        id: bundle.id,
        name: bundle.name,
        provider: 'firecracker',
        arch,
        rootfs: bundle.rootfsPath,
        rootfsSHA256: bundle.rootfs.sha256,
        kernel: options.kernel,
        kernelSHA256: options['kernel-sha256'],
        minRootGiB: bundle.minRootGiB,
        guest: bundle.guest,
      },
    ],
  };
  const state = {
    hostId: undefined,
    runId,
    unit,
    unitDescription,
    machines: [],
    operations: [],
    projects: [],
    volumes: [],
  };
  const work = new AbortController();
  const probes = new Set();
  const hostArguments = [
    '--collect',
    '--service-type=exec',
    `--unit=${unit}`,
    `--description=${unitDescription}`,
    '--property=Delegate=yes',
    '--property=DelegateSubgroup=controller',
    '--property=KillMode=process',
    '--property=UMask=0077',
    '--property=TimeoutStopSec=30',
    `--property=WorkingDirectory=${directory}`,
    `--property=StandardOutput=append:${join(directory, 'host.log')}`,
    `--property=StandardError=append:${join(directory, 'host.log')}`,
    `--setenv=AXV_HOME=${profile}`,
    `--setenv=TMPDIR=${runtimeTemporaryDirectory}`,
    `--setenv=GOTMPDIR=${runtimeTemporaryDirectory}`,
    executable,
    'host',
    '--config',
    configPath,
  ];
  let hostRunning = false;
  let unitSubmitted = false;
  let inCleanup = false;
  let saving = Promise.resolve();

  function save() {
    const snapshot = JSON.stringify(state, null, 2) + '\n';
    saving = saving.then(async () => {
      await writeFile(join(directory, 'ownership.json.partial'), snapshot, {
        mode: 0o600,
      });
      await rename(
        join(directory, 'ownership.json.partial'),
        join(directory, 'ownership.json'),
      );
    });
    return saving;
  }

  function captureCommand(program, args, commandOptions = {}) {
    return runAcceptanceCommand(program, args, {
      ...commandOptions,
      signal: inCleanup ? undefined : work.signal,
    });
  }

  async function unitState() {
    const result = await captureCommand(
      'systemctl',
      ['show', '--property=LoadState', '--property=Description', unit],
      { allowFailure: true },
    );
    const values = Object.fromEntries(
      result.stdout
        .trim()
        .split('\n')
        .map((line) => {
          const i = line.indexOf('=');
          return [line.slice(0, i), line.slice(i + 1)];
        }),
    );
    if (values.LoadState === 'not-found') return false;
    assert.equal(result.code, 0, result.stderr);
    assert.equal(
      values.Description,
      unitDescription,
      'Refusing to change a systemd unit owned by another invocation.',
    );
    return true;
  }

  async function markRuntimeOwner() {
    await writeFile(join(shortRuntime, 'acceptance-owner'), runId + '\n', {
      mode: 0o600,
      flag: 'wx',
    });
  }

  function request(path, method = 'GET', body) {
    return hostJSON(
      {
        socket,
        hostId: state.hostId,
        configFingerprint: state.configFingerprint,
        signal: inCleanup ? undefined : work.signal,
      },
      path,
      method,
      body,
    );
  }

  async function until(check, description, timeout = 120_000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (!inCleanup) work.signal.throwIfAborted();
      const result = await check();
      if (result) return result;
      await delay(250);
    }
    throw new Error(`Timed out waiting for ${description}.`);
  }

  async function assertHost() {
    const runtime = await request('/runtime');
    assert.equal(
      runtime.hostId,
      state.hostId,
      'The original host identity changed.',
    );
    return runtime;
  }

  async function startHost(restart = false) {
    const existing = await unitState();
    if (!restart && existing && !unitSubmitted)
      throw new Error('The requested native test unit already exists.');
    unitSubmitted = true;
    if (existing)
      await captureCommand('systemctl', [restart ? 'restart' : 'start', unit]);
    else await captureCommand('systemd-run', hostArguments);
    hostRunning = true;
    await until(
      async () => {
        const active = await captureCommand('systemctl', ['is-active', unit], {
          allowFailure: true,
        });
        if (active.code !== 0)
          throw new Error(
            `Owned host is ${active.stdout.trim()}:\n${await readFile(join(directory, 'host.log'), 'utf8')}`,
          );
        let runtime;
        try {
          runtime = await request('/runtime');
        } catch (error) {
          if (
            ['ENOENT', 'ECONNREFUSED', 'ECONNRESET'].includes(error.code) ||
            error.statusCode === 503
          )
            return false;
          throw error;
        }
        if (state.hostId) assert.equal(runtime.hostId, state.hostId);
        else {
          state.hostId = runtime.hostId;
          state.configFingerprint = runtime.configFingerprint;
          await save();
          console.log(
            `Owned host identity: ${state.hostId}; firewall/TAP prefix: axv${state.hostId.slice(-6)}`,
          );
          console.log(
            `Owned controller unit: ${unit}; host configuration: ${configPath}`,
          );
        }
        return true;
      },
      'owned host readiness',
      30_000,
    );
  }

  async function cli(args, { allowFailure = false, timeout = 660_000 } = {}) {
    return captureCommand(executable, ['vm', ...args], {
      cwd: directory,
      env,
      timeout,
      allowFailure,
    });
  }

  async function cliJSON(args, settings) {
    return JSON.parse((await cli(machineJSONArguments(args), settings)).stdout);
  }

  async function operation(id) {
    return until(
      async () => {
        await assertHost();
        const result = await request(`/operations/${id}`);
        assert.notEqual(
          result.status,
          'failed',
          `Operation failed: ${JSON.stringify(result)}`,
        );
        return result.status === 'succeeded' && result;
      },
      `operation ${id}`,
      600_000,
    );
  }

  async function create(
    name,
    { retain = false, ttl = 1800, start = true, volumeId } = {},
  ) {
    await assertHost();
    const owned = { requestId: `native-${randomUUID()}`, name };
    state.machines.push(owned);
    await save();
    const mutation = { requestId: owned.requestId, kind: 'create' };
    state.operations.push(mutation);
    await save();
    let receipt;
    try {
      receipt = await request('/machines', 'POST', {
        requestId: owned.requestId,
        start,
        spec: {
          name,
          provider: 'firecracker',
          imageId: bundle.id,
          kind: 'task',
          resources: {
            cpus: 1,
            memoryMiB: 1024,
            diskGiB: Math.max(4, bundle.minRootGiB),
          },
          projectGiB: 1,
          retainVolume: retain,
          ttlSeconds: ttl,
          ...(volumeId ? { volumeId } : {}),
        },
      });
    } catch (error) {
      if (error.statusCode >= 400 && error.statusCode < 500) {
        mutation.rejected = true;
        owned.rejected = true;
        await save();
      }
      throw error;
    }
    owned.id = receipt.machine.id;
    owned.volumeId = receipt.machine.spec.volumeId;
    mutation.id = receipt.operation.id;
    mutation.machineId = owned.id;
    await save();
    assert.equal(receipt.machine.hostId, state.hostId);
    assert.match(owned.id || '', /^vm-[a-f0-9]{32}$/);
    assert.match(owned.volumeId || '', /^vol-[a-f0-9]{32}$/);
    assert.equal(receipt.operation.requestId, mutation.requestId);
    await operation(receipt.operation.id);
    return owned;
  }

  async function ready(id) {
    let lastMachine;
    try {
      return await until(async () => {
        const machine = await cliJSON(['inspect', id]);
        lastMachine = machine;
        if (machine.status !== 'running' || !machine.ready) return false;
        assert.equal(machine.guestState, 'ready', machine.guestReason);
        const health = await request(`/machines/${id}/guest/health`);
        assert.equal(health.machineId, id);
        assert.ok(health.bootId && health.ready);
        for (const capability of requiredGuestCapabilities) {
          assert.ok(
            machine.guestCapabilities.includes(capability),
            `Machine readiness requires ${capability}.`,
          );
          assert.ok(
            health.capabilities?.includes(capability),
            `Guest health must confirm ${capability}.`,
          );
        }
        return health;
      }, `guest ${id} readiness`);
    } catch (error) {
      throw new Error(
        `Guest readiness failed; last machine observation: ${JSON.stringify(lastMachine)}. Host log: ${join(directory, 'host.log')}`,
        { cause: error },
      );
    }
  }

  async function exec(id, argv, timeoutSeconds = 10) {
    await assertHost();
    const result = await request(`/machines/${id}/guest/exec`, 'POST', {
      argv,
      timeoutSeconds,
    });
    assert.equal(result.exitCode, 0, result.stderr);
    return result.stdout;
  }

  async function action(owned, command) {
    const mutation = { kind: 'action', machineId: owned.id, action: command };
    state.operations.push(mutation);
    await save();
    let parsedRequest;
    let result;
    try {
      const captured = await captureCommand(
        executable,
        [
          'vm',
          command,
          owned.id,
          ...(command === 'rm' ? ['--yes'] : []),
          '--json',
        ],
        {
          cwd: directory,
          env,
          timeout: 660_000,
          onStderr: (output) => {
            const requestId =
              /(?:^|\n)Request: (cli-[a-f0-9]{32})(?:\n|$)/.exec(output)?.[1];
            if (requestId && !parsedRequest) {
              parsedRequest = requestId;
              mutation.requestId = requestId;
            }
          },
        },
      );
      result = JSON.parse(captured.stdout);
      mutation.requestId ||= result.operation.requestId;
      mutation.id = result.operation.id;
    } finally {
      await save();
    }
    assert.equal(result.operation.status, 'succeeded');
    assert.equal(result.machine.id, owned.id);
    return result.machine;
  }

  async function deleteOwnedMachine(owned, machine) {
    const mutation = {
      requestId: `cleanup-${randomUUID()}`,
      kind: 'action',
      machineId: owned.id,
      action: 'delete',
    };
    state.operations.push(mutation);
    await save();
    const receipt = await request(`/machines/${owned.id}/actions`, 'POST', {
      requestId: mutation.requestId,
      revision: machine.revision,
      action: 'delete',
    });
    mutation.id = receipt.operation.id;
    await save();
    await operation(mutation.id);
  }

  return {
    options,
    arch,
    bundle,
    directory,
    profile,
    shortRuntime,
    configPath,
    socket,
    dataDir,
    runtimeTemporaryDirectory,
    pinnedFirecracker,
    pinnedJailer,
    runId,
    unit,
    unitDescription,
    executable,
    env,
    config,
    state,
    work,
    probes,
    hostArguments,
    getHostRunning: () => hostRunning,
    setHostRunning: (value) => {
      hostRunning = value;
    },
    getUnitSubmitted: () => unitSubmitted,
    setUnitSubmitted: (value) => {
      unitSubmitted = value;
    },
    getInCleanup: () => inCleanup,
    setInCleanup: (value) => {
      inCleanup = value;
    },
    save,
    captureCommand,
    unitState,
    markRuntimeOwner,
    request,
    until,
    assertHost,
    startHost,
    cli,
    cliJSON,
    operation,
    create,
    ready,
    exec,
    action,
    deleteOwnedMachine,
  };
}
