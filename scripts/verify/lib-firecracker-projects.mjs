import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256File } from '../lib/file-sha256.mjs';
import { go, root } from '../lib/lib.mjs';
import { hostJSON, quote } from './lib-firecracker-options.mjs';
import { verifyForwarding } from './lib-firecracker-network.mjs';
import { verifyFirecrackerTasks } from './lib-firecracker-tasks.mjs';
import { verifyProjectWorkflow } from './lib-vm-project-workflow.mjs';
import { verifyProjectInitialization } from './lib-vm-project-initialization.mjs';
import { verifyProjectBackupWorkflow } from './lib-vm-project-backup.mjs';
import { verifyVMProjectPreview } from './lib-vm-project-preview.mjs';

export async function verifyFirecrackerProjects(
  ctx,
  { owned, token, health: initialHealth },
) {
  const {
    options,
    bundle,
    directory,
    socket,
    executable,
    env,
    state,
    work,
    save,
    captureCommand,
    request,
    until,
    startHost,
    cli,
    cliJSON,
    operation,
    create,
    ready,
    exec,
    action,
  } = ctx;
  let health = initialHealth;

  await exec(owned.id, [
    'sh',
    '-ec',
    [
      'git init --initial-branch=main native-project-source',
      'git -C native-project-source config user.name "AXV acceptance"',
      'git -C native-project-source config user.email acceptance@example.invalid',
      "printf 'Native project baseline\\n' > native-project-source/README.md",
      'git -C native-project-source add README.md',
      'git -C native-project-source commit -m "Native acceptance baseline"',
      'git clone native-project-source workspace',
      'git -C workspace worktree add ../workspace-worktree -b acceptance-worktree',
    ].join('\n'),
  ]);
  const registration = {
    requestId: `native-project-${randomUUID()}`,
    volumeId: owned.volumeId,
    root: 'workspace',
  };
  state.projects.push(registration);
  await save();
  const { project } = await cliJSON([
    'project',
    'register',
    '--machine',
    owned.id,
    '--volume',
    owned.volumeId,
    '--root',
    registration.root,
    '--request-id',
    registration.requestId,
    '--name',
    'Native Git workspace',
  ]);
  registration.id = project.id;
  await save();
  assert.equal(project.volumeId, owned.volumeId);
  assert.equal(project.root, registration.root);
  const bindingPath = join(directory, 'project-binding.json');
  let projectBinding;

  async function captureProjectBinding() {
    projectBinding = await cliJSON(['project', 'binding', project.id]);
    assert.equal(projectBinding.project.id, project.id);
    await writeFile(bindingPath, JSON.stringify(projectBinding), {
      mode: 0o600,
    });
    return projectBinding;
  }

  const fileRequest = (binding, fileAction, path, fields = {}) =>
    request(`/projects/${project.id}/files/${fileAction}`, 'POST', {
      binding: binding.binding,
      path,
      ...fields,
    });
  const initialBinding = await captureProjectBinding();
  assert.equal(initialBinding.binding.machineId, owned.id);
  const listing = await cliJSON([
    'project',
    'files',
    project.id,
    '',
    '--binding-file',
    bindingPath,
  ]);
  assert.ok(listing.entries.some((entry) => entry.path === 'README.md'));
  const reviewed = await cliJSON([
    'project',
    'read',
    project.id,
    'README.md',
    '--binding-file',
    bindingPath,
  ]);
  assert.equal(reviewed.content, 'Native project baseline\n');
  const projectContent = `Native project changed through AXV: ${token}\n`;
  const projectContentPath = join(directory, 'reviewed-project-content.txt');
  await writeFile(projectContentPath, projectContent);
  const written = await cliJSON([
    'project',
    'write',
    project.id,
    'README.md',
    '--binding-file',
    bindingPath,
    '--expected-sha256',
    reviewed.sha256,
    '--file',
    projectContentPath,
  ]);
  assert.equal(written.content, projectContent);
  assert.notEqual(written.sha256, reviewed.sha256);
  await assert.rejects(
    fileRequest(initialBinding, 'write', 'README.md', {
      content: 'Unreviewed overwrite',
      expectedSha256: reviewed.sha256,
    }),
    (error) => error.statusCode === 409 && error.code === 'file_conflict',
  );
  await assert.rejects(
    fileRequest(initialBinding, 'read', '../native-persistence.txt'),
    (error) => error.statusCode === 400 && error.code === 'invalid_path',
  );
  await exec(owned.id, ['ln', '-s', '/etc/passwd', 'workspace/outside-link']);
  await assert.rejects(
    fileRequest(initialBinding, 'read', 'outside-link'),
    (error) => error.statusCode === 400 && error.code === 'not_file',
  );
  await exec(owned.id, ['rm', 'workspace/outside-link']);
  const folder = await cliJSON([
    'project',
    'mkdir',
    project.id,
    'notes',
    '--binding-file',
    bindingPath,
  ]);
  assert.equal(folder.path, 'notes');
  await cliJSON([
    'project',
    'write',
    project.id,
    'notes/acceptance.txt',
    '--binding-file',
    bindingPath,
    '--create',
    '--file',
    projectContentPath,
  ]);
  await assert.rejects(
    fileRequest(initialBinding, 'write', 'notes/acceptance.txt', {
      content: 'Create-only must preserve existing content',
      expectedSha256: '',
    }),
    (error) => error.statusCode === 409 && error.code === 'file_conflict',
  );
  let projectGitState = await exec(owned.id, [
    'git',
    '-C',
    'workspace',
    'status',
    '--porcelain=v1',
  ]);
  assert.match(projectGitState, / M README\.md/);
  assert.match(projectGitState, /\?\? notes\//);
  const worktreeState = await exec(owned.id, [
    'git',
    '-C',
    'workspace',
    'worktree',
    'list',
    '--porcelain',
  ]);
  console.log(
    'Real Git clone/worktree, retained-volume project registration, CLI list/read/write/mkdir, reviewed hash, create-only and outside-path/symlink protection passed.',
  );

  ({ health, projectBinding } = await verifyFirecrackerTasks(ctx, {
    owned,
    project,
    initialBinding,
    bindingPath,
    written,
    fileRequest,
    captureProjectBinding,
    health,
  }));

  await verifyProjectWorkflow({
    cliJSON,
    request,
    project,
    bindingPath,
    directory,
    token,
  });
  const volumeWorkspace = { volumeId: project.volumeId, root: '' };
  state.projects.push(volumeWorkspace);
  await save();
  const workspaceRegistration = await request('/projects', 'POST', {
    requestId: `volume-workspace-${randomUUID()}`,
    volumeId: project.volumeId,
    volumeRevision: projectBinding.binding.volumeRevision,
    machineId: owned.id,
    root: '',
    name: 'Native volume workspace',
  });
  Object.assign(volumeWorkspace, workspaceRegistration.project);
  await save();
  const workspaceBinding = await request(
    `/projects/${volumeWorkspace.id}/binding`,
  );
  await verifyProjectInitialization({
    request,
    project: volumeWorkspace,
    binding: workspaceBinding.binding,
    directory,
    token,
    recordProject: async (item) => {
      const prior = state.projects.find(
        (p) => p.volumeId === item.volumeId && p.root === item.root,
      );
      if (prior) Object.assign(prior, item);
      else state.projects.push(item);
      await save();
    },
  });
  console.log(
    'Native empty project creation, HTTPS clone, durable initialization/finish replay and existing-directory protection passed.',
  );
  await verifyVMProjectPreview({
    executable,
    directory,
    profileHome: join(directory, 'preview-profile'),
    socket,
    env,
    project,
    binding: projectBinding.binding,
    request,
    cleanupRequest: (path, method, body) =>
      hostJSON(
        {
          socket,
          hostId: state.hostId,
          configFingerprint: state.configFingerprint,
        },
        path,
        method,
        body,
      ),
    signal: work.signal,
  });
  console.log(
    'Native independent-origin development preview, modules, WebSocket, control-origin isolation, stale binding refusal and exact preview revocation passed.',
  );
  projectGitState = await exec(owned.id, [
    'git',
    '-C',
    'workspace',
    'status',
    '--porcelain=v1',
  ]);

  const remote = (command) => cli(['ssh', '-T', owned.id, '--', command]);
  assert.equal((await remote(`printf '%s' ${quote(token)}`)).stdout, token);
  assert.equal(
    (
      await cli(['ssh', '-T', owned.id, '--', 'exit 42'], {
        allowFailure: true,
      })
    ).code,
    42,
  );
  const sshConfig = (await cli(['ssh-config', owned.id])).stdout;
  const alias = /^Host (\S+)$/m.exec(sshConfig)?.[1];
  assert.ok(alias, sshConfig);
  const sshPath = join(directory, 'ssh config');
  const source = join(directory, 'transfer source.txt');
  const downloaded = join(directory, 'scp result.txt');
  const sftpDownloaded = join(directory, 'sftp result.txt');
  await writeFile(sshPath, sshConfig, { mode: 0o600 });
  await writeFile(source, token);
  await captureCommand(
    'scp',
    ['-F', sshPath, source, `${alias}:/projects/native-scp.txt`],
    { env },
  );
  await captureCommand(
    'scp',
    ['-F', sshPath, `${alias}:/projects/native-scp.txt`, downloaded],
    { env },
  );
  assert.equal(await readFile(downloaded, 'utf8'), token);
  const batch = join(directory, 'sftp.batch');
  await writeFile(
    batch,
    `put "${source}" "/projects/native-sftp.txt"\nget "/projects/native-sftp.txt" "${sftpDownloaded}"\n`,
  );
  await captureCommand('sftp', ['-F', sshPath, '-b', batch, alias], { env });
  assert.equal(await readFile(sftpDownloaded, 'utf8'), token);
  console.log(
    'Real OpenSSH exec, remote exit status, saved configuration, SCP and SFTP passed.',
  );

  const ptyHelper = join(directory, 'verify-vm-pty');
  await captureCommand(
    go,
    ['build', '-o', ptyHelper, join(root, 'scripts/verify/verify-vm-pty.go')],
    { cwd: join(root, 'apps/server'), env, timeout: 120_000 },
  );
  const pty = await captureCommand(
    ptyHelper,
    ['--pty-only', executable, owned.id],
    { cwd: directory, env, timeout: 60_000 },
  );
  console.log(pty.stdout.trim());
  const terminalHelper = join(directory, 'verify-vm-terminal');
  await captureCommand(
    go,
    [
      'build',
      '-o',
      terminalHelper,
      join(root, 'scripts/verify/verify-vm-terminal.go'),
    ],
    { cwd: join(root, 'apps/server'), env, timeout: 120_000 },
  );
  const terminal = await captureCommand(
    terminalHelper,
    [socket, state.hostId, owned.id],
    { cwd: directory, env, timeout: 120_000 },
  );
  console.log(terminal.stdout.trim());
  await verifyForwarding(ctx, owned.id, token);

  await action(owned, 'stop');
  assert.equal((await cliJSON(['inspect', owned.id])).status, 'stopped');
  const refused = await cli(['ssh', '-T', owned.id, '--', 'true'], {
    allowFailure: true,
  });
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /not running/);
  await action(owned, 'start');
  const nextHealth = await ready(owned.id);
  assert.notEqual(nextHealth.bootId, health.bootId);
  await assert.rejects(
    fileRequest(initialBinding, 'write', 'README.md', {
      content: 'Old boot must not receive a write',
      expectedSha256: written.sha256,
    }),
    (error) => error.statusCode === 409 && error.code === 'binding_changed',
  );
  health = nextHealth;
  assert.equal(await exec(owned.id, ['cat', 'native-persistence.txt']), token);
  await action(owned, 'restart');
  const restarted = await ready(owned.id);
  assert.notEqual(restarted.bootId, health.bootId);
  health = restarted;
  assert.equal(await exec(owned.id, ['cat', 'native-persistence.txt']), token);
  assert.equal(
    (
      await captureCommand(
        'ssh',
        ['-F', sshPath, '-T', alias, 'cat /projects/native-scp.txt'],
        { env },
      )
    ).stdout,
    token,
  );
  console.log(
    'Stop, stopped SSH refusal, start, restart, new boot identities and persistent project/SSH identity passed.',
  );

  const beforeControllerRestart = await captureProjectBinding();
  await startHost(true);
  assert.equal((await ready(owned.id)).bootId, health.bootId);
  assert.equal(
    (await fileRequest(beforeControllerRestart, 'read', 'README.md')).content,
    projectContent,
  );
  assert.ok(
    (await cliJSON(['project', 'list'])).projects.some(
      (item) => item.id === project.id,
    ),
  );
  assert.equal(await exec(owned.id, ['cat', 'native-persistence.txt']), token);
  await action(owned, 'stop');
  await startHost(true);
  assert.equal((await cliJSON(['inspect', owned.id])).status, 'stopped');
  const backupResult = await verifyProjectBackupWorkflow({
    request,
    operation,
    create,
    action,
    ready,
    exec,
    restartHost: () => startHost(true),
    source: owned,
    project,
    originalBinding: beforeControllerRestart.binding,
    recordMutation: async (mutation) => {
      if (!state.operations.includes(mutation)) state.operations.push(mutation);
      await save();
    },
    recordVolume: async (volume) => {
      state.volumes.push(volume);
      await save();
    },
    recordProject: async (item) => {
      const prior = state.projects.find(
        (p) => p.volumeId === item.volumeId && p.root === item.root,
      );
      if (prior) Object.assign(prior, item);
      else state.projects.push(item);
      await save();
    },
  });
  assert.equal(backupResult.git, projectGitState);
  assert.equal(backupResult.worktrees, worktreeState);
  console.log(
    'Native stopped-volume backup, copy recovery, immutable backup, restore into a new volume/VM/project and Git/worktree preservation passed.',
  );
  await action(owned, 'rm');
  const { volumes: retainedVolumes } = await request('/volumes');
  const retained = retainedVolumes.find(
    (volume) => volume.id === owned.volumeId,
  );
  assert.ok(
    retained &&
      retained.retain &&
      retained.status === 'ready' &&
      !retained.machineId,
    'Project volume must survive retained VM deletion.',
  );
  console.log(
    'Controller restart preserved a running boot and data; stopped VMs stayed stopped; retained project volume survived VM deletion.',
  );

  const recovered = await create('AXV native retained volume recovery', {
    retain: true,
    volumeId: retained.id,
  });
  await ready(recovered.id);
  for (const fileAction of ['list', 'read', 'write', 'mkdir']) {
    await assert.rejects(
      fileRequest(
        beforeControllerRestart,
        fileAction,
        fileAction === 'list' ? '' : 'README.md',
        fileAction === 'write'
          ? {
              content: 'Old VM must not receive a write',
              expectedSha256: written.sha256,
            }
          : {},
      ),
      (error) => error.statusCode === 409,
    );
  }
  const replacementBinding = await captureProjectBinding();
  assert.equal(replacementBinding.project.id, project.id);
  assert.equal(replacementBinding.binding.machineId, recovered.id);
  assert.notEqual(
    replacementBinding.binding.volumeRevision,
    beforeControllerRestart.binding.volumeRevision,
  );
  assert.equal(
    (await fileRequest(replacementBinding, 'read', 'README.md')).content,
    projectContent,
  );
  assert.equal(
    await exec(recovered.id, [
      'git',
      '-C',
      'workspace',
      'status',
      '--porcelain=v1',
    ]),
    projectGitState,
  );
  assert.equal(
    await exec(recovered.id, [
      'git',
      '-C',
      'workspace',
      'worktree',
      'list',
      '--porcelain',
    ]),
    worktreeState,
  );
  assert.equal(
    await exec(recovered.id, [
      'git',
      '-C',
      'workspace-worktree',
      'status',
      '--porcelain=v1',
    ]),
    '',
  );
  assert.equal(
    await exec(recovered.id, ['cat', 'native-persistence.txt']),
    token,
    'Retained volume metadata survived but its project data did not.',
  );
  await action(recovered, 'rm');
  console.log(
    'A new VM reattached the retained project volume: project identity, edited/untracked code and Git worktrees survived, and all old file bindings were rejected.',
  );

  const task = await create('AXV native expiring task', { ttl: 60 });
  await ready(task.id);
  console.log(
    'Waiting for the real 60-second task lease and controller expiry enforcement.',
  );
  await until(
    async () => (await cliJSON(['inspect', task.id])).status === 'deleted',
    'task TTL deletion',
    150_000,
  );
  const { volumes: expiredVolumes } = await request('/volumes');
  assert.ok(
    !expiredVolumes.some(
      (volume) => volume.id === task.volumeId && volume.status !== 'deleted',
    ),
    'Disposable task volume must be deleted after expiry.',
  );
  assert.ok(
    (await request('/volumes')).volumes.some(
      (volume) => volume.id === retained.id && volume.status === 'ready',
    ),
  );
  console.log(
    'Real TTL deleted its exact VM and disposable project volume while preserving retained storage.',
  );
  assert.equal(
    await sha256File(bundle.rootfsPath),
    bundle.rootfs.sha256,
    'Immutable source rootfs changed.',
  );
  assert.equal(
    await sha256File(options.kernel),
    options['kernel-sha256'],
    'Immutable source kernel changed.',
  );
}
