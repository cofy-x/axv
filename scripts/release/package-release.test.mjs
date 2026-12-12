import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { captureCommand } from '../lib/lib.mjs';
import {
  readReleaseSource,
  resolveNativeTarget,
  resolveReleaseTarget,
  validateReleaseBuildInfo,
  validateReleaseBuildReceipt,
  validateReleaseSource,
  validateReleaseVersion,
} from './package-release.mjs';

const { version } = JSON.parse(
  await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
);

test('release versions allow stable and prerelease builds of the manifest version', async () => {
  await expect(validateReleaseVersion(version)).resolves.toBe(version);
  for (const suffix of ['-rc.1', '-rc-01.0', '-001alpha.12'])
    await expect(validateReleaseVersion(version + suffix)).resolves.toBe(
      version + suffix,
    );
});

test('release versions reject unsafe names, invalid semantic versions and a different source version', async () => {
  for (const value of [
    undefined,
    '',
    'dev',
    `v${version}`,
    `../${version}`,
    `${version}/other`,
    `${version}\n`,
    `${version}-rc.1\n`,
    `${version};echo injected`,
    `${version}-rc..1`,
    `${version}+metadata`,
    '01.0.0',
  ])
    await expect(validateReleaseVersion(value)).rejects.toThrow(
      'VERSION must be a release version such as 0.1.0 or 0.1.0-rc.1.',
    );
  await expect(validateReleaseVersion(`${version}-rc.01`)).rejects.toThrow(
    'Numeric prerelease identifiers must not have leading zeroes.',
  );
  await expect(validateReleaseVersion('999999.0.0')).rejects.toThrow(
    'VERSION must have the same base version as package.json.',
  );
});

const pinnedGo = `go${(await readFile(new URL('../../.go-version', import.meta.url), 'utf8')).trim()}`;
const releaseBuildInfo = {
  GoVersion: pinnedGo,
  Settings: [
    { Key: 'GOOS', Value: 'linux' },
    { Key: 'GOARCH', Value: 'amd64' },
    { Key: '-tags', Value: 'production,ts_omit_webclient' },
    { Key: 'CGO_ENABLED', Value: '0' },
  ],
};

test('release builds support native Linux and macOS targets on amd64 and arm64', () => {
  expect(resolveNativeTarget('darwin', 'arm64')).toMatchObject({
    goos: 'darwin',
    goarch: 'arm64',
  });
  expect(resolveNativeTarget('linux', 'arm64')).toMatchObject({
    goos: 'linux',
    goarch: 'arm64',
  });
  expect(() => resolveNativeTarget('win32', 'x64')).toThrow(
    /supported native host/,
  );
  const darwinTarget = resolveNativeTarget('darwin', 'arm64');
  expect(() =>
    validateReleaseBuildInfo(
      {
        GoVersion: pinnedGo,
        Settings: [
          { Key: 'GOOS', Value: 'darwin' },
          { Key: 'GOARCH', Value: 'arm64' },
          { Key: '-tags', Value: 'production,ts_omit_webclient' },
          { Key: 'CGO_ENABLED', Value: '0' },
        ],
      },
      pinnedGo,
      darwinTarget,
    ),
  ).not.toThrow();
});

test('release packaging can explicitly select a different target from its host', () => {
  const linux = resolveNativeTarget('linux', 'x64');
  expect(resolveReleaseTarget(undefined, undefined, linux)).toBe(linux);
  expect(resolveReleaseTarget('darwin', 'arm64', linux)).toMatchObject({
    goos: 'darwin',
    goarch: 'arm64',
  });
  expect(() => resolveReleaseTarget('darwin', 'x64', linux)).toThrow(
    /unsupported release target/i,
  );
});

test('cross-built executables must match the version and digest recorded by the build', () => {
  const sha256 = 'a'.repeat(64);
  const receipt = { version, sha256 };
  expect(() =>
    validateReleaseBuildReceipt(receipt, version, sha256),
  ).not.toThrow();
  for (const invalid of [
    undefined,
    { ...receipt, version: `${version}-rc.1` },
    { ...receipt, sha256: 'b'.repeat(64) },
  ])
    expect(() => validateReleaseBuildReceipt(invalid, version, sha256)).toThrow(
      /VERSION and SHA-256/,
    );
});

test('release builds require the pinned target and complete production tags', () => {
  expect(() =>
    validateReleaseBuildInfo(releaseBuildInfo, pinnedGo),
  ).not.toThrow();
  for (const [key, value] of [
    ['GOOS', 'darwin'],
    ['GOARCH', 'arm64'],
    ['-tags', 'production'],
    ['-tags', 'ts_omit_webclient'],
    ['-tags', 'production,ts_omit_webclient,unreviewed'],
    ['CGO_ENABLED', '1'],
  ])
    expect(() =>
      validateReleaseBuildInfo(
        {
          ...releaseBuildInfo,
          Settings: releaseBuildInfo.Settings.map((entry) =>
            entry.Key === key ? { ...entry, Value: value } : entry,
          ),
        },
        pinnedGo,
      ),
    ).toThrow(/required tags: production,ts_omit_webclient/);
});

