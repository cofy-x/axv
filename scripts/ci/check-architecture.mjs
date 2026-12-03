import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ALLOWED_SCRIPTS_DIRS = new Set([
  'build',
  'ci',
  'lib',
  'release',
  'verify',
]);

const GUEST_RUNTIME_IMPORT =
  /["']github\.com\/cofy-x\/axv\/apps\/server\/internal\/guest["']/;
const NEXTSTEP_DASHBOARD_IMPORT =
  /(?:from\s+['"]|import\s*\(\s*['"]|import\s+['"])[^'"]*apps\/dashboard/;
const DIRECT_JSON_ENCODER_RE = /\bjson\.NewEncoder\(\s*w\s*\)\.Encode\(/;

function walkFiles(dir, predicate, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, predicate, out);
    } else if (predicate(entry.name, fullPath)) {
      out.push(fullPath);
    }
  }
  return out;
}

function isGoTest(name, fullPath) {
  return (
    !name.endsWith('.go') ||
    name.endsWith('_test.go') ||
    fullPath.includes('/testdata/')
  );
}

function isTSTest(name) {
  return (
    (!name.endsWith('.ts') && !name.endsWith('.tsx')) ||
    /\.test\.[cm]?[jt]sx?$/.test(name) ||
    /\.spec\.[cm]?[jt]sx?$/.test(name)
  );
}

export function checkArchitecture(rootDir) {
  const root = resolve(rootDir);
  const violations = [];

  // 1. Keep host CLI and server entrypoints decoupled from internal/guest.
  for (const rel of [
    'apps/server/cmd/server',
    'apps/server/internal/cli',
    'apps/server/internal/server',
  ]) {
    const files = walkFiles(
      join(root, rel),
      (name, fullPath) => !isGoTest(name, fullPath),
    );
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      if (GUEST_RUNTIME_IMPORT.test(content)) {
        violations.push(
          `${relative(root, file)}: host package must not import internal/guest`,
        );
      }
    }
  }

  // 2. Preserve generic NEXTSTEP boundary (no dashboard imports).
  for (const file of walkFiles(
    join(root, 'packages/nextstep/src'),
    (name) => !isTSTest(name),
  )) {
    const content = readFileSync(file, 'utf8');
    if (NEXTSTEP_DASHBOARD_IMPORT.test(content)) {
      violations.push(
        `${relative(root, file)}: packages/nextstep must not import apps/dashboard`,
      );
    }
  }

  // 3. Enforce internal/httpx for Go HTTP JSON responses.
  for (const file of walkFiles(
    join(root, 'apps/server/internal'),
    (name, fullPath) => {
      if (isGoTest(name, fullPath)) return false;
      const rel = relative(root, fullPath).replace(/\\/g, '/');
      if (
        rel.startsWith('apps/server/internal/httpx/') ||
        rel.includes('/accessfixture/')
      ) {
        return false;
      }
      return true;
    },
  )) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, index) => {
      if (DIRECT_JSON_ENCODER_RE.test(line)) {
        violations.push(
          `${relative(root, file)}:${index + 1}: use internal/httpx.WriteJSON or WriteError instead of json.NewEncoder(w).Encode`,
        );
      }
    });
  }

  // 4. Keep bundle-heavy wildcard language pack out of dashboard.
  const dashboardPkg = join(root, 'apps/dashboard/package.json');
  if (
    existsSync(dashboardPkg) &&
    readFileSync(dashboardPkg, 'utf8').includes('@codemirror/language-data')
  ) {
    violations.push(
      'apps/dashboard/package.json: must not depend on @codemirror/language-data; use shared/code-editor/languages.ts',
    );
  }
  for (const file of walkFiles(
    join(root, 'apps/dashboard/src'),
    (name) => !isTSTest(name),
  )) {
    if (readFileSync(file, 'utf8').includes('@codemirror/language-data')) {
      violations.push(
        `${relative(root, file)}: must not import @codemirror/language-data`,
      );
    }
  }

  // 5. Keep scripts/ top level restricted to install.sh and responsibility directories.
  const scriptsDir = join(root, 'scripts');
  if (existsSync(scriptsDir)) {
    for (const entry of readdirSync(scriptsDir, { withFileTypes: true })) {
      if (entry.name === '.DS_Store') continue;
      if (entry.isDirectory()) {
        if (!ALLOWED_SCRIPTS_DIRS.has(entry.name)) {
          violations.push(
            `scripts/${entry.name}: unexpected scripts subdirectory (allowed: ${[...ALLOWED_SCRIPTS_DIRS].join(', ')})`,
          );
        }
      } else if (entry.name !== 'install.sh') {
        violations.push(
          `scripts/${entry.name}: move scripts under scripts/{lib,build,ci,release,verify}/ (only install.sh belongs at top level)`,
        );
      }
    }
  }

  return violations;
}

function main() {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const violations = checkArchitecture(repoRoot);
  if (violations.length > 0) {
    for (const violation of violations) console.error(violation);
    console.error(
      `Architecture check failed (${violations.length} violation(s)).`,
    );
    process.exit(1);
  }
  console.log('Architecture check passed (0 boundary violations).');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
