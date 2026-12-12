import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

// Open without waiting for a FIFO writer so fstat can reject special files.
export const regularFileReadFlags =
  constants.O_RDONLY |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0);

/**
 * Read a bounded regular file via one non-following file descriptor to avoid
 * lstat-to-open TOCTOU races.
 */
export async function readRegularFile(
  path,
  { encoding, minBytes, maxBytes, checkStat, notRegularMessage } = {},
) {
  const handle = await open(path, regularFileReadFlags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new Error(notRegularMessage || `Expected regular file: ${path}`);
    }
    if (minBytes !== undefined && stat.size < minBytes) {
      throw new Error(notRegularMessage || `File is too small: ${path}`);
    }
    if (maxBytes !== undefined && stat.size > maxBytes) {
      throw new Error(notRegularMessage || `File exceeds size limit: ${path}`);
    }
    if (checkStat) {
      checkStat(stat);
    }
    const content = await handle.readFile(encoding ? { encoding } : undefined);
    const bytes = Buffer.isBuffer(content)
      ? content.length
      : Buffer.byteLength(content, encoding);
    if (minBytes !== undefined && bytes < minBytes) {
      throw new Error(notRegularMessage || `File is too small: ${path}`);
    }
    if (maxBytes !== undefined && bytes > maxBytes) {
      throw new Error(notRegularMessage || `File exceeds size limit: ${path}`);
    }
    return { content, stat };
  } finally {
    await handle.close();
  }
}
