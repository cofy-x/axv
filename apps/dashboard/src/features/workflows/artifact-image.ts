import { requestDesktopBlob } from '../../shared/api/desktop';
import type { Artifact, Iteration } from './types';

const maxSize = 4 * 1024 * 1024;

function eligible({ path, size, sha256 }: Artifact) {
  return (
    Number.isSafeInteger(size) &&
    size > 0 &&
    size <= maxSize &&
    /^[a-f0-9]{64}$/.test(sha256) &&
    path.length <= 512 &&
    /\.(png|jpe?g|webp)$/i.test(path) &&
    !/[\\:?#%\p{Cc}]/u.test(path) &&
    path.split('/').every((part) => part && !part.startsWith('.'))
  );
}

// A rework can report just the files it touched. Retain prior images but
// always use the latest successful observation of each file.
export function previewArtifact({ attempts }: Pick<Iteration, 'attempts'>) {
  const latest = new Map<string, Artifact>();
  const outputs = new Set<string>();
  for (const attempt of attempts ?? []) {
    if (attempt.status !== 'passed') continue;
    for (const item of attempt.artifacts ?? []) {
      if (attempt.nodeId === 'work' || attempt.nodeId === 'improve')
        outputs.add(item.path);
      if (attempt.nodeId !== 'select' && attempt.nodeId !== 'next')
        latest.set(item.path, item);
    }
  }
  let best: Artifact | undefined;
  let rank = -1;
  for (const item of latest.values()) {
    if (!eligible(item)) continue;
    const filename = item.path.split('/').at(-1)!;
    const score =
      (outputs.has(item.path) ? 4 : 0) +
      (/(?:^|[-_. ])(cover|preview|hero)\./i.test(filename)
        ? 2
        : /(?:^|[-_. ])(opening|screenshot)\./i.test(filename)
          ? 1
          : 0);
    if (score > rank) {
      best = item;
      rank = score;
    }
  }
  return best;
}

// Project downloads are opaque bytes. Check the file signature and bound
// decoded dimensions before giving a local raster URL to the browser.
function dimensions(view: DataView, format: string) {
  if (view.byteLength < 24) return;
  const u32 = (at: number) => view.getUint32(at);
  if (format === 'png') {
    if (
      u32(0) === 0x89504e47 &&
      u32(4) === 0x0d0a1a0a &&
      u32(8) === 13 &&
      u32(12) === 0x49484452
    )
      return [u32(16), u32(20)];
  } else if (format === 'webp') {
    if (u32(0) !== 0x52494646 || u32(8) !== 0x57454250 || view.byteLength < 30)
      return;
    const kind = u32(12);
    // VP8X stores the still canvas size minus one in two 24-bit fields.
    if (kind === 0x56503858 && !(view.getUint8(20) & 2))
      return [
        (view.getUint32(24, true) & 0xffffff) + 1,
        (view.getUint32(26, true) >>> 8) + 1,
      ];
    if (kind === 0x5650384c && view.getUint8(20) === 0x2f) {
      // VP8L
      const size = view.getUint32(21, true);
      return [(size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1];
    }
    if (kind === 0x56503820 && u32(23) >>> 8 === 0x9d012a)
      return [
        view.getUint16(26, true) & 0x3fff,
        view.getUint16(28, true) & 0x3fff,
      ];
  } else if (view.getUint16(0) === 0xffd8) {
    for (let i = 2; i + 9 <= view.byteLength;) {
      if (view.getUint8(i) !== 0xff) return;
      const marker = view.getUint8(i + 1);
      const length = view.getUint16(i + 2);
      if (length < 2 || i + 2 + length > view.byteLength) return;
      if (marker >= 0xc0 && marker <= 0xc3 && length >= 7)
        return [view.getUint16(i + 7), view.getUint16(i + 5)];
      if (marker === 0xda || marker === 0xd9) return;
      i += length + 2;
    }
  }
}

export async function readArtifactImage(
  projectId: string,
  item: Artifact,
  signal: AbortSignal,
) {
  if (!/^[a-zA-Z0-9_-]+$/.test(projectId) || !eligible(item) || !crypto.subtle)
    return;
  const query = new URLSearchParams({ path: item.path });
  const file = await requestDesktopBlob(
    `/projects/${projectId}/download?${query}`,
    { signal, cache: 'no-store', redirect: 'error' },
  );
  if (file.size !== item.size || signal.aborted) return;
  const bytes = await file.arrayBuffer();
  const format = item.path
    .split('.')
    .at(-1)!
    .toLowerCase()
    .replace(/^jpg$/, 'jpeg');
  const [w, h] = dimensions(new DataView(bytes), format) ?? [];
  if (!w || !h || w > 8192 || h > 8192 || w * h > 16_000_000) return;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  if (!signal.aborted && hex === item.sha256)
    return file.slice(0, file.size, `image/${format}`);
}
