import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { browserProjects } from './browser-projects.ts';

const ROOT_DOC_FILES = new Set([
  'AGENTS.md',
  'CODE_OF_CONDUCT.md',
  'CONTRIBUTING.md',
  'README.md',
  'SECURITY.md',
  'SUPPORT.md',
  'THIRD_PARTY_NOTICES.md',
]);

const NON_RUNTIME_EXACT = new Set([
  '.github/dependabot.yml',
  '.github/pull_request_template.md',
  '.github/workflows/codeql.yml',
  '.github/workflows/guest-images.yml',
  '.github/workflows/release.yml',
]);

const E2E_EXACT = new Set([
  '.github/workflows/ci.yml',
  '.go-version',
  '.node-version',
  'Makefile',
  'go.work',
  'go.work.sum',
  'package.json',
  'playwright.config.ts',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'scripts/build/build.mjs',
  'scripts/ci/ci-changes.mjs',
  'scripts/ci/browser-projects.ts',
  'scripts/build/dashboard-bundle-budget.json',
  'scripts/build/dashboard-bundle.mjs',
  'scripts/lib/codex-fixture.mjs',
  'scripts/lib/file-sha256.mjs',
  'scripts/lib/regular-file.mjs',
  'scripts/lib/lib.mjs',
  'scripts/lib/shell-fixture.mjs',
  'scripts/lib/test-output.mjs',
  'scripts/lib/test-temp.mjs',
  'tsconfig.json',
  'vitest.config.ts',
]);

const NON_BROWSER_SERVER_PREFIXES = [
  'apps/server/internal/cli/',
  'apps/server/internal/compute/hostinstall/',
  'apps/server/internal/daemon/',
];

const DESKTOP_SHARDS = 4;
const FOCUSED_SHARDS = 2;
const MAIN_PUSH_PROJECTS = new Set(['chromium', 'webkit-touch']);

export function isNonRuntimePath(file) {
  if (ROOT_DOC_FILES.has(file) || NON_RUNTIME_EXACT.has(file)) return true;
  if (
    file.startsWith('docs/') ||
    file.startsWith('images/guest/') ||
    file.startsWith('.github/ISSUE_TEMPLATE/')
  )
    return true;
  if (file.startsWith('recipes/') && file.endsWith('.md')) return true;
  return false;
}

export function isE2EPath(file) {
  if (E2E_EXACT.has(file)) return true;
  if (
    file.startsWith('.github/actions/') ||
    file.startsWith('apps/dashboard/') ||
    file.startsWith('packages/nextstep/') ||
    file.startsWith('tests/') ||
    file.startsWith('scripts/ci/test-e2e')
  )
    return true;
  if (file.startsWith('apps/server/')) {
    return !NON_BROWSER_SERVER_PREFIXES.some((prefix) =>
      file.startsWith(prefix),
    );
  }
  return false;
}

export function buildBrowserMatrix(enabled, mode) {
  if (!enabled) return { include: [] };
  const resolvedMode =
    mode === true ? 'full' : mode === false ? 'pr' : mode || 'pr';
  const include = [];
  for (const { name, use, testMatch } of browserProjects) {
    if (resolvedMode === 'pr' && name !== 'chromium') continue;
    if (resolvedMode === 'main' && !MAIN_PUSH_PROJECTS.has(name)) continue;
    const shards = testMatch ? FOCUSED_SHARDS : DESKTOP_SHARDS;
    for (let shard = 1; shard <= shards; shard++) {
      include.push({
        project: name,
        browser: use.browserName,
        shard,
        shards,
      });
    }
  }
  return { include };
}

export function classifyChanges(
  files,
  { eventName = 'pull_request', fullBrowserMatrix = true } = {},
) {
  const normalized = (files ?? [])
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const guestScripts = normalized.some(
    (file) =>
      file.startsWith('images/guest/') && file !== 'images/guest/README.md',
  );

  if (eventName !== 'pull_request') {
    const fullE2E =
      eventName === 'schedule' ||
      (eventName === 'workflow_dispatch' && fullBrowserMatrix !== false);
    const matrixMode = fullE2E ? 'full' : eventName === 'push' ? 'main' : 'pr';
    return {
      runtime: true,
      security: true,
      e2e: true,
      fullE2E,
      guestScripts: true,
      browserMatrix: buildBrowserMatrix(true, matrixMode),
    };
  }

  // Fail-safe: if changed files cannot be determined on a PR, run full PR checks.
  if (normalized.length === 0) {
    return {
      runtime: true,
      security: true,
      e2e: true,
      fullE2E: false,
      guestScripts: true,
      browserMatrix: buildBrowserMatrix(true, 'pr'),
    };
  }

  const runtime = normalized.some((file) => !isNonRuntimePath(file));
  const security = runtime;
  const e2e = runtime && normalized.some(isE2EPath);
  const fullE2E = false;

  return {
    runtime,
    security,
    e2e,
    fullE2E,
    guestScripts,
    browserMatrix: buildBrowserMatrix(e2e, 'pr'),
  };
}

function readChangedFilesFromGit() {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD^2'], {
      stdio: 'ignore',
    });
    const output = execFileSync(
      'git',
      ['diff', '--name-only', 'HEAD^1', 'HEAD'],
      { encoding: 'utf8' },
    );
    return output.split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
}

function main() {
  const eventName = process.env.GITHUB_EVENT_NAME || 'pull_request';
  const fullBrowserMatrix = process.env.FULL_BROWSER_MATRIX !== 'false';
  const files = eventName === 'pull_request' ? readChangedFilesFromGit() : [];
  const result = classifyChanges(files, { eventName, fullBrowserMatrix });

  const outputs = [
    `runtime=${result.runtime}`,
    `security=${result.security}`,
    `e2e=${result.e2e}`,
    `full_e2e=${result.fullE2E}`,
    `guest_scripts=${result.guestScripts}`,
    `browser_matrix=${JSON.stringify(result.browserMatrix)}`,
  ];

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${outputs.join('\n')}\n`);
  }
  console.log(
    JSON.stringify(
      {
        eventName,
        changedFileCount: files.length,
        ...result,
        browserShardCount: result.browserMatrix.include.length,
      },
      null,
      2,
    ),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
