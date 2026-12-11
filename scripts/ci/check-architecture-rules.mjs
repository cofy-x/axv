import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ALLOWED_MEMORY_SQLITE_FILES = new Set([
  'apps/server/internal/extensions/store.go',
]);

const AXV_APP_ID_RE =
  /['"](?:codex|codex-environment|project-files|github-review|cloudflare|tailscale|machine-inspector|notifications|notification-work|create-machine)['"]/;

const GUEST_TERMINAL_APP_ID_RE =
  /(?:appId\s*[:=]==?\s*|openApp\(\s*)['"]guest-terminal['"]/;

const SQL_OPEN_SQLITE_RE = /\bsql\.Open\(\s*"sqlite"/;
const RAW_BODY_DECODER_RE =
  /\bjson\.NewDecoder\(\s*[A-Za-z_][A-Za-z0-9_]*\.Body\s*\)/;
const GH_USES_RE = /^\s*(?:-\s*)?uses:\s*([^\s#]+)/;
const GH_PINNED_SHA_RE = /@[0-9a-f]{40}$/;

function stripGoLineComment(line) {
  const index = line.indexOf('//');
  return index === -1 ? line : line.slice(0, index);
}

function readTrimmed(filePath) {
  return readFileSync(filePath, 'utf8').trim();
}

function checkToolchainPins(root, violations) {
  const nodeVersionPath = join(root, '.node-version');
  const nvmrcPath = join(root, '.nvmrc');
  const pkgPath = join(root, 'package.json');
  const goVersionPath = join(root, '.go-version');
  const goWorkPath = join(root, 'go.work');
  const serverModPath = join(root, 'apps/server/go.mod');
  const makefilePath = join(root, 'Makefile');
  const readmePath = join(root, 'README.md');

  const nodeVersion = existsSync(nodeVersionPath)
    ? readTrimmed(nodeVersionPath)
    : null;
  let pnpmVersion = null;

  if (nodeVersion && existsSync(nvmrcPath)) {
    const nvmrc = readTrimmed(nvmrcPath);
    if (nvmrc !== nodeVersion) {
      violations.push(
        `.nvmrc (${nvmrc}) does not match .node-version (${nodeVersion})`,
      );
    }
  }

  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    if (nodeVersion && pkg.engines?.node && pkg.engines.node !== nodeVersion) {
      violations.push(
        `package.json engines.node (${pkg.engines.node}) does not match .node-version (${nodeVersion})`,
      );
    }
    if (pkg.engines?.pnpm) {
      pnpmVersion = pkg.engines.pnpm;
      if (pkg.packageManager && pkg.packageManager !== `pnpm@${pnpmVersion}`) {
        violations.push(
          `package.json packageManager (${pkg.packageManager}) does not match engines.pnpm (pnpm@${pnpmVersion})`,
        );
      }
    }
  }

  const goVersion = existsSync(goVersionPath)
    ? readTrimmed(goVersionPath)
    : null;
  if (goVersion && existsSync(goWorkPath)) {
    const match = /^go\s+(\S+)/m.exec(readFileSync(goWorkPath, 'utf8'));
    if (!match || match[1] !== goVersion) {
      violations.push(
        `go.work (${match?.[1] ?? 'missing'}) does not match .go-version (${goVersion})`,
      );
    }
  }
  if (goVersion && existsSync(serverModPath)) {
    const match = /^go\s+(\S+)/m.exec(readFileSync(serverModPath, 'utf8'));
    if (!match || match[1] !== goVersion) {
      violations.push(
        `apps/server/go.mod (${match?.[1] ?? 'missing'}) does not match .go-version (${goVersion})`,
      );
    }
  }

  if (pnpmVersion && existsSync(makefilePath)) {
    const makefile = readFileSync(makefilePath, 'utf8');
    const match = /pnpm@(\d+\.\d+\.\d+)/.exec(makefile);
    if (match && match[1] !== pnpmVersion) {
      violations.push(
        `Makefile fallback pnpm@${match[1]} does not match package.json engines.pnpm (${pnpmVersion})`,
      );
    }
  }

  if (existsSync(readmePath)) {
    const readme = readFileSync(readmePath, 'utf8');
    if (goVersion) {
      const goMatch = /\bGo\s+(\d+\.\d+\.\d+)\b/.exec(readme);
      if (goMatch && goMatch[1] !== goVersion) {
        violations.push(
          `README.md Go ${goMatch[1]} does not match .go-version (${goVersion})`,
        );
      }
    }
    if (nodeVersion) {
      const nodeMatch = /\bNode\s+(\d+\.\d+\.\d+)\b/.exec(readme);
      if (nodeMatch && nodeMatch[1] !== nodeVersion) {
        violations.push(
          `README.md Node ${nodeMatch[1]} does not match .node-version (${nodeVersion})`,
        );
      }
    }
    if (pnpmVersion) {
      const pnpmMatch = /\bpnpm\s+(\d+\.\d+\.\d+)\b/.exec(readme);
      if (pnpmMatch && pnpmMatch[1] !== pnpmVersion) {
        violations.push(
          `README.md pnpm ${pnpmMatch[1]} does not match package.json engines.pnpm (${pnpmVersion})`,
        );
      }
    }
  }
}

function checkGitHubWorkflowPinsAndShards(root, walkFiles, violations) {
  for (const dir of ['.github/workflows', '.github/actions']) {
    for (const file of walkFiles(
      join(root, dir),
      (name) => name.endsWith('.yml') || name.endsWith('.yaml'),
    )) {
      const rel = relative(root, file).replace(/\\/g, '/');
      const lines = readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((line, index) => {
        const match = GH_USES_RE.exec(line);
        if (!match) return;
        const ref = match[1].replace(/^['"]|['"]$/g, '');
        if (ref.startsWith('./') || ref.startsWith('docker://')) return;
        if (!GH_PINNED_SHA_RE.test(ref)) {
          violations.push(
            `${rel}:${index + 1}: GitHub Action '${ref}' must be pinned to a full 40-char commit SHA`,
          );
        }
      });
    }
  }

  const ciChangesPath = join(root, 'scripts/ci/ci-changes.mjs');
  const ciWorkflowPath = join(root, '.github/workflows/ci.yml');
  if (existsSync(ciChangesPath) && existsSync(ciWorkflowPath)) {
    const ciChanges = readFileSync(ciChangesPath, 'utf8');
    const shardsMatch = /const\s+SHARDS\s*=\s*\[([^\]]+)\]/.exec(ciChanges);
    if (shardsMatch) {
      const expectedShards = shardsMatch[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean).length;
      const ciYaml = readFileSync(ciWorkflowPath, 'utf8');
      ciYaml.split(/\r?\n/).forEach((line, index) => {
        for (const m of line.matchAll(/shard[^/\n]*\/(\d+)/g)) {
          if (Number(m[1]) !== expectedShards) {
            violations.push(
              `.github/workflows/ci.yml:${index + 1}: E2E shard total /${m[1]} does not match scripts/ci/ci-changes.mjs SHARDS length (${expectedShards})`,
            );
          }
        }
      });
    }
  }
}

function checkGoPersistenceAndHttpDecoders(
  root,
  walkFiles,
  isGoTest,
  violations,
) {
  const internalDir = join(root, 'apps/server/internal');
  if (!existsSync(internalDir)) return;

  for (const file of walkFiles(
    internalDir,
    (name, fullPath) => !isGoTest(name, fullPath),
  )) {
    const rel = relative(root, file).replace(/\\/g, '/');
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((rawLine, index) => {
      const line = stripGoLineComment(rawLine);
      if (
        !rel.startsWith('apps/server/internal/platform/sqlitemigrate/') &&
        SQL_OPEN_SQLITE_RE.test(line)
      ) {
        const isAllowedMemory =
          ALLOWED_MEMORY_SQLITE_FILES.has(rel) && line.includes('":memory:"');
        if (!isAllowedMemory) {
          violations.push(
            `${rel}:${index + 1}: use internal/platform/sqlitemigrate.OpenSingleWriter instead of direct sql.Open("sqlite", ...)`,
          );
        }
      }
      if (
        !rel.startsWith('apps/server/internal/platform/httpx/') &&
        RAW_BODY_DECODER_RE.test(line)
      ) {
        violations.push(
          `${rel}:${index + 1}: use internal/platform/httpx.DecodeJSON instead of json.NewDecoder(...Body)`,
        );
      }
    });
  }
}

function checkDashboardAndNextstepInvariants(
  root,
  walkFiles,
  isTSTest,
  violations,
) {
  for (const file of walkFiles(
    join(root, 'packages/nextstep/src'),
    (name) =>
      !isTSTest(name) && (name.endsWith('.ts') || name.endsWith('.tsx')),
  )) {
    const rel = relative(root, file).replace(/\\/g, '/');
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, index) => {
      if (AXV_APP_ID_RE.test(line) || GUEST_TERMINAL_APP_ID_RE.test(line)) {
        violations.push(
          `${rel}:${index + 1}: packages/nextstep must stay generic without hard-coded AXV app IDs`,
        );
      }
    });
  }

  for (const relFile of [
    'apps/dashboard/src/shared/desktop/app-launchers.ts',
    'apps/dashboard/src/shared/desktop/attention.ts',
  ]) {
    const abs = join(root, relFile);
    if (!existsSync(abs)) continue;
    const content = readFileSync(abs, 'utf8');
    for (const m of content.matchAll(
      /(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g,
    )) {
      const spec = m[1];
      if (
        spec === 'react' ||
        spec.startsWith('react/') ||
        spec.startsWith('react-dom') ||
        spec.endsWith('.tsx') ||
        spec.includes('/features/')
      ) {
        violations.push(
          `${relFile}: cross-feature desktop helper must stay lightweight (disallowed import '${spec}')`,
        );
      }
    }
  }

  for (const dir of ['apps/dashboard/src', 'packages/nextstep/src']) {
    for (const file of walkFiles(join(root, dir), (name) =>
      name.endsWith('.css'),
    )) {
      const rel = relative(root, file).replace(/\\/g, '/');
      const stripped = readFileSync(file, 'utf8').replace(
        /\/\*[\s\S]*?\*\//g,
        '',
      );
      let seenRule = false;
      stripped.split(/\r?\n/).forEach((rawLine, index) => {
        const line = rawLine.trim();
        if (!line || line.startsWith('@charset')) return;
        if (line.startsWith('@import')) {
          if (seenRule) {
            violations.push(
              `${rel}:${index + 1}: CSS @import must appear before all CSS rules`,
            );
          }
          return;
        }
        seenRule = true;
      });
    }
  }
}

export function checkExtendedArchitecture(
  root,
  { walkFiles, isGoTest, isTSTest },
  violations,
) {
  checkToolchainPins(root, violations);
  checkGitHubWorkflowPinsAndShards(root, walkFiles, violations);
  checkGoPersistenceAndHttpDecoders(root, walkFiles, isGoTest, violations);
  checkDashboardAndNextstepInvariants(root, walkFiles, isTSTest, violations);
}
