import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { sha256File } from '../lib/file-sha256.mjs';
import { captureCommand, exitAfterCleanup, go, root } from '../lib/lib.mjs';
import { readRegularFile } from '../lib/regular-file.mjs';
import {
  readReleaseSource,
  validateReleaseSource,
  validateReleaseVersion,
} from './package-release.mjs';
import { initializeTestTemp } from '../lib/test-temp.mjs';

export function validateGuestBuild(build, image, digest, expectedGo) {
  if (!Array.isArray(build?.Settings))
    throw new Error('Guest build metadata must include its build settings.');
  const keys = new Set();
  for (const entry of build.Settings ?? []) {
    if (
      typeof entry?.Key !== 'string' ||
      typeof entry.Value !== 'string' ||
      keys.has(entry.Key)
    )
      throw new Error(
        'Guest build settings must have unique string keys and values.',
      );
    keys.add(entry.Key);
  }
  const settings = Object.fromEntries(
    (build.Settings ?? []).map(({ Key, Value }) => [Key, Value]),
  );
  if (
    !['lima', 'firecracker'].includes(image.provider) ||
    !['amd64', 'arm64'].includes(image.arch) ||
    image.guest?.binarySHA256 !== digest
  )
    throw new Error(
      'The image manifest must identify this guest binary and target.',
    );
  if (
    build.Path !== 'github.com/cofy-x/axv/apps/server/cmd/guest' ||
    build.GoVersion !== expectedGo ||
    settings.GOOS !== 'linux' ||
    settings.GOARCH !== image.arch ||
    settings.CGO_ENABLED !== '0'
  )
    throw new Error(
      'Build the matching Linux guest with pinned Go and CGO_ENABLED=0.',
    );
}

