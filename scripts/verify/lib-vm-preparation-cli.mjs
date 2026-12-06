import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stop } from '../lib/lib.mjs';
import { shellQuote } from './lib-vm-preparation-harness.mjs';

export async function verifyCLI(
  {
    dir,
    profile,
    executable,
    state,
    harness: {
      probe,
      run,
      cli,
      cliJSON,
      liveProbe,
      tcpRead,
      unusedPort,
      until,
      daemon,
      buildPTYHelper,
      sockets,
    },
  },
  info,
  image,
) {
  await daemon('stop');
  state.base = undefined;
  await assert.rejects(access(join(profile, 'run', 'desktop.json')), {
    code: 'ENOENT',
  });
  const listed = await cliJSON(['list']);
  assert.equal(
    listed.machines.find((item) => item.id === state.machineId).status,
    'stopped',
  );
  await assert.rejects(access(join(profile, 'run', 'desktop.json')), {
    code: 'ENOENT',
  });
  console.log('CLI activated the VM host without opening the desktop.');
  const images = await cliJSON(['images']);
  assert.ok(images.images.some((item) => item.id === image.id));
  const name = `CLI verification ${randomUUID().slice(0, 8)}`;
  const created = await cliJSON(
    ['create', `  ${name}  `, '--image', image.id, '--kind', 'task'],
    {
      timeout: 11 * 60_000,
      onOutput: (result) => {
        state.cliCreateRequestId ||= /Request: (cli-[0-9a-f]{32})/.exec(
          result.stderr,
        )?.[1];
      },
    },
  );
  state.cliMachineId = created.machine.id;
  assert.equal(created.operation.requestId, state.cliCreateRequestId);
  assert.equal(created.operation.status, 'succeeded');
  assert.equal(created.machine.hostId, state.hostId);
  assert.equal(created.machine.spec.name, name);
  assert.equal(created.machine.status, 'running');
  assert.equal(created.machine.ready, true);
  assert.equal(
    created.machine.spec.resources.cpus,
    info.defaults.spec.resources.cpus,
  );
  assert.equal(
    created.machine.spec.resources.memoryMiB,
    info.defaults.spec.resources.memoryMiB,
  );
  assert.equal(
    created.machine.spec.resources.diskGiB,
    Math.max(info.defaults.spec.resources.diskGiB, image.minRootGiB || 0),
  );
  assert.equal(created.machine.spec.projectGiB, info.defaults.spec.projectGiB);
  assert.equal(
    created.machine.spec.retainVolume,
    info.defaults.taskRetainVolume,
  );
  assert.equal(created.machine.spec.ttlSeconds, info.defaults.taskTtlSeconds);
  assert.equal((await cliJSON(['inspect', name])).id, state.cliMachineId);
  assert.equal(
    (await cliJSON(['operation', 'get', created.operation.id])).requestId,
    state.cliCreateRequestId,
  );
  assert.equal(
    (
      await cliJSON([
        'operation',
        'wait',
        '--host-id',
        state.hostId,
        '--request-id',
        state.cliCreateRequestId,
      ])
    ).id,
    created.operation.id,
  );
  const network = await cliJSON(['ip', state.cliMachineId]);
  assert.equal(network.hostId, state.hostId);
  assert.equal(network.machineId, state.cliMachineId);
  assert.ok(network.bootId && network.observedAt);
  assert.ok(network.addresses.length > 0);
  for (const address of network.addresses) {
    assert.ok(address.interface && address.address && address.family);
    assert.equal(address.reachability.from, 'deployment-host');
    assert.ok(address.reachability.state && address.reachability.reason);
  }
  console.log(
    'CLI creation, shared defaults, exact request lookup and current network metadata passed.',
  );
  const token = `axv-ssh-${randomUUID()}`;
  const remote = (command, options) =>
    cli(['ssh', '-T', state.cliMachineId, '--', command], options);
  assert.equal(
    (await remote(`printf '%s' ${shellQuote(token)}`)).stdout,
    token,
  );
  await remote('exit 42', { exitCode: 42 });
  const shell = await cli(['ssh', '-T', state.cliMachineId], {
    input: `printf '%s\\n' ${shellQuote(token)}\nexit\n`,
  });
  assert.ok(shell.stdout.includes(token), shell.stdout);

  const configuration = (await cli(['ssh-config', state.cliMachineId])).stdout;
  const alias = /^Host (\S+)$/m.exec(configuration)?.[1];
  assert.ok(alias, configuration);
  const configPath = join(dir, 'ssh config');
  const source = join(dir, 'transfer source.txt');
  const scpResult = join(dir, 'scp result.txt');
  const sftpResult = join(dir, 'sftp result.txt');
  const content = `AXV standard SSH transfer\n${randomUUID()}\n`;
  await writeFile(configPath, configuration, { mode: 0o600 });
  await writeFile(source, content);
  const guestSCP = `/projects/axv-scp-${randomUUID()}.txt`;
  const guestSFTP = `/projects/axv-sftp-${randomUUID()}.txt`;
  await run('/usr/bin/scp', ['-F', configPath, source, `${alias}:${guestSCP}`]);
  await run('/usr/bin/scp', [
    '-F',
    configPath,
    `${alias}:${guestSCP}`,
    scpResult,
  ]);
  assert.equal(await readFile(scpResult, 'utf8'), content);
  const batch = join(dir, 'sftp.batch');
  await writeFile(
    batch,
    `put "${source}" "${guestSFTP}"\nget "${guestSFTP}" "${sftpResult}"\n`,
  );
  await run('/usr/bin/sftp', ['-F', configPath, '-b', batch, alias]);
  assert.equal(await readFile(sftpResult, 'utf8'), content);

  console.log(
    'Standard SSH shell, exec status, saved configuration, scp and sftp passed.',
  );
  const ptyCheck = join(dir, 'verify-vm-pty');
  await buildPTYHelper(ptyCheck);
  const tty = await run(ptyCheck, [executable, state.cliMachineId], {
    timeout: 3 * 60_000,
  });
  console.log(tty.stdout.trim());

  const stopped = await cliJSON(['stop', state.cliMachineId], {
    timeout: 11 * 60_000,
  });
  assert.equal(stopped.machine.status, 'stopped');
  const refused = await cli(['ssh', '-T', state.cliMachineId, '--', 'true'], {
    exitCode: 1,
  });
  assert.match(refused.stderr, /not running/);
  assert.equal(
    (await cliJSON(['inspect', state.cliMachineId])).status,
    'stopped',
  );
  assert.equal(
    (
      await cli(
        [
          'ssh',
          '--start',
          '-T',
          state.cliMachineId,
          '--',
          `printf '%s' ${shellQuote(token)}`,
        ],
        { timeout: 11 * 60_000 },
      )
    ).stdout,
    token,
  );
  const nextBoot = await cliJSON(['ip', state.cliMachineId]);
  assert.notEqual(nextBoot.bootId, network.bootId);
  assert.equal(
    (
      await run('/usr/bin/ssh', [
        '-F',
        configPath,
        '-T',
        alias,
        `cat ${guestSCP}`,
      ])
    ).stdout,
    content,
  );
  await cliJSON(['stop', state.cliMachineId], { timeout: 11 * 60_000 });
  const started = await cliJSON(['start', state.cliMachineId], {
    timeout: 11 * 60_000,
  });
  assert.equal(started.machine.status, 'running');
  const sshConnection = (
    await remote('printf "%s\\n" "$SSH_CONNECTION"')
  ).stdout
    .trim()
    .split(/\s+/);
  const guestSSHPort = Number(sshConnection.at(-1));
  assert.ok(guestSSHPort > 0);
  const localPort = await unusedPort();
  const localArgs = [
    'vm',
    'ssh',
    '-N',
    '-T',
    '-L',
    `127.0.0.1:${localPort}:127.0.0.1:${guestSSHPort}`,
    state.cliMachineId,
  ];
  console.log(
    `Forwarding probe with stdin=/dev/null: ${executable} ${localArgs.join(' ')}`,
  );
  const local = probe(executable, localArgs, { stdin: 'ignore' });
  await until(
    async () => {
      await liveProbe(local);
      try {
        return await tcpRead(localPort, 'SSH-2.0-');
      } catch {
        return false;
      }
    },
    'standard SSH local forwarding',
    30_000,
  );
  await stop(local.child);
  console.log('Standard SSH local forwarding passed.');

  state.echoServer = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.pipe(socket);
  });
  await new Promise((resolve, reject) => {
    state.echoServer.once('error', reject);
    state.echoServer.listen(0, '127.0.0.1', resolve);
  });
  const reverseArgs = [
    'vm',
    'ssh',
    '-N',
    '-T',
    '-R',
    `127.0.0.1:0:127.0.0.1:${state.echoServer.address().port}`,
    state.cliMachineId,
  ];
  console.log(
    `Forwarding probe with stdin=/dev/null: ${executable} ${reverseArgs.join(' ')}`,
  );
  const reverse = probe(executable, reverseArgs, { stdin: 'ignore' });
  const remotePort = await until(
    async () => {
      await liveProbe(reverse);
      return /Allocated port (\d+)/.exec(reverse.stderr)?.[1];
    },
    'standard SSH remote forwarding',
    30_000,
  );
  const echoCommand = `exec 3<>/dev/tcp/127.0.0.1/${remotePort}; printf '%s\\n' ${shellQuote(token)} >&3; IFS= read -r reply <&3; printf '%s' "$reply"`;
  assert.equal(
    (await remote(`/bin/bash -c ${shellQuote(echoCommand)}`)).stdout,
    token,
  );
  await stop(reverse.child);
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => state.echoServer.close(resolve));
  state.echoServer = undefined;
  console.log('Standard SSH remote forwarding passed.');

  const removed = await cliJSON(['rm', state.cliMachineId, '--yes'], {
    timeout: 11 * 60_000,
  });
  assert.equal(removed.machine.status, 'deleted');
  const deletedID = state.cliMachineId;
  state.cliMachineId = undefined;
  state.cliCreateRequestId = undefined;
  assert.ok(
    !(await cliJSON(['list'])).machines.some((item) => item.id === deletedID),
  );
  await assert.rejects(access(join(profile, 'run', 'desktop.json')), {
    code: 'ENOENT',
  });
  console.log(
    'Native CLI and SSH passed: host-only activation, shared defaults, lifecycle, request lookup, current IP metadata, shell/exec status, saved configuration, scp/sftp, local/remote forwarding and PTY resize.',
  );
}
