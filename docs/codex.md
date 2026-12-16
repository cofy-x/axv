# Codex architecture

Owns Host and In-VM Codex lifecycle, runner/protocol invariants, zero-credential VM proxying, activity journals, and terminal attachments. See [usage](usage.md#codex) for user flows and [startup](startup.md#host-agent-defaults) for proxy/tmux defaults.

## Ownership and identity

```mermaid
flowchart TB
    UI["Dashboard (features/codex)"] <-->|HTTP / WS| HostAPI["Host codex/httpapi"]
    UI <-->|Compute gateway| GuestAPI["Guest codex/httpapi"]
    HostAPI <--> HostMgr["internal/codex + axv.sqlite"]
    HostMgr -->|tmux + PTY| Runner["codex/runner → app-server + TUI"]
    GuestAPI <--> GuestMgr["axv-guest embedded codex + tmux"]
    GuestMgr -.->|vsock 1025 (no secrets in VM)| VMProxy["Host codex/vmproxy → Upstream LLM"]
```

- **Separate identities:** A **Conversation** binds one provider UUID and working directory; each **Run** records its own ID, tmux target, and socket. Attach, End, input, resize, and scroll address that exact `(sessionId, runId)`—old windows never retarget to newer runs.
- **Process survival:** Runners survive browser disconnects and desktop shutdown and reap only their own children. There is no generic multi-provider abstraction; protocol handling stays Codex-specific.
- **Package boundaries:** `internal/codex` is transport-agnostic; `codex/httpapi` owns access/JSON/WS framing; `codex/runner` runs independently without importing manager or storage.

## Host runner, protocol, and activity

1. **Reserve before launch:** Validate canonical project + `requestId`, commit conversation/run/capacity reservation, then launch the tmux target (matching retries recover the reservation).
2. **Bridge & structured identity:** Runner launches official `app-server` and `TUI --remote` over a private Unix WebSocket bridge under `AXV_HOME/run/codex` (short path verified; never `/tmp`). Provider UUID comes strictly from `thread/start` + `thread/name/set`—never from terminal scraping or history scans. Managed TUI cannot create, fork, or switch threads.
3. **Ownership lock & exit proof:** A conversation lock stays held until the runner reaps TUI + `app-server`, removes its socket, and writes `exit.json`. End and continuation wait for lock release.
4. **Provider activity & notifications:** `runner/activity.go` observes `app-server` events without answering approvals, atomically publishes content-free `activity.json` (no prompts/commands/transcripts), and appends bounded `activity-events.json` (512 events / 512 KiB per run) so notifications survive desktop downtime. Failed/interrupted dismissals persist per `(runId, eventId)`.

## In-VM Codex and zero-credential proxy

- When a guest image declares the `codex` capability, `axv-guest` embeds `internal/codex` on the VM root disk (`~/.local/share/axv/codex/codex.sqlite`, tmux, `~/.codex` history), confined to `/projects`.
- New VM Codex sessions default to full-auto sandbox mode inside the isolated VM.
- **Zero-credential host proxy (`codex/vmproxy`):** Real API keys (`AXV_VM_CODEX_API_KEY` / `OPENAI_API_KEY`) and host ChatGPT OAuth tokens (`~/.codex/auth.json`) remain strictly on the host—never written to VM disks, env vars, or logs. Firecracker guests reach the host proxy over vsock port **1025** using a placeholder token (`axv-vm-proxy`). VMs may alternatively authenticate locally on their root disk.
- Official Linux Codex packages are cached once per architecture in the host [shared download cache](startup.md#shared-download-cache) and synced/installed into VMs with digest verification.

## tmux routing, continuation, and attachments

- **tmux isolation:** Uses the default tmux server unless `AXV_TMUX_SOCKET` is set; session names combine database/data-dir identity with run ID. Never touch global tmux options, unrelated sessions, or `kill-server`. Runtime env passes via stdin, never secret-bearing argv.
- **Explicit continuation:** Only explicit user confirmation verifies the original project + provider thread in the recorded `historyHome` and reserves a new run with `expectedRunId`. Reads, reload, reconnect, and restart never auto-continue.
- **Reconciliation & concurrency:** Per-run gates serialize reconciliation/End (input uses a separate gate); manager mutex covers admission/leases only. Inspection failure reports uncertainty, never `ended`/`lost`. Cleanup removes the owned tmux session before persisting final status.
- **Terminal attachments:** Reserve capacity before WS upgrade, order initial resize after tmux client registration, use `--no-alt-screen` for tmux history, bound reconnect backoff, and share [clipboard input](desktop.md#host-terminal-and-clipboard).
