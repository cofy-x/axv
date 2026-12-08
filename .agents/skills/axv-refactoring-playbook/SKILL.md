---
name: axv-refactoring-playbook
description: >-
  Architectural refactoring checklists for AXV across SQLite storage baselines, Go server/CLI boundaries, React dashboard feature decomposition, and scripts organization. Use when refactoring AXV modules, bumping the axv.sqlite baseline, splitting large dashboard views, or reorganizing repository scripts.
---

# AXV Refactoring Playbook

## 1. Consolidating or bumping the `axv.sqlite` baseline (`AXV<N>`)

AXV has no stable release; consolidate experimental schemas into the baseline rather than adding legacy compatibility migrations.

1. Bump the baseline marker (`AXV<N>`) in `apps/server/internal/storage/migrations.go` and update `apps/server/internal/storage/migrations/0001_initial.sql`.
2. Keep `extensions` sharing the desktop handle via `extensions.OpenShared(store.DB())` (non-owning handle with `tbl_name LIKE 'extension_%'` DDL validation). Preserve standalone `extensions.Open` for isolated unit tests.
3. Keep separate stores intact: `preparation/preparation.sqlite` (offline `axv setup`), `compute/compute.sqlite` (separate `axv host` process), and `data/github-review/reviews.sqlite` (isolated GitHub Review store).
4. Update table-count and schema assertions in `apps/server/internal/storage/migrations_test.go`.
5. Update all owning documentation in place (no historical caveats):
   - `docs/storage.md`, `docs/architecture.md`, `docs/codex.md`, `docs/startup.md`, `docs/api/extensions.md`.

## 2. Go HTTP, lifecycle, and CLI refactoring

1. **JSON responses & request decoding**: Replace package-local JSON/error helpers with `apps/server/internal/platform/httpx` (`WriteJSON`, `WriteError`, `DecodeJSON` with `DecodeOptions`). Note that `httpx.WriteJSON` sets `Content-Type: application/json; charset=utf-8` — update strict test assertions to check `strings.HasPrefix(..., "application/json")`. Keep `apps/server/internal/platform/*` leaf packages free of domain/service imports from sibling `internal/*` packages. Preserve custom decoders only where domain logic enforces strict exact-key/null invariants (`extensions/manifest.go`, `guest/internal/projectfs/write.go`, `compute/httpapi/projects.go`).
2. **Declarative remote route ACLs**: Express remote transport route rules in `apps/server/internal/server/remote_policy.go` (`evaluateRemoteAccess`) with default-deny for unmatched `/api/*` and `/v1/*` routes.
3. **Teardown ordering**: Register resources created during server boot via `lifecycleStack` in `apps/server/internal/server/server.go` instead of scattered `defer` closures.
4. **Service & CLI decomposition**: Keep every Go package under `apps/server` `<= 12` non-test `.go` files (with `OVERSIZED_GO_PACKAGE_ALLOWLIST = {}`) by separating HTTP adapters (`httpapi`), internal SQLite/helper subpackages (`internal/*`), and domain workers (e.g., `githubreview`: `service.go` / `worker.go` / `read_model.go` + `httpapi` + `internal/{reviewmodel,reviewgit,codexrunner,ghcli,auth,store,vmtest}`; `compute/control`: `internal/store`; `cli`: `internal/{vmcmd,remotecmd,cliutil}`, `serve.go`, `host.go`, `daemon.go`).
5. **Platform-specific CLI surfaces**: Use Go build tags (`*_linux.go`, `*_darwin.go`) to hide platform-inapplicable subcommands and flags from `--help` instead of exposing dead flags.
6. **Remote CLI grouping**: Keep remote transport subcommands under `axv remote` (`tailscale`, `cloudflare`) and update `scripts/verify/smoke-production.mjs` if CLI invocations change.
7. **Host/Guest decoupling**: Keep `cmd/server`, `internal/cli`, and `internal/server` decoupled from the `internal/guest` and `internal/guest/internal/...` runtime (importing shared contracts under `internal/guest/{protocol,sshkey,image}` is allowed; keep the guest agent standalone in `cmd/guest`). See `.agents/skills/axv-fullstack-api/SKILL.md` when adding end-to-end API routes, ACLs, and domain clients.

## 3. Decomposing large React dashboard views & `packages/nextstep`

