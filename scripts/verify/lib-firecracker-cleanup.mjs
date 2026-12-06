import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { dispose, stop } from '../lib/lib.mjs';
import {
  ownedProtectedProjectVolumes,
  quote,
} from './lib-firecracker-options.mjs';
import { removeDockerRules } from './lib-firecracker-network.mjs';

export async function cleanupFirecracker(ctx, preserve = false) {
  const {
    directory,
    profile,
    shortRuntime,
    configPath,
    socket,
    runId,
    unit,
    executable,
    config,
    state,
    probes,
    getHostRunning,
    setHostRunning,
    getUnitSubmitted,
    save,
    captureCommand,
    unitState,
    request,
    assertHost,
    startHost,
    cliJSON,
    operation,
    deleteOwnedMachine,
  } = ctx;
  let safe = true;
  try {
    await Promise.all([...probes].map(stop));
  } catch (error) {
    safe = false;
    console.error('SSH probe cleanup needs attention:', error);
  }
  try {
    await removeDockerRules(ctx);
  } catch (error) {
    safe = false;
    console.error('Docker egress rule cleanup needs attention:', error);
  }
  try {
    if (state.machines.length && !preserve) {
      const active = await captureCommand('systemctl', ['is-active', unit], {
        allowFailure: true,
      });
      if (!getHostRunning() || active.code !== 0) await startHost();
      await assertHost();
      // Every submitted mutation is recovered by its original request before
      // a new cleanup intent is issued, including interrupted CLI actions.
      for (const submitted of state.operations) {
        if (submitted.rejected) continue;
        assert.ok(
          submitted.requestId,
          'A CLI mutation stopped before its original request could be confirmed; preserve the host for inspection.',
        );
        const result = await cliJSON(
          [
            'operation',
            'wait',
            '--host-id',
            state.hostId,
            '--request-id',
            submitted.requestId,
            '--timeout',
            '2m',
          ],
          { allowFailure: true, timeout: 130_000 },
        );
        assert.ok(
          ['succeeded', 'failed'].includes(result.status),
          'Original mutation has not settled.',
        );
        assert.equal(result.requestId, submitted.requestId);
        if (submitted.machineId)
          assert.equal(result.machineId, submitted.machineId);
        submitted.id = result.id;
        if (['project-backup', 'project-restore'].includes(submitted.kind)) {
          assert.ok(
            result.volumeId,
            'Original project copy must identify its volume.',
          );
          if (!state.volumes.some((volume) => volume.id === result.volumeId))
            state.volumes.push({ id: result.volumeId });
        }
        if (submitted.kind === 'create') {
          assert.ok(
            result.machineId,
            'Original creation does not identify its VM.',
          );
          const owned = state.machines.find(
            (item) => item.requestId === submitted.requestId,
          );
          if (owned.id) assert.equal(result.machineId, owned.id);
          owned.id = result.machineId;
        }
      }
      await save();
      // Settle every accepted operation before issuing cleanup mutations.
      const { operations } = await request('/operations');
      for (const pending of operations.filter((item) =>
        ['queued', 'running'].includes(item.status),
      )) {
        assert.ok(
          state.machines.some(
            (owned) =>
              (pending.machineId && owned.id === pending.machineId) ||
              (pending.volumeId && owned.volumeId === pending.volumeId),
          ) || state.volumes.some((volume) => volume.id === pending.volumeId),
          'An unexpected active operation is using this host; refusing cleanup mutations.',
        );
        const result = await cliJSON(
          [
            'operation',
            'wait',
            pending.id,
            '--host-id',
            state.hostId,
            '--timeout',
            '2m',
          ],
          { allowFailure: true, timeout: 130_000 },
        );
        assert.ok(['succeeded', 'failed'].includes(result.status));
      }
      for (const owned of state.machines) {
        if (owned.rejected) continue;
        const machine = await cliJSON(['inspect', owned.id]);
        assert.equal(machine.hostId, state.hostId);
        owned.volumeId ||= machine.spec.volumeId;
        if (machine.status !== 'deleted')
          await deleteOwnedMachine(owned, machine);
      }
      const { volumes } = await request('/volumes');
      const { projects } = await request('/projects');
      const protectedVolumes = ownedProtectedProjectVolumes({
        projects,
        volumes,
        machines: (await cliJSON(['list'])).machines,
        ownedMachines: state.machines,
        registrations: state.projects,
        hostId: state.hostId,
      });
      for (const volume of volumes) {
        assert.ok(
          state.machines.some((owned) => owned.volumeId === volume.id) ||
            state.volumes.some((owned) => owned.id === volume.id),
          'Unexpected volume in the owned host.',
        );
        if (volume.status === 'deleted') continue;
        // Keep protected data intact while the host runs. The verified
        // owned runtime directory is removed only after controller and
        // cgroup shutdown below; an uncertain shutdown retains everything.
        if (protectedVolumes.has(volume.id)) continue;
        const mutation = {
          requestId: `cleanup-${randomUUID()}`,
          kind: 'volume-delete',
          volumeId: volume.id,
        };
        state.operations.push(mutation);
        await save();
        const receipt = await request(`/volumes/${volume.id}/delete`, 'POST', {
          requestId: mutation.requestId,
          revision: volume.revision,
        });
        mutation.id = receipt.id;
        await save();
        await operation(receipt.id);
      }
      assert.equal((await cliJSON(['list'])).machines.length, 0);
    }
  } catch (error) {
    safe = false;
    console.error('VM cleanup needs attention:', error);
  }
  try {
    if (getUnitSubmitted() && (await unitState())) {
      const stopped = await captureCommand('systemctl', ['stop', unit], {
        allowFailure: true,
      });
      if (stopped.code !== 0) {
        const loaded = await captureCommand(
          'systemctl',
          ['show', '--property=LoadState', '--value', unit],
          { allowFailure: true },
        );
        assert.equal(loaded.stdout.trim(), 'not-found', stopped.stderr);
      }
    }
    setHostRunning(false);
    const cgroupEvents = join(
      '/sys/fs/cgroup',
      config.firecracker.cgroupParent,
      'cgroup.events',
    );
    try {
      if (!preserve)
        assert.match(
          await readFile(cgroupEvents, 'utf8'),
          /^populated 0$/m,
          'The owned systemd cgroup still has surviving processes.',
        );
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  } catch (error) {
    safe = false;
    console.error('Host cleanup needs attention:', error);
  }
  // No global flushes: remove only an exact table with this host's owner comment.
  if (!preserve && safe && state.hostId) {
    try {
      const prefix = `axv${state.hostId.slice(-6)}`;
      const links = JSON.parse(
        (await captureCommand('ip', ['-j', 'link', 'show'])).stdout,
      );
      assert.ok(
        !links.some((link) => link.ifname.startsWith(prefix)),
        'Owned TAP cleanup is incomplete.',
      );
      const tables = JSON.parse(
        (await captureCommand('nft', ['-j', 'list', 'tables'])).stdout,
      );
      const table = tables.nftables.find(
        (row) => row.table?.family === 'inet' && row.table.name === prefix,
      )?.table;
      if (table) {
        assert.equal(
          table.comment,
          state.hostId,
          'Refusing to delete a firewall table owned by another host.',
        );
        await captureCommand('nft', ['delete', 'table', 'inet', prefix]);
      }
    } catch (error) {
      safe = false;
      console.error('Host resource cleanup needs attention:', error);
    }
  }
  try {
    await dispose();
  } catch (error) {
    safe = false;
    console.error('Probe cleanup needs attention:', error);
  }
  if (preserve || !safe) {
    await save();
    console.error(`Retained owned verification directory: ${directory}`);
    console.error(`Retained owned Firecracker runtime: ${shortRuntime}`);
    console.error(
      `Owned controller unit: ${unit}; configuration: ${configPath}`,
    );
    console.error(
      `Recover its exact delegated controller: bash ${quote(join(directory, 'recover-host.sh'))}`,
    );
    const prefix = `AXV_HOME=${quote(profile)} AXV_COMPUTE_SOCKET=${quote(socket)} ${quote(executable)}`;
    for (const owned of state.machines) {
      console.error(
        `Recover exact creation: ${prefix} vm operation wait --host-id ${quote(state.hostId || '')} --request-id ${quote(owned.requestId)}`,
      );
      if (owned.id)
        console.error(
          `Delete owned VM: ${prefix} vm rm ${quote(owned.id)} --yes`,
        );
    }
    console.error(
      'Delete unbound retained volumes through the owned host API. Registered project volumes are protected: first delete every owned VM and verify the owned controller/cgroup is stopped before explicitly removing only the printed owned test directories.',
    );
  } else {
    const runtimeState = await lstat(shortRuntime);
    assert.ok(
      runtimeState.isDirectory() &&
        !runtimeState.isSymbolicLink() &&
        runtimeState.uid === process.getuid(),
      'The owned runtime directory changed.',
    );
    assert.equal(
      (await readFile(join(shortRuntime, 'acceptance-owner'), 'utf8')).trim(),
      runId,
      'Runtime cleanup ownership changed.',
    );
    assert.equal(
      JSON.parse(await readFile(join(directory, 'ownership.json'), 'utf8'))
        .runId,
      runId,
      'Profile cleanup ownership changed.',
    );
    await rm(shortRuntime, { recursive: true, force: true });
    await rm(directory, { recursive: true, force: true });
  }
  if (!safe)
    throw new Error('Native cleanup is uncertain; owned state was retained.');
}