function safePath(path) {
  return (
    typeof path === 'string' &&
    !path.includes('\\') &&
    Array.from(path).every(
      (char) => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127,
    ) &&
    !isAbsolute(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

async function readMetadata(path, limit = 4 * 1024 ** 2) {
  const { content } = await readRegularFile(path, {
    encoding: 'utf8',
    maxBytes: limit,
    notRegularMessage: `Bundle metadata must be a bounded regular file: ${path}`,
  });
  return content;
}

export async function verifyGuestReleaseAsset(path) {
  const state = await lstat(path);
  if (!state.isFile() || state.size <= 0 || state.size >= 2 * 1024 ** 3)
    throw new Error(
      `Guest release asset must be a nonempty regular file smaller than 2 GiB (2147483648 bytes): ${path}`,
    );
  return state.size;
}

async function filesIn(directory, prefix = '') {
  const files = [];
  for (const entry of await readdir(join(directory, prefix), {
    withFileTypes: true,
  })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (!safePath(path)) throw new Error(`Unsafe bundle filename: ${path}`);
    if (entry.isDirectory()) files.push(...(await filesIn(directory, path)));
    else if (entry.isFile()) files.push(path);
    else throw new Error(`Bundle contains a symlink or special file: ${path}`);
  }
  return files.sort();
}

// Verify the complete bundle, including exported license and source materials.
// Unlisted files are rejected so a used/private bundle cannot acquire a release
// archive merely by keeping an older checksum manifest beside it.
export async function verifyGuestBundle(directory) {
  initializeTestTemp();
  if (!(await lstat(directory)).isDirectory())
    throw new Error('Select a real bundle directory, not a symlink.');
  const files = await filesIn(directory);
  const sums = new Map();
  const checksumText = await readMetadata(join(directory, 'SHA256SUMS'));
  for (const line of checksumText.trimEnd().split('\n')) {
    const match = /^([a-f0-9]{64}) {2}(.+)$/.exec(line);
    if (!match || !safePath(match[2]) || sums.has(match[2]))
      throw new Error('Invalid, unsafe or duplicate bundle checksum entry.');
    sums.set(match[2], match[1]);
  }
  const listed = [...sums.keys()].sort();
  if (
    JSON.stringify(listed) !==
    JSON.stringify(files.filter((p) => p !== 'SHA256SUMS'))
  )
    throw new Error(
      'Every bundle file must be covered exactly once by SHA256SUMS.',
    );
  const verifiedMetadata = async (path, limit) => {
    const value = await readMetadata(join(directory, path), limit);
    if (createHash('sha256').update(value).digest('hex') !== sums.get(path))
      throw new Error(`Bundle metadata changed during verification: ${path}`);
    return value;
  };
  const image = JSON.parse(await verifiedMetadata('manifest.json', 64 * 1024));
  if (
    !safePath(image.rootfs?.file) ||
    basename(image.rootfs.file) !== image.rootfs.file ||
    sums.get(image.rootfs.file) !== image.rootfs.sha256
  )
    throw new Error(
      'Bundle must declare a complete enhanced AXV guest contract.',
    );
  // Check logical disk length before hashing, copying or compressing its bytes.
  // Sparse allocation does not reduce the uploaded raw asset's file size.
  await verifyGuestReleaseAsset(join(directory, image.rootfs.file));
  // The shared Go validator checks the rootfs against the same digest below.
  for (const [path, expected] of sums)
    if (
      path !== image.rootfs.file &&
      (await sha256File(join(directory, path))) !== expected
    )
      throw new Error(`Bundle checksum mismatch: ${path}`);
  // Import, builder and release validation share the Go image contract. This
  // also checks rootfs size/integrity and the current capability set.
  const validated = await captureCommand(
    go,
    [
      'run',
      './apps/server/cmd/image-manifest',
      '--check-bundle',
      join(directory, 'manifest.json'),
    ],
    { timeout: 300_000 },
  );
  if (!isDeepStrictEqual(JSON.parse(validated.stdout), image))
    throw new Error('Bundle manifest changed during contract validation.');
  for (const path of files)
    if (
      ![
        'manifest.json',
        'SHA256SUMS',
        image.rootfs.file,
        image.provider === 'lima' ? 'base-image.sha256' : 'base-image.txt',
      ].includes(path) &&
      !path.startsWith('distribution/axv-guest/')
    )
      throw new Error(`Unexpected image-build output: ${path}`);
  const required = [
    'LICENSE',
    'THIRD_PARTY_NOTICES.md',
    'build-info.json',
    'os-packages.tsv',
    'os-release',
  ];
  for (const path of required)
    if (!sums.has(`distribution/axv-guest/${path}`))
      throw new Error(`Missing guest distribution material: ${path}`);
  const base = (
    await verifiedMetadata(
      image.provider === 'lima' ? 'base-image.sha256' : 'base-image.txt',
    )
  ).trim();
  if (
    !(
      image.provider === 'lima'
        ? /^[a-f0-9]{64}$/
        : /^ubuntu:24\.04@sha256:[a-f0-9]{64}$/
    ).test(base)
  )
    throw new Error('Missing pinned base identity.');
  const info = JSON.parse(
    await verifiedMetadata('distribution/axv-guest/build-info.json'),
  );
  const expectedGo = `go${(await readFile(join(root, '.go-version'), 'utf8')).trim()}`;
  validateGuestBuild(info.build, image, info.binary?.sha256, expectedGo);
  if (
    info.binary?.sha256 !== image.guest.binarySHA256 ||
    info.image?.provider !== image.provider ||
    info.image?.arch !== image.arch ||
    !isDeepStrictEqual(info.image?.guest, image.guest)
  )
    throw new Error(
      'Guest build metadata does not match its bundle and pinned toolchain.',
    );
  sums.set(
    'SHA256SUMS',
    createHash('sha256').update(checksumText).digest('hex'),
  );
  return { image, build: info.build, files, base, sums };
}

// Assemble from private, verified copies. Revalidating a mutable source after
// tar finishes cannot prove which generation of bytes entered that archive.
export async function snapshotGuestBundle(bundle, destination, verified) {
  await verifyGuestReleaseAsset(join(bundle, verified.image.rootfs.file));
  await mkdir(destination, { mode: 0o700 });
  for (const path of verified.files) {
    const target = join(destination, path);
    await mkdir(join(target, '..'), { recursive: true });
    await copyFile(
      join(bundle, path),
      target,
      constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
    );
    if (path === verified.image.rootfs.file)
      await verifyGuestReleaseAsset(target);
    if ((await sha256File(target)) !== verified.sums.get(path))
      throw new Error(`Bundle changed during assembly: ${path}`);
  }
}

export async function packageGuestRelease({ bundle, version, local = false }) {
  await validateReleaseVersion(version);
  const temporary = initializeTestTemp();
  const verified = await verifyGuestBundle(bundle);
  const source = await readReleaseSource();
  if (!local) validateReleaseSource(verified.build, source);
  const { image } = verified;
  const name = `axv_guest_${version}_${image.provider}_${image.arch}`;
  const parent = local
    ? await mkdtemp(join(temporary.root, 'guest-candidate-'))
    : join(root, 'dist', 'guest-release', version);
  await mkdir(parent, { recursive: true });
  const output = join(parent, `${image.provider}_${image.arch}`);
  await mkdir(output);
  let staging;
  try {
    staging = await mkdtemp(join(temporary.directory, 'guest-snapshot-'));
    const snapshot = join(staging, 'bundle');
    await snapshotGuestBundle(bundle, snapshot, verified);
    const archive = `${name}.tar.gz`;
    await captureCommand(
      'tar',
      ['-czf', join(output, archive), '-C', snapshot, '--', ...verified.files],
      { timeout: 300_000 },
    );
    await verifyGuestReleaseAsset(join(output, archive));
    if (!local)
      validateReleaseSource(verified.build, await readReleaseSource());
    const checksum = await sha256File(join(output, archive));
    const disk = `${name}${image.provider === 'lima' ? '.qcow2' : '.ext4'}`;
    await copyFile(
      join(snapshot, image.rootfs.file),
      join(output, disk),
      constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
    );
    await verifyGuestReleaseAsset(join(output, disk));
    if ((await sha256File(join(output, disk))) !== image.rootfs.sha256)
      throw new Error(
        'Copied release disk does not match the reviewed bundle.',
      );
    await writeFile(
      join(output, 'candidate.json'),
      `${JSON.stringify(
        {
          version,
          image,
          base: verified.base,
          archive,
          disk,
          sha256: checksum,
          source,
          build: verified.build,
          localOnly: local,
          publication:
            'Requires exact-bundle native acceptance and maintainer review; no artifact URL is implied.',
        },
        null,
        2,
      )}\n`,
      { flag: 'wx' },
    );
    await verifyGuestReleaseAsset(join(output, 'candidate.json'));
    await writeFile(
      join(output, 'SHA256SUMS'),
      `${checksum}  ${archive}\n${image.rootfs.sha256}  ${disk}\n${await sha256File(join(output, 'candidate.json'))}  candidate.json\n`,
      { flag: 'wx' },
    );
    for (const file of [archive, disk, 'candidate.json', 'SHA256SUMS'])
      await verifyGuestReleaseAsset(join(output, file));
    return output;
  } catch (error) {
    await rm(local ? parent : output, { recursive: true, force: true });
    throw error;
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(
      signal,
      () => void exitAfterCleanup(signal === 'SIGINT' ? 130 : 143),
    );
  try {
    const { values } = parseArgs({
      options: {
        bundle: { type: 'string' },
        local: { type: 'boolean', default: false },
      },
      strict: true,
      allowPositionals: false,
    });
    if (!values.bundle || !isAbsolute(values.bundle))
      throw new Error('Supply --bundle /absolute/bundle-directory [--local].');
    const output = await packageGuestRelease({
      bundle: resolve(values.bundle),
      version: process.env.VERSION,
      local: values.local,
    });
    console.log(`Guest candidate: ${output}`);
    // Local candidates are intentionally retained as reviewable test artifacts.
    process.exitCode = 0;
  } catch (error) {
    console.error(error);
    await exitAfterCleanup(1);
  }
}