1. Split pure UI sections into co-located presentational components (`*Form.tsx`, `*Section.tsx`, `*Table.tsx`, `*Pane.tsx`) and isolate command/state orchestration into custom hooks (`use*.ts`).
2. **Strict unidirectional layering (`app -> features -> shared`)**: Features have zero cross-feature imports (`.ts`, `.tsx`, and `.css`) and never import `app/`. Promote cross-feature API clients, stores, and domain contracts to `shared/domains/{projects,machines,codex}/` (keeping domain dependencies strictly acyclic — e.g. `machines -> projects` only), and place pure cross-feature window openers in `shared/desktop/app-launchers.ts` (never importing `.tsx` UI or `features/*/definition.ts`).
3. **Subdomain feature structure**: Group large features into focused second-level subdomains (`project-files/{vm-files,tasks,backups,launcher,integrations}`, `machines/{creation,images,inspector,preparation,terminal,volumes}`, `codex/{terminal,manager}`, `github-review/{inbox,candidates,settings}`, `cloudflare/{publishing,setup}`) while keeping top-level `definition.ts` and root entry `.css` stable for `app/registry.ts` and `app/styles.css`.
4. **Shared polling & terminal primitives**: Reuse `PollingStore` (`shared/api/polling-store.ts`), `usePollingResource` (`shared/api/usePollingResource.ts`), `useVisiblePoller` (`shared/api/useVisiblePoller.ts`), `TERMINAL_THEME` (`shared/terminal/shell-terminal.ts`), and `enqueueChunkedBytes` / buffer constants (`shared/terminal/ws-buffers.ts`). Keep bespoke hooks (`useVMFileObserver`, `useDesktopSession`) only when managing domain-specific `ResizeObserver` surface gating or `visibilityState === 'hidden'` layout flushing.
5. **`packages/nextstep` modularization**: Preserve the generic Nextstep boundary (no dashboard imports or AXV app IDs) and keep backwards-compatible barrel exports (`model.ts` over `geometry.ts` + `layout.ts`; `PixelIcon.tsx` re-exported from `controls.tsx` and `index.ts`; `layout-state.ts` + `useDesktopOverlays.ts`). When splitting `styles.css` into `styles/*.css` partials, keep exact `@import` ordering and verify pixel equality with `pnpm run test:e2e --project=chromium tests/desktop.spec.ts tests/visual.spec.ts`.
6. **File-size & package guardrails**: Maintain file ceilings (`<= 600` LOC Go non-test, `<= 600` LOC TS/TSX non-test, `<= 550` LOC CSS, `<= 700` LOC scripts non-test, `<= 1000` LOC `tests/` E2E files) with `OVERSIZED_FILE_ALLOWLIST = {}`, and Go package ceilings (`<= 12` non-test `.go` files per package under `apps/server`) with `OVERSIZED_GO_PACKAGE_ALLOWLIST = {}`. When splitting CSS files, keep `@import` rules first and preserve exact top-to-bottom rule order.
7. Ensure scrollable forms pin primary action bars (`position: sticky; bottom: 0;`) with `scrollbar-gutter: stable` and verify visibility at standard/compact viewports (e.g. `1096×760`).
8. Avoid wildcard dependency imports (keep curated language/asset loaders like `apps/dashboard/src/shared/code-editor/languages.ts`).
9. Run `make check` (`format-check check-docs check-arch typecheck lint`) and `pnpm run test` to catch boundary violations, unused helpers, hook dependency issues, and regressions.

## 4. Reorganizing scripts and keeping doc references green

1. Keep `scripts/install.sh` at top level to preserve published `curl | sh` URLs; organize all other scripts under `scripts/{lib,build,ci,release,verify}/`.
2. When moving scripts, update every reference across:
   - `Makefile`, `package.json`, `.github/workflows/`
   - `apps/dashboard/vite.config.ts`, `vitest.config.ts`
   - Relative imports and repo-root path calculations (`dirname(...)` depth) inside moved scripts and their `*.test.mjs` files
   - `AGENTS.md`, `docs/`, and `images/guest/README.md`
3. Verify zero broken links or code references with `make format-check check-docs` and `pnpm run test`.

## 5. Extending automated architecture guardrails

1. Add static boundary checks to `scripts/ci/check-architecture.mjs` (enforced by `make check-arch`, `make check`, `make lint`, and CI) whenever a manual rule keeps regressing (currently enforces: host/guest decoupling including `internal/guest/internal/...`, `internal/platform/*` leaf package isolation, `<= 12` non-test `.go` files per Go package, nextstep/dashboard decoupling, `platform/httpx.WriteJSON`/`WriteError` usage, curated CodeMirror imports, `scripts/` layout, no tmux `kill-server`/`-g`, strict `app -> features -> shared` dashboard layering with zero cross-feature imports, acyclic `shared/domains/*`, and LOC ceilings of `600` Go / `600` TS-TSX / `550` CSS / `700` scripts / `1000` `tests/`).
2. Add isolated temporary-repository unit tests in `scripts/ci/check-architecture.test.mjs`. Pass `{ oversizedAllowlist }` / `{ oversizedGoPackageAllowlist }` test overrides when testing allowlist cap/stale-entry failures so tests keep passing with empty production allowlists.
