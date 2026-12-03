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

1. **JSON responses**: Replace package-local JSON/error helpers with `apps/server/internal/httpx` (`WriteJSON`, `WriteError`). Note that `httpx.WriteJSON` sets `Content-Type: application/json; charset=utf-8` — update strict test assertions to check `strings.HasPrefix(..., "application/json")`.
2. **Teardown ordering**: Register resources created during server boot via `lifecycleStack` in `apps/server/internal/server/server.go` instead of scattered `defer` closures.
3. **Platform-specific CLI surfaces**: Use Go build tags (`*_linux.go`, `*_darwin.go`) to hide platform-inapplicable subcommands and flags from `--help` instead of exposing dead flags.
4. **Remote CLI grouping**: Keep remote transport subcommands under `axv remote` (`tailscale`, `cloudflare`) and update `scripts/verify/smoke-production.mjs` if CLI invocations change.
5. **Host/Guest decoupling**: Never import `internal/guest` from `cmd/axv`; keep the guest agent standalone in `cmd/guest`.

## 3. Decomposing large React dashboard views (>500 LOC)

1. Split pure UI sections into co-located presentational components (`*Form.tsx`, `*Section.tsx`, `*Table.tsx`, `*Pane.tsx`) and isolate command/state orchestration into custom hooks (`use*.ts`).
2. Preserve `packages/nextstep` boundary (no dashboard imports or AXV app IDs in `packages/nextstep`) and stable mounted window identity.
3. Ensure scrollable forms pin primary action bars (`position: sticky; bottom: 0;`) with `scrollbar-gutter: stable` and verify visibility at standard/compact viewports (e.g. `1096×760`).
4. Avoid wildcard dependency imports (keep curated language/asset loaders like `apps/dashboard/src/shared/code-editor/languages.ts`).
5. Run `make typecheck lint` (`eslint . --max-warnings 0`) and `pnpm run test` to catch unused helpers, hook dependency issues, and regressions.

## 4. Reorganizing scripts and keeping doc references green

1. Keep `scripts/install.sh` at top level to preserve published `curl | sh` URLs; organize all other scripts under `scripts/{lib,build,ci,release,verify}/`.
2. When moving scripts, update every reference across:
   - `Makefile`, `package.json`, `.github/workflows/`
   - `apps/dashboard/vite.config.ts`, `vitest.config.ts`
   - Relative imports and repo-root path calculations (`dirname(...)` depth) inside moved scripts and their `*.test.mjs` files
   - `AGENTS.md`, `docs/`, and `images/guest/README.md`
3. Verify zero broken links or code references with `make format-check check-docs` and `pnpm run test`.
