import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  access,
  chmod,
  copyFile,
  mkdir,
  readFile,
  writeFile,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256File } from '../lib/file-sha256.mjs';
import { go, root } from '../lib/lib.mjs';
import {
  acceptanceOptions,
  quote,
  usage,
  verifiedBundle,
} from './lib-firecracker-options.mjs';
import { createFirecrackerContext } from './lib-firecracker-host.mjs';
import { configureDocker, verifyNetwork } from './lib-firecracker-network.mjs';
import { cleanupFirecracker } from './lib-firecracker-cleanup.mjs';
import { verifyFirecrackerProjects } from './lib-firecracker-projects.mjs';

export {
  acceptanceOptions,
  hostJSON,
  machineJSONArguments,
  ownedProtectedProjectVolumes,
  runAcceptanceCommand,
  verifiedBundle,
} from './lib-firecracker-options.mjs';

async function acceptance(options) {
  assert.equal(
    process.platform,
    'linux',
    'Native Firecracker acceptance requires Linux.',
  );
  assert.equal(
    process.getuid(),
    0,
    'Run native Firecracker acceptance as root.',
  );
  const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
  assert.ok(arch, 'Only native amd64 and arm64 are supported.');
  const bundle = await verifiedBundle(options['image-bundle'], arch);
  assert.equal(
    await sha256File(options.kernel),
    options['kernel-sha256'],
    'Kernel checksum mismatch.',
  );
  for (const key of ['firecracker', 'jailer', 'kernel'])
    await access(options[key]);
  assert.equal(
    (await readFile('/proc/sys/net/ipv4/ip_forward', 'utf8')).trim(),
    '1',
    'Enable IPv4 forwarding explicitly before native acceptance.',
  );

  const ctx = await createFirecrackerContext(options, arch, bundle);
  const {
    directory,
    profile,
    configPath,
    socket,
    dataDir,
    runtimeTemporaryDirectory,
    pinnedFirecracker,
    pinnedJailer,
    unit,
    unitDescription,
    executable,
    env,
    config,
    work,
    hostArguments,
    setInCleanup,
    save,
    captureCommand,
    markRuntimeOwner,
    request,
    startHost,
    cliJSON,
    create,
    ready,
    exec,
  } = ctx;

  let cleaning;
  let interrupted = false;
  let failed = false;
  let failure;

  function cleanup(preserve = false) {
    cleaning ??= cleanupFirecracker(ctx, preserve);
    return cleaning;
  }

  const interrupt = () => {
    interrupted = true;
    if (!work.signal.aborted)
      work.abort(
        Object.assign(
          new Error(
            'Native acceptance interrupted; settling original requests before cleanup.',
          ),
          { exitCode: 130 },
        ),
      );
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, interrupt);

  try {
    await markRuntimeOwner();
    assert.ok(
      Buffer.byteLength(
        join(
          dataDir,
          'firecracker',
          'jails',
          'fc',
          `vm-${'0'.repeat(32)}`,
          'root',
          'vsock.sock',
        ),
      ) <= 100,
      'The owned Firecracker runtime is too long for its Unix sockets.',
    );
    await mkdir(profile, { mode: 0o700 });
    await mkdir(runtimeTemporaryDirectory, { mode: 0o700 });
    // A stable short executable basename keeps the per-VM vsock path in range.
    await copyFile(options.firecracker, pinnedFirecracker);
    await chmod(pinnedFirecracker, 0o700);
    await copyFile(options.jailer, pinnedJailer);
    await chmod(pinnedJailer, 0o700);
    assert.equal(
      await sha256File(pinnedFirecracker),
      await sha256File(options.firecracker),
    );
    await writeFile(configPath, JSON.stringify(config, null, 2) + '\n', {
      mode: 0o600,
    });
    await writeFile(
      join(directory, 'recover-host.sh'),
      `#!/bin/sh\nset -eu\nif [ "$(systemctl show --property=LoadState --value ${quote(unit)})" != not-found ]; then\n  [ "$(systemctl show --property=Description --value ${quote(unit)})" = ${quote(unitDescription)} ] || { echo 'The test unit belongs to another invocation.' >&2; exit 1; }\n  exec systemctl start ${quote(unit)}\nfi\nexec systemd-run ${hostArguments.map(quote).join(' ')}\n`,
      { mode: 0o700 },
    );
    await save();
    if (options.executable) {
      await copyFile(options.executable, executable);
      await chmod(executable, 0o700);
    } else
      await captureCommand(
        go,
        ['build', '-trimpath', '-o', executable, './apps/server/cmd/server'],
        { cwd: root, timeout: 120_000 },
      );
    await startHost();
    const info = await request('/info');
    const provider = info.providers.find(
      (item) => item.provider === 'firecracker',
    );
    assert.ok(
      provider?.available,
      provider?.reason || 'Firecracker provider missing.',
    );
    console.log(
      'Pinned native host, provider availability and image registration passed.',
    );

    // Exercise the operator's persisted socket connection, rather than relying
    // only on this launcher's AXV_COMPUTE_SOCKET override for every CLI call.
    for (const name of ['operator-profile-1', 'operator-profile-2']) {
      const operatorHome = join(directory, name);
      const operatorEnv = {
        ...env,
        AXV_HOME: operatorHome,
        AXV_COMPUTE_SOCKET: '',
        AXV_CACHE_HOME: join(operatorHome, 'cache'),
        AXV_ARTIFACT_MIRRORS: '',
      };
      await captureCommand(executable, ['setup', '--socket', socket, '--yes'], {
        cwd: directory,
        env: operatorEnv,
      });
      const settings = JSON.parse(
        await readFile(join(operatorHome, 'config.json'), 'utf8'),
      );
      assert.equal(settings.compute.mode, 'external');
      assert.equal(settings.compute.socket, socket);
      const images = JSON.parse(
        (
          await captureCommand(executable, ['vm', 'images', '--json'], {
            cwd: directory,
            env: operatorEnv,
          })
        ).stdout,
      );
      const selected = images.images.find((image) => image.id === bundle.id);
      assert.ok(
        selected,
        'The configured Guest image must reach each profile.',
      );
      assert.equal(selected.sha256, bundle.rootfs.sha256);
      assert.deepEqual(selected.guest, bundle.guest);
    }
    console.log(
      'Two independent profiles connected through persisted manual Linux socket setup and observed the exact Guest image contract.',
    );

    const owned = await create('AXV native retained project', { retain: true });
    const health = await ready(owned.id);
    await configureDocker(ctx);
    await verifyNetwork(ctx, owned.id);
    const token = `native-${randomUUID()}`;
    await exec(owned.id, [
      'sh',
      '-c',
      `printf '%s' ${quote(token)} > native-persistence.txt`,
    ]);
    assert.equal(
      await exec(owned.id, ['cat', 'native-persistence.txt']),
      token,
    );
    const network = await cliJSON(['ip', owned.id]);
    assert.equal(network.machineId, owned.id);
    assert.equal(network.bootId, health.bootId);
    assert.ok(network.addresses.length);
    console.log(
      'Real VM creation, guest capability handshake, exec, project write and network observation passed.',
    );

    await verifyFirecrackerProjects(ctx, { owned, token, health });
  } catch (error) {
    failed = true;
    failure = interrupted
      ? Object.assign(
          new Error('Native acceptance interrupted.', { cause: error }),
          { exitCode: 130 },
        )
      : error;
    console.error('Native acceptance assertion failed:', error);
  } finally {
    // The interrupted main path has completely unwound before cleanup can start.
    setInCleanup(true);
    try {
      await cleanup(
        (failed || interrupted) &&
          process.env.AXV_VM_VERIFY_KEEP_FAILURE === '1',
      );
    } catch (error) {
      failure = failure
        ? new AggregateError(
            [failure, error],
            'Native acceptance and cleanup failed.',
          )
        : error;
    }
    for (const signal of ['SIGINT', 'SIGTERM'])
      process.removeListener(signal, interrupt);
  }
  if (failure) throw failure;
  if (interrupted) throw work.signal.reason;
  console.log(
    'Native Linux Firecracker acceptance and owned-resource cleanup passed.',
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const options = acceptanceOptions(process.argv.slice(2));
    if (options.help) console.log(usage);
    else await acceptance(options);
  } catch (error) {
    console.error(error);
    process.exitCode = error.exitCode || 1;
  }
}
