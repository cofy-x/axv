import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkArchitecture } from './check-architecture.mjs';

function withTempRepo(run) {
  const dir = mkdtempSync(join(tmpdir(), 'axv-check-arch-'));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('check-architecture', () => {
  it('passes against the current repository', () => {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
    expect(checkArchitecture(repoRoot)).toEqual([]);
  });

  it('flags host/guest coupling, nextstep boundary breaks, raw json encoders, wildcard packs, and stray top-level scripts', () => {
    withTempRepo((dir) => {
      mkdirSync(join(dir, 'apps/server/cmd/server'), { recursive: true });
      mkdirSync(join(dir, 'apps/server/internal/api'), { recursive: true });
      mkdirSync(join(dir, 'apps/server/internal/httpx'), { recursive: true });
      mkdirSync(join(dir, 'packages/nextstep/src'), { recursive: true });
      mkdirSync(join(dir, 'apps/dashboard/src/shared'), { recursive: true });
      mkdirSync(join(dir, 'scripts/ci'), { recursive: true });

      writeFileSync(
        join(dir, 'apps/server/cmd/server/main.go'),
        'package main\nimport _ "github.com/cofy-x/axv/apps/server/internal/guest"\n',
      );
      writeFileSync(
        join(dir, 'apps/server/internal/api/handler.go'),
        'package api\nfunc h() { _ = json.NewEncoder(w).Encode(x) }\n',
      );
      writeFileSync(
        join(dir, 'apps/server/internal/httpx/json.go'),
        'package httpx\nfunc WriteJSON() { _ = json.NewEncoder(w).Encode(x) }\n',
      );
      writeFileSync(
        join(dir, 'packages/nextstep/src/Desktop.tsx'),
        "import { foo } from '../../../apps/dashboard/src/app/api';\n",
      );
      writeFileSync(
        join(dir, 'apps/dashboard/package.json'),
        '{"dependencies":{"@codemirror/language-data":"^6.0.0"}}\n',
      );
      writeFileSync(join(dir, 'scripts/install.sh'), '#!/bin/sh\n');
      writeFileSync(join(dir, 'scripts/stray.mjs'), 'console.log(1);\n');

      const violations = checkArchitecture(dir);
      expect(violations).toHaveLength(5);
      expect(violations.some((v) => v.includes('internal/guest'))).toBe(true);
      expect(violations.some((v) => v.includes('packages/nextstep'))).toBe(
        true,
      );
      expect(violations.some((v) => v.includes('httpx.WriteJSON'))).toBe(true);
      expect(
        violations.some((v) => v.includes('@codemirror/language-data')),
      ).toBe(true);
      expect(violations.some((v) => v.includes('scripts/stray.mjs'))).toBe(
        true,
      );
    });
  });
});
