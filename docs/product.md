# AXV product direction

Identity, enduring boundaries, non-goals, and open decisions. See [project status](../README.md#project-status) for current availability and [architecture](architecture.md) for technical boundaries.

## Identity

- **Name:** **AXV** (**Agents × Virtualization**); executable/slug `axv`; repo `cofy-x/axv`; npm `@cofy-x/axv`; Go module `github.com/cofy-x/axv`.
- **Tagline:** **Your personal cloud for VMs and coding agents.**
- **Heritage:** NEXTSTEP / Window Maker visual aesthetic (internal `nextstep` package names are intentional and stay generic).

## Core principles

- **Single-machine personal cloud:** Runs on one person's Mac or Linux machine under the invoking OS user. Multi-host scheduling and multi-user sharing are non-goals.
- **Local-first with explicit remote access:** Local loopback access is primary. Optional Tailscale HTTPS and Cloudflare Access authenticate only the configured owner; published VM services use isolated cookie sites and never receive desktop authority.
- **Useful before VM setup:** The desktop starts without waiting on VM probes; VM hosting prepares on demand without restarting the desktop.
- **Explicit execution context:** Host directories, VM project volumes, agent runs, and desktop workspaces keep separate identities. Switching a workspace or losing a VM never silently redirects work to the host.
- **Host & in-VM coding agents:** Managed host agents use official provider CLIs (retaining their own auth, approvals, and sandboxes). In-VM Codex runs inside isolated VMs using either local guest auth or AXV's zero-credential host LLM proxy so host credentials stay off VM disks.
- **Deliberate persistence & recovery:** VMs, retained project volumes, agent conversations, process runs, and windows have separate lifecycles. Uncertain outcomes require explicit inspection or user confirmation rather than silent replay or reset.
- **Bounded project autonomy** keeps projects useful independently of AXV. Owners authorize a version and execution limits. AXV retains workflow definitions, decisions and evidence while project deliverables and engineering knowledge stay in the project.
- **Online PWA client:** The deployment machine owns services, state, and storage. Browser installation provides an online standalone window with no offline writes or forced reloads; optional Web Push uses a narrow notification-only worker.
- **Evidence-based claims:** Automated fixtures, local builds, and native hardware/device validation are distinct; keep task plans and audit logs in PR/Git history rather than checked-in roadmap files.

## Open decisions

- Additional coding-agent integrations (including Claude Code) and structured agent interfaces.
- Additional VM providers (such as QEMU/KVM) and Git/worktree management workflows on project volumes.
- Automatic post-boot supervision, off-host project backup delivery, and recovery policy after VM replacement.
- Development-service discovery beyond explicitly registered previews and Service Apps.
- Dedicated narrow-screen phone workflows and broader cross-device reconnection polish.
