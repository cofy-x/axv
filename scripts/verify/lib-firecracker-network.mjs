import assert from 'node:assert/strict';
import { createConnection, createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { spawnChild, stop } from '../lib/lib.mjs';
import { quote } from './lib-firecracker-options.mjs';

export async function configureDocker(ctx) {
  const { options, state, save, captureCommand } = ctx;
  if (!options['docker-uplink']) return;
  const prefix = `axv${state.hostId.slice(-6)}`;
  // The provider's earlier isolation chain must exist before Docker egress is allowed.
  const ownedTable = JSON.parse(
    (await captureCommand('nft', ['-j', 'list', 'table', 'inet', prefix]))
      .stdout,
  );
  assert.ok(
    ownedTable.nftables.some((row) => row.table?.comment === state.hostId),
    'The provider isolation firewall is missing.',
  );
  state.dockerRuleComment = `AXV native acceptance ${state.hostId}`;
  await save();
  const base = ['insert', 'rule', 'ip', 'filter', 'DOCKER-USER'];
  await captureCommand('nft', [
    ...base,
    'iifname',
    JSON.stringify(`${prefix}*`),
    'oifname',
    JSON.stringify(options['docker-uplink']),
    'ip',
    'saddr',
    options.subnet,
    'ct',
    'state',
    'new,established,related',
    'accept',
    'comment',
    JSON.stringify(state.dockerRuleComment),
  ]);
  await captureCommand('nft', [
    ...base,
    'iifname',
    JSON.stringify(options['docker-uplink']),
    'oifname',
    JSON.stringify(`${prefix}*`),
    'ip',
    'daddr',
    options.subnet,
    'ct',
    'state',
    'established,related',
    'accept',
    'comment',
    JSON.stringify(state.dockerRuleComment),
  ]);
  console.log(
    `Installed two temporary DOCKER-USER rules for ${prefix}*, ${options.subnet} and ${options['docker-uplink']}.`,
  );
}

export async function removeDockerRules(ctx) {
  const { state, captureCommand } = ctx;
  if (!state.dockerRuleComment) return;
  const rules = JSON.parse(
    (
      await captureCommand('nft', [
        '-j',
        '-a',
        'list',
        'chain',
        'ip',
        'filter',
        'DOCKER-USER',
      ])
    ).stdout,
  );
  for (const row of rules.nftables) {
    const rule = row.rule;
    if (rule?.comment !== state.dockerRuleComment) continue;
    assert.equal(rule.family, 'ip');
    assert.equal(rule.table, 'filter');
    assert.equal(rule.chain, 'DOCKER-USER');
    assert.ok(Number.isSafeInteger(rule.handle));
    await captureCommand('nft', [
      'delete',
      'rule',
      'ip',
      'filter',
      'DOCKER-USER',
      'handle',
      String(rule.handle),
    ]);
  }
}

export async function verifyNetwork(ctx, id) {
  const { exec, cli } = ctx;
  const dns = await exec(id, [
    'python3',
    '-c',
    'import json,socket; print(json.dumps(sorted({item[4][0] for item in socket.getaddrinfo("example.com",443,socket.AF_INET,socket.SOCK_STREAM)})))',
  ]);
  assert.ok(JSON.parse(dns).length, 'Guest DNS returned no public addresses.');
  const page = (
    await cli([
      'ssh',
      '-T',
      id,
      '--',
      "curl --noproxy '*' --fail --silent --show-error --connect-timeout 10 --max-time 30 https://example.com/",
    ])
  ).stdout;
  assert.match(
    page,
    /Example Domain/,
    'Public HTTPS egress returned unexpected content.',
  );
  const gateway = (
    await exec(id, [
      'python3',
      '-c',
      'import json,subprocess; print(json.loads(subprocess.check_output(["ip","-j","-4","route","show","default"]))[0]["gateway"])',
    ])
  ).trim();
  const targets = [gateway];
  for (const address of Object.values(networkInterfaces()).flat()) {
    if (
      address.internal ||
      address.family !== 'IPv4' ||
      targets.includes(address.address)
    )
      continue;
    const parts = address.address.split('.').map(Number);
    if (
      parts[0] === 10 ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168)
    ) {
      targets.push(address.address);
      break;
    }
  }
  let accepted = 0;
  const listener = createServer((socket) => {
    accepted++;
    socket.on('error', () => {});
    socket.destroy();
  });
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '0.0.0.0', resolve);
  });
  try {
    const port = listener.address().port;
    const result = await exec(
      id,
      [
        'python3',
        '-c',
        `import json,socket\nfor target in json.loads(${JSON.stringify(JSON.stringify(targets))}):\n try:\n  with socket.create_connection((target,${port}),timeout=2):\n   raise RuntimeError("Guest reached protected host address "+target)\n except TimeoutError:\n  pass\nprint("Host gateway/private-address isolation passed")`,
      ],
      15,
    );
    assert.match(result, /isolation passed/);
    assert.equal(
      accepted,
      0,
      'Guest traffic reached the protected host listener.',
    );
  } finally {
    await new Promise((resolve) => listener.close(resolve));
  }
  console.log(
    `Real guest DNS, public HTTPS egress and blocked host listener access (${targets.join(', ')}) passed.`,
  );
}

