# AXV architecture

AXV combines a React browser desktop, a Go desktop service, independent Codex runners and a local VM host with Linux guest services. This overview owns dependency, identity and cross-service lifetime boundaries. Feature mechanisms and source maps belong to the references in the [task map](README.md#read-by-task); current availability belongs to [Project status](../README.md#project-status).

## Ownership and dependencies

```mermaid
flowchart TB
    subgraph Browser["Browser: one React tree"]
        direction LR
        Dashboard["Dashboard<br/>app, features and filesystem"]
        Desktop["Nextstep<br/>generic desktop and controls"]
        Dashboard --> Desktop
    end
    Browser -->|HTTP / WebSocket| API["Desktop service"]
    API --> State[(axv.sqlite)]
    API --> NotificationStore[(notifications/state.json)]
    API --> Reviews["GitHub Review worker"]
    Reviews --> ReviewStore[(github-review/reviews.sqlite)]
    API --> Preparation[(preparation.sqlite)]
    API --> Shell["Ephemeral host shells"]
    API -->|attach and control| Codex["tmux<br/>independent Codex runners"]
    API -->|private Unix socket| Host["axv host<br/>compute controller"]
    Reviews -->|pinned test task and receipt| Host
    CLI["axv vm<br/>local CLI and OpenSSH"] -->|private Unix socket| Host
    Host --> Compute[(compute.sqlite)]
    Host --> Providers["Lima / VZ<br/>Firecracker / KVM"]
    Providers --> VM["Linux VMs<br/>guest service and project volumes"]
```

| Boundary | Entry point and dependency rule |
| --- | --- |
| Browser composition | [`app/App.tsx`](../apps/dashboard/src/app/App.tsx) connects providers, desktop callbacks and the [feature registry](../apps/dashboard/src/app/registry.ts). Features follow strict `app -> features -> shared` layering with zero cross-feature imports; they own their definitions, views, styles and commands and never import `app/`. |
| Generic desktop | [`packages/nextstep`](../packages/nextstep/src) owns windows, workspaces, Dock, workspace shortcuts and menus through host callbacks and `AppDefinition` capabilities. It has no dashboard imports, hard-coded AXV app IDs or application-data access. [Desktop architecture](desktop.md) owns integration and mounted-window behavior. |
| Desktop HTTP composition | [`server.go`](../apps/server/internal/server/server.go) composes feature managers and route adapters. Adapters own transport and access checks; domain services and stores own validation and state. The [API implementation map](api/README.md#find-the-implementation) locates each boundary. |
| Desktop state and installed applications | [Storage](storage.md) owns desktop SQLite transactions, client identity and host project registration. [Installed applications](api/extensions.md) use a separate store and sandbox broker. |
| Host work | [`terminal`](../apps/server/internal/terminal) owns connection-bound shells; [`codex`](../apps/server/internal/codex) controls independent runners. Shared [`hostdir`](../apps/server/internal/hostdir) validation and [`projectfiles`](../apps/server/internal/projectfiles) access do not depend on Codex lifecycle. See [Terminal](desktop.md#terminal-sessions), [Codex](codex.md) and [project files](api/project-files.md). |
| Compute and guest | [`compute/host`](../apps/server/internal/compute/host) composes the controller, private API and provider drivers against shared `compute` contracts. Desktop gateway and CLI clients use the same verified local host boundary; [`guest`](../apps/server/internal/guest) executes inside VMs. [VM architecture](vm-platform.md) owns preparation, execution and retained projects. |
| Work notifications | [`notifications`](../apps/server/internal/notifications) owns the desktop outbox and private adapter configuration. Independent Codex runners and the compute owner retain sanitized producer journals; feature-neutral [`notifications/event`](../apps/server/internal/notifications/event) carries exact identities. Observation never controls execution. [Notifications](api/notifications.md) owns checkpoints, gaps, delivery and read-only links. |
| GitHub Review | [`githubreview`](../apps/server/internal/githubreview) owns account attachment, PR discovery, the review queue, immutable review inputs and local candidate comments. It captures the author’s PR description at review time, records GitHub check associations and observed checkouts, and selects repository quick tests using the reviewed diff and its head tree. Each executed test retains its Compute Task. Local finding decisions retain evidence across revisions. A confirmed assertion can run on the diff merge base and PR head in the same VM boot, with both original Compute receipts linked to its candidate. [GitHub Review](api/github-review.md) owns the local routes and job states. |
| Startup | [`cli`](../apps/server/internal/cli) owns parsing and I/O; [`app`](../apps/server/internal/app) composes desktop, host activation and preparation. [`profile`](../apps/server/internal/profile) storage and [`app/launch`](../apps/server/internal/app/launch) verification remain independent of service execution. [Startup](startup.md) owns configuration and supervision. |
| Remote access and project services | [Tailscale](api/tailscale.md) and [Cloudflare](api/cloudflare.md) add authenticated desktop listeners sharing existing feature managers. [Local previews](api/project-previews.md) and [Cloudflare publications](api/cloudflare.md#published-project-services) capture exact project targets and use separate browser origins. Shared [access rules](api/README.md#access-and-identity-boundaries) constrain every transport. |

Desktop workspaces, host project paths, VM projects/volumes, provider conversations and process runs have separate identities. Changing a window or selection never retargets existing work. Host files live on the host and VM project files stay on retained volumes.

## State ownership

Each owner controls its transitions and side effects. Independent dimensions remain separate: a running VM may have an unavailable guest, a completed Codex turn may have a live process, and a successful project-file save may leave newer typing dirty. Browser loading or connection state does not establish the outcome of durable work. Follow the owning reference before changing a transition or consolidating its representation.

| State family | Owner and transition boundary |
| --- | --- |
| Browser startup and identity | [Desktop persistence](desktop.md#persistent-layout-and-recovery) owns bootstrap, the browser client identity, the immutable database binding and replacement rejection. |
| Desktop interaction and presentation | [Desktop](desktop.md) owns application loading, window/workspace visibility, menus, dialogs, focus, pointer gestures, preferences and layout writes. [Design](design.md#interaction-conventions) owns interaction expectations. |
| Read observation | Feature stores own data freshness, last successful values, error presentation and target validation. The shared [serial poller](#shared-infrastructure) supplies reusable scheduling and cancellation. |
| Shared editor and rendering | [Shared infrastructure](#shared-infrastructure) owns editor/module loading, rendering failures, fallback text input and external text updates. Consuming features retain content and save/recovery decisions. |
| Project-file edits | [VM project files](usage.md#project-files) retain captured VM bindings, expected hashes, saves and local drafts. [Host project root access](storage.md#project-root-access) owns confined host reads. |
| Installed applications | [Extension lifecycle](api/extensions.md) owns catalog availability, installed versions, sandbox handshakes, private data saves and per-window recovery. |
| Terminal input and attachments | [Terminal](desktop.md#terminal-sessions) owns Host Terminal startup, readiness, byte queues and exit; [clipboard input](desktop.md#clipboard-input) captures one attachment generation. Codex and guest attachment/process lifetimes follow the comparison below. |
| Codex work | [Codex](codex.md) owns launch/continuation requests, exact runs, attachment retries, provider activity and approvals/input. Attachment, process and turn states have independent lifetimes. |
| VM preparation and resources | [VM architecture](vm-platform.md#state-and-operations) owns preparation plans/jobs, desired and observed machine state, guest readiness, operation phases, reservations, volumes and images. |
| VM projects | [VM projects](vm-platform.md#vm-projects) owns bindings, initialization, backups, GitHub observations and preview targets. [Persistent tasks](vm-platform.md#persistent-project-tasks) and [guest execution](vm-platform.md#guest-execution) own task attempts, cancellation and terminal recovery. |
| Work notifications | [Notifications](api/notifications.md) owns producer checkpoints, intake gaps, delivery receipts, browser registration and adapter retries. Observing or delivering an event does not control its source work. |
| Remote access and publishing | [Tailscale](api/tailscale.md) and [Cloudflare](api/cloudflare.md) own enablement, enrollment/configuration, authenticated connection lifetimes and withdrawal. Publication phases and cleanup belong to the captured publication receipt. |
| Service and artifact lifecycle | [Startup](startup.md) owns launch identity, activation, supervision, process locks, cache downloads and configuration publication. Readiness and resource ownership remain distinct. |

## Codex attachment and process lifetime

Codex windows attach to an exact session/run pair recorded before launch. Explicit continuation verifies the provider conversation and creates a new run; it never retargets an old window. Terminal surfaces deliberately have different lifetimes:

| Surface | Browser disconnect or window close | Recovery boundary |
| --- | --- | --- |
| [Host Terminal](desktop.md#terminal-sessions) | Ends its shell | Opening again starts a new shell. |
| [Host Codex](codex.md) | Detaches; the managed tmux run remains alive | Reattach the recorded run, or explicitly continue verified history in a new run. |
| [Guest Terminal](vm-platform.md#guest-execution) | Detaches; the guest shell remains alive | Reattach the same terminal while its guest-service instance survives. |
| [VM project task](vm-platform.md#persistent-project-tasks) | Detaches; accepted execution and receipts persist | Inspect the original Attempt after controller restart; guest executor/VM loss interrupts it without automatic replay. |
| [Local guest SSH](api/guest.md#ssh-access) | Client disconnect closes its SSH connection | Standard SSH session lifetime, with no AXV terminal replay or recovery. |

Desktop service shutdown closes its connections and Host Terminal shells, but does not terminate independent Codex runners or VMs. Detailed cleanup and recovery belong to the linked owners.

## VM operation

The desktop gateway and VM CLI use the same private Unix socket and verify host identity on new connections. The host commits intent, capacity reservations, dependency locks and a queued operation before provider work begins outside that transaction. Clients observe the operation until a final outcome; acceptance is not completion. CLI interruption stops waiting, while accepted work remains owned by the host. See [VM state and operations](vm-platform.md#state-and-operations) for replay and uncertainty, and the [Compute API](api/compute.md) for caller obligations.

## Startup and service ownership

Desktop readiness and launch identity are independent of mutable compute configuration. Preparation can publish a verified gateway binding without replacing the desktop. VM CLI commands activate the private host without initializing a desktop or its database.

Desktop and managed VM host jobs have independent supervision. Foreground shutdown stops only the host child that invocation started; reused services retain their ownership. Controller downtime pauses queued work and task expiry. Withdrawing a remote listener closes only its clients, following the lifetime table above.

[`app/launch`](../apps/server/internal/app/launch) owns captured desktop inputs, the persisted `Snapshot` contract, the scoped environment allowlist ([`environment.go`](../apps/server/internal/app/launch/environment.go)) and the `Inputs` fingerprint. Runtime [`app/settings.go`](../apps/server/internal/app/settings.go) adds live compute settings, logging and process dependencies without altering launch identity; mutable remote settings stay outside the launch snapshot. Native launch records carry a `launchId` distinct from process `instanceId`, and `AXV_HOME/bin` holds immutable executable copies pinned for host and Codex children.

[Startup](startup.md#daily-commands) owns CLI commands, configuration precedence, paths and service supervision; [`webui`](../apps/server/internal/webui) embeds production browser assets, while guest services are built into VM images separately. [Development](development.md) owns builds and verification.

## Shared infrastructure

Browser [`shared`](../apps/dashboard/src/shared) modules supply rendering, editor, API, terminal, desktop launcher/attention and acyclic domain helpers (`shared/domains/{projects,machines,codex,github-review}`, [`app-launchers.ts`](../apps/dashboard/src/shared/desktop/app-launchers.ts), [`attention.ts`](../apps/dashboard/src/shared/desktop/attention.ts)), and never depend on `features/` or `app/`. Shared Markdown rendering performs no filesystem access. The [code editor](../apps/dashboard/src/shared/code-editor) owns text presentation, position mapping and input; consuming features retain file access, target bindings, saves, recovery and external-change observation. Editor and language modules come from the embedded UI. [`shell-terminal.ts`](../apps/dashboard/src/shared/terminal/shell-terminal.ts), [`use-shell-terminal-session.ts`](../apps/dashboard/src/shared/terminal/use-shell-terminal-session.ts) and [`ws-buffers.ts`](../apps/dashboard/src/shared/terminal/ws-buffers.ts) supply shared xterm sizing, session lifecycle and chunked WebSocket buffering. [Deferred window loading](desktop.md#application-content-loading) remains dashboard-owned.

[`SerialPoller`](../apps/dashboard/src/shared/api/serial-poller.ts), [`PollingStore`](../apps/dashboard/src/shared/api/polling-store.ts), [`polling-task.ts`](../apps/dashboard/src/shared/api/polling-task.ts), [`usePollingResource`](../apps/dashboard/src/shared/api/usePollingResource.ts) and [`useVisiblePoller`](../apps/dashboard/src/shared/api/useVisiblePoller.ts) supply the browser read lifecycle: stopped, idle, reading and waiting. Refreshes during a read coalesce into one subsequent read; the normal interval starts after completion. Stopping retires the current read before aborting it, and late replies cannot publish through its `isCurrent` guard. Completion callbacks may refresh, stop or restart the owner without leaving an older timer behind. VM inventory/preparation, remote status/diagnostics and Cloudflare/notification resource hooks share these primitives; features retain subscription/visibility policy, target checks, data and mutation ownership. Preparation pauses observation while a mutation request is in flight, then checks the resulting server state.

Backend file and locking primitives have no host-service dependencies: [`atomicfile`](../apps/server/internal/platform/atomicfile) publishes files by atomic rename, [`filelock`](../apps/server/internal/platform/filelock) supplies nonblocking exclusive locks, [`hostpath`](../apps/server/internal/platform/hostpath) expands home markers and returns absolute paths, [`httpx`](../apps/server/internal/platform/httpx) supplies standard JSON responses/decoding (`WriteJSON`, `WriteError`, `DecodeJSON`) and [`wspty`](../apps/server/internal/platform/wspty) supplies shared WebSocket PTY framing. [`diagnostics`](../apps/server/internal/platform/diagnostics) owns sanitized events independently of profiles; [`profile/logs`](../apps/server/internal/profile/logs) supplies its private rotating sink. [`artifactcache`](../apps/server/internal/artifactcache) owns public downloads independently of profile state. Feature stores own their data, identities and migration directories; the shared [`sqlitemigrate`](../apps/server/internal/platform/sqlitemigrate) runner only validates and executes their [transactional migrations](storage.md#migration-runner).

[`httpaccess`](../apps/server/internal/platform/httpaccess) owns shared HTTP request checks and transport-bound authenticated context. Its `LocalRequest` and `LocalPeerHost` checks retain the machine-local boundary; `AllowRequest` also accepts authority established by trusted transport middleware. [`tailnet/access`](../apps/server/internal/tailnet/access) owns Tailscale peer authorization and authenticated request lifetimes. [`cloudflare/access`](../apps/server/internal/cloudflare/access) verifies Cloudflare tokens; [`cloudflare/desktop`](../apps/server/internal/cloudflare/desktop) binds that authority to desktop requests and owns their lifetimes. Desktop composition owns route admission. Transport middleware depends on the shared checks; shared checks do not depend on providers or feature handlers. The [API access rules](api/README.md#access-and-identity-boundaries) own the transport contracts.

[`jsonfile`](../apps/server/internal/platform/jsonfile) supplies bounded metadata reads and atomic JSON file writes across feature owners. [`jsonunicode`](../apps/server/internal/platform/jsonunicode) checks Unicode preservation in JSON strings across HTTP, guest and agent protocols; it does not validate complete JSON syntax. They remain independent shared packages from [`httpx`](../apps/server/internal/platform/httpx): standard HTTP request decoding uses `httpx.DecodeJSON`, while callers own schema validation, domain limits and any custom exact-key/null invariants.
