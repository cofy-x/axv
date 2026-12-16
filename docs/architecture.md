# AXV architecture

High-level component boundaries, process lifetimes, and cross-cutting invariants. See [documentation map](README.md) for feature references and [API & access boundaries](api/README.md) for transport contracts.

## System overview

```mermaid
flowchart TB
    subgraph Browser["Browser (single React tree)"]
        direction LR
        Dashboard["Dashboard<br/>app, features, shared"]
        Nextstep["@cofy-x/axv-nextstep<br/>generic desktop shell"]
        Dashboard --> Nextstep
    end
    Browser -->|HTTP / WS| Desktop["Desktop service (Go)"]
    Desktop --> DB[(axv.sqlite)]
    Desktop --> Reviews["GitHub Review<br/>(reviews.sqlite)"]
    Desktop --> Notify["Notifications<br/>(notifications/state.json)"]
    Desktop --> Prep["VM Preparation<br/>(preparation.sqlite)"]
    Desktop --> Shell["Host shells (ephemeral)"]
    Desktop -->|tmux attach| Codex["Host Codex runners"]
    Desktop -->|private Unix socket| Host["axv host (compute controller)"]
    CLI["axv vm / SSH CLI"] -->|private Unix socket| Host
    Host --> ComputeDB[(compute.sqlite)]
    Host --> VM["Lima / Firecracker VMs<br/>(axv-guest + project volumes)"]
```

## Module boundaries

Dependency rules are enforced automatically by `make check-arch`:

- **Frontend (`apps/dashboard/src`):** Strict `app -> features -> shared` layering. Features never import `app/` or peer features; cross-feature window openers live in `shared/desktop/app-launchers.ts`.
- **Desktop shell (`packages/nextstep`):** Strictly generic desktop controls, windows, workspaces, Dock, and menus. Zero dashboard imports, AXV app IDs, or API calls.
- **Backend (`apps/server/internal`):** `server` composes feature managers and HTTP adapters; domain services own validation/state; `platform/*` holds leaf utilities (`atomicfile`, `filelock`, `httpaccess`, `httpx`, `jsonfile`, `nativepty`, `sqlitemigrate`, `sshstream`, `wspty`) with no feature dependencies.
- **Host vs Guest (`compute/*` vs `guest/*`):** Desktop gateway and `axv vm` CLI share the private host Unix socket contract. Guest internals (`guest/internal/*`) cannot be imported by host packages; host and guest share only protocol/image contracts.

## Identity and process lifetimes

Desktop workspaces, host directories, VM projects/volumes, provider conversations, and runs have separate identities. Changing a view never retargets live work.

| Surface | Browser disconnect / window close | Recovery boundary |
| --- | --- | --- |
| Host Terminal | Ends the shell immediately | Reopening starts a fresh shell. |
| Host Codex | Detaches; `tmux` runner stays alive | Reattach the exact `(sessionId, runId)`, or explicitly continue verified history in a new run. |
| In-VM Codex | Detaches; guest `tmux` runner stays alive | Reattach while the VM/guest survives; credentials stay on host via zero-credential LLM proxy. |
| Guest Terminal | Detaches; guest shell stays alive | Reattach the same terminal while the guest-service instance survives. |
| VM project task | Detaches; accepted receipts & logs persist | Inspect the original Attempt after controller restart; VM/guest loss marks it interrupted without auto-replay. |
| Local guest SSH | Closes the SSH connection | Standard OpenSSH lifetime; no AXV terminal replay. |

Desktop shutdown closes browser connections and Host Terminal shells, while independent Codex runners, VMs, and retained project volumes survive.

## Startup, polling, and shared primitives

- **Startup independence:** Desktop readiness never waits on VM probes or remote transport login. `app/launch` captures an immutable launch snapshot (`launchId`, allowlisted env, pinned binary copies in `AXV_HOME/bin`) separate from mutable compute/remote config and per-process `instanceId`.
- **Foreground vs daemon:** Background supervision uses macOS `launchd` or Linux systemd user units. Foreground shutdown stops only the host child that invocation started.
- **Browser polling:** Shared polling primitives (`shared/api/polling-store.ts`, `polling-task.ts`, `useVisiblePoller.ts`) coalesce overlapping refreshes, pause off-screen when configured, and guard against stale late replies (`isCurrent`).
- **Transport authority:** `platform/httpaccess` enforces loopback/Host/Origin rules; Tailscale (`tailnet/access`) and Cloudflare (`cloudflare/access`) inject verified owner authority without trusting forwarded headers or turning remote clients into local users. See [access boundaries](api/README.md#access-and-identity-boundaries).