test('release builds reject missing or ambiguous settings and a different Go toolchain', () => {
  for (const invalid of [
    {},
    { ...releaseBuildInfo, GoVersion: 'go0.0.0' },
    ...releaseBuildInfo.Settings.map(({ Key }) => ({
      ...releaseBuildInfo,
      Settings: releaseBuildInfo.Settings.filter((entry) => entry.Key !== Key),
    })),
    {
      ...releaseBuildInfo,
      Settings: [
        { Key: '-tags', Value: 'production' },
        ...releaseBuildInfo.Settings,
      ],
    },
  ])
    expect(() => validateReleaseBuildInfo(invalid, pinnedGo)).toThrow();
});

const revision = 'a'.repeat(40);
const source = { revision, status: '' };
const buildInfo = {
  Settings: [
    { Key: 'vcs', Value: 'git' },
    { Key: 'vcs.revision', Value: revision },
    { Key: 'vcs.modified', Value: 'false' },
  ],
};

test('release source requires the clean binary and checkout to identify the same commit', () => {
  expect(() => validateReleaseSource(buildInfo, source)).not.toThrow();
  for (const invalid of [
    { ...source, status: ' M go.work.sum\n' },
    { ...source, status: 'M  tracked-source.go\n' },
    { ...source, status: '?? untracked-source.go\n' },
    { ...source, revision: '' },
    { ...source, revision: 'b'.repeat(40) },
  ])
    expect(() => validateReleaseSource(buildInfo, invalid)).toThrow();
});

test('release source rejects disabled, incomplete, dirty or ambiguous binary VCS metadata', () => {
  const invalid = [
    {},
    { Settings: [] },
    ...['vcs', 'vcs.revision', 'vcs.modified'].map((key) => ({
      Settings: buildInfo.Settings.filter((entry) => entry.Key !== key),
    })),
    ...['true', '', undefined].map((value) => ({
      Settings: buildInfo.Settings.map((entry) =>
        entry.Key === 'vcs.modified' ? { ...entry, Value: value } : entry,
      ),
    })),
    {
      Settings: [...buildInfo.Settings, { Key: 'vcs.modified', Value: 'true' }],
    },
  ];
  for (const value of invalid)
    expect(() => validateReleaseSource(value, source)).toThrow();
});

test('release checkout inspection permits ignored output and detects tracked, staged and untracked source', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'axv-release-source-'));
  const git = (args) => captureCommand('git', args, { cwd: directory });
  try {
    const hooks = join(directory, 'empty-hooks');
    await mkdir(hooks);
    await git(['init', '--quiet']);
    await writeFile(join(directory, '.gitignore'), 'dist/\nempty-hooks/\n');
    await writeFile(join(directory, 'source.txt'), 'reviewed source\n');
    await git(['add', '.gitignore', 'source.txt']);
    // Commit only this invocation-owned fixture repository, with no user hooks.
    await git([
      '-c',
      'user.name=AXV release test',
      '-c',
      'user.email=release-test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      `core.hooksPath=${hooks}`,
      'commit',
      '--quiet',
      '-m',
      'Release source fixture',
    ]);
    const initial = await readReleaseSource(directory);
    expect(initial.status).toBe('');
    expect(initial.revision).toMatch(/^[0-9a-f]{40,64}$/);
    const fixtureBuild = {
      Settings: buildInfo.Settings.map((entry) =>
        entry.Key === 'vcs.revision'
          ? { ...entry, Value: initial.revision }
          : entry,
      ),
    };
    await mkdir(join(directory, 'dist'));
    await writeFile(join(directory, 'dist', 'axv'), 'ignored build output');
    expect(() => validateReleaseSource(fixtureBuild, initial)).not.toThrow();
    expect((await readReleaseSource(directory)).status).toBe('');

    await writeFile(join(directory, 'untracked.txt'), 'unreviewed source\n');
    const untracked = await readReleaseSource(directory);
    expect(untracked.status).toContain('?? untracked.txt');
    expect(() => validateReleaseSource(fixtureBuild, untracked)).toThrow(
      /clean Git checkout/,
    );
    await rm(join(directory, 'untracked.txt'));

    await writeFile(join(directory, 'source.txt'), 'unreviewed edit\n');
    const modified = await readReleaseSource(directory);
    expect(modified.status).toContain(' M source.txt');
    expect(() => validateReleaseSource(fixtureBuild, modified)).toThrow(
      /clean Git checkout/,
    );
    await git(['add', 'source.txt']);
    const staged = await readReleaseSource(directory);
    expect(staged.status).toContain('M  source.txt');
    expect(() => validateReleaseSource(fixtureBuild, staged)).toThrow(
      /clean Git checkout/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
