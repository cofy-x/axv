import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { sha256File } from './file-sha256.mjs';

let directory;
let path;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'axv-sha256-'));
  path = join(directory, 'sample.bin');
});
afterEach(() => rm(directory, { recursive: true, force: true }));

it('hashes binary files across read boundaries and preserves the install cancellation reason', async () => {
  const bytes = Buffer.alloc((1 << 20) * 2 + 7, 0xff);
  bytes.write('AXV');
  bytes[bytes.length - 1] = 0;
  await writeFile(path, bytes);
  expect(await sha256File(pathToFileURL(path))).toBe(
    createHash('sha256').update(bytes).digest('hex'),
  );
  const reason = new Error('cancelled installation');
  await expect(
    sha256File(path, { signal: AbortSignal.abort(reason) }),
  ).rejects.toBe(reason);
});

it.skipIf(process.platform === 'win32')(
  'refuses empty and linked release inputs on the checked descriptor',
  async () => {
    const options = { nonemptyRegularFileError: 'invalid release input' };
    await writeFile(path, '');
    expect(await sha256File(path)).toBe(createHash('sha256').digest('hex'));
    await expect(sha256File(path, options)).rejects.toThrow(
      'invalid release input',
    );
    await expect(sha256File(directory, options)).rejects.toThrow(
      'invalid release input',
    );
    const link = join(directory, 'linked');
    await writeFile(path, 'payload');
    await symlink(path, link);
    expect(await sha256File(link)).toBe(await sha256File(path, options));
    await expect(sha256File(link, options)).rejects.toThrow();
  },
);

it.skipIf(process.platform === 'win32')(
  'rejects a FIFO release input without waiting for a writer',
  () => {
    execFileSync('mkfifo', [path]);
    // A child lets the timeout terminate a blocked open if either reader regresses.
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import assert from 'node:assert/strict';
      import { sha256File } from './scripts/lib/file-sha256.mjs';
      import { readRegularFile } from './scripts/lib/regular-file.mjs';
      const path = process.argv[1];
      await assert.rejects(sha256File(path, { nonemptyRegularFileError: 'regular file required' }), /regular file required/);
      await assert.rejects(readRegularFile(path), /Expected regular file/);
    `,
        path,
      ],
      { cwd: new URL('../../', import.meta.url), timeout: 3000 },
    );
  },
);
