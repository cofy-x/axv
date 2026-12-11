import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
import http from 'node:http';
import { createConnection, isIPv4 } from 'node:net';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { root, spawnChild, stop } from '../lib/lib.mjs';
import { readRegularFile } from '../lib/regular-file.mjs';

export const requiredGuestCapabilities = [
  'exec',
  'terminals',
  'ssh',
  'network',
  'project-files',
  'project-tasks',
  'project-previews',
  'project-restore',
  'project-initialization',
];

export function machineJSONArguments(args) {
  const separator = args.indexOf('--');
  return separator < 0
    ? [...args, '--json']
    : [...args.slice(0, separator), '--json', ...args.slice(separator)];
}

// Await process-group cleanup before returning, including an interrupted CLI
// mutation whose request may already have been accepted by the host.
export async function runAcceptanceCommand(
  program,
  args,
  {
    cwd = root,
    env = process.env,
    timeout = 30_000,
    allowFailure = false,
    signal,
    onStderr,
  } = {},
) {
  signal?.throwIfAborted();
  const child = spawnChild(program, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    ownProcessGroup: true,
  });
  let stdout = '';
  let stderr = '';
  let failure;
  let stopping;
  let hardStop;
  const terminate = (error) => {
    failure ||= error;
    if (!hardStop && child.pid) {
      // Native Go helpers handle SIGTERM and can need a fresh connection to End
      // their exact guest terminal. Give that cleanup time before group cleanup.
      child.kill('SIGTERM');
      hardStop = setTimeout(() => {
        stopping = stop(child);
        void stopping.catch(() => {});
      }, 12_000);
    }
  };
  const abort = () => terminate(signal.reason);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const timer = setTimeout(
    () => terminate(new Error(`Command timed out after ${timeout} ms.`)),
    timeout,
  );
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    const output = stdout + chunk;
    stdout = output.slice(0, 4 * 1024 * 1024);
    if (output.length > 4 * 1024 * 1024)
      terminate(new Error('Command stdout exceeded 4 MiB.'));
  });
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-64 * 1024);
    try {
      onStderr?.(stderr);
    } catch (error) {
      terminate(error);
    }
  });
  const result = await new Promise((resolve) => {
    child.once('error', (error) => {
      failure ||= error;
    });
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timer);
  clearTimeout(hardStop);
  signal?.removeEventListener('abort', abort);
  try {
    await (stopping || stop(child));
  } catch (error) {
    failure = failure
      ? new AggregateError(
          [failure, error],
          'Command interruption and cleanup failed.',
        )
      : error;
  }
  if (!failure && (result.signal || (!allowFailure && result.code !== 0)))
    failure = new Error(`Command exited with ${result.signal || result.code}.`);
  if (failure)
    throw Object.assign(
      new Error(
        `${program} ${args.join(' ')}: ${failure.message}\n${stderr}\n${stdout.slice(-64 * 1024)}`,
        { cause: failure },
      ),
      { ...result, stdout, stderr, exitCode: failure.exitCode },
    );
  signal?.throwIfAborted();
  return { ...result, stdout, stderr };
}

