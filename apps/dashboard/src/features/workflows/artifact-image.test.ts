import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { desktopDatabase } from '../../shared/api/desktop';
import { previewArtifact, readArtifactImage } from './artifact-image';
import type { Artifact, Attempt } from './types';

const raster = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function file(path: string, data = raster): Artifact {
  return {
    path,
    size: data.byteLength,
    sha256: createHash('sha256').update(data).digest('hex'),
  };
}

function passed(nodeId: string, ...artifacts: Artifact[]) {
  return { nodeId, status: 'passed', artifacts } as Attempt;
}

desktopDatabase.bind('workspace');
afterEach(() => vi.unstubAllGlobals());

it('keeps an earlier image across code-only rework and uses its latest measured identity', () => {
  const first = file('art/landing-opening.png');
  const latest = { ...first, sha256: 'a'.repeat(64) };
  const attempts = [
    passed('select', file('references/cover.png')),
    passed('work', file('art/detail.png'), first),
    passed('work', file('app.ts')),
    passed('verify', file('other/preview.webp'), latest),
    { ...passed('improve', file('cover.jpg')), status: 'failed' },
  ];
  expect(previewArtifact({ attempts })).toBe(latest);
  expect(
    previewArtifact({ attempts: [attempts[0], attempts[4]] }),
  ).toBeUndefined();
});

it('ignores unsafe paths, unmeasured files, large files and non-raster references', () => {
  const paths = [
    'https://example.org/sample.png',
    '//example.org/a.webp',
    'data:image/png,a.png',
    '/root/file.jpg',
    'a/../file.png',
    '.git/image.png',
    'a/%2e%2e/file.png',
    'a\\b.png',
    'scene.svg',
    'scene.svg?x=scene.png',
  ];
  expect(
    previewArtifact({
      attempts: [
        passed(
          'work',
          ...paths.map((path) => file(path)),
          { ...file('no-hash.png'), sha256: '' },
          { ...file('large.png'), size: 5 * 1024 * 1024 },
        ),
      ],
    }),
  ).toBeUndefined();
});

it('loads a verified local image with desktop identity, bypasses caches and rejects redirects', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(raster));
  vi.stubGlobal('fetch', fetch);
  const signal = new AbortController().signal;
  const image = await readArtifactImage(
    'project',
    file('art/my cover.PNG'),
    signal,
  );
  expect(fetch).toHaveBeenCalledWith(
    '/api/projects/project/download?path=art%2Fmy+cover.PNG',
    expect.objectContaining({
      cache: 'no-store',
      redirect: 'error',
      signal,
    }),
  );
  expect(fetch.mock.calls[0][1].headers.get('X-AXV-Database-ID')).toBe(
    'workspace',
  );
  expect(image?.type).toBe('image/png');
  expect(image?.size).toBe(raster.length);
});

it('rejects unsafe project IDs and stale sizes before decoding any raster', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(raster));
  vi.stubGlobal('fetch', fetch);
  const signal = new AbortController().signal;
  const item = file('safe.png');
  expect(await readArtifactImage('../project', item, signal)).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  expect(
    await readArtifactImage(
      'project',
      { ...item, size: item.size - 1 },
      signal,
    ),
  ).toBeUndefined();
  expect(fetch).toHaveBeenCalledOnce();
});

it('discards changed bytes, disguised SVG, oversized dimensions and aborted reads', async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  const huge = Buffer.from(raster);
  huge.writeUInt32BE(8192, 16);
  huge.writeUInt32BE(8192, 20);
  const changed = Buffer.from(raster);
  changed[32]++;
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const data of [changed, svg, huge, raster]) {
    const item = file('art/test.png', data === changed ? raster : data);
    fetch.mockResolvedValueOnce(new Response(data));
    const controller = new AbortController();
    const read = readArtifactImage('project', item, controller.signal);
    if (data === raster) controller.abort();
    expect(await read).toBeUndefined();
  }
});
