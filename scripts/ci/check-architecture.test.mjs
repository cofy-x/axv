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

  it('flags tmux global mutations, cross-feature tsx imports, and line-ceiling violations', () => {
    withTempRepo((dir) => {
      mkdirSync(join(dir, 'apps/server/internal/tmuxwrap'), {
        recursive: true,
      });
      mkdirSync(join(dir, 'apps/dashboard/src/features/alpha'), {
        recursive: true,
      });
      mkdirSync(join(dir, 'apps/dashboard/src/features/beta/internal'), {
        recursive: true,
      });
      mkdirSync(join(dir, 'apps/dashboard/src/features/codex'), {
        recursive: true,
      });

      writeFileSync(
        join(dir, 'apps/server/internal/tmuxwrap/bad.go'),
        [
          'package tmuxwrap',
          'func a() { _ = exec("tmux", "kill-server") }',
          'func b() { _ = exec("tmux", "set-option", "-g", "mouse", "on") }',
          '// safe comment mentioning kill-server and set-option -g',
        ].join('\n'),
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/beta/Panel.tsx'),
        'export const Panel = () => null;\n',
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/beta/public-api.ts'),
        'export const betaContract = 1;\n',
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/beta/internal/helper.ts'),
        'export const hiddenHelper = 1;\n',
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/codex/CodexContext.tsx'),
        'export const CodexContext = {};\n',
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/alpha/View.tsx'),
        [
          "import { Panel } from '../beta/Panel';",
          "import { betaContract } from '../beta/public-api';",
          "import { hiddenHelper } from '../beta/internal/helper';",
          "import { CodexContext } from '../codex/CodexContext';",
        ].join('\n'),
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/alpha/Bloated.ts'),
        `${'export const x = 1;\n'.repeat(601)}`,
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/alpha/Bloated.css'),
        `${'.a { color: red; }\n'.repeat(551)}`,
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/alpha/DirectPoll.ts'),
        'export const poller = new SerialPoller({});\n',
      );
      mkdirSync(join(dir, 'apps/dashboard/src/shared/api'), {
        recursive: true,
      });
      writeFileSync(
        join(dir, 'apps/dashboard/src/shared/api/polling-task.ts'),
        'export const shared = new SerialPoller({});\n',
      );
      mkdirSync(join(dir, 'apps/dashboard/src/features/machines'), {
        recursive: true,
      });
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/machines/compute-store.ts'),
        'export const store = new SerialPoller({});\n',
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/alpha/GrowingAllowlist.ts'),
        `${'export const y = 1;\n'.repeat(651)}`,
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/alpha/StaleAllowlist.ts'),
        'export const z = 1;\n',
      );

      const violations = checkArchitecture(dir, {
        oversizedAllowlist: {
          'apps/dashboard/src/features/alpha/GrowingAllowlist.ts': 650,
          'apps/dashboard/src/features/alpha/StaleAllowlist.ts': 620,
        },
      });

      expect(violations).toHaveLength(9);
      expect(violations.some((v) => v.includes('kill-server'))).toBe(true);
      expect(violations.some((v) => v.includes('global tmux'))).toBe(true);
      expect(violations.some((v) => v.includes("'beta/Panel.tsx'"))).toBe(true);
      expect(
        violations.some((v) => v.includes("'beta/internal/helper.ts'")),
      ).toBe(true);
      expect(violations.some((v) => v.includes('betaContract'))).toBe(false);
      expect(violations.some((v) => v.includes('public-api'))).toBe(false);
      expect(violations.some((v) => v.includes('CodexContext'))).toBe(false);
      expect(
        violations.some((v) =>
          v.includes('Bloated.ts: 601 lines exceeds ceiling of 600'),
        ),
      ).toBe(true);
      expect(
        violations.some((v) =>
          v.includes('Bloated.css: 551 lines exceeds ceiling of 550'),
        ),
      ).toBe(true);
      expect(
        violations.some((v) =>
          v.includes('DirectPoll.ts:1: use shared/api/useVisiblePoller'),
        ),
      ).toBe(true);
      expect(violations.some((v) => v.includes('polling-task.ts'))).toBe(false);
      expect(violations.some((v) => v.includes('compute-store.ts'))).toBe(
        false,
      );
      expect(
        violations.some((v) =>
          v.includes(
            'GrowingAllowlist.ts: 651 lines exceeds allowlisted cap 650',
          ),
        ),
      ).toBe(true);
      expect(
        violations.some((v) =>
          v.includes(
            'StaleAllowlist.ts: 1 lines is now <= 600; remove it from OVERSIZED_FILE_ALLOWLIST',
          ),
        ),
      ).toBe(true);
    });
  });
});
