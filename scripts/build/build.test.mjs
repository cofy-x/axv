import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

describe('production Go build configuration', () => {
  it('strips symbol/DWARF tables (-s -w) and embeds main.version metadata', () => {
    const source = readFileSync(join(root, 'scripts/build/build.mjs'), 'utf8');
    expect(source).toMatch(/'-ldflags'/);
    expect(source).toMatch(/-s\s+-w\s+-X\s+main\.version=\$\{version\}/);
  });
});
