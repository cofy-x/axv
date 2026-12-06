# Working on AXV

AXV is a personal cloud workstation for VM management and coding-agent sessions. Keep application changes in this repository unless explicitly requested otherwise.

## Repository layout and context

- `apps/dashboard`: React browser desktop and feature views.
- `apps/server`: Go desktop service, Codex runner, compute host controller, guest service and CLI.
- `packages/nextstep`: Generic NEXTSTEP / Window Maker desktop shell (no dashboard imports or AXV app IDs).
- `images/guest`, `recipes`, `scripts`, `tests`: Guest image builders, optional VM/service recipes, scripts (`scripts/install.sh` at top level for published curl URLs; all others under `scripts/{lib,build,ci,release,verify}/`), and Playwright E2E suites.

Before editing, follow the [context workflow](docs/README.md#choose-context) to pick the single owning document, implementation entry points and required checks. Limit reading to the affected boundaries.

## Repository rules

- Use **AXV** for the product and `axv` for executable and project identifiers ([product identity](docs/product.md#identity)). Preserve `packages/nextstep`, `@cofy-x/axv-nextstep` and existing internal identifiers; do not rename them solely for branding.
- Update facts in their [owning document](docs/README.md#content-ownership); link instead of copying. Replace obsolete text in place rather than appending caveats, and do not mirror code constants, struct fields or UI button copy already enforced by tests. Keep reading paths and maintenance rules in the map.
- Use pinned toolchains; keep `.go-version`, `.node-version`, `.nvmrc`, `package.json`, `go.work`, Go module files, README and lockfiles consistent when upgrading.
- Use English in code, comments and the default interface. Draw original generic assets; record third-party sources and licenses before reuse.
- Review current provider documentation when implementing authentication or agent protocols.

## Preserve ownership and user state

- **Composition and desktop:** Preserve feature ownership, the generic Nextstep boundary and Window Maker interactions. Keep mounted window identity stable and hidden content unable to receive input or focus. Follow [desktop](docs/desktop.md) and [design](docs/design.md) for menus, shared controls and layout persistence.
- **Execution and Codex:** Workspaces, projects, targets, conversations and runs are distinct. Codex disconnect detaches; End addresses the exact run. Never redirect old commands to a newer run or substitute a fresh conversation for missing history. Follow [lifetime boundaries](docs/architecture.md#codex-attachment-and-process-lifetime) and [Codex ownership](docs/codex.md).
- **Host ownership:** Preserve recorded tmux routing, user configuration and unrelated sessions. Never change global tmux options/environment or use `kill-server` in application code. Host projects and provider-owned history/configuration are outside AXV-owned store resets.
- **VM project edits and tasks:** Save explicit snapshots; preserve newer typing, original environment binding, hash checks and failed writes as dirty state. Draft replacement, conflict rebasing and environment rebinding require an explicit user choice. See [VM project files](docs/usage.md#project-files) and [VM architecture](docs/vm-platform.md#vm-projects).
- **Extensions and GitHub Review:** Installed extensions stay in opaque sandbox origins with private app data only ([Extensions API](docs/api/extensions.md)). GitHub Review keeps its own `reviews.sqlite`, local candidate drafts and dedicated VM test bindings ([GitHub Review API](docs/api/github-review.md)).
- **Persistence:** AXV has no stable release: consolidate the current experimental baseline in `data/axv.sqlite` (extensions share it via `extensions.OpenShared`) instead of adding compatibility paths for obsolete development data, while keeping offline `preparation/preparation.sqlite`, independent `compute/compute.sqlite`, and isolated `data/github-review/reviews.sqlite` separate. Stop affected writers and runs before an explicit reset of their AXV-owned store. Never silently reset invalid databases or unknown layouts; seed only on initial creation. Follow the [baseline policy](docs/storage.md#desktop-database-baseline).
- **Access and remote transports:** Host-directory metadata and target-scoped project-file access have separate contracts. Preserve [local access checks](docs/api/README.md#access-and-identity-boundaries); remote setup, VM preparation and extension administration stay machine-local, and remote transports (Tailscale, Cloudflare) enforce explicit owner authorization and isolated browser origins for published services.

## Engineering conventions

- **Go HTTP & server lifecycle:** Use `apps/server/internal/httpx` (`WriteJSON`, `WriteError`, `DecodeJSON` with `DecodeOptions` and semantic `ErrContentType`/`ErrBodyTooLarge`/`ErrInvalidJSON` errors) instead of per-package JSON helpers. Keep remote route ACLs declarative in `apps/server/internal/server/remote_policy.go` (default-deny for unmatched `/api/*` and `/v1/*`). Register startup resources on `lifecycleStack` in `apps/server/internal/server/server.go` so teardown runs in reverse acquisition order.
- **CLI & host/guest boundaries:** Keep `cmd/server`, `internal/cli`, and `internal/server` decoupled from the `internal/guest` runtime (importing shared contracts under `internal/guest/{protocol,sshkey,image}` is allowed; build the standalone Linux guest agent from `cmd/guest`). Keep `internal/cli/cli.go` focused on root command wiring and split domains into focused files (`serve.go`, `host.go`, `daemon.go`, etc.). Keep remote access management under `axv remote` (`tailscale`, `cloudflare`) and hide platform-inapplicable flags or subcommands with build tags rather than runtime errors.
- **Dashboard modularity, shared primitives & ceilings:** Enforce strict unidirectional layering (`app -> features -> shared -> @cofy-x/axv-nextstep`) with zero cross-feature imports and no `features -> app` or `shared -> {features,app}` imports. Place cross-feature API clients, stores, and domain contracts under `apps/dashboard/src/shared/domains/{projects,machines,codex}/` (keeping domain dependencies acyclic) and cross-feature window launchers in `apps/dashboard/src/shared/desktop/app-launchers.ts`. Organize complex features into focused subdomain directories (`editor/`, `tasks/`, `terminal/`, `manager/`, `inbox/`, etc.) while keeping top-level `definition.ts` and entry `.css` files at each feature's root, and decompose oversized views into `*Form`, `*Section`, `*Table`, `*Pane`, and `use*` hooks. Reuse shared primitives (`shared/api/{polling-store,usePollingResource,useVisiblePoller}`, `shared/terminal/{shell-terminal,ws-buffers}`) instead of feature-local `SerialPoller` or chunked WebSocket copies. Respect `make check-arch` ceilings (`<= 650` LOC for Go, `<= 600` LOC for TS/TSX, `<= 550` LOC for CSS with `OVERSIZED_FILE_ALLOWLIST = {}`). Pin primary submit/review actions in a sticky bottom bar inside scrollable forms at standard and narrow desktop viewports.
- **Bundle budgets, CI workflows & platform copy:** Import curated dependency subsets explicitly (e.g., `apps/dashboard/src/shared/code-editor/languages.ts`) rather than wildcard packs like `@codemirror/language-data`. Pin all GitHub Actions references to full commit SHAs and keep E2E matrix shard counts aligned between `scripts/ci/ci-changes.mjs` and `.github/workflows/ci.yml`. Never hardcode Linux-only runtime names (e.g., "Firecracker") in cross-platform UI copy.
- **Install & build alignment:** Keep `make install` default destination aligned with `scripts/install.sh` (`~/.local/bin/axv`), honoring only explicit `BINDIR` / `GOBIN` environment variables (never silently redirecting via `go env GOBIN`). Strip production binaries (`-s -w`) and embed git version metadata automatically.

## Verify and finish

- Use Prettier and shared ESLint rules, correct Hook dependencies and visible asynchronous errors.
- Run `make check` (runs `format-check`, `check-docs`, `check-arch`, `typecheck`, and `lint`) alongside the required checks in the [verification matrix](docs/development.md#verification) (plus [acceptance](docs/acceptance.md) when live, device or native VM checks apply). Report results and any unavailable checks; never hide failures or suppress checks.
- Use documented launchers and this checkout's `.data/test` for generated test executables, fixtures and scratch profiles (`AXV_TEST_TMPDIR` overrides it). Use `make test-go` / `scripts/ci/test-go.mjs`; configure local `TMPDIR` and `GOTMPDIR` for ad hoc helpers. Follow [test isolation](docs/development.md#test-isolation-and-diagnostics) for short socket paths, cleanup and unexpected process kills; do not bypass security controls.
- Do not commit dependencies, build outputs, databases, uploads, screenshots, coverage, traces or browser reports.