// A fresh connection verifies runtime and sends its application request on that
// same connection. Refuse reconnection after verification, even at a reused path.
export async function hostJSON(
  { socket, hostId, configFingerprint, signal },
  path,
  method = 'GET',
  body,
) {
  const agent = new http.Agent({
    keepAlive: true,
    maxSockets: 1,
    maxFreeSockets: 1,
  });
  let connections = 0;
  agent.createConnection = (_options, callback) => {
    if (++connections !== 1) {
      queueMicrotask(() =>
        callback(
          new Error(
            'The verified host connection closed; refusing to reconnect this request.',
          ),
        ),
      );
      return undefined;
    }
    return createConnection({ path: socket });
  };
  const request = (path, method = 'GET', body) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: 'host',
          agent,
          path: `/v1${path}`,
          method,
          signal,
          headers: {
            'Content-Type': 'application/json',
            ...(hostId ? { 'X-AXV-Host-ID': hostId } : {}),
          },
          timeout: Math.max(15_000, (body?.timeoutSeconds || 0) * 1000 + 5000),
        },
        (response) => {
          let text = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => {
            text += chunk;
            if (text.length > 4 * 1024 * 1024)
              req.destroy(new Error('Host response exceeded 4 MiB.'));
          });
          response.on('error', reject);
          response.on('aborted', () =>
            reject(
              new Error(`Host response was interrupted: ${method} ${path}`),
            ),
          );
          response.on('end', () => {
            try {
              const value = JSON.parse(text);
              if (response.statusCode >= 300)
                throw Object.assign(new Error(`${method} ${path}: ${text}`), {
                  statusCode: response.statusCode,
                  code: value.code,
                });
              resolve(value);
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      req.on('timeout', () =>
        req.destroy(new Error(`Host request timed out: ${method} ${path}`)),
      );
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  try {
    const runtime = await request('/runtime');
    assert.equal(runtime.ready, true, 'The host controller is not ready.');
    assert.equal(runtime.protocolVersion, 3, 'The host protocol changed.');
    assert.match(runtime.hostId || '', /^host-[a-f0-9]{32}$/);
    assert.ok(
      runtime.configFingerprint,
      'The host omitted its configuration identity.',
    );
    if (hostId)
      assert.equal(
        runtime.hostId,
        hostId,
        'The original host identity changed.',
      );
    if (configFingerprint)
      assert.equal(
        runtime.configFingerprint,
        configFingerprint,
        'The host configuration changed.',
      );
    return path === '/runtime' ? runtime : await request(path, method, body);
  } finally {
    agent.destroy();
  }
}

export const usage = `Explicit native Linux/Firecracker acceptance (run as root):
node scripts/verify/verify-vm-firecracker.mjs --yes \\
  --image-bundle /absolute/bundle/manifest.json \\
  --kernel /absolute/vmlinux --kernel-sha256 <reviewed-sha256> \\
  --firecracker /absolute/firecracker --jailer /absolute/jailer \\
  --version <pinned-version> --subnet <unused-private-/22>
Optional: --executable /absolute/axv --uid 60000 --gid 60000 --dns 1.1.1.1
          --docker-uplink eth0
          --real-codex (uses the installed CLI, existing login and model settings)
This creates real VMs, TAPs, cgroups and one owned nftables table. It never
downloads VM inputs, installs host dependencies or changes host sysctls.
The project workflow downloads a pinned public repository and installs its
dependencies inside the disposable VM's project volume.
With --docker-uplink, --yes also authorizes two temporary owner-commented
DOCKER-USER rules for this run's TAP prefix/subnet and the selected uplink.
Only their exact handles are removed; existing policies remain unchanged. Set
AXV_VM_VERIFY_KEEP_FAILURE=1 to retain owned VMs and profiles after a failure.`;

export function acceptanceOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      yes: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
      'image-bundle': { type: 'string' },
      kernel: { type: 'string' },
      'kernel-sha256': { type: 'string' },
      firecracker: { type: 'string' },
      jailer: { type: 'string' },
      version: { type: 'string' },
      subnet: { type: 'string' },
      executable: { type: 'string' },
      uid: { type: 'string', default: '60000' },
      gid: { type: 'string', default: '60000' },
      dns: { type: 'string', default: '1.1.1.1' },
      'docker-uplink': { type: 'string' },
      'real-codex': { type: 'boolean', default: false },
    },
    allowPositionals: false,
    strict: true,
  });
  if (values.help) return values;
  assert.ok(
    values.yes,
    'Pass --yes to authorize temporary native VM resources.',
  );
  for (const key of ['image-bundle', 'kernel', 'firecracker', 'jailer'])
    assert.ok(
      values[key] && isAbsolute(values[key]),
      `--${key} must be an absolute path.`,
    );
  if (values.executable)
    assert.ok(isAbsolute(values.executable), '--executable must be absolute.');
  assert.match(
    values['kernel-sha256'] || '',
    /^[a-f0-9]{64}$/,
    'Supply the reviewed --kernel-sha256.',
  );
  assert.match(
    values.version || '',
    /^\d+\.\d+\.\d+$/,
    'Supply an explicit --version pin.',
  );
  assert.ok(
    values.subnet,
    'Supply an explicit unused private --subnet (/16 to /22).',
  );
  const subnet = /^(\d+\.\d+\.\d+\.\d+)\/(1[6-9]|2[0-2])$/.exec(values.subnet);
  assert.ok(
    subnet && isIPv4(subnet[1]),
    '--subnet must be one aligned private IPv4 /16 to /22 network.',
  );
  const octets = subnet[1].split('.').map(Number);
  const address = octets.reduce((value, byte) => value * 256 + byte, 0);
  const size = 2 ** (32 - Number(subnet[2]));
  assert.ok(
    address % size === 0 &&
      (octets[0] === 10 ||
        (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
        (octets[0] === 192 && octets[1] === 168)),
    '--subnet must be one aligned private IPv4 /16 to /22 network.',
  );
  assert.ok(isIPv4(values.dns), '--dns must be an IPv4 address.');
  if (values['docker-uplink'])
    assert.match(
      values['docker-uplink'],
      /^[A-Za-z0-9_.:-]{1,15}$/,
      '--docker-uplink must be one interface name.',
    );
  for (const key of ['uid', 'gid']) {
    assert.match(values[key], /^\d+$/, `--${key} must be a positive integer.`);
    values[key] = Number(values[key]);
    assert.ok(
      Number.isSafeInteger(values[key]) &&
        values[key] > 0 &&
        values[key] <= 2147483547,
      `--${key} is outside the jailer range.`,
    );
  }
  return values;
}

