import { globSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { describe, expect, test } from 'vitest';
import { browserProjects } from './browser-projects.ts';
import { classifyChanges } from './ci-changes.mjs';

test('each explicit browser project test glob selects an existing spec', () => {
  const specs = globSync('**/*.spec.ts', {
    cwd: new URL('../../tests/', import.meta.url),
  });
  for (const { name, testMatch } of browserProjects)
    for (const pattern of testMatch ?? [])
      expect(
        specs.some((spec) => matchesGlob(spec, pattern)),
        `${name}: ${pattern}`,
      ).toBe(true);
});

describe('classifyChanges', () => {
  test('skips heavy runtime and browser checks for docs-only PRs', () => {
    const result = classifyChanges([
      'README.md',
      'docs/startup.md',
      'docs/development.md',
    ]);
    expect(result.runtime).toBe(false);
    expect(result.security).toBe(false);
    expect(result.e2e).toBe(false);
    expect(result.guestScripts).toBe(false);
    expect(result.browserMatrix.include).toHaveLength(0);
  });

  test('skips runtime and browser checks for guest image and release workflow PRs while checking guest shell scripts', () => {
    const result = classifyChanges([
      '.github/workflows/guest-images.yml',
      '.github/workflows/release.yml',
      'images/guest/build-lima.sh',
      'images/guest/README.md',
    ]);
    expect(result.runtime).toBe(false);
    expect(result.security).toBe(false);
    expect(result.e2e).toBe(false);
    expect(result.guestScripts).toBe(true);
    expect(result.browserMatrix.include).toHaveLength(0);
  });

  test('runs Linux verification without browser E2E for CLI-only Go PRs', () => {
    const result = classifyChanges([
      'apps/server/internal/cli/cli.go',
      'apps/server/internal/daemon/host.go',
      'apps/server/internal/compute/hostinstall/install.go',
    ]);
    expect(result.runtime).toBe(true);
    expect(result.security).toBe(true);
    expect(result.e2e).toBe(false);
    expect(result.browserMatrix.include).toHaveLength(0);
  });

  test('runs Linux verification without browser E2E for installer script PRs', () => {
    const result = classifyChanges([
      'scripts/install.sh',
      'scripts/build/install-sh.test.mjs',
    ]);
    expect(result.runtime).toBe(true);
    expect(result.security).toBe(true);
    expect(result.e2e).toBe(false);
  });

  test('runs Chromium 4-shard E2E for dashboard-only PRs', () => {
    const result = classifyChanges([
      'apps/dashboard/src/features/machines/MachineActions.tsx',
      'packages/nextstep/src/Button.tsx',
    ]);
    expect(result.runtime).toBe(true);
    expect(result.security).toBe(true);
    expect(result.e2e).toBe(true);
    expect(result.fullE2E).toBe(false);
    expect(result.browserMatrix.include).toEqual([
      { project: 'chromium', browser: 'chromium', shard: 1, shards: 4 },
      { project: 'chromium', browser: 'chromium', shard: 2, shards: 4 },
      { project: 'chromium', browser: 'chromium', shard: 3, shards: 4 },
      { project: 'chromium', browser: 'chromium', shard: 4, shards: 4 },
    ]);
  });

  test.each([
    '.github/actions/setup-runtime/action.yml',
    'scripts/ci/browser-projects.ts',
  ])('runs Chromium E2E for changes to %s', (file) => {
    const result = classifyChanges([file]);
    expect(result.runtime).toBe(true);
    expect(result.security).toBe(true);
    expect(result.e2e).toBe(true);
    expect(result.browserMatrix.include).toHaveLength(4);
  });

  test('runs Linux verification and Chromium E2E for server API or embedded asset PRs', () => {
    const result = classifyChanges([
      'apps/server/internal/server/routes.go',
      'apps/server/internal/storage/migrations/0001_initial.sql',
    ]);
    expect(result.runtime).toBe(true);
    expect(result.security).toBe(true);
    expect(result.e2e).toBe(true);
    expect(result.browserMatrix.include).toHaveLength(4);
  });

  test.each([
    'scripts/lib/codex-fixture.mjs',
    'scripts/lib/file-sha256.mjs',
    'scripts/lib/regular-file.mjs',
    'scripts/lib/shell-fixture.mjs',
    'scripts/lib/lib.mjs',
    'scripts/ci/test-e2e-diagnostics.mjs',
    'scripts/lib/test-temp.mjs',
    'scripts/lib/test-output.mjs',
  ])('runs browser checks for %s alone', (helper) => {
    const result = classifyChanges([helper]);
    expect(result.e2e).toBe(true);
    expect(result.browserMatrix.include).toHaveLength(4);
  });

  test.each([
    'build-firecracker.sh',
    'build-lima.sh',
    'lib/common.sh',
    'build/Dockerfile',
    'build/install-base.sh',
    'rootfs/bin/prepare-guest.sh',
    'rootfs/bin/prepare-tasks.py',
    'rootfs/systemd/axv-guest-firecracker.service',
    'templates/THIRD_PARTY_NOTICES.md',
  ])('checks guest-only %s in the lightweight job', (asset) => {
    expect(classifyChanges([`images/guest/${asset}`])).toEqual({
      runtime: false,
      security: false,
      e2e: false,
      fullE2E: false,
      guestScripts: true,
      browserMatrix: { include: [] },
    });
  });

  test('does not trigger guest script checks for images/guest/README.md alone', () => {
    expect(classifyChanges(['images/guest/README.md'])).toEqual({
      runtime: false,
      security: false,
      e2e: false,
      fullE2E: false,
      guestScripts: false,
      browserMatrix: { include: [] },
    });
  });

  test('checks guest scripts alongside runtime changes in Linux verification', () => {
    const result = classifyChanges([
      'images/guest/build-firecracker.sh',
      'apps/server/internal/server/server.go',
    ]);
    expect(result).toMatchObject({
      runtime: true,
      security: true,
      guestScripts: true,
      e2e: true,
      fullE2E: false,
    });
    expect(result.browserMatrix.include).toHaveLength(4);
  });

  test.each([
    ['push', false, false, 6],
    ['push', true, false, 6],
    ['schedule', false, true, 18],
    ['workflow_dispatch', true, true, 18],
    ['workflow_dispatch', false, false, 4],
  ])(
    '%s with fullBrowserMatrix=%s selects %i shards',
    (eventName, fullBrowserMatrix, fullE2E, expectedShards) => {
      const result = classifyChanges([], { eventName, fullBrowserMatrix });
      expect(result).toMatchObject({
        runtime: true,
        security: true,
        e2e: true,
        guestScripts: true,
        fullE2E,
      });
      expect(result.browserMatrix.include).toHaveLength(expectedShards);
    },
  );

  test('runs desktop Chromium + WebKit Touch on push to main and full 18-shard matrix on weekly schedule', () => {
    const pushResult = classifyChanges([], { eventName: 'push' });
    expect(pushResult.fullE2E).toBe(false);
    expect(
      pushResult.browserMatrix.include.map(({ project, shard, shards }) => [
        project,
        shard,
        shards,
      ]),
    ).toEqual([
      ['chromium', 1, 4],
      ['chromium', 2, 4],
      ['chromium', 3, 4],
      ['chromium', 4, 4],
      ['webkit-touch', 1, 2],
      ['webkit-touch', 2, 2],
    ]);

    for (const eventName of ['schedule', 'workflow_dispatch']) {
      const result = classifyChanges([], { eventName });
      expect(result.runtime).toBe(true);
      expect(result.security).toBe(true);
      expect(result.e2e).toBe(true);
      expect(result.fullE2E).toBe(true);
      expect(result.browserMatrix.include).toHaveLength(18);
    }
  });

  test('fails safe to full PR checks when changed file list is empty on pull_request', () => {
    const result = classifyChanges([], { eventName: 'pull_request' });
    expect(result.guestScripts).toBe(true);
    expect(result.runtime).toBe(true);
    expect(result.security).toBe(true);
    expect(result.e2e).toBe(true);
    expect(result.fullE2E).toBe(false);
    expect(result.browserMatrix.include).toHaveLength(4);
  });
});
