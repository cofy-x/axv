# Working on AXV

Personal cloud workstation for VM management and coding-agent sessions.

## Layout

- `apps/dashboard`: React browser desktop and feature views
- `apps/server`: Go desktop service, Codex runner, compute host controller, guest service and CLI
- `packages/nextstep`: Generic NEXTSTEP / Window Maker desktop shell
- `scripts`, `tests`: Build/CI/verification scripts and Playwright E2E suites

## Docs

- Read [docs/README.md](docs/README.md) before changing storage, auth, VM, or agent lifecycles.
- Keep docs focused on usage and cross-cutting invariants; do not add per-file maps, internal HTTP field/error catalogs, hardcoded minor versions, or branch audit logs.

## Verify and finish

```sh
fnm exec --using="$(cat .node-version)" -- make check
fnm exec --using="$(cat .node-version)" -- pnpm run test
fnm exec --using="$(cat .node-version)" -- make test-go
fnm exec --using="$(cat .node-version)" -- pnpm run build
```
