# Desktop, terminal, and visual design

Owns Nextstep/Dashboard integration, window and layout persistence, Host Terminal behavior, and visual/interaction design rules.

## Shell boundary and app registration

- Keep `AppDefinition`, views, styles, and tests under `apps/dashboard/src/features/<feature>` and register them in `apps/dashboard/src/app/registry.ts`.
- Import generic UI primitives only from `@cofy-x/axv-nextstep` and shared contracts/launchers from `shared/`. Never hard-code AXV app IDs inside `packages/nextstep`.
- Stable built-in app IDs (`remote-access`, `cloudflare`, `notifications`, `applications`, etc.) must not change so saved layouts, Dock pins, and shortcuts continue resolving.
- Defaults (`defaultPinned`, `defaultDesktop`, `initialPlacement`) apply only on fresh or reset layouts; restored layouts preserve user choices.

## Lazy loading and installed apps

- Feature definitions, menus, and `windowKey(params)` stay synchronous; wrap heavy window views once at module scope with `deferWindow`.
- Restored views load on presentation and stay mounted (inert when hidden) across workspace/shade/minimize transitions. Closing a pending window cancels late reopening; Retry reloads only the unmounted view without clearing drafts.
- Installed v2 bundles register under `app.<id>` (cannot override built-ins), render inside opaque `sandbox="allow-scripts allow-forms"` iframes (`/app-bundle/<token>/*`) with a nonce-verified `MessagePort` broker (`runtime.ts`), and auto-renew sessions. Service apps open on isolated `.localhost` proxies or configured HTTPS URLs. See [Apps API](api/apps.md).

## Windows, menus, and layout persistence

- **Identity & inertness:** `windowKey(params)` deduplicates windows across workspaces. Hidden windows remain mounted but inert (`visible` vs `interactive`). Use `beforeClose` for async close guards.
- **Menus & Dock:** Top-bar **Workspace** menu owns desktop commands; application menus render only when the active window supplies visible groups and capture `(windowId, resource)` on open. Dock separates touch scrolling from drag-reorder and prevents double-tap bleed-through.
- **Geometry & icons:** `desktopLayoutMode` handles wide/compact/short-height layouts, half-screen tiling, and work-area insets without mutating saved normal bounds. Wide and compact layouts store independent icon positions. VM icons bind `(hostId, machineId)` and keep last-known state on offline errors.
- **Serialized persistence:** `useLayoutPersistence` writes per-browser layouts via a debounced serialized queue (256 KiB cap), halts on `409 database_changed` or unknown layout versions without discarding drafts, and renders unavailable placeholders for missing app definitions.
- **Quick Switcher & mobile focus:** `QuickSwitcher` (`Cmd/Ctrl+K` outside terminals; `Cmd+K` / `Ctrl+Shift+K` inside terminals) lazy-loads without eager startup fetches. Narrow viewports (`< 600 px`) expose a mobile focus bar inside `WelcomeWorkspace` while keeping `packages/nextstep` generic.

## Host Terminal and clipboard

- Host and Guest Terminals share `shell-terminal.ts` and `use-shell-terminal-session.ts` (xterm.js), waiting for visible dimensions before connecting and blurring when hidden.
- Connection loss, close confirmation, or desktop shutdown explicitly ends Host Terminal shells; reloading or **New Session** always starts a fresh shell. Project terminals set the OS process working directory directly after symlink validation (never via shell `cd` or fallback to home).
- **Clipboard & keybar:** Host Terminal, Guest Terminal, and Codex share `use-terminal-paste` and `MobileTerminalKeybar`. Every paste captures `(emulator, connection, inputGeneration)` so disconnecting invalidates pending reads/dialogs and never delivers stale text. Narrow/touch viewports show a non-focus-stealing keybar (`Esc`, `Tab`, sticky `Ctrl`, `^C`/`^D`, arrows, `Enter`).

## Visual and interaction rules

AXV draws from Window Maker, GWorkspace, and GNUstep GUI while prioritizing readability, Unicode, keyboard navigation, and touch. Reuse shared primitives in `packages/nextstep/src/controls.tsx` and `styles.css`.

- **Surfaces & chrome:** Neutral gray surfaces, thin outlines, hard bevels (raised actions, recessed inputs), dark active title bars. Pair color states with text or icons. Keep primary actions at top and raw IDs/diagnostics inside `<details>` (`ns-disclosure`) disclosures.
- **Async & target clarity:** Polling preserves drafts, selections, and scroll; failed refreshes mark data stale rather than clearing it. Always identify the execution target (host vs exact VM/project/run) near destructive actions and confirm destructive operations explicitly.
- **Narrow screens & accessibility:** Fit windows to the visual viewport (including software keyboards), keep primary actions/menus/Dock reachable on touch devices, trap and restore focus in modals, preserve keyboard navigation (`Ctrl+F6`, `Alt+1–4`, `F10`, `Escape`), and honor `prefers-reduced-motion`.
- **UI verification:** Verify narrow widths, fractional DPR, touch, focus return, and dirty-draft survival across Playwright projects; run `make test-vm-ui` for VM UI changes.
