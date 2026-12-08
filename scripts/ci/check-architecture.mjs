import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ALLOWED_SCRIPTS_DIRS = new Set([
  'build',
  'ci',
  'lib',
  'release',
  'verify',
]);

export const MAX_GO_FILE_LINES = 600;
export const MAX_TS_FILE_LINES = 600;
export const MAX_CSS_FILE_LINES = 550;

export const OVERSIZED_FILE_ALLOWLIST = {};

export const ALLOWED_DIRECT_SERIAL_POLLER = new Set([
  'apps/dashboard/src/features/project-files/vm-files/vm-file-observer.ts',
  'apps/dashboard/src/features/project-files/launcher/initialization-polling.ts',
  'apps/dashboard/src/features/project-files/integrations/preview-polling.ts',
  'apps/dashboard/src/features/machines/preparation/preparation-store.ts',
  'apps/dashboard/src/features/machines/compute-store.ts',
]);

const DIRECT_SERIAL_POLLER_RE = /\bnew\s+SerialPoller\s*\(/;

const GUEST_RUNTIME_IMPORT =
  /["']github\.com\/cofy-x\/axv\/apps\/server\/internal\/guest["']/;
const NEXTSTEP_DASHBOARD_IMPORT =
  /(?:from\s+['"]|import\s*\(\s*['"]|import\s+['"])[^'"]*apps\/dashboard/;
const DIRECT_JSON_ENCODER_RE = /\bjson\.NewEncoder\(\s*w\s*\)\.Encode\(/;
const TMUX_KILL_SERVER_RE = /["`]kill-server["`]/;
const TMUX_GLOBAL_MUTATION_RE =
  /(?:["`](?:set-option|set-environment)["`].*["`]-g["`]|["`]-g["`].*["`](?:set-option|set-environment)["`]|(?:set-option|set-environment)\s+-g\b)/;
const IMPORT_SPECIFIER_RE =
  /(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;
const ALLOWED_CROSS_FEATURE_TSX = new Set(['codex/CodexContext.tsx']);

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

function stripGoLineComment(line) {
  const index = line.indexOf('//');
  return index === -1 ? line : line.slice(0, index);
}

function countLines(content) {
  if (!content) return 0;
  return content.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length;
}

function resolveFeatureImport(featuresRoot, importingFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  const basePath = normalize(join(dirname(importingFile), specifier));
  const candidates = [
    basePath,
    `${basePath}.tsx`,
    `${basePath}.ts`,
    join(basePath, 'index.tsx'),
    join(basePath, 'index.ts'),
  ];
  for (const candidate of candidates) {
    if (!existsSync(candidate) || !statSync(candidate).isFile()) continue;
    const rel = relative(featuresRoot, candidate).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..')) return null;
    return rel;
  }
  return null;
}

function checkFileLineCeiling(relPath, lines, limit, allowlist, violations) {
  const allowlistedMax = Object.prototype.hasOwnProperty.call(
    allowlist,
    relPath,
  )
    ? allowlist[relPath]
    : undefined;
  if (allowlistedMax !== undefined) {
    if (lines <= limit) {
      violations.push(
        `${relPath}: ${lines} lines is now <= ${limit}; remove it from OVERSIZED_FILE_ALLOWLIST`,
      );
    } else if (lines > allowlistedMax) {
      violations.push(
        `${relPath}: ${lines} lines exceeds allowlisted cap ${allowlistedMax} (target ceiling: ${limit})`,
      );
    }
    return;
  }
  if (lines > limit) {
    violations.push(
      `${relPath}: ${lines} lines exceeds ceiling of ${limit} lines; decompose into smaller modules`,
    );
  }
}

export function checkArchitecture(
  rootDir,
  { oversizedAllowlist = OVERSIZED_FILE_ALLOWLIST } = {},
) {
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

  // 6. Never invoke tmux kill-server or mutate global tmux options/environment in application Go code.
  for (const rel of ['apps/server/internal', 'apps/server/cmd']) {
    for (const file of walkFiles(
      join(root, rel),
      (name, fullPath) => !isGoTest(name, fullPath),
    )) {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((rawLine, index) => {
        const line = stripGoLineComment(rawLine);
        if (TMUX_KILL_SERVER_RE.test(line)) {
          violations.push(
            `${relative(root, file)}:${index + 1}: must not invoke tmux kill-server`,
          );
        }
        if (TMUX_GLOBAL_MUTATION_RE.test(line)) {
          violations.push(
            `${relative(root, file)}:${index + 1}: must not mutate global tmux options/environment with -g`,
          );
        }
      });
    }
  }

  // 7. Keep dashboard features decoupled from other features' .tsx UI components
  //    and internal subdirectories.
  const featuresRoot = join(root, 'apps/dashboard/src/features');
  for (const file of walkFiles(featuresRoot, (name) => !isTSTest(name))) {
    const sourceRel = relative(featuresRoot, file).replace(/\\/g, '/');
    const sourceFeature = sourceRel.split('/')[0];
    const content = readFileSync(file, 'utf8');
    for (const match of content.matchAll(IMPORT_SPECIFIER_RE)) {
      const targetRel = resolveFeatureImport(featuresRoot, file, match[1]);
      if (!targetRel) continue;
      const parts = targetRel.split('/');
      const targetFeature = parts[0];
      if (targetFeature === sourceFeature) continue;
      if (parts.length > 2) {
        violations.push(
          `${relative(root, file)}: cross-feature deep import '${targetRel}' is disallowed; import from the target feature's top-level public contract instead`,
        );
      } else if (
        targetRel.endsWith('.tsx') &&
        !ALLOWED_CROSS_FEATURE_TSX.has(targetRel)
      ) {
        violations.push(
          `${relative(root, file)}: cross-feature .tsx import '${targetRel}' is disallowed; share a non-UI contract or promote to shared/`,
        );
      }
    }
  }

  // 8. Enforce non-test file line-count ceilings with a shrinking allowlist.
  for (const file of walkFiles(
    join(root, 'apps/server'),
    (name, fullPath) => !isGoTest(name, fullPath),
  )) {
    const relPath = relative(root, file).replace(/\\/g, '/');
    const lines = countLines(readFileSync(file, 'utf8'));
    checkFileLineCeiling(
      relPath,
      lines,
      MAX_GO_FILE_LINES,
      oversizedAllowlist,
      violations,
    );
  }
  for (const dir of ['apps/dashboard/src', 'packages/nextstep/src']) {
    for (const file of walkFiles(join(root, dir), (name) => !isTSTest(name))) {
      const relPath = relative(root, file).replace(/\\/g, '/');
      const lines = countLines(readFileSync(file, 'utf8'));
      checkFileLineCeiling(
        relPath,
        lines,
        MAX_TS_FILE_LINES,
        oversizedAllowlist,
        violations,
      );
    }
    for (const file of walkFiles(join(root, dir), (name) =>
      name.endsWith('.css'),
    )) {
      const relPath = relative(root, file).replace(/\\/g, '/');
      const lines = countLines(readFileSync(file, 'utf8'));
      checkFileLineCeiling(
        relPath,
        lines,
        MAX_CSS_FILE_LINES,
        oversizedAllowlist,
        violations,
      );
    }
  }

  // 9. Keep feature-level polling converged on shared/api primitives.
  for (const file of walkFiles(
    join(root, 'apps/dashboard/src'),
    (name) => !isTSTest(name),
  )) {
    const relPath = relative(root, file).replace(/\\/g, '/');
    if (
      relPath.startsWith('apps/dashboard/src/shared/api/') ||
      ALLOWED_DIRECT_SERIAL_POLLER.has(relPath)
    ) {
      continue;
    }
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((rawLine, index) => {
      const line = rawLine.trimStart().startsWith('//') ? '' : rawLine;
      if (DIRECT_SERIAL_POLLER_RE.test(line)) {
        violations.push(
          `${relPath}:${index + 1}: use shared/api/useVisiblePoller or shared/api/polling-task instead of direct new SerialPoller`,
        );
      }
    });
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

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
