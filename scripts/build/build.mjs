import { execFile } from 'node:child_process';
import {
  access,
  cp,
  mkdir,
  mkdtemp,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { sha256File } from '../lib/file-sha256.mjs';
import {
  binary,
  command,
  exitAfterCleanup,
  go,
  productionTags,
  root,
} from '../lib/lib.mjs';
import { initializeTestTemp } from '../lib/test-temp.mjs';

const execute = promisify(execFile);

async function resolveVersion() {
  if (process.env.VERSION !== undefined) return process.env.VERSION;
  try {
    const { stdout } = await execute(
      'git',
      ['describe', '--tags', '--always', '--dirty'],
      { cwd: root, timeout: 5000 },
    );
    const described = stdout.trim().replace(/^v/, '');
    if (/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(described)) return described;
  } catch {
    // Fall back when building from a source archive without git metadata.
  }
  return 'dev';
}

const temporary = initializeTestTemp();

let stopping = false;

async function shutdown(code) {
  if (stopping) return;
  stopping = true;
  await exitAfterCleanup(code);
}

process.on('SIGINT', () => void shutdown(130));
process.on('SIGTERM', () => void shutdown(143));

try {
  const version = await resolveVersion();
  if (
    version.trim() !== version ||
    !/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(version)
  ) {
    throw new Error(
      'VERSION must start with a letter or digit and contain only letters, digits, dots, underscores, pluses, or hyphens.',
    );
  }
  const destination = join(root, 'apps/server/internal/webui/dist');
  if (process.env.AXV_SKIP_DASHBOARD_BUILD === '1') {
    await access(join(destination, 'index.html'));
  } else {
    await command(
      process.execPath,
      [join(root, 'node_modules/vite/bin/vite.js'), 'build'],
      {
        cwd: join(root, 'apps/dashboard'),
        ownProcessGroup: true,
        env: {
          ...process.env,
          AXV_BUNDLE_REPORT:
            process.env.AXV_BUNDLE_REPORT ||
            join(temporary.root, 'dashboard-bundle.json'),
        },
      },
    );
    await rm(destination, { recursive: true, force: true });
    await cp(join(root, 'apps/dashboard/dist'), destination, {
      recursive: true,
    });
  }
  await mkdir(join(root, 'dist'), { recursive: true });

  const output = await mkdtemp(join(root, 'dist', '.axv-build-'));
  try {
    const executable = join(output, 'axv');
    const receipt = join(output, 'build.json');
    await command(
      go,
      [
        'build',
        '-trimpath',
        '-tags',
        productionTags,
        '-ldflags',
        `-s -w -X main.version=${version}`,
        '-o',
        executable,
        './apps/server/cmd/server',
      ],
      { ownProcessGroup: true, env: { ...process.env, CGO_ENABLED: '0' } },
    );
    const sha256 = await sha256File(executable);
    await writeFile(receipt, JSON.stringify({ version, sha256 }));
    await rename(executable, binary);
    await rename(receipt, `${binary}.build.json`);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
  console.log(`Built ${binary}`);
} catch (error) {
  if (!stopping) console.error(error);
  await shutdown(1);
}
