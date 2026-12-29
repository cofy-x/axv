# AXV

[![CI](https://github.com/cofy-x/axv/actions/workflows/ci.yml/badge.svg)](https://github.com/cofy-x/axv/actions/workflows/ci.yml)

**Your personal cloud for VMs and coding agents.**

AXV is a self-hosted browser desktop inspired by NEXTSTEP and Window Maker. Run it on your own Mac or Linux machine to manage coding-agent sessions, development VMs, project files, local PR reviews, terminals, and custom apps in one workspace.

![AXV desktop showing virtual machines, host and VM Codex sessions, and syntax-highlighted Go code in Project Files](docs/assets/desktop-overview.png)

## Features

- **Host & VM coding agents:** Run persistent Codex sessions via `tmux` on your host or inside isolated VMs through a zero-credential host LLM proxy, with live attention indicators and `Cmd/Ctrl+K` Quick Switcher.
- **[Project workflows](docs/workflows.md)** let Codex propose and run bounded project iterations with independent checks, approval points, durable evidence and a handoff for the next context.
- **Development VMs:** Manage Firecracker/KVM (Linux) or Lima/VZ (Apple Silicon) VMs with retained project volumes, Guest Terminals, persistent tasks, local previews, and offline backups.
- **Local GitHub PR review:** Poll watched repositories and review requests in the background, inspect VM Git diffs and PR checks, run rule-guided Codex reviews, verify findings in dedicated VMs, and keep comment drafts local.
- **Extensible desktop apps:** Install sandboxed web bundles with explicit capability grants, connect local/VM/HTTPS tools as Service Apps, and live-reload with `axv app dev`.
- **Private remote access & alerts:** Connect from another computer or phone over Tailscale HTTPS or Cloudflare Access, install AXV as an online browser app, and opt into Web Push or Pocket Alert work notifications.

## Install and use

### Release binary (Linux & macOS)

Install the latest release with the self-verifying installer (verifies SHA-256 checksums before installing into `~/.local/bin`):

```bash
curl -fsSL https://raw.githubusercontent.com/cofy-x/axv/main/scripts/install.sh | sh
```

Or download an archive from [Releases](https://github.com/cofy-x/axv/releases) ([archive installation](docs/startup.md#install-a-release-archive)).

The single binary embeds the Web UI and needs neither Go nor Node at runtime. Codex, `tmux`, and VM hypervisors are separate prerequisites; run `axv doctor` to inspect your environment.

### Common commands

```bash
axv                         # Start or reopen the desktop in your browser
axv doctor                  # Inspect services, Codex/tmux, and VM prerequisites
axv setup                   # Prepare VM hosting on macOS (Lima/VZ)
axv daemon start --enable   # Run in the background via launchd or systemd user units
axv remote enable           # Enable private Tailscale HTTPS from the terminal
axv app init ./my-app       # Scaffold a sandboxed desktop app (use axv app dev to live-reload)
```

See [Startup](docs/startup.md) for Linux VM service setup, foreground mode (`axv serve`), updates, uninstallation, and full CLI references.

### Build from source

Requires Go, Node, and pnpm:

```bash
git clone https://github.com/cofy-x/axv.git
cd axv
make install
axv
```

`make install` installs `axv` into `~/.local/bin`; configuration and AXV-managed data default to `~/.axv`.

## Project status

| Host | VM support |
| --- | --- |
| Linux amd64 | Firecracker/KVM via [default Linux VM service](docs/startup.md#install-and-connect-the-service) and official Guest image |
| Linux arm64 | [Custom Firecracker/KVM host setup](docs/startup.md#custom-linux-service); native arm64 Guest acceptance pending |
| macOS arm64 | Lima/VZ with the published [AXV Lima arm64 Guest image](docs/startup.md#first-time-macos-setup) |

- **Platforms:** Windows VM hosting is unavailable.
- **Scope:** Codex is supported on host and inside VMs (Claude Code is planned). Tailscale HTTPS and browser installation are natively verified; broader remote, Cloudflare Access, and notification acceptance is tracked in [Acceptance runbooks](docs/acceptance.md).
- **Upgrades:** Review the [storage baseline policy](docs/storage.md#desktop-database-baseline) before upgrading an existing `~/.axv` profile; automatic database migration across prereleases is not guaranteed.

## Start developing

```bash
make deps
make dev
```

Open the printed Vite URL; development uses independent loopback ports and an isolated profile at `~/.axv/dev/<checkout-id>`. See [AGENTS.md](AGENTS.md) and the [development guide](docs/development.md) for builds and [required checks](docs/development.md#verification).

## Documentation

| Topic | Reference |
| --- | --- |
| Install, update, CLI tools, and VM setup | [Startup](docs/startup.md) |
| Desktop, Codex, VMs, and GitHub Review | [User guide](docs/usage.md) |
| Tailscale and Cloudflare remote access | [Remote access](docs/remote-access.md) |
| Sandboxed bundle apps and Service Apps | [App starter](examples/apps/starter/README.md) · [Apps API](docs/api/apps.md) |
| Product direction and architecture | [Product direction](docs/product.md) · [Architecture](docs/architecture.md) |
| Development, CI, and manual acceptance | [Development](docs/development.md) · [Acceptance](docs/acceptance.md) |
| Full documentation and API index | [Documentation map](docs/README.md) · [API reference](docs/api/README.md) |

## Contributing and support

Read [CONTRIBUTING.md](CONTRIBUTING.md) and follow our [Code of Conduct](CODE_OF_CONDUCT.md). [Open an issue](https://github.com/cofy-x/axv/issues) or see [SUPPORT.md](SUPPORT.md) for help, and report vulnerabilities privately via [SECURITY.md](SECURITY.md).

## License

AXV is licensed under the [MIT License](LICENSE).
