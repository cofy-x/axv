# Documentation map

Each fact has one owner; code and tests establish exact fields, routes, and error codes while docs own **how to use** and **cross-cutting invariants**. See [AGENTS.md](../AGENTS.md) for repo layout and verification commands, and [Project status](../README.md#project-status) for platform availability.

## Read by task

### Using & extending AXV

| I want to… | Read |
| --- | --- |
| Install, configure, update, or use `axv` / `axv vm` / `axv app` CLIs | [Startup](startup.md) |
| Use the desktop, Codex (Host & VM), VMs, Project Files, GitHub Review, or notifications | [Using AXV](usage.md) |
| Create a project workflow, authorize iterations, inspect evidence or recover an interrupted run | [Workflows](workflows.md) |
| Set up Tailscale HTTPS, Cloudflare Access, or VM service publishing | [Remote access](remote-access.md) |
| Build a sandboxed v2 bundle app or connect a Service App | [Apps API](api/apps.md) · [App starter](../examples/apps/starter/README.md) |
| Use optional dev recipes (GitHub Review VM, Resend, Upstash) | [GitHub Review](../recipes/github-review/README.md) · [Resend](../recipes/resend/README.md) · [Upstash](../recipes/upstash/README.md) |

### Architecture, invariants & operations (contributors & agents)

| Area | Start here |
| --- | --- |
| Product boundaries, non-goals, and open decisions | [Product direction](product.md) |
| System overview, module layering, and process/terminal lifetimes | [Architecture](architecture.md) |
| HTTP/WS access boundaries, Tailscale/Cloudflare auth, notifications, and GitHub Review invariants | [API & security boundaries](api/README.md) |
| SQLite/JSON store baselines, migrations, browser recovery, and host project confinement | [Storage](storage.md) |
| Nextstep shell boundary, windows, layout persistence, Host Terminal, and UI/design rules | [Desktop & design](desktop.md) |
| Host & in-VM Codex runner, zero-credential LLM proxy, activity, and continuation | [Codex](codex.md) |
| Compute layering, preparation, Firecracker/Lima, firewall, VM projects, tasks, backups, and previews | [VM platform](vm-platform.md) |
| Host↔Guest wire protocol v3 (exec, terminals, project files, tasks, GitHub reads, Codex, SSH) | [Guest execution API](api/guest.md) |
| Local dev, production builds, bundle budgets, CI, CodeQL, patches, and test isolation | [Development](development.md) |
| Manual physical-device, live-provider, and native-VM acceptance checklists | [Acceptance](acceptance.md) |
| Application and Guest image releases, provenance, and notices | [Releasing](releasing.md) · [Guest images](../images/guest/README.md) · [Notices](../THIRD_PARTY_NOTICES.md) |

## Content ownership

| Owner | Responsibility |
| --- | --- |
| [README](../README.md) | Product overview, quickstart, and platform status |
| [Startup](startup.md) · [Usage](usage.md) · [Remote access](remote-access.md) | Operator and end-user workflows |
| [Apps API](api/apps.md) · [Guest API](api/guest.md) | Public App SDK/manifest and cross-image Guest v3 wire contracts |
| [Workflows](workflows.md) | Workflow creation, authorization, execution controls, verification, improvement and handoffs |
| [Architecture](architecture.md) · [API boundaries](api/README.md) · [Storage](storage.md) | Cross-cutting boundaries, security, lifetimes, and store formats |
| [Desktop](desktop.md) · [Codex](codex.md) · [VM platform](vm-platform.md) · [Product](product.md) | Domain invariants and product direction |
| [Development](development.md) · [Acceptance](acceptance.md) · [Releasing](releasing.md) | Build/CI, manual acceptance, and release procedures |
| [Community docs](../CONTRIBUTING.md) | [Contributing](../CONTRIBUTING.md), [Support](../SUPPORT.md), [Code of Conduct](../CODE_OF_CONDUCT.md), [Security](../SECURITY.md) |

Run `make format-check check-docs check-arch` after editing Markdown.
