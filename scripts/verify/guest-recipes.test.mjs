import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { captureCommand, root } from '../lib/lib.mjs';

const directories = [];

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe.skipIf(process.platform === 'win32')('guest image recipes', () => {
  test('all cross-repository assets referenced by lib/common.sh exist', async () => {
    const commonScript = join(root, 'images/guest/lib/common.sh');
    const result = await captureCommand('bash', [
      '-euo',
      'pipefail',
      '-c',
      'source "$1"; printf "%s\\n%s\\n" "$AXV_UBUNTU_SOURCES_SCRIPT" "$AXV_SSH_PROVISION_SCRIPT"',
      '--',
      commonScript,
    ]);
    const assets = result.stdout.trim().split('\n');
    expect(assets).toHaveLength(2);
    for (const relPath of assets) {
      const info = await stat(join(root, relPath));
      expect(info.isFile(), relPath).toBe(true);
    }

    const template = await readFile(
      join(root, 'images/guest/templates/THIRD_PARTY_NOTICES.md'),
      'utf8',
    );
    expect(template.trim().length).toBeGreaterThan(0);
  });

  test('shell and python scripts have executable permissions and valid syntax', async () => {
    const bashScripts = [
      'images/guest/build-firecracker.sh',
      'images/guest/build-lima.sh',
      'images/guest/lib/common.sh',
    ];
    const posixScripts = [
      'images/guest/build/install-base.sh',
      'images/guest/rootfs/bin/prepare-guest.sh',
    ];
    const pythonScripts = [
      'images/guest/build/package-inventory.py',
      'images/guest/rootfs/bin/prepare-tasks.py',
    ];

    for (const relPath of [...bashScripts, ...posixScripts, ...pythonScripts]) {
      const info = await stat(join(root, relPath));
      expect(info.mode & 0o111, `${relPath} must be executable`).not.toBe(0);
    }

    for (const relPath of bashScripts) {
      const res = await captureCommand('bash', ['-n', join(root, relPath)], {
        allowFailure: true,
      });
      expect(res.code, `${relPath}: ${res.stderr}`).toBe(0);
    }

    for (const relPath of posixScripts) {
      const res = await captureCommand('sh', ['-n', join(root, relPath)], {
        allowFailure: true,
      });
      expect(res.code, `${relPath}: ${res.stderr}`).toBe(0);
    }

    const pyCacheDir = await mkdtemp(join(tmpdir(), 'axv-pycache-'));
    directories.push(pyCacheDir);
    const pyCheck = await captureCommand(
      'python3',
      ['-m', 'py_compile', ...pythonScripts.map((p) => join(root, p))],
      {
        allowFailure: true,
        env: { ...process.env, PYTHONPYCACHEPREFIX: pyCacheDir },
      },
    );
    expect(pyCheck.code, pyCheck.stderr).toBe(0);
  });

  test('build-time helpers are isolated under /tmp/axv-build and removed cleanly', async () => {
    const dockerfile = await readFile(
      join(root, 'images/guest/build/Dockerfile'),
      'utf8',
    );
    expect(dockerfile).toContain('/tmp/axv-build/');
    expect(dockerfile).toContain('rm -rf /tmp/axv-build');
    expect(dockerfile).not.toContain(
      '/usr/local/lib/axv/configure-package-sources',
    );
    expect(dockerfile).not.toContain('/usr/local/lib/axv/package-inventory');

    const limaBuilder = await readFile(
      join(root, 'images/guest/build-lima.sh'),
      'utf8',
    );
    expect(limaBuilder).toContain('/tmp/axv-build/');
    expect(limaBuilder).toContain('rm -rf "${mnt}/tmp/axv-build"');
    expect(limaBuilder).not.toContain(
      '/usr/local/lib/axv/configure-package-sources',
    );
    expect(limaBuilder).not.toContain('/usr/local/lib/axv/package-inventory');
  });

  test('prepare-tasks.py initializes once and refuses corrupted or foreign state', async () => {
    const script = join(root, 'images/guest/rootfs/bin/prepare-tasks.py');
    const uid = String(process.getuid());
    const gid = String(process.getgid());

    for (const scenario of [
      'unchanged',
      'missing',
      'wrong-machine',
      'missing-owner',
      'symlink',
    ]) {
      const base = await mkdtemp(join(tmpdir(), 'axv-prepare-tasks-'));
      directories.push(base);
      const stateDir = join(base, 'state');
      const tasksDir = join(stateDir, 'tasks');
      const configPath = join(base, 'guest.json');
      await mkdir(stateDir, { mode: 0o755 });
      await chmod(stateDir, 0o755);
      await mkdir(tasksDir, { mode: 0o700 });
      await chmod(tasksDir, 0o700);
      await writeFile(configPath, '{"machineId":"vm-fixture"}\n', {
        mode: 0o600,
      });

      const args = [
        script,
        '--state-dir',
        stateDir,
        '--config',
        configPath,
        '--root-uid',
        uid,
        '--root-gid',
        gid,
        '--axv-uid',
        uid,
        '--axv-gid',
        gid,
        '--allow-non-root',
      ];

      const first = await captureCommand('python3', args, {
        allowFailure: true,
      });
      expect(first.code, `${scenario} init: ${first.stderr}`).toBe(0);

      const journalPath = join(tasksDir, 'state.json');
      const original = await readFile(journalPath, 'utf8');

      if (scenario === 'missing') {
        await rm(journalPath);
      } else if (scenario === 'wrong-machine') {
        await writeFile(configPath, '{"machineId":"vm-other"}\n', {
          mode: 0o600,
        });
      } else if (scenario === 'missing-owner') {
        await rm(join(stateDir, 'tasks.owner'));
      } else if (scenario === 'symlink') {
        await rm(journalPath);
        await symlink(join(base, 'nonexistent'), journalPath);
      }

      const second = await captureCommand('python3', args, {
        allowFailure: true,
      });
      if (scenario === 'unchanged') {
        expect(second.code, second.stderr).toBe(0);
        expect(await readFile(journalPath, 'utf8')).toBe(original);
      } else {
        expect(second.code, `${scenario} must fail`).not.toBe(0);
      }
    }
  });

  test('package-inventory.py collects OS review inputs and refuses overwrite', async () => {
    const base = await mkdtemp(join(tmpdir(), 'axv-pkg-inv-'));
    directories.push(base);

    const fakeBin = join(base, 'bin');
    const output = join(base, 'usr/share/doc/axv-guest');
    for (const dir of [
      'bin',
      'etc/apt/sources.list.d',
      'var/lib/apt/lists/partial',
      'usr/share/doc/fixture',
      'usr/share/doc/axv-guest',
      'usr/share/common-licenses',
    ]) {
      await mkdir(join(base, dir), { recursive: true });
    }

    await writeFile(
      join(fakeBin, 'dpkg-query'),
      `#!/bin/sh
printf 'ii \\tfixture\\t1.0-1\\tamd64\\tfixture-src\\t1.0-1\\n'
`,
      { mode: 0o755 },
    );
    await writeFile(
      join(base, 'etc/os-release'),
      'ID=ubuntu\nVERSION_ID="24.04"\n',
    );
    await writeFile(
      join(base, 'etc/apt/sources.list.d/ubuntu.sources'),
      'Types: deb\nURIs: https://archive.ubuntu.com/ubuntu/\nSuites: noble\nComponents: main\n',
    );
    await writeFile(
      join(base, 'var/lib/apt/lists/archive_InRelease'),
      'signed\n',
    );
    await writeFile(
      join(base, 'usr/share/doc/fixture/copyright'),
      'MIT License\n',
    );
    await writeFile(
      join(base, 'usr/share/common-licenses/GPL-3'),
      'GPLv3 text\n',
    );

    const script = join(root, 'images/guest/build/package-inventory.py');
    const env = {
      ...process.env,
      DPKG_ROOT: base,
      PATH: `${fakeBin}${delimiter}${process.env.PATH}`,
    };

    const first = await captureCommand('python3', [script, output], {
      allowFailure: true,
      env,
    });
    expect(first.code, first.stderr).toBe(0);

    const review = JSON.parse(
      await readFile(
        join(output, 'os-distribution/source-review.json'),
        'utf8',
      ),
    );
    expect(review.sourcePackages).toEqual([
      {
        package: 'fixture-src',
        version: '1.0-1',
        binaryPackages: ['fixture'],
        reviewStatus: 'pending',
      },
    ]);

    const second = await captureCommand('python3', [script, output], {
      allowFailure: true,
      env,
    });
    expect(second.code).toBe(1);
    expect(second.stderr).toContain('Refusing to overwrite');
  });
});
