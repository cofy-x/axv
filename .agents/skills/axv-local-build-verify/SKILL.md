---
name: axv-local-build-verify
description: >-
  Runbook for building, verifying, locally installing, and upgrading a live AXV daemon on a developer machine. Use when running AXV verification suites, building or installing the local axv binary, troubleshooting toolchain or Go module hangs, or safely upgrading a running local daemon after storage baseline changes.
---

# AXV Local Build, Verify, and Install Runbook

## 1. Activate the pinned toolchain

AXV pins Node, pnpm, and Go in `.node-version`, `package.json`, and `.go-version`. If the host shell defaults to a newer Node (for example Node 26), run JS/TS and Make targets with the pinned Node version:

```sh
fnm exec --using="$(cat .node-version)" -- <command>
```

Confirm Go matches `.go-version` before running tests or builds (`go version`).

## 2. Verification ladder

Run checks in order from fastest static feedback to full production smoke:

1. **Format, docs, architecture guardrails, types, and lint** (includes `go vet ./...`, `check-arch`, and ESLint with `--max-warnings 0`):
   ```sh
   make format-check check-docs check-arch typecheck lint
   ```
2. **Frontend & script unit tests** (Vitest):
   ```sh
   pnpm run test
   ```
3. **Go test suite** (always invoke Go tests via `make test-go` or targeted `node scripts/ci/test-go.mjs ./apps/server/internal/<pkg>` using repo-local `.data/test` isolation; raw `go test ./internal/guest` inherits host shell variables such as `TERM=dumb` and fails tests like `TestProjectGitHubProviderFixedExecution`):
   ```sh
   make test-go
   ```
4. **Standalone Linux guest binary compile check** (ensures `cmd/guest` stays decoupled and cross-compiles cleanly):
   ```sh
   GOOS=linux GOARCH=arm64 go build -o /dev/null ./cmd/guest
   ```
5. **Production install & end-to-end production smoke**:
   ```sh
   make install
   make smoke-production
   ```

Optional full browser E2E when UI flows or desktop interactions change:

```sh
make test-e2e
```

### Frontend Testing & Bundle Audit Tips

- **Node-env Vitest hooks**: `vitest.config.ts` runs in `node` environment without DOM. When testing React hooks or pollers, export and test pure controllers (`startVisiblePoller`, `createPollingResourceController`) with fake timers and event-emitter doubles.
- **Targeted visual & UI E2E checks**: Run fast Chromium checks after layout/CSS refactors without waiting for all 4 CI shards:
  ```sh
  pnpm run test:e2e --project=chromium tests/desktop.spec.ts tests/visual.spec.ts
  ```
- **Dashboard startup bundle audit**: Inspect startup chunk sizes and initial modules against `scripts/build/dashboard-bundle-budget.json`:
  ```sh
  mkdir -p .data/test
  AXV_BUNDLE_REPORT="$PWD/.data/test/dashboard-bundle.json" pnpm --filter @cofy-x/axv-dashboard run build
  ```

## 3. Go dependency hygiene (avoid `go mod tidy` hangs)

Because `apps/server` depends on `tailscale.com`, running `go mod tidy` or `go work sync` can stall downloading large transitive test-only modules (such as `aws-sdk-go-v2` or `u-root`).

When removing an unused direct dependency:

1. Delete all code references first and verify with `go vet ./...` and `make test-go`.
2. Remove the unused module entry cleanly from `apps/server/go.mod`, `apps/server/go.sum`, and `go.work.sum` if `go mod tidy` stalls on unrelated transitive test modules.
3. Re-verify `go vet ./...`, `make test-go`, and `GOOS=linux GOARCH=arm64 go build ./cmd/guest`.

## 4. Safe local installation and live daemon upgrade

1. **Check PATH shadowing**: `make install` installs to `~/.local/bin/axv` by default (matching `scripts/install.sh`). Verify `which axv` points to `~/.local/bin/axv` and remove any stale copies (such as `~/go/bin/axv`) that shadow it.
2. **Stop writers before store changes**: If the change bumps the `AXV<N>` SQLite baseline or alters `~/.axv/data/` layout, stop the running daemon first:
   ```sh
   axv daemon stop
   ```
   Only after confirming the daemon is stopped and inspecting `~/.axv/data/`, remove obsolete dev-only database files (never silently delete user data without verifying what is present).
3. **Install and verify version**:
   ```sh
   make install
   axv --version
   ```
   Confirm the embedded version matches `git describe --tags --always --dirty` (no unexpected `-dirty` suffix on clean commits).
4. **Restart and verify runtime health**:
   ```sh
   axv daemon start
   axv gc
   axv daemon status
   ```
   Confirm `Desktop: ready at http://127.0.0.1:3001` and verify `~/.axv/data/` contains `axv.sqlite` without stale duplicate desktop DB files.