export async function verifyForwarding(ctx, id, token) {
  const { executable, directory, env, probes, cli, until } = ctx;
  const forwarding = new Set();
  const sockets = new Set();
  let echoServer;

  function probe(args) {
    const child = spawnChild(
      executable,
      ['vm', 'ssh', '-N', '-T', ...args, id],
      {
        cwd: directory,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        ownProcessGroup: true,
      },
    );
    probes.add(child);
    forwarding.add(child);
    const result = { child, stderr: '', error: undefined };
    child.stdout.resume();
    child.stderr.on('data', (chunk) => {
      result.stderr += chunk.toString();
    });
    child.once('error', (error) => {
      result.error = error;
    });
    child.once('close', () => {
      probes.delete(child);
      forwarding.delete(child);
    });
    return result;
  }

  function live(result) {
    if (result.error) throw result.error;
    assert.ok(
      result.child.exitCode === null && result.child.signalCode === null,
      `SSH forwarding exited before readiness: ${result.stderr}`,
    );
  }

  async function unusedPort() {
    const listener = createServer();
    await new Promise((resolve, reject) => {
      listener.once('error', reject);
      listener.listen(0, '127.0.0.1', resolve);
    });
    const port = listener.address().port;
    await new Promise((resolve) => listener.close(resolve));
    return port;
  }

  function tcpBanner(port) {
    return new Promise((resolve, reject) => {
      const socket = createConnection({ host: '127.0.0.1', port });
      sockets.add(socket);
      let output = '';
      let complete = false;
      socket.setTimeout(2000, () =>
        socket.destroy(new Error('Forwarded TCP banner timed out.')),
      );
      socket.on('error', reject);
      socket.on('data', (chunk) => {
        output += chunk.toString();
        if (output.includes('SSH-2.0-')) {
          complete = true;
          socket.destroy();
          resolve(output);
        }
      });
      socket.once('close', () => {
        sockets.delete(socket);
        if (!complete)
          reject(
            new Error('Forwarded TCP stream closed before its SSH banner.'),
          );
      });
    });
  }

  try {
    const sshConnection = (
      await cli(['ssh', '-T', id, '--', 'printf "%s\\n" "$SSH_CONNECTION"'])
    ).stdout
      .trim()
      .split(/\s+/);
    const guestSSHPort = Number(sshConnection.at(-1));
    assert.ok(guestSSHPort > 0);
    const localPort = await unusedPort();
    const local = probe([
      '-L',
      `127.0.0.1:${localPort}:127.0.0.1:${guestSSHPort}`,
    ]);
    await until(
      async () => {
        live(local);
        try {
          return await tcpBanner(localPort);
        } catch {
          return false;
        }
      },
      'SSH local TCP forwarding',
      30_000,
    );
    await stop(local.child);

    echoServer = createServer((socket) => {
      sockets.add(socket);
      // A peer reset ends this probe connection; its data assertion below
      // still has to succeed, and cleanup must retain control of the host.
      socket.on('error', () => socket.destroy());
      socket.once('close', () => sockets.delete(socket));
      socket.pipe(socket);
    });
    await new Promise((resolve, reject) => {
      echoServer.once('error', reject);
      echoServer.listen(0, '127.0.0.1', resolve);
    });
    const reverse = probe([
      '-R',
      `127.0.0.1:0:127.0.0.1:${echoServer.address().port}`,
    ]);
    const remotePort = await until(
      async () => {
        live(reverse);
        return /Allocated port (\d+)/.exec(reverse.stderr)?.[1];
      },
      'SSH remote TCP forwarding',
      30_000,
    );
    const echo = `exec 3<>/dev/tcp/127.0.0.1/${remotePort}; printf '%s\\n' ${quote(token)} >&3; IFS= read -r reply <&3; printf '%s' "$reply"`;
    const result = await cli(
      ['ssh', '-T', id, '--', `/bin/bash -c ${quote(echo)}`],
      { timeout: 30_000 },
    );
    assert.equal(result.stdout, token);
    await stop(reverse.child);
    console.log(
      'Real OpenSSH local and remote TCP forwarding with closed stdin passed.',
    );
  } finally {
    await Promise.all([...forwarding].map(stop));
    for (const socket of sockets) socket.destroy();
    if (echoServer) await new Promise((resolve) => echoServer.close(resolve));
  }
}
