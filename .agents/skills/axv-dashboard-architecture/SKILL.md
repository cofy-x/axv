---
name: axv-dashboard-architecture
description: >-
  Quick-reference architectural guide for developing features and shared modules in apps/dashboard. Use when adding or modifying dashboard views, hooks, shared domain clients, cross-feature window launchers, CSS partials, or lazy-loaded windows.
---

# AXV Dashboard Architecture Guide

## 1. Strict Unidirectional Layering

All non-test files in `apps/dashboard/src` follow one-way dependencies enforced by `make check-arch` (`scripts/ci/check-architecture.mjs`):

```text
app/  ──▶  features/<name>/  ──▶  shared/  ──▶  @cofy-x/axv-nextstep
```

- **Zero cross-feature imports**: Never import `.ts`, `.tsx`, or `.css` files from another `features/<other>/` directory.
- **No reverse imports**: `features/` must never import `app/`, and `shared/` must never import `features/` or `app/`.
- **Acyclic shared domains**: Modules under `shared/domains/*` (`projects`, `machines`, `codex`, `github-review`) must form a strict DAG (`machines -> projects`; `codex`, `projects`, and `github-review` have no domain siblings as dependencies).

## 2. Where to Place New Code

| Code type | Place here | Rules |
| --- | --- | --- |
| Feature UI, feature hooks, feature-only API/CSS | `apps/dashboard/src/features/<feature>/` | Keep top-level `definition.ts` and root entry `.css` at `<feature>/` root. |
| Cross-feature API clients, stores, pure domain contracts | `apps/dashboard/src/shared/domains/{projects,machines,codex,github-review}/` | Only pure TS/TSX context/clients/helpers; never pull feature UI views into `shared/`. |
| Cross-feature window launchers (`open*`) & attention context | `apps/dashboard/src/shared/desktop/{app-launchers,attention,DesktopAttentionContext}.*` | Must stay lightweight: never import `.tsx` views or `features/*/definition.ts` (protects startup bundle budget). |
| Reusable infra (HTTP, polling, terminal, editor, markdown, dialogs) | `apps/dashboard/src/shared/{api,terminal,code-editor,markdown,desktop,drafts,styles}/` | Generic, feature-agnostic primitives. |

## 3. Core Feature Subdomain Map

Large features are organized into second-level subdomains while preserving root `definition.ts` and root CSS entries:

- `features/project-files/`: `vm-files/`, `tasks/`, `backups/`, `launcher/`, `integrations/`
- `features/machines/`: `creation/`, `images/`, `inspector/`, `preparation/`, `terminal/`, `volumes/`
- `features/codex/`: `terminal/`, `manager/`
- `features/github-review/`: `inbox/`, `candidates/`, `settings/`
- `features/cloudflare/`: `publishing/`, `setup/`

When moving lazy-loaded entry components (`CodexTerminal.tsx`, `GuestTerminalApp.tsx`, `VMProjectFiles.tsx`, `VMProjectTasks.tsx`, etc.), update hardcoded production module IDs in `tests/desktop/feature-loading.spec.ts` and `tests/project-files/project-files.spec.ts`, and update any links in `docs/`.

## 4. Size Ceilings, CSS Cascade & Bundle Budget

- **Line ceilings**: Follow `AGENTS.md` and `scripts/ci/check-architecture.mjs` (enforced by `make check-arch` with empty allowlists).
- **CSS cascade discipline**: Keep `@import` lines at the top of root feature CSS files before any CSS rules, and preserve top-to-bottom rule order when splitting stylesheets.
- **Node-env Vitest**: `vitest.config.ts` includes `apps/**/*.test.ts` (not `.test.tsx`) in Node environment without DOM; extract pure logic or controllers into `.ts` helpers for unit testing.
- **Startup bundle budget**: `apps/dashboard/vite.config.ts` validates against `scripts/build/dashboard-bundle-budget.json`. Keep feature components wrapped with `deferWindow` at module scope in `definition.ts` / feature shells.

## 5. Fast Verification Workflow

Run all Node/Make commands with the pinned Node version from `.node-version`:

```sh
# 1. One-command static preflight (format, docs, arch, tsc, go vet, eslint)
fnm exec --using="$(cat .node-version)" -- make check

# 2. Unit & architecture tests + production bundle budget check
fnm exec --using="$(cat .node-version)" -- pnpm run test
fnm exec --using="$(cat .node-version)" -- pnpm run build

# 3. Targeted Chromium E2E checks (desktop, visual, lazy chunk loading)
fnm exec --using="$(cat .node-version)" -- pnpm run test:e2e --project=chromium \
  tests/desktop/desktop.spec.ts tests/desktop/visual.spec.ts tests/desktop/feature-loading.spec.ts
```
