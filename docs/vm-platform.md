# VM platform architecture

Owns compute host/guest layering, VM preparation, durable operations, provider boundaries, VM projects/tasks/backups/previews, and the image capability contract. See [Guest API](api/guest.md) for wire protocol v3 and [startup](startup.md#vm-command-line) for CLI workflows.

## Ownership and layering

- **Layers:** `compute` defines shared models, policy, and `Driver` interfaces; `compute/control` owns the controller, `compute.sqlite` (**AXC4**), durable queue, and replay; `provider/{lima,firecracker}` implement `Driver`; `compute/host` serves the private Unix socket. Desktop `compute/gateway` and `axv vm` CLI verify the same `(hostId, protocol, config fingerprint)` over that socket.
- **Independent subsystems:** `compute/preview` is desktop-owned and ephemeral across restarts; `compute/prepare` uses its own `preparation.sqlite` (**AXP1**) and shared `artifactcache`; `guest/internal/*` is unimportable by host packages.
- **Survival:** Desktop or controller shutdown preserves running VMs and disks. Restart reconciles observed state and resumes queued work without auto-starting stopped VMs.

## Environment preparation

- Runs asynchronously after desktop startup; status reads return cached checks without repeated probing.
- Preparation freezes a concrete plan (paths, budgets, SHA-256 digests, mirror URLs) before execution, persists active jobs in `preparation.sqlite` (one per profile), stages/verifies downloads before writing `host.json` / `config.json`, and never deletes existing VM storage on cancel or failure.
- Lima setup discovers compatible public immutable AXV Guest releases by SHA-256 and selects the newest compatible version (falling back to the bundled baseline when offline).
- Activation verifies host identity, protocol, config, provider, and images before publishing a gateway binding generation—never silently retargeting live Guest Terminals. Disconnecting revokes only the desktop's binding while leaving external host VMs/volumes running.

## Durable operations and providers

- **Commit-before-I/O:** Every mutating operation commits intent, capacity reservations, dependency locks, request fingerprint, and queued op in `compute.sqlite` before provider I/O. Machine names share one host-wide namespace.
- **Idempotent replay & uncertainty:** Controller restart requeues interrupted ops from their recorded phase under the exclusive host lock. Failed inspection retains reservations/locks—uncertainty never authorizes deleting or replacing disks.
- **Volumes & budgets:** Each VM has a disposable root disk and at most one project volume. CPU/memory/disk checks are logical admission limits; task TTL expiry queues deletion even while active (pauses while controller is down), independently of retained volumes.
- **Lima / VZ (macOS):** Runs supported `limactl` commands under private `LIMA_HOME` with host mounts, containerd, SSH-agent forwarding, and auto port-forwarding disabled. Never adopts personal Lima instances or reformats ambiguous project disks.
- **Firecracker / KVM (Linux):** Privileged `axv-host.service` using jailer, delegated cgroup v2 (`cgroupParent`), and per-host TAP/nftables. Durable root/project/seed/kernel files stay in the owned machine directory; each start rebuilds only the runtime jail and links durable files without adopting unknown layouts.

### Host firewall integration

Firecracker installs one owned nftables `inet` table per host (`axv<last-6-host-id>`, TAP prefix `axv<last-6-host-id><3-digit-slot>`) at priority `-5`. It binds TAP-to-guest-IPv4 sources, permits public IPv4 egress per `compute/policy.go`, masquerades owned TAP traffic, and blocks traffic to the host, private/link-local/special-use IPv4, other guests, and IPv6. AXV fingerprints static rules in `firecracker/network.json` and refuses tampered/foreign tables.

- Administrators must enable IPv4 forwarding and permit egress in any later host firewall chains.
- On Docker hosts using iptables, allow forwarding in `DOCKER-USER` strictly for the exact AXV TAP prefix, guest subnet, and uplink (`new,established,related` outbound; `established,related` return)—AXV never modifies other services' chains.

## VM projects, tasks, backups, and previews

- **Exact project bindings:** A VM project binds a retained volume and volume-relative root (`rootIdentity` via Linux `open_by_handle_at` file handle + FS ID). Opening captures `(host, project/rev, volume/rev, machine, boot, guestInstance)`. Stale bindings fail closed with no host fallback; file writes stage/fsync/verify SHA-256 atomically via `os.Root`.
- **Initialization:** Empty directory or noninteractive Git clone runs as a typed persistent task (`project-initialization`), preserves partial directories on failure, and requires explicit `finish-initialization` to bind the project.
- **Persistent project tasks:** A **Task** owns immutable `(argv, directory, limits)`; each **Attempt** captures one binding, status, combined logs (cached in `compute.sqlite`), and cancel intent. Controller commits reservations before dispatch and recovers uncertain calls from the guest journal rather than redispatching. Retry requires a final prior attempt (never `unknown`) and a fresh binding. Guest enforces cgroup v2 (`cpu`/`memory`/`pids`, `cgroup.kill`, `clone3`); cancellation kills the full attempt cgroup. Transitions to `unknown`/final append sanitized notification events transactionally.
- **Offline backups:** Require a confirmed stopped VM with no active/unknown tasks. Copies carry provenance + SHA-256 and stay immutable/detached. Restoration copies into a new retained volume and requires `project-restore` guest verification of root identity and Git/worktree metadata before binding a **separate** project ID.
- **Development previews:** Desktop-owned `compute/preview` forwards HTTP/WebSocket traffic on a fresh random `.localhost` origin to a running guest loopback port, rechecking `(host, project, boot, guestInstance)` on every request. Ephemeral across desktop restarts; local-only (use [Cloudflare publishing](remote-access.md#cloudflare-publishing) for remote isolated origins).
- **VM GitHub reads:** Optional project-scoped repository/account association (`project-github` capability); reads `.git` via `os.Root` without hooks, runs bounded lock-free read-only `git` workspace/diff reads, and invokes one fixed read-only GraphQL query via the guest's isolated `gh` profile.

## Image and capability contract

Bundle manifests declare `version`, digest-derived `id`/`name`, `provider`, `arch`, rootfs SHA-256, and optional `guest` metadata (`imageVersion: 1`, `protocolVersion: 3`, `capabilities`, optional guest `binarySHA256`). Provider lifecycle and guest readiness are independent: ordinary Linux images keep basic VM actions, while enhanced features require the intersection of declared and runtime-confirmed capabilities. VM Start never upgrades or injects guest binaries.

## Guest execution and SSH

- `axv-guest` runs as `axv` (UID 1000) authenticated by per-machine tokens over Firecracker vsock (port **1024**) or Lima's private Unix relay.
- Guest Terminals bind `(hostId, machineId, bootId, terminalId)`, survive browser disconnect, replay a bounded tail on reattach, and end only on explicit End, VM shutdown, or guest-service restart.
- Local SSH runs a dedicated loopback OpenSSH server (`127.0.0.1:22222`, public-key `axv` only; no root/password/agent-forwarding/X11) tunneled over framed `sshstream` via the private host socket—excluded from browser gateways and remote transports.
- Download mirrors (`compute/artifacts`) apply digest-keyed URLs before plan freeze; `compute/ubuntu_sources.go` owns explicit guest APT deb822 maintenance (never run on Start).
