import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createConnection, createServer } from 'node:net';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { installProductionExecutable } from '../build/install-lib.mjs';
import { dispose, go, spawnChild, stop } from '../lib/lib.mjs';

const execute = promisify(execFile);

export function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function createPreparationHarness(config) {
  const {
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
  } = config;
  const probes = new Set();
  const sockets = new Set();
  let cleaning;

  function probe(program, args, options = {}) {
    const { stdin = 'pipe', ...spawnOptions } = options;
    const child = spawnChild(program, args, {
      cwd: dir,
      env: environment,
      stdio: [stdin, 'pipe', 'pipe'],
      ...spawnOptions,
    });
    probes.add(child);
    const result = {
      child,
      stdout: '',
      stderr: '',
      error: undefined,
      closed: undefined,
    };
    child.stdout.on('data', (chunk) => {
      result.stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      result.stderr += chunk.toString();
    });
    child.once('error', (error) => {
      result.error = error;
    });
    result.closed = new Promise((resolve) =>
      child.once('close', (code) => {
        probes.delete(child);
        resolve(code);
      }),
    );
    return result;
  }

  async function run(program, args, options = {}) {
    const { input = '', timeout = 60_000, exitCode = 0, onOutput } = options;
    const result = probe(program, args);
    if (onOutput) result.child.stderr.on('data', () => onOutput(result));
    result.child.stdin.on('error', () => {});
    result.child.stdin.end(input);
    const timer = setTimeout(() => {
      result.error = new Error(`${program} ${args[0]} timed out`);
      void stop(result.child);
    }, timeout);
    const code = await result.closed;
    clearTimeout(timer);
    if (result.error) throw result.error;
    if (exitCode !== null)
      assert.equal(
        code,
        exitCode,
        `${program} ${args.join(' ')}: ${result.stderr}\n${result.stdout}`,
      );
    return { ...result, code };
  }

  function cli(args, options) {
    return run(executable, ['vm', ...args], options);
  }

  async function cliJSON(args, options) {
    return JSON.parse((await cli([...args, '--json'], options)).stdout);
  }

  async function liveProbe(result) {
    if (result.error) throw result.error;
    if (result.child.exitCode !== null || result.child.signalCode !== null) {
      await result.closed;
      throw new Error(
        `SSH forwarding probe exited before readiness (${result.child.signalCode || result.child.exitCode}): ${result.stderr || result.stdout || 'no diagnostic output'}`,
      );
    }
  }

  async function tcpRead(port, expected) {
    return new Promise((resolve, reject) => {
      const socket = createConnection({ host: '127.0.0.1', port });
      sockets.add(socket);
      let output = '';
      let complete = false;
      socket.setTimeout(3000, () =>
        socket.destroy(new Error('TCP probe timed out')),
      );
      socket.on('error', reject);
      socket.on('data', (data) => {
        output += data.toString();
        if (output.includes(expected)) {
          complete = true;
          socket.destroy();
          resolve(output);
        }
      });
      socket.once('close', () => {
        sockets.delete(socket);
        if (!complete)
          reject(new Error('TCP probe closed before its expected response'));
      });
    });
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

  async function api(path, method = 'GET', body, address = state.base) {
    const originUrl = new URL(address);
    const target = new URL(path, originUrl);
    assert.equal(target.origin, originUrl.origin);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname));
    const response = await fetch(target, {
      method,
      headers: {
        Origin: address,
        'Content-Type': 'application/json',
        ...(state.instanceId ? { 'X-AXV-Instance-ID': state.instanceId } : {}),
        ...(state.databaseId && path === '/api/preferences'
          ? { 'X-AXV-Database-ID': state.databaseId }
          : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const value = await response.json();
    assert.ok(
      response.ok,
      `${method} ${path}: HTTP ${response.status}: ${JSON.stringify(value)}`,
    );
    return value;
  }

  async function until(check, message, timeout = 120_000) {
    const deadline = Date.now() + timeout;
    let value;
    while (Date.now() < deadline) {
      value = await check();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error(`Timed out: ${message}`);
  }

  async function daemon(action) {
    const result = await execute(executable, ['daemon', action], {
      cwd: dir,
      env: environment,
      timeout: 60_000,
    });
    if (result.stdout.trim()) console.log(result.stdout.trim());
  }

  async function install() {
    await installProductionExecutable({
      source: installSource,
      go,
      cwd: dir,
      env: installEnvironment,
    });
  }

  async function reopen() {
    const result = await execute(executable, [], {
      cwd: dir,
      env: environment,
      timeout: 60_000,
    });
    console.log(result.stdout.trim());
  }

  async function guestExec(argv) {
    const result = await api(
      `/api/compute/machines/${state.machineId}/guest/exec`,
      'POST',
      {
        argv,
        timeoutSeconds: 10,
      },
    );
    assert.equal(result.exitCode, 0, result.stderr);
    return result.stdout;
  }

  async function discover() {
    const desktop = JSON.parse(
      await readFile(join(profile, 'run', 'desktop.json'), 'utf8'),
    );
    state.base = desktop.url;
    state.instanceId = desktop.instanceId;
    assert.equal((await api('/api/runtime')).instanceId, state.instanceId);
    return desktop;
  }

  async function operation(id) {
    return until(
      async () => {
        const value = await api(`/api/compute/operations/${id}`);
        if (value.status === 'failed')
          throw new Error(`VM operation failed: ${JSON.stringify(value)}`);
        return value.status === 'succeeded' && value;
      },
      'VM operation completes',
      10 * 60_000,
    );
  }

  async function machineAction(action) {
    const current = await api(`/api/compute/machines/${state.machineId}`);
    const accepted = await api(
      `/api/compute/machines/${state.machineId}/actions`,
      'POST',
      { action, revision: current.revision, requestId: randomUUID() },
    );
    await operation(accepted.operation.id);
  }

  async function ready() {
    return until(async () => {
      const value = await api('/api/compute/environment');
      return value.runtime?.state === 'ready' && value;
    }, 'the configured VM service is ready');
  }

  function buildPTYHelper(ptyCheck) {
    return execute(
      go,
      ['build', '-o', ptyCheck, join(root, 'scripts/verify/verify-vm-pty.go')],
      {
        cwd: join(root, 'apps/server'),
        env: process.env,
        timeout: 60_000,
      },
    );
  }

  function cleanup(preserve = false) {
    cleaning ??= (async () => {
      let safeToRemove = true;
      try {
        await Promise.all([...probes].map(stop));
        for (const socket of sockets) socket.destroy();
        if (state.echoServer)
          await new Promise((resolve) => state.echoServer.close(resolve));
        // Recover acceptance by the original request, without submitting a new mutation.
        for (const owned of [
          { id: state.cliMachineId, requestId: state.cliCreateRequestId },
          { id: state.machineId, requestId: state.createRequest?.requestId },
        ]) {
          if (preserve) continue;
          if (!owned.id && !owned.requestId) continue;
          assert.ok(
            state.hostId,
            'The original VM host identity must be known for cleanup.',
          );
          if (owned.requestId) {
            const recovered = await cliJSON(
              [
                'operation',
                'wait',
                '--host-id',
                state.hostId,
                '--request-id',
                owned.requestId,
                '--timeout',
                '2m',
              ],
              { timeout: 130_000, exitCode: null },
            );
            assert.ok(
              ['succeeded', 'failed'].includes(recovered.status),
              `Creation outcome is still unknown: ${JSON.stringify(recovered)}`,
            );
            if (owned.id) assert.equal(recovered.machineId, owned.id);
            owned.id = recovered.machineId;
          }
          assert.ok(owned.id, 'Accepted creation must identify its exact VM.');
          const current = await cliJSON(['inspect', owned.id]);
          assert.equal(current.hostId, state.hostId);
          if (current.status !== 'deleted')
            await cliJSON(['rm', owned.id, '--yes'], { timeout: 11 * 60_000 });
        }
        if (!preserve) {
          state.machineId = undefined;
          state.createRequest = undefined;
          state.cliMachineId = undefined;
          state.cliCreateRequestId = undefined;
        }
      } catch (error) {
        safeToRemove = false;
        console.error('VM cleanup needs attention:', error);
      }
      try {
        if (state.daemonStarted) await daemon('stop');
        if (state.server) await stop(state.server.child);
        await dispose();
      } catch (error) {
        safeToRemove = false;
        console.error('Service cleanup needs attention:', error);
      }
      if (preserve) {
        const prefix = `AXV_HOME=${shellQuote(profile)} ${shellQuote(executable)}`;
        console.error(
          `Debug preservation requested. Owned verification profile: ${dir}`,
        );
        console.error(`Host: ${state.hostId || 'not prepared'}`);
        if (shortLimaRuntime)
          console.error(
            `Owned short Lima runtime retained for diagnosis: ${limaDirectory}`,
          );
        for (const owned of [
          { id: state.cliMachineId, requestId: state.cliCreateRequestId },
          { id: state.machineId, requestId: state.createRequest?.requestId },
        ]) {
          if (owned.requestId)
            console.error(
              `Recover exact creation: ${prefix} vm operation wait --host-id ${shellQuote(state.hostId || '')} --request-id ${shellQuote(owned.requestId)}`,
            );
          if (owned.id)
            console.error(
              `Delete owned VM: ${prefix} vm rm ${shellQuote(owned.id)} --yes`,
            );
        }
        console.error(`After deleting owned VMs: ${prefix} daemon stop`);
        console.error(
          `Then remove only the owned verification directory: ${dir}`,
        );
        if (shortLimaRuntime)
          console.error(
            `Also remove only the owned Lima runtime directory: ${limaDirectory}`,
          );
      } else if (safeToRemove) {
        if (shortLimaRuntime)
          await rm(limaDirectory, { recursive: true, force: true });
        await rm(dir, { recursive: true, force: true });
      }
      if (!safeToRemove)
        throw new Error(
          `Cleanup was incomplete. Retained the verification profile at ${dir}${shortLimaRuntime ? ` and its Lima runtime at ${limaDirectory}` : ''}.`,
        );
    })();
    return cleaning;
  }

  return {
    probe,
    run,
    cli,
    cliJSON,
    liveProbe,
    tcpRead,
    unusedPort,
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
    buildPTYHelper,
    sockets,
    cleanup,
  };
}
