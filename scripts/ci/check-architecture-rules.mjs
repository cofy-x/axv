import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

const ALLOWED_MEMORY_SQLITE_FILES = new Set([
  'apps/server/internal/extensions/store.go',
]);

const AXV_APP_ID_RE =
  /^(?:codex|codex-environment|project-files|github-review|cloudflare|remote-access|machine-inspector|notifications|notification-work|machine-create)$/;

const APP_ID_METHODS = new Set([
  'openApp',
  'launchApp',
  'isApplicationOnDesktop',
  'showDesktopApplication',
]);

function expressionName(node) {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (
    ts.isElementAccessExpression(node) &&
    ts.isStringLiteralLike(node.argumentExpression)
  )
    return node.argumentExpression.text;
}

function isShellAppId(node) {
  if (!ts.isStringLiteralLike(node) || !node.text) return false;
  if (AXV_APP_ID_RE.test(node.text)) return true;
  const value = ts.isJsxExpression(node.parent) ? node.parent : node;
  const parent = value.parent;
  if (ts.isCallExpression(parent))
    return (
      parent.arguments[0] === value &&
      APP_ID_METHODS.has(expressionName(parent.expression))
    );
  if (
    ts.isPropertyAssignment(parent) ||
    ts.isVariableDeclaration(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isJsxAttribute(parent)
  )
    return parent.initializer === value && parent.name.text === 'appId';
  if (ts.isBinaryExpression(parent))
    return (
      ['=', '==', '===', '!=', '!=='].includes(
        parent.operatorToken.getText(),
      ) &&
      expressionName(parent.left === value ? parent.right : parent.left) ===
        'appId'
    );
  return false;
}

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

function checkGitHubWorkflowPins(root, walkFiles, violations) {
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
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );

    function visit(node) {
      if (isShellAppId(node)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        violations.push(
          `${rel}:${line + 1}: packages/nextstep must stay generic without hard-coded AXV app IDs`,
        );
      }
      ts.forEachChild(node, visit);
    }

    visit(source);
  }

  for (const file of walkFiles(
    join(root, 'apps/dashboard/src'),
    (name) =>
      !isTSTest(name) && (name.endsWith('.ts') || name.endsWith('.tsx')),
  )) {
    const rel = relative(root, file).replace(/\\/g, '/');
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, index) => {
      if (/\.(?:ns-dialog-layer|ns-menu-layer)\b/.test(line)) {
        violations.push(
          `${rel}:${index + 1}: use DesktopAPI.isOverlayOpen instead of querying private Nextstep overlay classes`,
        );
      }
    });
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

function checkNextstepCssTokens(root, walkFiles, violations) {
  const tokensPath = join(root, 'packages/nextstep/src/styles/tokens.css');
  if (!existsSync(tokensPath)) return;

  const definedTokens = new Set();
  for (const file of walkFiles(
    join(root, 'packages/nextstep/src'),
    (name) =>
      name.endsWith('.css') || name.endsWith('.ts') || name.endsWith('.tsx'),
  )) {
    const content = readFileSync(file, 'utf8');
    for (const match of content.matchAll(/(--ns-[a-z0-9-]+)\s*[:'"]/g)) {
      definedTokens.add(match[1]);
    }
  }

  for (const dir of ['apps/dashboard/src', 'packages/nextstep/src']) {
    for (const file of walkFiles(join(root, dir), (name) =>
      name.endsWith('.css'),
    )) {
      const rel = relative(root, file).replace(/\\/g, '/');
      const lines = readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((rawLine, index) => {
        const line = rawLine.replace(/\/\*[\s\S]*?\*\//g, '');
        for (const match of line.matchAll(/var\(\s*(--ns-[a-z0-9-]+)/g)) {
          if (!definedTokens.has(match[1])) {
            violations.push(
              `${rel}:${index + 1}: undefined Nextstep CSS token '${match[1]}'`,
            );
          }
        }
      });
    }
  }
}

const REFUSAL_CONTRACT_FILES = [
  'apps/dashboard/src/features/cloudflare/publishing/publication-outcome.ts',
  'apps/dashboard/src/shared/domains/codex/continuation-requests.ts',
];

function checkRefusalErrorCodeContracts(root, walkFiles, isGoTest, violations) {
  const internalDir = join(root, 'apps/server/internal');
  if (!existsSync(internalDir)) return;

  const tsFiles = REFUSAL_CONTRACT_FILES.map((rel) => ({
    rel,
    full: join(root, rel),
  })).filter(({ full }) => existsSync(full));
  if (tsFiles.length === 0) return;

  const goSource = walkFiles(
    internalDir,
    (name, fullPath) => !isGoTest(name, fullPath),
  )
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  const browserHttpPath = join(root, 'apps/dashboard/src/shared/api/http.ts');
  const browserHttpSource = existsSync(browserHttpPath)
    ? readFileSync(browserHttpPath, 'utf8')
    : '';

  for (const { rel, full } of tsFiles) {
    const lines = readFileSync(full, 'utf8').split(/\r?\n/);
    lines.forEach((line, index) => {
      const match = /\[\s*'([a-z][a-z0-9_]+)'\s*,\s*\[[0-9,\s]+\]\s*\]/.exec(
        line,
      );
      if (!match) return;
      const code = match[1];
      if (
        !goSource.includes(`"${code}"`) &&
        !browserHttpSource.includes(`'${code}'`)
      ) {
        violations.push(
          `${rel}:${index + 1}: refusal error code '${code}' is not emitted by apps/server/internal`,
        );
      }
    });
  }
}

export function checkExtendedArchitecture(
  root,
  { walkFiles, isGoTest, isTSTest },
  violations,
) {
  checkToolchainPins(root, violations);
  checkGitHubWorkflowPins(root, walkFiles, violations);
  checkGoPersistenceAndHttpDecoders(root, walkFiles, isGoTest, violations);
  checkDashboardAndNextstepInvariants(root, walkFiles, isTSTest, violations);
  checkNextstepCssTokens(root, walkFiles, violations);
  checkRefusalErrorCodeContracts(root, walkFiles, isGoTest, violations);
}
