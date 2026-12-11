import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkExtendedArchitecture } from './check-architecture-rules.mjs';

const ALLOWED_SCRIPTS_DIRS = new Set([
  'build',
  'ci',
  'lib',
  'release',
  'verify',
]);

const ALLOWED_TEST_DIRS = new Set([
  'helpers',
  'desktop',
  'terminal',
  'codex',
  'machines',
  'project-files',
  'github-review',
  'remote',
  'extensions',
]);

export const MAX_GO_FILE_LINES = 600;
export const MAX_TS_FILE_LINES = 600;
export const MAX_CSS_FILE_LINES = 550;
export const MAX_SCRIPT_FILE_LINES = 700;
export const MAX_E2E_FILE_LINES = 1000;
export const MAX_GO_PACKAGE_PROD_FILES = 12;

export const OVERSIZED_FILE_ALLOWLIST = {};
export const OVERSIZED_GO_PACKAGE_ALLOWLIST = {};

export const ALLOWED_DIRECT_SERIAL_POLLER = new Set([
  'apps/dashboard/src/features/project-files/vm-files/vm-file-observer.ts',
  'apps/dashboard/src/features/machines/preparation/preparation-store.ts',
  'apps/dashboard/src/shared/domains/machines/compute-store.ts',
]);

const DIRECT_SERIAL_POLLER_RE = /\bnew\s+SerialPoller\s*\(/;

const GUEST_RUNTIME_IMPORT =
  /["']github\.com\/cofy-x\/axv\/apps\/server\/internal\/guest(?:\/internal\/[^"']*)?["']/;
const NEXTSTEP_DASHBOARD_IMPORT =
  /(?:from\s+['"]|import\s*\(\s*['"]|import\s+['"])[^'"]*apps\/dashboard/;
const DIRECT_JSON_ENCODER_RE = /\bjson\.NewEncoder\(\s*w\s*\)\.Encode\(/;
const TMUX_KILL_SERVER_RE = /["`]kill-server["`]/;
const TMUX_GLOBAL_MUTATION_RE =
  /(?:["`](?:set-option|set-environment)["`].*["`]-g["`]|["`]-g["`].*["`](?:set-option|set-environment)["`]|(?:set-option|set-environment)\s+-g\b)/;
const IMPORT_SPECIFIER_RE =
  /(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;
const CSS_IMPORT_RE = /@import\s+['"]([^'"]+)['"]/g;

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

function isDashboardSource(name) {
  if (name.endsWith('.css')) return true;
  return !isTSTest(name);
}

function isScriptSource(name) {
  return (
    (name.endsWith('.mjs') || name.endsWith('.js') || name.endsWith('.sh')) &&
    !/\.test\.[cm]?js$/.test(name)
  );
}

function isE2ESource(name) {
  return (
    name.endsWith('.ts') ||
    name.endsWith('.tsx') ||
    name.endsWith('.mjs') ||
    name.endsWith('.js')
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

function extractRelativeSpecifiers(file, content) {
  const re = file.endsWith('.css') ? CSS_IMPORT_RE : IMPORT_SPECIFIER_RE;
  const specs = [];
  for (const match of content.matchAll(re)) {
    if (match[1].startsWith('.')) specs.push(match[1]);
  }
  return specs;
}

function resolveDashboardParts(dashboardSrcRoot, importingFile, specifier) {
  const resolved = normalize(join(dirname(importingFile), specifier));
  const rel = relative(dashboardSrcRoot, resolved).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..')) return null;
  return rel.split('/');
}

function findDomainCycles(edges) {
  const state = new Map();
  const stack = [];
  const reported = new Set();
  const cycles = [];

  function visit(node) {
    state.set(node, 1);
    stack.push(node);
    const targets = [...(edges.get(node) ?? [])].sort();
    for (const next of targets) {
      const nextState = state.get(next) ?? 0;
      if (nextState === 1) {
        const start = stack.indexOf(next);
        const cycle = [...stack.slice(start), next];
        const key = cycle.join(' -> ');
        if (!reported.has(key)) {
          reported.add(key);
          cycles.push(key);
        }
      } else if (nextState === 0) {
        visit(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  }

  for (const node of [...edges.keys()].sort()) {
    if ((state.get(node) ?? 0) === 0) visit(node);
  }
  return cycles;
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
  {
    oversizedAllowlist = OVERSIZED_FILE_ALLOWLIST,
    oversizedGoPackageAllowlist = OVERSIZED_GO_PACKAGE_ALLOWLIST,
  } = {},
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

  // 3. Enforce internal/platform/httpx for Go HTTP JSON responses.
  for (const file of walkFiles(
    join(root, 'apps/server/internal'),
    (name, fullPath) => {
      if (isGoTest(name, fullPath)) return false;
      const rel = relative(root, fullPath).replace(/\\/g, '/');
      if (
        rel.startsWith('apps/server/internal/platform/httpx/') ||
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
          `${relative(root, file)}:${index + 1}: use internal/platform/httpx.WriteJSON or WriteError instead of json.NewEncoder(w).Encode`,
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

  // 5b. Keep tests/ top level restricted to domain subdirectories.
  const testsDir = join(root, 'tests');
  if (existsSync(testsDir)) {
    for (const entry of readdirSync(testsDir, { withFileTypes: true })) {
      if (entry.name === '.DS_Store') continue;
      if (entry.isDirectory()) {
        if (!ALLOWED_TEST_DIRS.has(entry.name)) {
          violations.push(
            `tests/${entry.name}: unexpected tests subdirectory (allowed: ${[...ALLOWED_TEST_DIRS].join(', ')})`,
          );
        }
      } else {
        violations.push(
          `tests/${entry.name}: place test specs and helpers under a tests/<domain>/ subdirectory`,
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

  // 7. Enforce strict unidirectional dashboard layering (app -> features -> shared) and acyclic shared/domains.
  const dashboardSrcRoot = join(root, 'apps/dashboard/src');
  const featuresRoot = join(dashboardSrcRoot, 'features');
  for (const file of walkFiles(featuresRoot, isDashboardSource)) {
    const sourceRel = relative(featuresRoot, file).replace(/\\/g, '/');
    const sourceFeature = sourceRel.split('/')[0];
    const content = readFileSync(file, 'utf8');
    for (const spec of extractRelativeSpecifiers(file, content)) {
      const parts = resolveDashboardParts(dashboardSrcRoot, file, spec);
      if (!parts) continue;
      if (parts[0] === 'features' && parts[1] && parts[1] !== sourceFeature) {
        violations.push(
          `${relative(root, file)}: cross-feature import '${spec}' (${sourceFeature} -> ${parts[1]}) is disallowed; promote shared contracts to shared/`,
        );
      } else if (parts[0] === 'app') {
        violations.push(
          `${relative(root, file)}: feature must not import composition layer app/ ('${spec}')`,
        );
      }
    }
  }

  const sharedRoot = join(dashboardSrcRoot, 'shared');
  const domainsRoot = join(sharedRoot, 'domains');
  const domainEdges = new Map();
  for (const file of walkFiles(sharedRoot, isDashboardSource)) {
    const content = readFileSync(file, 'utf8');
    const relToDomains = relative(domainsRoot, file).replace(/\\/g, '/');
    const sourceDomain =
      relToDomains && !relToDomains.startsWith('..')
        ? relToDomains.split('/')[0]
        : null;
    for (const spec of extractRelativeSpecifiers(file, content)) {
      const parts = resolveDashboardParts(dashboardSrcRoot, file, spec);
      if (!parts) continue;
      if (parts[0] === 'features' || parts[0] === 'app') {
        violations.push(
          `${relative(root, file)}: shared/ must not import ${parts[0]}/ ('${spec}')`,
        );
      } else if (
        sourceDomain &&
        parts[0] === 'shared' &&
        parts[1] === 'domains' &&
        parts[2] &&
        parts[2] !== sourceDomain
      ) {
        if (!domainEdges.has(sourceDomain)) {
          domainEdges.set(sourceDomain, new Set());
        }
        domainEdges.get(sourceDomain).add(parts[2]);
      }
    }
  }
  for (const cycle of findDomainCycles(domainEdges)) {
    violations.push(
      `apps/dashboard/src/shared/domains: circular dependency detected across shared domains: ${cycle}`,
    );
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
  for (const file of walkFiles(join(root, 'scripts'), isScriptSource)) {
    const relPath = relative(root, file).replace(/\\/g, '/');
    const lines = countLines(readFileSync(file, 'utf8'));
    checkFileLineCeiling(
      relPath,
      lines,
      MAX_SCRIPT_FILE_LINES,
      oversizedAllowlist,
      violations,
    );
  }
  for (const file of walkFiles(join(root, 'tests'), isE2ESource)) {
    const relPath = relative(root, file).replace(/\\/g, '/');
    const lines = countLines(readFileSync(file, 'utf8'));
    checkFileLineCeiling(
      relPath,
      lines,
      MAX_E2E_FILE_LINES,
      oversizedAllowlist,
      violations,
    );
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

  // 10. Enforce non-test Go file-count ceilings per package.
  const serverDir = join(root, 'apps/server');
  if (existsSync(serverDir)) {
    const serverGoFiles = walkFiles(
      serverDir,
      (name, fullPath) => name.endsWith('.go') && !isGoTest(name, fullPath),
    );
    const goPackageFiles = new Map();
    for (const file of serverGoFiles) {
      const relFile = relative(root, file).replace(/\\/g, '/');
      if (relFile.split('/').includes('testdata')) {
        continue;
      }
      const pkgDir = relFile.slice(0, relFile.lastIndexOf('/'));
      goPackageFiles.set(pkgDir, (goPackageFiles.get(pkgDir) ?? 0) + 1);
    }

    for (const [pkgDir, fileCount] of [...goPackageFiles.entries()].sort(
      (a, b) => a[0].localeCompare(b[0]),
    )) {
      const allowedMax = oversizedGoPackageAllowlist[pkgDir];
      if (allowedMax !== undefined) {
        if (fileCount > allowedMax) {
          violations.push(
            `${pkgDir}: ${fileCount} non-test .go files exceeds allowlisted cap ${allowedMax}`,
          );
        } else if (fileCount <= MAX_GO_PACKAGE_PROD_FILES) {
          violations.push(
            `${pkgDir}: ${fileCount} non-test .go files is now <= ${MAX_GO_PACKAGE_PROD_FILES}; remove it from OVERSIZED_GO_PACKAGE_ALLOWLIST`,
          );
        }
        continue;
      }
      if (fileCount > MAX_GO_PACKAGE_PROD_FILES) {
        violations.push(
          `${pkgDir}: ${fileCount} non-test .go files exceeds ceiling of ${MAX_GO_PACKAGE_PROD_FILES}`,
        );
      }
    }

    for (const pkgDir of Object.keys(oversizedGoPackageAllowlist).sort()) {
      if (!goPackageFiles.has(pkgDir)) {
        violations.push(
          `${pkgDir}: package missing or has 0 non-test .go files; remove it from OVERSIZED_GO_PACKAGE_ALLOWLIST`,
        );
      }
    }
  }

  // 11. Keep internal/platform/* leaf packages independent from sibling internal/* packages.
  const platformDir = join(root, 'apps/server/internal/platform');
  if (existsSync(platformDir)) {
    const platformFiles = walkFiles(
      platformDir,
      (name, fullPath) => name.endsWith('.go') && !isGoTest(name, fullPath),
    );
    for (const file of platformFiles) {
      const content = readFileSync(file, 'utf8');
      let inBlockComment = false;
      content.split('\n').forEach((rawLine, index) => {
        let line = rawLine;
        if (inBlockComment) {
          const endIdx = line.indexOf('*/');
          if (endIdx < 0) {
            return;
          }
          inBlockComment = false;
          line = line.slice(endIdx + 2);
        }
        line = line.replace(/\/\*[\s\S]*?\*\//g, '');
        const startIdx = line.indexOf('/*');
        if (startIdx >= 0) {
          inBlockComment = true;
          line = line.slice(0, startIdx);
        }
        const trimmed = line.trim();
        if (trimmed === '' || trimmed.startsWith('//')) {
          return;
        }
        const matches = trimmed.matchAll(
          /"github\.com\/cofy-x\/axv\/apps\/server\/internal\/([^"]+)"/g,
        );
        for (const match of matches) {
          const pkg = match[1];
          if (pkg !== 'platform' && !pkg.startsWith('platform/')) {
            violations.push(
              `${relative(root, file)}:${index + 1}: platform package must not import internal/${pkg}`,
            );
          }
        }
      });
    }
  }

  checkExtendedArchitecture(
    root,
    { walkFiles, isGoTest, isTSTest },
    violations,
  );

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
