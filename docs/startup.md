# Startup and background services

This guide owns installation, updates, uninstallation, CLI workflows, service operation, paths, download cache and host VM setup. AXV defaults configuration, data and runtime records to `~/.axv` (`AXV_HOME` overrides it). See [remote access](remote-access.md), [development](development.md), [usage](usage.md) and [project status](../README.md#project-status).

VMs always run on the machine hosting AXV (Lima on macOS, Firecracker/KVM on Linux); browser OS never selects the VM host.

## Execution identity

AXV runs as the invoking OS user (including root) with no user switching or cross-user migration. Host shells and Codex inherit that user's permissions while keeping provider sandbox/approval policies and [local access rules](api/README.md#access-and-identity-boundaries).

## Installation and updates

**Installer script (macOS / Linux):** `curl -fsSL https://raw.githubusercontent.com/cofy-x/axv/main/scripts/install.sh | sh` (verifies SHA-256 before atomic install into `~/.local/bin`).

**Build from source:** `make install && axv` ([pinned toolchain](../README.md#install-and-use)). `make install` embeds the Web UI, strips the binary, and installs to `~/.local/bin` (`BINDIR` / `GOBIN` and `VERSION` override) without creating profiles or services.

**Apply an update:** Live services capture immutable copies under `AXV_HOME/bin`; running Codex sessions keep their binary and identity.

- **Desktop:** Run `axv daemon restart` as the desktop profile owner.
- **Linux VM service:** After installing the updated binary, run `sudo "$(command -v axv)" host upgrade`; running VMs are preserved.

`axv daemon upgrade` updates both only when the invoking account can access its desktop user service manager and update the system VM service. Running it through plain `sudo` can update the VM service but fail to restart the desktop.

### Install a release archive

Download `axv_<version>_<os>_<arch>.tar.gz` (`linux_amd64`, `linux_arm64`, `darwin_arm64`), `SHA256SUMS` and `provenance.json` from [Releases](https://github.com/cofy-x/axv/releases) into a new empty directory, verify [build provenance](releasing.md#verify-build-provenance), check SHA-256, and extract:

```bash
axv_release_version='<version>'
axv_release_bundle="axv_${axv_release_version}_<os>_<arch>"
grep "  ${axv_release_bundle}.tar.gz\$" SHA256SUMS | shasum -a 256 -c - && # Linux: sha256sum --check --strict -
  tar -xzf "${axv_release_bundle}.tar.gz" &&
  "./${axv_release_bundle}/axv" version
```

No Go or Node runtime is needed; run `axv doctor` to inspect Codex, tmux, OpenSSH and VM prerequisites, and review the [storage baseline policy](storage.md#desktop-database-baseline) before upgrading an existing `AXV_HOME`.

### Browser installation

Install from a stable production origin (loopback or enrolled [Tailscale HTTPS](remote-access.md#tailscale), never a Vite dev URL): **Add to Home Screen** on iPhone Safari or install from the Chrome/Edge address bar/menu. The [manifest](../apps/dashboard/public/manifest.webmanifest) fixes `id`/`start_url`/`scope` at `/` with no main service worker ([notifications](usage.md#browser-push-notifications) registers push-only). See [installed window behavior](usage.md#installed-window-and-updates) and [storage](storage.md#browser-recovery).

## Uninstallation

As the owning user and `AXV_HOME`: end wanted Codex runs (**End Session**) and remove unwanted VMs/volumes (`axv vm stop` / `axv vm rm`), stop services (`axv daemon stop`; Linux host: `sudo axv daemon uninstall --vm`), then delete only the `axv` binary (`command -v axv`). Preserves profiles, `~/.axv/cache` and `dev/<checkout-id>/` — never `rm -rf ~/.axv`.

## Daily commands

```bash
axv                              # start/reopen workstation (prints URLs + tunnel hints over SSH)
axv doctor [--json]              # inspect services, virtualization prerequisites and stale artifacts
axv init                         # write starter config.json without starting services or DBs
axv serve                        # run desktop in foreground (127.0.0.1:3001 default; port 0 allocates free port)
axv daemon start [--enable] [--with-vm] [--only desktop|vm]
axv daemon status [--json] | logs [-f] [--desktop|--vm] [-n 100]
axv daemon restart | stop [--all] [--only desktop|vm]
axv daemon enable | disable | upgrade | uninstall [--all|--vm]
axv gc [--dry-run] [--json]      # clean unreferenced pinned binaries and stale launch records
```

- Single writer per profile database; reuse does not reload edited config or shell environment. Desktop readiness never waits on VM probes.
- Native supervision uses launchd (`~/Library/LaunchAgents/`) on macOS and systemd user units on Linux (run `axv serve` where unsupported).

| Operation | Lifetime effect |
| --- | --- |
| `daemon restart` | Replaces desktop; ends Host Terminal shells, detaches Codex views, preserves VM host/guests |
| `daemon stop` | Stops profile desktop/host jobs; Codex runs, VMs and volumes survive |
| Foreground shutdown | Stops desktop and only the host child it started |

## Application command line

Manage installed bundle and service apps on the running local desktop (verified via `AXV_HOME/run/desktop.json`; see [Installed applications API](api/apps.md#cli-and-live-development)):

```bash
axv app list [--json]
axv app init <dir> [--id local.my-app] [--title "My App"] [--force]
axv app install <dir|zip> [--grant-all | --grants '{"storage":true}'] [--json]
axv app dev <dir> [--grant-all | --grants '<json>'] [--interval 400ms]
axv app connect --title "Tool" (--local-port 3000 | --vm-project <id> --vm-port 3000 | --url https://...) [--path /] [--remote-url https://...]
axv app enable | disable | uninstall [--purge-data] <app-id> [--json]
```

## VM command line

Communicates directly over the local host Unix socket (auto-starts managed Lima on macOS; requires running `axv-host.service` on Linux, managed via `axv host status|start|stop|restart|upgrade|uninstall`):

```bash
axv setup                        # inspect and prepare VM backend (macOS: --yes, --guest-version, --image-source, --image-bundle, --retry)
axv vm images | list | inspect <vm> | volumes
axv vm create <name>             # defaults: 2 CPU, 1024 MiB RAM, 8 GiB root, 4 GiB retained project disk
axv vm start | stop [--force] | rm [--yes] <vm>
axv vm exec <vm> -- uname -a
axv vm operation list | get <op-id> | wait <op-id> | wait --request-id <req-id> --host-id <host-id>
```

Mutations wait by default (`--no-wait`, `--timeout 10m`) and print `{profile, host, target, requestId}` to stderr before submission; pass `--json` for machine output (exit codes: `0` ok, `1` failure, `2` usage, `130` interrupted). Recover uncertain calls with `operation wait` using the original `AXV_HOME` and `--host-id`.

### VM project files

Explicit host-agent interface for retained VM volumes (requires running VM with `project-files`; paths are project-relative; `write` caps at 1 MiB and requires `--expected-sha256` or `--create`; inspect before retrying uncertain mutations; see [Compute project API](api/compute.md#vm-projects)):

```bash
axv vm project register --machine dev --volume <vol-id> [--root repo] --name 'My project' --json
axv vm project list --json | rm <project-id> [--yes]
axv vm project binding <project-id> > binding.json
axv vm project files <project-id> '' --binding-file binding.json
axv vm project read <project-id> src/main.go --binding-file binding.json
axv vm project write <project-id> src/main.go --binding-file binding.json --expected-sha256 <sha256> --file /abs/file.go
axv vm project mkdir <project-id> notes --binding-file binding.json
printf 'Notes\n' | axv vm project write <project-id> notes/README.md --binding-file binding.json --create
```

Recapture `binding` explicitly after VM restart/replacement or guest restart; it never auto-refreshes or falls back to the host.

### VM project initialization

Register a retained volume root, save its binding, then initialize an empty directory or credential-free Git clone ([private Git auth](usage.md#private-repository-authentication); never rerun failed clones — fix auth and initialize a fresh path + request ID):

```bash
axv vm project initialize <parent-id> my-repo --binding-file binding.json --request-id clone-001 \
  [--repository https://github.com/owner/repo.git] --name 'My repo'
axv vm project task receipt <parent-id> clone-001 --binding-file binding.json
axv vm project finish-initialization <parent-id> clone-001 --binding-file binding.json
```

### VM project tasks

Runs persistent argv commands (no shell interpolation unless invoking `sh -ec`; defaults: 15m, 1 CPU, 512 MiB, 64 procs, 1 MiB combined output; see [guest credentials](usage.md#credentials-for-project-tasks) and [Compute task API](api/compute.md#vm-project-tasks)):

```bash
axv vm project task submit <project-id> --binding-file binding.json --request-id task-001 --timeout 30m -- npm ci
axv vm project task receipt <project-id> task-001 --host-id <host-id>
axv vm project task inspect | list <project-id> [<task-id>] --host-id <host-id>
axv vm project task logs <project-id> <task-id> <attempt-id> --host-id <host-id> [--offset 0 --limit 65536 | --raw]
axv vm project task cancel <project-id> <task-id> <attempt-id> --host-id <host-id>
axv vm project task retry <project-id> <task-id> --binding-file binding.json --request-id retry-001
```

### VM project backups

Stop the VM after saving drafts and reconciling tasks, create an offline volume backup, restore it to a new volume, start a compatible VM (`project-restore` + `project-files`), and bind a new project identity ([Compute backup API](api/compute.md#vm-project-backups)):

```bash
axv vm project backup list --host-id <host-id>
axv vm project backup create <project-id> --host-id <host-id> --request-id bk-1 --name "Before" \
  --project-revision <rev> --volume-revision <vrev> --machine <vm-id> --machine-revision <mrev>
axv vm project backup restore <backup-vol-id> --host-id <host-id> --request-id rst-1 --revision <brev> --name "Recovered"
axv vm project backup bind <backup-vol-id> --host-id <host-id> --request-id bind-1 --source-project <orig-id> \
  --volume <restored-vol-id> --volume-revision <vrev> --machine <new-vm-id> --name "Recovered project"
```

Wait on each `operation` (`axv vm operation wait --host-id <host-id> --request-id <id>`) and preserve `--host-id`, `--request-id` and original arguments on replay.

### SSH, file transfer and forwarding

OpenSSH uses AXV's private `AXV_HOME/ssh/` Ed25519 key and per-VM known-hosts over the local host transport (never imports personal `~/.ssh` keys; excluded from remote browser transports; see [Guest SSH API](api/guest.md#ssh-access)):

```bash
axv vm ssh <vm> [--start | -- uname -a | -N -L 8080:127.0.0.1:3000 | -R 9000:127.0.0.1:9000 | -D 1080]
axv vm ip <vm> --json
vm_cfg=$(mktemp); axv vm ssh-config <vm> > "$vm_cfg"; vm_host=$(awk '/^Host / {print $2; exit}' "$vm_cfg")
ssh -F "$vm_cfg" "$vm_host" uname -a   # works identically with scp -F / sftp -F; rm "$vm_cfg" afterward
```

## First-time macOS setup

Open **Virtual Machines** or run `axv setup` (`--yes`, `--retry <task-id>`): installs verified **Lima 2.2.1** from the [shared cache](#shared-download-cache) under `AXV_HOME` and selects the latest compatible Apple Silicon AXV Lima Guest (`--guest-version`, `--image-bundle` or Intel `--image-source ubuntu-base`). Reviewed digests live in [`compute/artifacts`](../apps/server/internal/compute/artifacts). Use a shorter `AXV_HOME` / `AXV_DEV_HOME` or custom Lima dir if `LIMA_HOME` hits macOS Unix socket length limits; preparation survives browser disconnects and never deletes existing VM storage on cancel/retry.

## Linux privilege boundary

On Linux, desktop connects over `/run/axv-host/control.sock` to privileged [`axv-host.service`](../config/examples/axv-host.service) (work notifications and remote access: see [usage](usage.md#work-notifications) and [remote access](remote-access.md)).

### Install and connect the service

On Linux amd64, run the command shown in **Virtual Machines** (`--check` validates read-only; `--no-connect`, `--no-enable`, `--socket-group NAME` adjust defaults):

```sh
sudo "$(command -v axv)" host install-service --apply-sysctl
```

Downloads verified Firecracker/jailer and the [default Guest + kernel](../apps/server/internal/compute/artifacts/firecracker.go) into `/opt/axv`, configures `/etc/axv/host.json`, enables `net.ipv4.ip_forward=1`, starts `axv-host.service`, and connects the user's profile (`axv setup --socket /run/axv-host/control.sock`). Inspect with `axv host status` or `axv daemon logs --vm -f`. Use the `axv host` subcommands with `sudo` to start, stop, restart, upgrade or uninstall the system service.

### Custom Linux service

Adapt [`host-firecracker.json`](../config/examples/host-firecracker.json) and [`axv-host.service`](../config/examples/axv-host.service): requires KVM, TUN, cgroup v2 (`cgroup.kill` + delegated `cpu`, `memory`, `pids`), `ip`, `nft`, `cp`, `mkfs.ext4`, `resize2fs`, IPv4 forwarding, firewall rules ([VM networking](vm-platform.md#host-firewall-integration)), exec-enabled `dataDir/firecracker/jails` (`!noexec`), and delegated `firecracker.cgroupParent` (`Delegate=yes`, `DelegateSubgroup=controller`, `KillMode=process`). Manual host setup copies `/opt/axv/bin/axv`, `/etc/axv/host.json` (`0600`), and systemd unit (`0644`), then `systemctl daemon-reload && systemctl start axv-host.service`.

### Linux Guest bundle installation

1. Verify `axv_guest_<version>_firecracker_amd64.{tar.gz,ext4}`, `candidate.json`, `SHA256SUMS` and `provenance.json` ([provenance](releasing.md#verify-build-provenance) + `sha256sum --check SHA256SUMS`) in a fresh directory, extract into `mkdir bundle && tar -xzf ... -C bundle`, run `(cd bundle && sha256sum --check SHA256SUMS)`, and match `bundle/manifest.json` against `candidate.json`.
2. Copy `bundle/` to `/opt/axv/images/<version>/` alongside a verified [compatible kernel](acceptance.md#linux-firecracker), append `images` in `/etc/axv/host.json`, then `sudo systemctl restart axv-host.service` and `axv setup --socket /run/axv-host/control.sock`.

## Configuration and storage

Precedence (highest first): `--addr` → `ADDR` → `127.0.0.1:PORT` → `desktop.addr` → `127.0.0.1:3001`; `--data-dir` → `DATA_DIR` → `desktop.data_dir` → `AXV_HOME/data`; `AXV_COMPUTE_SOCKET` → `compute` (`disabled`, `managed`, or `external`); `AXV_WORKSPACE_DIR` → `workspace_dir` → `AXV_HOME/workspace`; `AXV_REVIEW_VM_CONFIG` → `AXV_REVIEW_VM_{HOST,MACHINE,PROJECT}_ID` ([recipe](../recipes/github-review/README.md)). Preview isolated instances with `AXV_HOME="$PWD/.preview/profile" ADDR=127.0.0.1:0 /abs/axv serve`.

| Path under `AXV_HOME` | Contents |
| --- | --- |
| `config.json`, `host.json` | Profile config (1 MiB limit, unknown keys preserved) and generated macOS host config |
| `data/` | `axv.sqlite`, `github-review/reviews.sqlite`, Codex run manifests ([baseline policy](storage.md#desktop-database-baseline)) |
| `notifications/`, `cloudflare/` | Notification credentials (`state.json`) and published-service journal (`publications.json`) |
| `workspace/`, `ssh/`, `tailscale/` | Default host projects, private SSH key/known-hosts, Tailscale credentials |
| `images/`, `compute/`, `lima/`, `tools/lima/`, `preparation/` | VM images, `compute.sqlite`, private Lima runtime/state, `preparation.sqlite` |
| `host/control.sock`, `run/`, `bin/`, `logs/`, `dev/<id>/` | Host socket, locks/daemon format **4**/pinned binaries, `daemon.log` (`10 MiB × 5`), isolated dev profiles |

AXV writes indented profile JSON by default and uses compact JSON when the update would otherwise exceed 1 MiB. If the compact update also exceeds the limit, the save returns an error and preserves the original file. AXV also preserves malformed profile files for manual repair.

## Shared download cache

`AXV_CACHE_HOME` (default `~/.axv/cache`, independent of `AXV_HOME` and test roots; `0700` owned dir, `0444` files under `artifacts/v1/sha256/<sha256>/artifact`; copies only, no eviction):

```sh
axv cache list | verify --json | remove <full-sha256>
axv cache fetch codex-arm64|ubuntu-arm64|ubuntu-amd64|lima-arm64|lima-amd64 [--output /abs/file]
axv cache import lima-arm64 /abs/lima.tar.gz [--output /abs/file]
```

## Download mirrors and guest package sources

- **`AXV_ARTIFACT_MIRRORS`:** JSON mapping full lowercase SHA-256 → exact HTTPS mirror URL (no credentials/queries/fragments, **no fallback**; remove partial via `axv cache remove <sha256>` before switching mirrors; restart desktop for new plans).
- **Guest APT sources (running Ubuntu 24.04 Lima VMs):** `axv vm package-source <vm> --source official|aliyun` ([build option](../images/guest/README.md#package-source-selection); deb822 + keyring backup under `/var/lib/axv/package-sources-*`, no `apt-get update`; unsupported on Firecracker).

## Host agent defaults

- **Workspace & tmux:** `AXV_WORKSPACE_DIR` overrides `workspace_dir`; Codex defaults to the default tmux server unless `AXV_TMUX_SOCKET` selects another without modifying global tmux state ([Codex routing](codex.md#tmux-routing-and-environment)).
- **Proxy & background env:** Proxy precedence is env vars → `proxy_url` (`http`/`https`/`socks5`/`socks5h`) → macOS system proxies. Background launches capture a `0600` allowlisted env snapshot ([service ownership](architecture.md#startup-and-service-ownership)); run `axv daemon restart` to apply updated config/env cleanly (or use Tailscale/Cloudflare panels for live remote toggles). See [`daemon/native.go`](../apps/server/internal/daemon/native.go) and [native daemon smoke](acceptance.md#native-daemon-smoke).