export async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function verifiedBundle(path, arch) {
  const { content } = await readRegularFile(path, {
    encoding: 'utf8',
    maxBytes: 64 * 1024,
    notRegularMessage:
      'Bundle manifest must be a regular file of at most 64 KiB.',
  });
  const bundle = JSON.parse(content);
  assert.equal(bundle.version, 1);
  assert.equal(bundle.provider, 'firecracker');
  assert.equal(bundle.arch, arch);
  assert.match(bundle.id || '', /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
  assert.ok(typeof bundle.name === 'string' && bundle.name.trim());
  const file = bundle.rootfs?.file;
  assert.ok(
    typeof file === 'string' &&
      file !== '.' &&
      file !== '..' &&
      file.length > 0 &&
      basename(file) === file &&
      !/[\\\0\r\n]/.test(file),
    'Rootfs must be a filename beside the bundle manifest.',
  );
  assert.match(bundle.rootfs.sha256 || '', /^[a-f0-9]{64}$/);
  const rootfs = join(dirname(path), file);
  const state = await lstat(rootfs);
  assert.ok(
    state.isFile() && state.size > 0 && state.size <= 8 * 2 ** 30,
    'Rootfs must be a nonempty regular file of at most 8 GiB.',
  );
  assert.equal(
    await sha256(rootfs),
    bundle.rootfs.sha256,
    'Bundle rootfs checksum mismatch.',
  );
  assert.equal(bundle.guest?.imageVersion, 1);
  assert.equal(bundle.guest?.protocolVersion, 3);
  for (const capability of requiredGuestCapabilities)
    assert.ok(
      bundle.guest?.capabilities?.includes(capability),
      `Enhanced acceptance requires ${capability}.`,
    );
  return {
    ...bundle,
    rootfsPath: rootfs,
    minRootGiB: Math.max(2, Math.ceil(state.size / 2 ** 30)),
  };
}

export function quote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

// Registered projects protect their volumes from online deletion. Only the
// invocation's detached project volumes may remain for final directory cleanup,
// after all VM deletion and controller/cgroup shutdown checks have succeeded.
export function ownedProtectedProjectVolumes({
  projects,
  volumes,
  machines,
  ownedMachines,
  registrations,
  hostId,
}) {
  assert.equal(
    machines.length,
    0,
    'Live or uncertain VMs block volume cleanup.',
  );
  const protectedVolumes = new Set();
  for (const project of projects) {
    const registration = registrations.find(
      (item) =>
        item.volumeId === project.volumeId &&
        item.root === project.root &&
        (!item.id || item.id === project.id),
    );
    assert.ok(registration, 'Unexpected registered project in the owned host.');
    assert.equal(project.hostId, hostId, 'Project host ownership changed.');
    const volume = volumes.find((item) => item.id === project.volumeId);
    assert.ok(
      volume && ownedMachines.some((item) => item.volumeId === volume.id),
      'Project volume is not owned by this invocation.',
    );
    assert.ok(
      volume.retain &&
        volume.status === 'ready' &&
        !volume.machineId &&
        !volume.pendingMachineId &&
        !volume.pendingAction &&
        !volume.pendingSizeGiB,
      'A project volume is attached, unavailable or uncertain.',
    );
    protectedVolumes.add(volume.id);
  }
  return protectedVolumes;
}
