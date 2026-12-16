# Guest execution API

Host↔Guest wire contract (protocol version **3**, Firecracker vsock port **1024** or Lima private Unix socket). Host routes live under `/v1/machines/:id/guest` (browser gateway `/api/compute/machines/:id/guest`); SSH and network routes sit under `/v1/machines/:id/`. Per-machine guest tokens are host-injected and never exposed to browsers. Features require the intersection of image-declared and runtime-confirmed capabilities ([image contract](../vm-platform.md#image-and-capability-contract)). JSON bodies require one object with no unknown fields (default 64 KiB cap).

## Core guest routes

| Method | Route (under `/machines/:id/guest`) | Contract |
| --- | --- | --- |
| GET | `/health` | `{ version, machineId, bootId, instanceId, ready, capabilities, sshAvailable, reason? }` |
| POST | `/exec` | Direct argv exec (`exec` cap, no shell, 1–300s timeout, 64 KiB/stream, non-idempotent) |
| * | `/terminals/*` | Detachable Bash shells (`terminals` cap, max 16 live, 1 MiB replay tail, WS attach) |
| * | `/codex/*` | Embedded guest Codex info, digest-verified CLI install, `/projects`-confined sessions & notifications (`codex` cap) |

- **In-VM Codex boundary:** Runs `internal/codex` on the VM root disk (`~/.local/share/axv/codex/codex.sqlite`, tmux, `~/.codex`), defaulting to full-auto sandbox mode. Host credentials never enter VM disks or project volumes: guests authenticate locally or call the host zero-credential LLM proxy over Firecracker vsock port **1025**.
- **Shutdown boundary:** `POST /v1/shutdown` is host-controller-only (never gateway-exposed), returning `202` with a 3s deadline while leaving exit observation to the provider.

## Project file protocol

Private host-only routes `POST /v1/project-files/{inspect,list,read,write,mkdir}` (`project-files` cap) and `POST /v1/project-files/restore-check` (`project-restore` cap):

- **Root identity:** Every call carries `{ root, rootIdentity, bootId, instanceId }` (only initial `inspect` may omit `rootIdentity`). `rootIdentity` hashes the Linux file handle (`open_by_handle_at`, requiring `CONFIG_FHANDLE` + ext4 export handles) with filesystem type and persistent FS ID—never falling back to inodes or timestamps.
- **Confinement & atomic writes:** Opens the project root via `os.Root`, rejects final symlinks/special files and invalid UTF-8 (1 MiB text / 8 MiB envelope), serializes guest writes, stages + fsyncs in the target directory, rechecks identity and `expectedSha256` (empty = create-only), atomically renames without mutating hard-link aliases, and fsyncs the parent. Never auto-retry uncertain writes.
- **Restore check:** Verifies original root identity and Git/worktree metadata paths without executing Git or hooks before allowing backup project binding.

## GitHub project reads

Private `POST /v1/project-github/{git,review,snapshot,workspace,diff}` (`project-github` cap):

- Reads `.git` metadata via `os.Root` without hooks (rejecting symlinks, outside-volume paths, and reftable) and reverifies root/boot/instance identities after every read.
- Read-only `workspace`/`diff` run lock-free bounded `git` (`GIT_OPTIONAL_LOCKS=0`, `core.fsmonitor=false`, `core.hooksPath=/dev/null`, `protocol.ext.allow=never`, empty `HOME`; caps: 500 changes, 200 branches, 64 worktrees, 256 KiB diff).
- Invokes `~/.local/bin/gh` using `~/.config/axv/github/hosts.yml` (`0700`/`0600`) in an isolated temp config dir for one fixed read-only GraphQL query (max 10 PRs, 50 checks per connection).

## Project task protocol

Private `POST /v1/project-tasks/{submit,inspect,logs,cancel}` (`project-tasks` cap; typed initialization also requires `project-initialization`):

- **Durable acceptance:** Persists `(taskId, attemptId, spec)` on the VM root disk (`/var/lib/axv/tasks`, bound by root-owned `tasks.owner`; max 8 active, 256 receipts, 256 MiB logs) before spawning. Matching retries return the original receipt; mismatched inputs return `409 idempotency_conflict`.
- **Cgroup v2 enforcement:** Advertises `project-tasks` only after verifying delegated `cpu`/`memory`/`pids`, `cgroup.kill`, and atomic `clone3` (`CLONE_INTO_CGROUP`) placement. Limits: 1–86,400s, 1–128 CPUs, 64–1,048,576 MiB, 2–256 procs, 1 KiB–8 MiB combined logs. Exceeding the log cap stops the attempt and keeps its exact prefix. Cancellation requires matching `(bootId, instanceId)` and kills the entire attempt cgroup. Guest restart reconciles unfinished attempts to `interrupted` without relaunching.
- **Trust domain:** Commands run as the guest `axv` account (not an adversarial sandbox between projects on the same VM).

## SSH access and network observation

- **SSH (private-host-only, excluded from browser gateway/remote):** `GET /v1/machines/:id/ssh`, `POST /v1/machines/:id/ssh/clients` (plain Ed25519 keys, max 128), and `GET /v1/machines/:id/ssh/attach?bootId=...` (`Upgrade: axv-ssh-v1`, framed via `platform/sshstream`: 1-byte type + 4-byte length, max 32 streams). Connection-bound `axv` sessions (SFTP + local/loopback-remote forwarding; no agent forwarding, X11, root, or password login).
- **Network observation:** `GET /v1/machines/:id/network` reports up to 256 global-unicast guest addresses scoped to `(bootId, observedAt)` with host-perspective reachability (`unreachable` for isolated Firecracker guests, `unknown` when unverified).
