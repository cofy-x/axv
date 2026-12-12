import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

/** Hash the bytes from a single open descriptor, checking cancellation between reads. */
export async function sha256File(
  path,
  { signal, nonemptyRegularFileError } = {},
) {
  const flags = nonemptyRegularFileError
    ? constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
    : 'r';
  const file = await open(path, flags);
  try {
    if (nonemptyRegularFileError) {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size)
        throw new Error(nonemptyRegularFileError);
    }
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(1 << 20);
    let bytes = 0;
    for (;;) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      bytes += bytesRead;
      hash.update(buffer.subarray(0, bytesRead));
    }
    if (nonemptyRegularFileError && !bytes)
      throw new Error(nonemptyRegularFileError);
    return hash.digest('hex');
  } finally {
    await file.close();
  }
}
