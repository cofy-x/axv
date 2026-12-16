# Development and verification

Use the pinned toolchains ([`.go-version`](../.go-version), [`.node-version`](../.node-version), [`package.json`](../package.json)) and follow [AGENTS.md](../AGENTS.md). The [documentation map](README.md) routes feature context; this guide owns local development, builds, automated verification, CI/CodeQL, dependency patches and test isolation. Manual device, native-VM and real-provider acceptance procedures belong to [acceptance](acceptance.md).

## Local development

Install dependencies and run development as the same account with write access to the checkout and caches (following [execution identity](startup.md#execution-identity)):

```bash
make deps
make dev
```

- `make deps` installs locked JavaScript dependencies and prefetches the server module's declared Go dependencies with `GOWORK=off` (avoiding unrelated tool archives and unexpected `go.work.sum` edits). Builds and tests use the Go workspace normally.
- `make dev` builds the development server and starts Vite on available loopback ports; open the printed Vite URL. Explicit occupied ports fail instead of reusing another server.
- Each checkout gets a persistent profile at `~/.axv/dev/<checkout-id>` (first 12 hex chars of SHA-256 over the checkout's canonical absolute path; distinct worktrees get separate profiles). `AXV_DEV_HOME` overrides that final profile root directly. Temporary build executables live under the profile's `run/` and are cleaned on exit; prepared VM storage persists. Never point `AXV_DEV_HOME` at a production profile.
- After an incompatible schema baseline change, stop affected runs/services before explicitly resetting the affected AXV-owned store per [storage baseline policy](storage.md#desktop-database-baseline).

| Override | Purpose |
| --- | --- |
| `GO` | Go executable for Make and Node launchers (default `go`) |
| `PNPM` | Make's pnpm launcher (pinned default in [Makefile](../Makefile); nested `pnpm` scripts in [package.json](../package.json) resolve `pnpm` from `PATH`) |
| `ADDR`, `PORT` | Development backend address (`ADDR` wins over `127.0.0.1:PORT`) |
| `WEB_PORT` | Development frontend port |
| `AXV_DEV_HOME` | Final development profile root (desktop data is its `data/`) |
| `E2E_PORT` | Dedicated browser-test backend port |

The dev launcher replaces inherited `AXV_HOME` and `DATA_DIR` and clears `AXV_COMPUTE_SOCKET`.

## Production build

```bash
make build
./dist/axv version
```

- [`scripts/build/build.mjs`](../scripts/build/build.mjs) embeds the production dashboard into `dist/axv` (runs from any directory without Node). `make build-go` builds `dist/server-dev` without embedded UI assets.
- Production builds and Go vulnerability scans share the `production,ts_omit_webclient` tags in [`scripts/lib/lib.mjs`](../scripts/lib/lib.mjs), excluding Tailscale's separate node-management Web UI ([distribution notices](../THIRD_PARTY_NOTICES.md#application-distributions)).
- Production JS/CSS support negotiated gzip; content-fingerprinted assets use immutable caching while HTML/unversioned assets require revalidation.
- `make install` runs `deps`, `build` and atomic install into `~/.local/bin` (override with `BINDIR` or `GOBIN`) without initializing data or starting services. For install checks, set both `BINDIR` and `GOBIN` to the same temporary directory and use a short `AXV_HOME`.
- Builds default `VERSION` from `git describe --tags --always --dirty` (falling back to `dev`) unless `VERSION` is supplied (`[A-Za-z0-9][A-Za-z0-9._+-]*`). Pass the same `VERSION` to smoke checks:

```bash
VERSION=1.2.3 make build
VERSION=1.2.3 make smoke-production
```

### Dashboard loading and performance

Every production dashboard build checks the JS entry graph and explicitly required startup modules via [`scripts/build/dashboard-bundle.mjs`](../scripts/build/dashboard-bundle.mjs) against [`scripts/build/dashboard-bundle-budget.json`](../scripts/build/dashboard-bundle-budget.json):

- [`apps/dashboard/vite.config.ts`](../apps/dashboard/vite.config.ts) declares `src/main.tsx` as required startup (even though loaded dynamically) so splitting startup code into dynamic chunks cannot hide startup cost. Raw bytes and independent gzip estimates have separate budgets; review module attribution before raising budgets.
- The build writes `dashboard-bundle.json` under the selected test root (`AXV_BUNDLE_REPORT` overrides within that root), excluded from embedded assets; browser loading tests use it to locate emitted feature chunks.
- The startup loader omits JS dependency preloads (retaining CSS preloads) so failed module preloads cannot stay cached across explicit startup reloads in WebKit; lazy feature chunks retain dependency preloads while excluding the dynamic entry itself to allow in-page retries. Keep preload resolver dependencies reflected in the Vite chunk-hash input. Never add URL cache-busting that duplicates module identity or forces desktop reloads over dirty drafts.

Measure the embedded production executable with the isolated harness:

```bash
pnpm run build:production
node scripts/build/measure-dashboard.mjs --samples 3
node scripts/build/measure-dashboard.mjs --conditions mobile --samples 3
```

Each run writes a report directory under `.data/test` (`--binary` compares retained executables; `--output` selects a fresh child directory). It records default/empty/restored desktops, cold/cached requests, first-open feature latencies, CDP CPU durations and long tasks. Controlled local HTTP fixtures do not establish private-HTTPS, physical-phone or real-VM/model performance.

## Verification

| Change | Required verification |
| --- | --- |
| Documentation only | `make format-check check-docs check-arch` and [documentation review](#documentation-review) |
| Runtime | Run the local static checks, Go and Vitest suites, production build and smoke below |
| Desktop or cross-layer | Runtime checks plus `make test-e2e` and [visual/interaction acceptance](design.md#acceptance-checks) |

```bash
make format
make check test build
make smoke-production
```

[AGENTS.md](../AGENTS.md#verify-and-finish) sets the full static baseline of `make check` (`format-check check-docs check-arch typecheck lint`). The local runtime sequence above includes that baseline. CI also runs the opt-in production install test (`AXV_TEST_PRODUCTION_INSTALL=1`), `make security` and a macOS arm64 cross-build. See [focused checks](#focused-checks) to reproduce the install test locally.

For desktop or cross-layer changes, also run `make test-e2e` and complete visual/interaction acceptance. For live-provider, physical-device, or native hypervisor changes, run the applicable checks in [acceptance](acceptance.md).

On macOS, run `make test-macos` with the pinned Go toolchain and `tmux` for profile, terminal, Codex and Lima adapter changes. For application releases, smoke-test the exact macOS candidate on Apple Silicon as described in [releasing](releasing.md#build-a-candidate).

### Documentation review

Follow [content ownership](README.md#content-ownership): verify changed claims, defaults, limits and commands against linked code or manifests, check relative links and heading anchors (including inbound links to moved sections), and report any code-vs-rule discrepancy rather than silently rewriting rules. Documentation-only changes do not require runtime suites; changes to scripts, configs or generated runtime inputs are not documentation-only.

### Focused checks

Run targeted Go race tests with the isolated wrapper:

```sh
# Guest protocol, image validation, SSH registration and request/terminal handling (no VM needed)
node scripts/ci/test-go.mjs -race ./apps/server/internal/guest/...

# Startup, config precedence, launch snapshots, supervision and CLI
node scripts/ci/test-go.mjs -race \
  ./apps/server/internal/profile/... ./apps/server/internal/platform/diagnostics \
  ./apps/server/internal/artifactcache ./apps/server/internal/config \
  ./apps/server/internal/app/... ./apps/server/internal/daemon \
  ./apps/server/internal/cli/... ./apps/server/internal/setup

# Remote transports (Tailscale, Cloudflare), access guards and route composition
node scripts/ci/test-go.mjs -race \
  ./apps/server/internal/tailnet/... \
  ./apps/server/internal/cloudflare/... \
  ./apps/server/internal/platform/httpaccess ./apps/server/internal/server \
  ./apps/server/internal/profile ./apps/server/internal/config ./apps/server/internal/cli/...
```

- **Production install test:** After `make build`, run `AXV_TEST_PRODUCTION_INSTALL=1 pnpm exec vitest run scripts/build/install.test.mjs` (pass `VERSION` for custom versions).
- **Cloudflare browser isolation:** [`tests/remote/cloudflare-isolation.spec.ts`](../tests/remote/cloudflare-isolation.spec.ts) exercises the real Go publication manager with Chromium, Firefox and WebKit (PSL rejection, host-only cookies, storage isolation, service-worker rejection). Preserve the negative control; note that WebKit request interception omits Cookie headers, so full TLS bootstrap requires separate network acceptance.
- **Playwright E2E:** On fresh Linux hosts, first install system libraries via `pnpm exec playwright install-deps chromium firefox webkit`. `make test-e2e` installs browsers, builds production assets and runs against an isolated server/database. For focused iteration (use `E2E_SKIP_BUILD=1` only when `dist/axv` already has your changes):

```bash
make test-e2e E2E_ARGS="--project=chromium"
E2E_SKIP_BUILD=1 make test-e2e E2E_ARGS="--project=chromium tests/desktop/desktop.spec.ts"
```

The `chromium-dpr2` and `chromium-touch` projects set both Chromium's native device scale and Playwright's emulated scale to 2 so sandboxed frames align rendering and pointer input.

Use the [editor helpers](../tests/helpers/code-editor-helpers.ts) to set up CodeMirror drafts through select-all and paste. Generic `fill()` can retain an original trailing newline, so check complete text with the editor assertions.

### Focused VM UI review

Run `make test-vm-ui` for VM interface checks tagged `@vm-ui` (desktop and touch Chromium with fixture VM data and screenshot attachments):

```bash
make test-vm-ui E2E_ARGS="--output=.data/test/vm-ui-results"
```

Inspect screenshot attachments via `pnpm exec playwright show-report`.

### Production smoke

[`scripts/verify/smoke-production.mjs`](../scripts/verify/smoke-production.mjs) runs the embedded binary from an unrelated directory to verify CLI validation, listener isolation, persistence across restarts, default-disabled remote transports and session lifecycles. Extend it when production behavior changes.

## GitHub CI and dependency maintenance

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs on PRs, pushes to `main`, daily at 03:17 UTC and manual dispatch with pinned toolchains (`GOTOOLCHAIN=local`; newer runs cancel earlier ones on the same ref). On PRs, [`scripts/ci/ci-changes.mjs`](../scripts/ci/ci-changes.mjs) classifies the merge-commit diff `HEAD^1..HEAD` against its first parent. An unavailable or empty diff runs all PR checks.

| Required gate | Coverage |
| --- | --- |
| `checks` | `changes` plus `format` for non-runtime PRs or `Linux verification` and `Security` for runtime changes. Guest shell edits trigger syntax, inventory and container recipe checks in either path. |
| `e2e` | Shared `build-e2e` production executable artifact plus 4 `chromium` shards on PRs affecting browser coverage. All 6 projects (`chromium`, `firefox`, `webkit`, `chromium-dpr2`, `chromium-touch`, `webkit-touch`) × 4 shards on `main` pushes, daily schedules and manual dispatch. Manual runs can select Chromium only by clearing `full_browser_matrix`. |

- **Linux verification (Ubuntu 24.04)** runs frozen dependency installation, formatting, Go/Vitest tests, typecheck, lint, production smoke and a temporary production install. It also cross-builds the macOS arm64 application. Ubuntu jobs use [HTTPS APT mirrors](../scripts/ci/ci-ubuntu-mirrors.mjs) with Ubuntu signature checks.
- **Branch protection:** Require `checks` and `e2e` plus resolved review conversations on `main`; disable force pushes/deletion; allow admin bypass (`enforce_admins: false`) and non-strict updates (`strict: false`), with auto-merge and auto-delete head branches enabled.
- **Security audits:** [`.github/workflows/security.yml`](../.github/workflows/security.yml) runs in runtime CI, on `main` pushes, weekly on Monday and on manual dispatch. Run locally with `make security` (`make audit-js` runs pnpm audit; `make audit-go` builds production assets and runs pinned `govulncheck -test -tags production,ts_omit_webclient ./...` with `CGO_ENABLED=0`).

### First-party CodeQL analysis

[`.github/workflows/codeql.yml`](../.github/workflows/codeql.yml) is the repository's single advanced CodeQL setup (keep GitHub's default setup disabled). It runs on every push to `main`, Monday at 05:47 UTC and manual dispatch without path filters (keeping PR iteration fast while scanning every merged commit on `main`).

- Uses [`.github/codeql/config.yml`](../.github/codeql/config.yml) (`security-extended`, full analysis with diff-informed queries/overlays disabled; JS/TS analysis excludes `tests/`, `scripts/verify/` and `scripts/lib/` harnesses just as Go extraction excludes `*_test.go`) and pinned CodeQL Actions `v4.39.6` (`tools: linked`, CLI/packs **2.27.6**).
- Ubuntu runners analyze `go-linux` (linux/amd64), `go-darwin` (darwin/arm64), `javascript-typescript` and `actions`.
- Go extraction uses manual builds (`GOTOOLCHAIN=local`, `CGO_ENABLED=0`, `GOFLAGS=-mod=readonly`); [`scripts/ci/codeql-coverage.mjs`](../scripts/ci/codeql-coverage.mjs) rebuilds all workspace packages with `-a` and `production,ts_omit_webclient`, then verifies every selected Go source file appears as a `GoFile` in the finalized database (intentionally excluding `internal/webui/development.go`, tests and unsupported-OS stubs).
- SARIF and coverage evidence are retained as `codeql-<target>` artifacts for 7 days. Route actionable findings to the affected [feature owner](README.md#read-by-task); do not add broad query exclusions to silence alerts.

### Dependency updates and patches

- **Dependabot:** [`.github/dependabot.yml`](../.github/dependabot.yml) checks Actions, root pnpm workspace (`js-tooling` and `js-runtime` groups) and `apps/server` Go modules (`go-modules` plus `go-notices-reviewed` for modules pinned by [`third_party/notices/manifest.json`](../third_party/notices/manifest.json)) every Monday (max 5 open PRs per ecosystem; `node`/`pnpm` and `@types/node` major updates excluded). Keep Action references pinned to full commit SHAs. Upgrade Go, Node.js and pnpm deliberately in one coordinated change across version files, manifests, Makefile, Go workspace/modules, README and lockfiles.
- **xterm.js 6.0.0 patch (`pnpm-workspace.yaml`):** Fixes empty alternate-screen buffer capacity after shrinking ([regression test](../apps/dashboard/src/shared/terminal/xterm-buffer.test.ts), [attribution](../THIRD_PARTY_NOTICES.md#application-distributions)). Remove patch when adopting an upstream fix; keep the regression test.
- **Development glob patches (`picomatch 4.0.7` & bundled `prettier 3.10.1`):** Reject unbounded repetition in extended globs (mitigating `CVE-2026-112366` in dev tooling). `make audit-js` calls [`verifyGlobPatches`](../scripts/ci/verify-glob-patches.mjs) only when the scoped development-only picomatch advisory `GHSA-fc5q-39xc-vjpf` is the sole blocking finding and matches the expected versions and dependency details. Both patches are tested by [`scripts/ci/toolchain-globs.test.mjs`](../scripts/ci/toolchain-globs.test.mjs). Remove each patch independently once upstream ships a fix.

## Test isolation and diagnostics

Repository verification stores generated executables, fixtures, profiles and temporary files under `.data/test` by default (`AXV_TEST_TMPDIR` overrides it):

```sh
AXV_TEST_TMPDIR=.data/test-focused make test
```

- [`scripts/lib/test-temp.mjs`](../scripts/lib/test-temp.mjs) creates the root with mode `0700`, rejects symlinks/foreign ownership/unsafe modes, creates per-invocation children, and sets `TMPDIR` and `GOTMPDIR`. Cleanup removes only that invocation's children.
- Always run Go tests through `make test-go` or `node scripts/ci/test-go.mjs [...]` (never bare `go test`, which skips temp isolation). For ad hoc `go run` helpers, set `TMPDIR` and `GOTMPDIR` under the test root. Never put generated executables, fixtures or scratch profiles in `/tmp` or `/var`; short Unix socket paths may use an explicitly owned short directory with separate cleanup when platform limits require it.
- Run desktop/Go suites under the identity being verified and privileged Linux VM/network checks separately as root, each with its own private test root and compiler cache.
- If a child process is killed unexpectedly, inspect its actual executable, ProxyCommand, working directory and temp paths before retrying; never disable or bypass host security controls.
- Browser and smoke tests require `tmux` on macOS/Linux and use deterministic Codex and shell fixtures ([`scripts/lib/codex-fixture.mjs`](../scripts/lib/codex-fixture.mjs), [`scripts/lib/shell-fixture.mjs`](../scripts/lib/shell-fixture.mjs)) with a private `HOME` and `/bin/sh` — no Codex CLI, login or user profile hooks required.
- [`tests/helpers/runtime-errors.ts`](../tests/helpers/runtime-errors.ts) fails browser tests on uncaught `error` and `unhandledrejection` events across reloads while retaining Playwright `pageerror` diagnostics (handling WebKit's cancelled-request diagnostic separately).
- On macOS/Linux, launchers own their child process groups and fail if cleanup fails. [`scripts/ci/test-e2e-diagnostics.mjs`](../scripts/ci/test-e2e-diagnostics.mjs) dumps the last 64 KiB of `daemon.log` and Codex pane diagnostics on E2E failures before cleanup. On macOS, a transient `EPERM` while probing an exiting process group is observed until `ESRCH` confirms exit.
- Keep databases, build outputs, screenshots, traces and browser reports untracked. Prettier formats both source and Markdown.

## Image building and mirror validation

Follow [image recipes](../images/guest/README.md) for guest image prerequisites and build commands, and [mirror/package-source policy](startup.md#download-mirrors-and-guest-package-sources) for operator settings. Ordinary test launchers clear inherited `AXV_ARTIFACT_MIRRORS` and use a private cache under the test root; development and native acceptance honor user cache and mirror selections.
