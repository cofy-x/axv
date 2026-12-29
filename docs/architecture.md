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
    Desktop --> Workflows["Workflows<br/>(workflows.sqlite)"]
    Workflows --> Agents["Structured Codex and host checks"]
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
| Host workflow | Desktop service keeps scheduling independently of the browser. | Completed transitions resume from the committed cursor. A reserved or running attempt requires explicit recovery. |
| In-VM Codex | Detaches; guest `tmux` runner stays alive | Reattach while the VM/guest survives; credentials stay on host via zero-credential LLM proxy. |
| Guest Terminal | Detaches; guest shell stays alive | Reattach the same terminal while the guest-service instance survives. |
| VM project task | Detaches; accepted receipts & logs persist | Inspect the original Attempt after controller restart; VM/guest loss marks it interrupted without auto-replay. |
| Local guest SSH | Closes the SSH connection | Standard OpenSSH lifetime; no AXV terminal replay. |

Desktop shutdown closes browser connections and Host Terminal shells, while independent Codex runners, VMs, and retained project volumes survive.

## Workflow execution

The [Workflows](workflows.md) domain owns definition validation, bounded scheduling, prompt composition, structured execution and durable transitions. Dashboard windows read snapshots and request changes. Scheduled work never requires a browser heartbeat. A profile lock serializes schedulers. A transaction admits one request ID and claims the host root's device and inode. A second check rejects overlapping parent and child directories. Independent runs use a bounded worker pool and each run advances sequentially.

A worker validates the project, checks the baseline and commits an attempt with its rendered prompt **before** launch. A process guard inherits the attempt lock and monitors a pipe from the desktop. On desktop loss the guard terminates its foreground process group. User cancellation addresses that same owned group. Recovery never signals a stored PID. An interrupted attempt retains project ownership until an owner inspects the state and the execution lock is free.

In a fixed cycle the initial selection runs once. Implementation owns a retained provider thread. Verification, review and retrospective use separate read-only contexts. Authorized refinement resumes the writer before another independent check. The checkpoint, next topic and handoff reuse that iteration's writer in read-only mode. Only the service can make an explicitly authorized local Git commit. The reserved attempt spans the Git update so a crash cannot trigger automatic replay.

Successful completion commits the result and cursor together. The next dispatch rechecks measured state. At an iteration boundary the worker validates referenced outputs, records the handoff and any authorized prompt revision, then advances only while budget and continuation conditions permit. Restart resumes between committed stages or iterations. A reservation, missing completion proof or conflicting baseline enters recovery. See [structured Codex execution](codex.md#structured-workflow-execution) and [storage](storage.md#workflow-records).

## Startup, polling, and shared primitives

- **Startup independence:** Desktop readiness never waits on VM probes or remote transport login. `app/launch` captures an immutable launch snapshot (`launchId`, allowlisted env, pinned binary copies in `AXV_HOME/bin`) separate from mutable compute/remote config and per-process `instanceId`.
- **Foreground vs daemon:** Background supervision uses macOS `launchd` or Linux systemd user units. Foreground shutdown stops only the host child that invocation started.
- **Browser polling:** Shared polling primitives coalesce overlapping refreshes, pause off-screen when configured, and use `isCurrent` to ignore stale responses.
- **Transport authority:** `platform/httpaccess` enforces loopback/Host/Origin rules; Tailscale (`tailnet/access`) and Cloudflare (`cloudflare/access`) inject verified owner authority without trusting forwarded headers or turning remote clients into local users. See [access boundaries](api/README.md#access-and-identity-boundaries).
