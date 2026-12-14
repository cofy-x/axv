import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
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

  it('rejects literal application IDs in the shell while allowing generic icon names', () => {
    withTempRepo((dir) => {
      const shell = join(dir, 'packages/nextstep/src');
      mkdirSync(shell, { recursive: true });
      const hardcoded = [
        "const machineCreation = 'machine-create';",
        "const remoteAccess = 'remote-access';",
        "const app = { appId: 'guest-terminal' };",
        "if (window.appId === 'guest-terminal') close();",
        "window.appId = 'future-tool';",
        "desktop.openApp('future-tool');",
        "desktop.launchApp('future-tool');",
        "desktop.isApplicationOnDesktop('future-tool');",
        "desktop.showDesktopApplication('future-tool');",
        "const launch = <Launcher appId={'future-tool'} />;",
      ];
      writeFileSync(
        join(shell, 'menu.tsx'),
        [
          ...hardcoded,
          "const icons = ['terminal', 'guest-terminal', 'applications'];",
          "// Example: desktop.openApp('example');",
          'const help = "desktop.openApp(\'example\')";',
        ].join('\n'),
      );
      expect(checkArchitecture(dir)).toEqual(
        hardcoded.map((_, i) =>
          expect.stringContaining(`packages/nextstep/src/menu.tsx:${i + 1}:`),
        ),
      );
    });
  });

  it('follows aliases, re-exports and literal lazy imports without treating comments or type references as runtime edges', () => {
    withTempRepo((dir) => {
      const write = (file, source) => {
        const path = join(dir, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, source);
      };
      write(
        'tsconfig.json',
        JSON.stringify({
          compilerOptions: {
            moduleResolution: 'bundler',
            paths: { '@feature/*': ['./apps/dashboard/src/features/*'] },
          },
        }),
      );
      const alpha = 'apps/dashboard/src/features/alpha';
      write(
        alpha + '/one.ts',
        [
          "export { two } from './two.js';",
          "export type { Data } from './types';",
          'const example = "import \'@feature/beta/model\'";',
          "// import '@feature/beta/model';",
        ].join('\n'),
      );
      write(
        alpha + '/two.ts',
        'export const two = () => import(/* chunk */ `/src/features/alpha/one`);',
      );
      write(alpha + '/types.ts', "import './one'; export interface Data {}");
      write(
        'apps/dashboard/src/features/beta/model.ts',
        'export type Item = string;',
      );
      write(
        alpha + '/alias.ts',
        "export type T = import('@feature/beta/model').Item;",
      );
      write(
        'packages/nextstep/src/x.ts',
        "export type { Item } from '@feature/beta/model';",
      );
      write(
        alpha + '/private.ts',
        "import '../../../../../packages/nextstep/src/x';",
      );
      write('apps/dashboard/src/features/beta/style.css', '.beta {}');
      write(alpha + '/style.css', "@import '/src/features/beta/style.css';");
      expect(checkArchitecture(dir).sort()).toEqual(
        [
          `${alpha}/style.css: cross-feature import '/src/features/beta/style.css' (alpha -> beta) is disallowed; promote shared contracts to shared/`,
          `Browser module dependency cycle: ${alpha}/one.ts -> ${alpha}/two.ts -> ${alpha}/one.ts`,
          `${alpha}/alias.ts: cross-feature import '@feature/beta/model' (alpha -> beta) is disallowed; promote shared contracts to shared/`,
          `${alpha}/private.ts: import Nextstep through its package exports ('../../../../../packages/nextstep/src/x')`,
          'packages/nextstep/src/x.ts: packages/nextstep must not import apps/dashboard',
        ].sort(),
      );
    });
  });

  it('follows local and package stylesheet imports', () => {
    withTempRepo((dir) => {
      const shell = join(dir, 'packages/nextstep');
      const dashboard = join(dir, 'apps/dashboard/src');
      mkdirSync(join(shell, 'src'), { recursive: true });
      mkdirSync(dashboard, { recursive: true });
      const modules = join(dir, 'node_modules/@cofy-x');
      mkdirSync(modules, { recursive: true });
      symlinkSync(shell, join(modules, 'axv-nextstep'), 'dir');
      writeFileSync(
        join(shell, 'package.json'),
        JSON.stringify({
          name: '@cofy-x/axv-nextstep',
          exports: { './styles.css': './src/styles.css' },
        }),
      );
      writeFileSync(
        join(dashboard, 'main.css'),
        "@import '@cofy-x/axv-nextstep/styles.css';",
      );
      writeFileSync(
        join(shell, 'src/styles.css'),
        '@import url(../../../apps/dashboard/src/main.css);',
      );
      const violations = checkArchitecture(dir);
      expect(violations).toContain(
        'packages/nextstep/src/styles.css: packages/nextstep must not import apps/dashboard',
      );
      expect(violations).toContain(
        'Browser module dependency cycle: apps/dashboard/src/main.css -> packages/nextstep/src/styles.css -> apps/dashboard/src/main.css',
      );
    });
  });

  it('flags host/guest coupling, nextstep boundary breaks, raw json encoders, wildcard packs, and stray top-level scripts', () => {
    withTempRepo((dir) => {
      mkdirSync(join(dir, 'apps/server/cmd/server'), { recursive: true });
      mkdirSync(join(dir, 'apps/server/internal/server'), { recursive: true });
      mkdirSync(join(dir, 'apps/server/internal/api'), { recursive: true });
      mkdirSync(join(dir, 'apps/server/internal/platform/httpx'), {
        recursive: true,
      });
      mkdirSync(join(dir, 'packages/nextstep/src'), { recursive: true });
      mkdirSync(join(dir, 'apps/dashboard/src/shared'), { recursive: true });
      mkdirSync(join(dir, 'scripts/ci'), { recursive: true });

      writeFileSync(
        join(dir, 'apps/server/cmd/server/main.go'),
        'package main\nimport _ "github.com/cofy-x/axv/apps/server/internal/guest"\n',
      );
      writeFileSync(
        join(dir, 'apps/server/internal/server/bad.go'),
        [
          'package server',
          'import _ "github.com/cofy-x/axv/apps/server/internal/guest/protocol"',
          'import _ "github.com/cofy-x/axv/apps/server/internal/guest/image"',
          'import _ "github.com/cofy-x/axv/apps/server/internal/guest/sshkey"',
          'import _ "github.com/cofy-x/axv/apps/server/internal/guest/internal/tasks"',
        ].join('\n'),
      );
      writeFileSync(
        join(dir, 'apps/server/internal/api/handler.go'),
        'package api\nfunc h() { _ = json.NewEncoder(w).Encode(x) }\n',
      );
      writeFileSync(
        join(dir, 'apps/server/internal/platform/httpx/json.go'),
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
      expect(violations).toHaveLength(6);
      expect(violations.filter((v) => v.includes('internal/guest'))).toEqual([
        'apps/server/cmd/server/main.go: host package must not import internal/guest',
        'apps/server/internal/server/bad.go: host package must not import internal/guest',
      ]);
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

  it('flags tmux global mutations, cross-feature imports, reverse layer edges, domain cycles, and line-ceiling violations', () => {
    withTempRepo((dir) => {
      mkdirSync(join(dir, 'apps/server/internal/tmuxwrap'), {
        recursive: true,
      });
      mkdirSync(join(dir, 'apps/dashboard/src/app'), { recursive: true });
      mkdirSync(join(dir, 'apps/dashboard/src/features/alpha'), {
        recursive: true,
      });
      mkdirSync(join(dir, 'apps/dashboard/src/features/beta'), {
        recursive: true,
      });
      mkdirSync(join(dir, 'apps/dashboard/src/shared/domains/projects'), {
        recursive: true,
      });
      mkdirSync(join(dir, 'apps/dashboard/src/shared/domains/machines'), {
        recursive: true,
      });
      mkdirSync(join(dir, 'apps/dashboard/src/shared/domains/codex'), {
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
        join(dir, 'apps/dashboard/src/features/beta/api.ts'),
        'export const betaApi = {};\n',
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/beta/styles.css'),
        '.beta {}\n',
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/alpha/View.tsx'),
        [
          "import { Panel } from '../beta/Panel';",
          "export { betaApi } from '../beta/api';",
          "import { App } from '../../app/App';",
        ].join('\n'),
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/alpha/styles.css'),
        "@import '../beta/styles.css';\n",
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/shared/helper.ts'),
        [
          "import { betaApi } from '../features/beta/api';",
          "import { App } from '../app/App';",
        ].join('\n'),
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/shared/domains/machines/api.ts'),
        "import type { P } from '../projects/api';\nimport type { C } from '../codex/api';\n",
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/shared/domains/projects/api.ts'),
        'export type P = string;\n',
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/shared/domains/codex/api.ts'),
        "import type { M } from '../machines/api';\nexport type C = M;\n",
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/alpha/Bloated.ts'),
        `${'export const x = 1;\n'.repeat(601)}`,
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/alpha/bloated.css'),
        `${'.a { color: red; }\n'.repeat(551)}`,
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/alpha/GrowingAllowlist.ts'),
        `${'export const y = 1;\n'.repeat(651)}`,
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/alpha/StaleAllowlist.ts'),
        'export const z = 1;\n',
      );
      mkdirSync(join(dir, 'scripts/verify'), { recursive: true });
      mkdirSync(join(dir, 'tests/desktop'), { recursive: true });
      for (const extension of ['mjs', 'ts']) {
        for (const stem of ['bloated', 'bloated.test']) {
          writeFileSync(
            join(dir, `scripts/verify/${stem}.${extension}`),
            'export {};\n'.repeat(701),
          );
        }
      }
      writeFileSync(
        join(dir, 'tests/desktop/bloated.spec.ts'),
        `${'export const x = 1;\n'.repeat(1001)}`,
      );

      const violations = checkArchitecture(dir, {
        oversizedAllowlist: {
          'apps/dashboard/src/features/alpha/GrowingAllowlist.ts': 650,
          'apps/dashboard/src/features/alpha/StaleAllowlist.ts': 620,
        },
      });

      expect(violations).toHaveLength(16);
      expect(violations.some((v) => v.includes('kill-server'))).toBe(true);
      expect(violations.some((v) => v.includes('global tmux'))).toBe(true);
      expect(
        violations.some((v) =>
          v.includes("cross-feature import '../beta/Panel' (alpha -> beta)"),
        ),
      ).toBe(true);
      expect(
        violations.some((v) =>
          v.includes("cross-feature import '../beta/api' (alpha -> beta)"),
        ),
      ).toBe(true);
      expect(
        violations.some((v) =>
          v.includes(
            "cross-feature import '../beta/styles.css' (alpha -> beta)",
          ),
        ),
      ).toBe(true);
      expect(
        violations.some((v) =>
          v.includes('feature must not import composition layer app/'),
        ),
      ).toBe(true);
      expect(
        violations.some((v) => v.includes('shared/ must not import features/')),
      ).toBe(true);
      expect(
        violations.some((v) => v.includes('shared/ must not import app/')),
      ).toBe(true);
      expect(
        violations.some((v) =>
          v.includes(
            'circular dependency detected across shared domains: codex -> machines -> codex',
          ),
        ),
      ).toBe(true);
      expect(
        violations.some((v) =>
          v.includes('Bloated.ts: 601 lines exceeds ceiling of 600'),
        ),
      ).toBe(true);
      expect(
        violations.some((v) =>
          v.includes('bloated.css: 551 lines exceeds ceiling of 550'),
        ),
      ).toBe(true);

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
      for (const extension of ['mjs', 'ts']) {
        expect(violations).toContainEqual(
          expect.stringContaining(
            `scripts/verify/bloated.${extension}: 701 lines exceeds ceiling of 700`,
          ),
        );
        expect(
          violations.some((v) => v.includes(`bloated.test.${extension}`)),
        ).toBe(false);
      }
      expect(
        violations.some((v) =>
          v.includes('bloated.spec.ts: 1001 lines exceeds ceiling of 1000'),
        ),
      ).toBe(true);
    });
  });

  it('enforces Go package file-count ceilings and platform leaf boundaries', () => {
    withTempRepo((dir) => {
      const oversizedDir = join(dir, 'apps/server/internal/oversizedpkg');
      const growingDir = join(dir, 'apps/server/internal/growingpkg');
      const shrunkDir = join(dir, 'apps/server/internal/shrunkpkg');
      const platformDir = join(dir, 'apps/server/internal/platform/sample');
      mkdirSync(join(oversizedDir, 'testdata'), { recursive: true });
      mkdirSync(growingDir, { recursive: true });
      mkdirSync(shrunkDir, { recursive: true });
      mkdirSync(platformDir, { recursive: true });

      for (let i = 1; i <= 13; i += 1) {
        writeFileSync(join(oversizedDir, `f${i}.go`), 'package oversizedpkg\n');
      }
      writeFileSync(
        join(oversizedDir, 'oversized_test.go'),
        'package oversizedpkg\n',
      );
      writeFileSync(
        join(oversizedDir, 'testdata/fixture.go'),
        'package testdata\n',
      );

      for (let i = 1; i <= 15; i += 1) {
        writeFileSync(join(growingDir, `g${i}.go`), 'package growingpkg\n');
      }
      for (let i = 1; i <= 3; i += 1) {
        writeFileSync(join(shrunkDir, `s${i}.go`), 'package shrunkpkg\n');
      }

      writeFileSync(
        join(platformDir, 'sample.go'),
        [
          'package sample',
          'import (',
          '  _ "github.com/cofy-x/axv/apps/server/internal/platform/atomicfile"',
          '  // "github.com/cofy-x/axv/apps/server/internal/codex"',
          '  /* "github.com/cofy-x/axv/apps/server/internal/cli" */',
          '  _ "github.com/cofy-x/axv/apps/server/internal/storage"',
          ')',
        ].join('\n'),
      );
      writeFileSync(
        join(platformDir, 'sample_test.go'),
        'package sample\nimport _ "github.com/cofy-x/axv/apps/server/internal/storage"\n',
      );

      const violations = checkArchitecture(dir, {
        oversizedGoPackageAllowlist: {
          'apps/server/internal/growingpkg': 14,
          'apps/server/internal/shrunkpkg': 13,
          'apps/server/internal/missingpkg': 13,
        },
      });

      expect(violations).toEqual([
        'apps/server/internal/growingpkg: 15 non-test .go files exceeds allowlisted cap 14',
        'apps/server/internal/oversizedpkg: 13 non-test .go files exceeds ceiling of 12',
        'apps/server/internal/shrunkpkg: 3 non-test .go files is now <= 12; remove it from OVERSIZED_GO_PACKAGE_ALLOWLIST',
        'apps/server/internal/missingpkg: package missing or has 0 non-test .go files; remove it from OVERSIZED_GO_PACKAGE_ALLOWLIST',
        'apps/server/internal/platform/sample/sample.go:6: platform package must not import internal/storage',
      ]);
    });
  });

  it('enforces tests/ domain subdirectories', () => {
    withTempRepo((dir) => {
      mkdirSync(join(dir, 'tests/helpers'), { recursive: true });
      mkdirSync(join(dir, 'tests/desktop'), { recursive: true });
      mkdirSync(join(dir, 'tests/misc'), { recursive: true });
      writeFileSync(join(dir, 'tests/stray.spec.ts'), 'export {};\n');

      const violations = checkArchitecture(dir);
      expect(violations).toEqual([
        'tests/misc: unexpected tests subdirectory (allowed: helpers, desktop, terminal, codex, machines, project-files, github-review, remote, extensions)',
        'tests/stray.spec.ts: place test specs and helpers under a tests/<domain>/ subdirectory',
      ]);
    });
  });

  it('enforces toolchain pins, GH Action SHA pinning, SQLite/HTTP helpers, Nextstep isolation, lightweight launchers, and CSS @import order', () => {
    withTempRepo((dir) => {
      mkdirSync(join(dir, '.github/workflows'), { recursive: true });
      mkdirSync(join(dir, 'scripts/ci'), { recursive: true });
      mkdirSync(join(dir, 'apps/server/go.mod').replace('/go.mod', ''), {
        recursive: true,
      });
      mkdirSync(join(dir, 'apps/server/internal/foo'), { recursive: true });
      mkdirSync(join(dir, 'apps/server/internal/extensions'), {
        recursive: true,
      });
      mkdirSync(join(dir, 'packages/nextstep/src'), { recursive: true });
      mkdirSync(join(dir, 'apps/dashboard/src/shared/desktop'), {
        recursive: true,
      });

      writeFileSync(join(dir, '.node-version'), '24.16.0\n');
      writeFileSync(join(dir, '.nvmrc'), '24.15.0\n');
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({
          engines: { node: '24.15.0', pnpm: '12.11.2' },
          packageManager: 'pnpm@12.11.1',
        }),
      );
      writeFileSync(join(dir, '.go-version'), '1.27.5\n');
      writeFileSync(join(dir, 'go.work'), 'go 1.27.4\n');
      writeFileSync(join(dir, 'apps/server/go.mod'), 'module x\ngo 1.27.4\n');
      writeFileSync(
        join(dir, 'Makefile'),
        'PNPM ?= $(shell command -v pnpm 2>/dev/null || echo npx --yes pnpm@12.11.0)\n',
      );
      writeFileSync(
        join(dir, 'README.md'),
        'Install Go 1.27.0, Node 24.0.0, and pnpm 12.0.0.\n',
      );
      writeFileSync(
        join(dir, '.github/workflows/ci.yml'),
        [
          'jobs:',
          '  test:',
          '    steps:',
          '      - uses: actions/checkout@v7',
          '      - uses: ./.github/actions/setup-runtime',
        ].join('\n'),
      );
      writeFileSync(
        join(dir, 'apps/server/internal/foo/bad.go'),
        [
          'package foo',
          'func open() { _, _ = sql.Open("sqlite", "foo.db") }',
          'func decode(r *http.Request) { _ = json.NewDecoder(r.Body).Decode(nil) }',
        ].join('\n'),
      );
      writeFileSync(
        join(dir, 'apps/server/internal/extensions/store.go'),
        'package extensions\nfunc mem() { _, _ = sql.Open("sqlite", ":memory:") }\n',
      );
      writeFileSync(
        join(dir, 'packages/nextstep/src/Shell.tsx'),
        "export const id = 'github-review';\n",
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/shared/desktop/app-launchers.ts'),
        "import React from 'react';\nimport { View } from './View.tsx';\n",
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/shared/desktop/styles.css'),
        ".foo { color: red; }\n@import './bar.css';\n",
      );

      const violations = checkArchitecture(dir);
      expect(violations.some((v) => v.includes('.nvmrc'))).toBe(true);
      expect(violations.some((v) => v.includes('engines.node'))).toBe(true);
      expect(violations.some((v) => v.includes('packageManager'))).toBe(true);
      expect(violations.some((v) => v.includes('go.work'))).toBe(true);
      expect(violations.some((v) => v.includes('apps/server/go.mod'))).toBe(
        true,
      );
      expect(violations.some((v) => v.includes('Makefile fallback'))).toBe(
        true,
      );
      expect(violations.some((v) => v.includes('README.md Go'))).toBe(true);
      expect(violations.some((v) => v.includes('README.md Node'))).toBe(true);
      expect(violations.some((v) => v.includes('README.md pnpm'))).toBe(true);
      expect(violations.some((v) => v.includes('actions/checkout@v7'))).toBe(
        true,
      );
      expect(
        violations.some((v) => v.includes('sqlitemigrate.OpenSingleWriter')),
      ).toBe(true);
      expect(violations.some((v) => v.includes('extensions/store.go'))).toBe(
        false,
      );
      expect(violations.some((v) => v.includes('httpx.DecodeJSON'))).toBe(true);
      expect(violations.some((v) => v.includes('hard-coded AXV app IDs'))).toBe(
        true,
      );
      expect(violations.some((v) => v.includes('disallowed import'))).toBe(
        true,
      );
      expect(
        violations.some((v) => v.includes('CSS @import must appear before')),
      ).toBe(true);
    });
  });

  it('rejects undefined --ns-* CSS tokens and ghost refusal error codes', () => {
    withTempRepo((dir) => {
      for (const sub of [
        'packages/nextstep/src/styles',
        'apps/dashboard/src/features/cloudflare/publishing',
        'apps/server/internal/cloudflare/publish',
      ]) {
        mkdirSync(join(dir, sub), { recursive: true });
      }
      writeFileSync(
        join(dir, 'packages/nextstep/src/styles/tokens.css'),
        ':root { --ns-text: #111; --ns-surface-raised: #ccc; }\n',
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/cloudflare/style.css'),
        '.card { background: var(--ns-surface); color: var(--ns-text); }\n',
      );
      writeFileSync(
        join(
          dir,
          'apps/dashboard/src/features/cloudflare/publishing/publication-outcome.ts',
        ),
        "const preAcceptanceRefusals = new Map([\n  ['publication_hostname_invalid', [400]],\n  ['publication_ghost_code', [409]],\n]);\n",
      );
      writeFileSync(
        join(dir, 'apps/server/internal/cloudflare/publish/manager.go'),
        'package publish\nconst code = "publication_hostname_invalid"\n',
      );
      writeFileSync(
        join(dir, 'apps/dashboard/src/features/cloudflare/probe.ts'),
        "export const open = () => !!document.querySelector('.ns-dialog-layer');\n",
      );

      const violations = checkArchitecture(dir);
      expect(
        violations.some((v) =>
          v.includes("undefined Nextstep CSS token '--ns-surface'"),
        ),
      ).toBe(true);
      expect(violations.some((v) => v.includes('--ns-text'))).toBe(false);
      expect(
        violations.some((v) =>
          v.includes(
            "refusal error code 'publication_ghost_code' is not emitted",
          ),
        ),
      ).toBe(true);
      expect(
        violations.some((v) => v.includes('publication_hostname_invalid')),
      ).toBe(false);
      expect(
        violations.some((v) =>
          v.includes('use DesktopAPI.isOverlayOpen instead of querying'),
        ),
      ).toBe(true);
    });
  });
});
