# Development and verification

Use the pinned toolchains ([`.go-version`](../.go-version), [`.node-version`](../.node-version), [`package.json`](../package.json)) and follow [AGENTS.md](../AGENTS.md). Manual device, native-VM, and live-provider checks live in [Acceptance](acceptance.md).

## Local development

```bash
make deps
make dev
```

- `make deps` installs frozen JS deps and downloads `apps/server` Go modules (`GOWORK=off`).
- `make dev` builds the dev server and starts Vite on free loopback ports with an isolated profile at `~/.axv/dev/<checkout-id>` (`AXV_DEV_HOME` overrides; never point at a production profile).
- Useful overrides: `GO`, `PNPM`, `ADDR` / `PORT` (backend), `WEB_PORT` (frontend), `AXV_DEV_HOME`, `E2E_PORT`.
- After a breaking schema baseline change, stop running services/Codex runs before resetting the affected store per [storage baseline policy](storage.md#desktop-database-baseline).

## Production build

```bash
make build
./dist/axv version
```

- `make build` embeds the production dashboard into `dist/axv` using tags `production,ts_omit_webclient` (excluding Tailscale's separate webclient). `make build-go` builds `dist/server-dev` without embedded assets.
- `make install` runs `deps`, `build`, and atomic install into `~/.local/bin` (`BINDIR` / `GOBIN` override).
- `VERSION` defaults to `git describe --tags --always --dirty` (fallback `dev`). Pass the same `VERSION` when running `make smoke-production`.
- **Bundle budgets:** Production builds enforce JS startup budgets (`scripts/build/dashboard-bundle-budget.json`) and emit `dashboard-bundle.json` under the test root. Startup omits JS dependency preloads (keeping CSS preloads) so failed preloads cannot stick in WebKit across retries.

## Verification

| Change | Required verification |
| --- | --- |
| Documentation only | `make format-check check-docs check-arch` (verify links, anchors, and claims against code) |
| Runtime | `make check test build` + `make smoke-production` |
| Desktop or cross-layer | Runtime checks + `make test-e2e` (plus `make test-vm-ui` for VM UI changes) |

```bash
make check test build
make smoke-production
```

- `make check` runs `format-check`, `check-docs`, `typecheck`, `lint-go`, `check-arch`, and `eslint`.
- **Focused Go race tests:** Always run via `node scripts/ci/test-go.mjs -race ./apps/server/internal/<pkg>...` (never bare `go test`, which bypasses temp isolation). On macOS, run `make test-macos` for profile, terminal, Codex, and Lima changes.
- **Workflows** exercise structured provider fixtures, actual host subprocesses, cancellation and desktop loss with `node scripts/ci/test-go.mjs -race ./apps/server/internal/workflows/...`. Browser fixtures emulate the provider contract. Keep real inference opt-in and isolated as described in [live workflow acceptance](acceptance.md#live-workflow-acceptance).
- **Production install test:** After `make build`, run `AXV_TEST_PRODUCTION_INSTALL=1 pnpm exec vitest run scripts/build/install.test.mjs`.
- **Playwright E2E:** Run `make test-e2e` (on fresh Linux hosts, run `pnpm exec playwright install-deps chromium firefox webkit` first). Iterate quickly with:

```bash
make test-e2e E2E_ARGS="--project=chromium"
E2E_SKIP_BUILD=1 make test-e2e E2E_ARGS="--project=chromium tests/desktop/desktop.spec.ts"
make test-vm-ui E2E_ARGS="--output=.data/test/vm-ui-results"
```

- Use `tests/helpers/code-editor-helpers.ts` for CodeMirror draft edits instead of generic `fill()`.

## CI, CodeQL, and dependency maintenance

- **GitHub CI (`.github/workflows/ci.yml`):** Uses `scripts/ci/ci-changes.mjs` to skip runtime/E2E jobs on doc-only PRs. PRs run `checks` (format, docs, arch, Go/Vitest, build, smoke, macOS arm64 cross-build, security) and 4 Chromium E2E shards; `main` pushes run Chromium (4 shards) + WebKit Touch (2 shards); weekly scheduled and manual full runs execute all 6 browser/touch/DPR Playwright projects.
- **Security audits:** Run locally with `make security` (`pnpm audit` + pinned `govulncheck -test -tags production,ts_omit_webclient ./...` with `CGO_ENABLED=0`).
- **CodeQL (`.github/workflows/codeql.yml`):** Advanced setup (`security-extended`, on `main` pushes and weekly) covering `go-linux`, `go-darwin`, `javascript-typescript`, and `actions`.

### Dependency updates and patches

- **Dependabot (`.github/dependabot.yml`):** Weekly grouped PRs for Actions (keep full commit SHAs), pnpm (`js-tooling`, `js-runtime`), and Go (`go-modules`). Coordinate Go, Node, and pnpm upgrades across version files, manifests, `Makefile`, `go.work`, and lockfiles.
- **xterm.js patch:** The patch for the version pinned in [`pnpm-workspace.yaml`](../pnpm-workspace.yaml) fixes a bug when resizing an empty alternate-screen buffer ([attribution](../THIRD_PARTY_NOTICES.md#application-distributions)). Once the pinned version includes the upstream fix, remove the patch and keep the regression test in `xterm-buffer.test.ts`.

## Test isolation and diagnostics

- Tests write executables, fixtures, profiles, and temp files under `.data/test` (`AXV_TEST_TMPDIR` overrides; `0700`, `TMPDIR`/`GOTMPDIR` scoped per run). Never put test artifacts in `/tmp` or `/var`.
- Run Go tests via `make test-go` or `node scripts/ci/test-go.mjs`. Run unprivileged desktop tests and privileged Linux VM/network checks under separate test roots and compiler caches.
- Browser/smoke tests require `tmux` and use deterministic Codex/shell fixtures (`scripts/lib/{codex,shell}-fixture.mjs`)—no real Codex CLI or login needed.
- E2E tests fail on uncaught browser errors (`error`) and unhandled promise rejections (`unhandledrejection`). On failure, check the diagnostics for the last 64 KiB of `daemon.log` and the Codex pane state.
- Ordinary test launchers clear `AXV_ARTIFACT_MIRRORS` and isolate the download cache; dev and native acceptance honor user cache/mirror settings ([image recipes](../images/guest/README.md)).
