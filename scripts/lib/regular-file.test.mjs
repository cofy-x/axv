import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readRegularFile } from './regular-file.mjs';

const tempDirs = [];

async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'axv-regular-file-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe('readRegularFile', () => {
  it('reads regular files as Buffer or utf8 string and returns stat', async () => {
    const dir = await makeTempDir();
    const target = join(dir, 'sample.txt');
    await writeFile(target, 'hello-axv');

    const raw = await readRegularFile(target);
    expect(Buffer.isBuffer(raw.content)).toBe(true);
    expect(raw.content.toString('utf8')).toBe('hello-axv');
    expect(raw.stat.size).toBe(9);

    const text = await readRegularFile(target, { encoding: 'utf8' });
    expect(text.content).toBe('hello-axv');
  });

  it('rejects directories and enforces byte bounds and stat checks', async () => {
    const dir = await makeTempDir();
    const sub = join(dir, 'subdir');
    await mkdir(sub);
    await expect(
      readRegularFile(sub, { notRegularMessage: 'not regular' }),
    ).rejects.toThrow();

    const empty = join(dir, 'empty.bin');
    await writeFile(empty, '');
    await expect(
      readRegularFile(empty, {
        minBytes: 1,
        notRegularMessage: 'must be nonempty',
      }),
    ).rejects.toThrow('must be nonempty');

    const large = join(dir, 'large.txt');
    await writeFile(large, '0123456789');
    await expect(
      readRegularFile(large, {
        encoding: 'utf8',
        maxBytes: 4,
        notRegularMessage: 'too large',
      }),
    ).rejects.toThrow('too large');

    await expect(
      readRegularFile(large, {
        checkStat: () => {
          throw new Error('bad mode');
        },
      }),
    ).rejects.toThrow('bad mode');
  });

  it.skipIf(process.platform === 'win32')(
    'refuses symbolic links',
    async () => {
      const dir = await makeTempDir();
      const target = join(dir, 'target.txt');
      const alias = join(dir, 'alias.txt');
      await writeFile(target, 'secret');
      await symlink(target, alias);

      await expect(readRegularFile(alias)).rejects.toThrow();
    },
  );
});
