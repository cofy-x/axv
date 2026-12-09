---
name: axv-fullstack-api
description: >-
  End-to-end feature implementation checklist across the Go HTTP server, remote access policy, SQLite persistence, shared dashboard domains, polling primitives, API documentation, and verification in AXV.
---

# AXV Full-Stack API & Feature Guide

## 1. Go Server HTTP & Lifecycle Checklist

- **Shared JSON & error helpers (`apps/server/internal/platform/httpx`)**: Use `httpx.WriteJSON`, `httpx.WriteError`, and `httpx.DecodeJSON` with explicit `DecodeOptions` (`MaxBytes`, `ErrContentType`, `ErrBodyTooLarge`, `ErrInvalidJSON`) instead of writing `json.NewEncoder(w).Encode(...)` in feature packages (enforced by `make check-arch`). Reserve custom decoders strictly for exact-key/null invariants (`extensions/manifest.go`, `guest/internal/projectfs/write.go`, `compute/httpapi/projects.go`).
- **Local access checks (`apps/server/internal/platform/httpaccess`)**: Require loopback peers, valid `Host`, and exact `Origin` matching for mutations and WebSocket upgrades; never honor forwarded headers as trust roots.
- **Declarative remote ACLs (`apps/server/internal/server/remote_policy.go`)**: Add new `/api/*` or `/v1/*` routes explicitly to `evaluateRemoteAccess` (unmatched routes default-deny on Tailscale/Cloudflare). Keep machine-local administration (account connections, remote setup, VM preparation, extension management) loopback-only.
- **Reverse-order startup teardown (`apps/server/internal/server/server.go`)**: Register newly acquired resources on `lifecycleStack` so shutdown tears down services cleanly in reverse order.
- **File size, package ceiling & host/guest isolation**: Keep all non-test `.go` files `<= 600` LOC and every Go package under `apps/server` `<= 12` non-test `.go` files, keep `internal/platform/*` leaf utilities free of non-platform `internal/*` imports, and keep `cmd/server`, `internal/cli`, and `internal/server` decoupled from `internal/guest` and `internal/guest/internal/...` (only shared `internal/guest/{protocol,sshkey,image}` contracts may be imported).

## 2. Persistence Boundaries

- **Desktop shared baseline (`data/axv.sqlite`)**: Owned by `apps/server/internal/storage` (`AXV<N>` marker); `extensions` shares the same DB via `extensions.OpenShared(store.DB())`. Never add legacy upgrade shims for experimental formats, and never silently reset incompatible databases.
- **Isolated domain stores**: Keep `preparation/preparation.sqlite`, `compute/compute.sqlite`, and `data/github-review/reviews.sqlite` independent; stop affected writers before resetting any AXV-owned store.

## 3. Dashboard Client, Polling & UI Wiring

- **Strict unidirectional layering (`app -> features -> shared -> @cofy-x/axv-nextstep`)**:
  - Cross-feature types, stores, and API clients go in `apps/dashboard/src/shared/domains/{projects,machines,codex}/` (keep domain imports strictly acyclic: `machines -> projects` only).
  - Cross-feature window launchers belong in `apps/dashboard/src/shared/desktop/app-launchers.ts` (never import `.tsx` views or `features/*/definition.ts`).
  - Feature-local UI, hooks, and CSS live in `apps/dashboard/src/features/<feature>/` (`<= 600` LOC per `.ts`/`.tsx`, `<= 550` LOC per `.css`, zero cross-feature imports).
- **Shared primitives**: Reuse `PollingStore` (`shared/api/polling-store.ts`), `usePollingResource` (`shared/api/usePollingResource.ts`), `useVisiblePoller` (`shared/api/useVisiblePoller.ts`), and shared terminal buffers instead of feature-local pollers.
- **Sticky form actions**: Pin primary submit/review actions with `position: sticky; bottom: 0;` and `scrollbar-gutter: stable` inside scrollable forms.

## 4. Documentation & End-to-End Verification

1. Update or add the owning route/error/retry contract in `docs/api/<feature>.md` (and link from `docs/api/README.md` without duplicating facts across docs).
2. Add unit tests for Go validation/ACL/DB behavior (`apps/server/internal/.../*_test.go`) and pure TypeScript state helpers (`*.test.ts`).
3. Add or extend focused Playwright tests (`tests/*.spec.ts`, `<= 1,000` LOC).
4. Run the full verification flow with `.node-version`:

```sh
fnm exec --using="$(cat .node-version)" -- make format
fnm exec --using="$(cat .node-version)" -- make check
fnm exec --using="$(cat .node-version)" -- pnpm run test
fnm exec --using="$(cat .node-version)" -- make test-go
fnm exec --using="$(cat .node-version)" -- node scripts/ci/test-e2e.mjs --project=chromium <spec>
```
