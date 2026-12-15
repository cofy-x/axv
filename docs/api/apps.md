# Installed applications API

Manages installed multi-file sandboxed web bundles, explicit capability grants, private KV/blob storage, and auto-renewing runtime sessions, owned by [`internal/apps`](../../apps/server/internal/apps) (shared `axv.sqlite` tables with an independent store UUID plus disk-backed bundles/blobs under `AXV_HOME/data/apps/`) and [`features/apps`](../../apps/dashboard/src/features/apps). See [installed application storage](../storage.md#installed-application-storage) and [desktop host integration](../desktop.md#installed-applications).

## Access

- Every `/api/apps/*` route except `GET /api/apps`, `GET /api/apps/events`, and `GET /api/apps/:id/icon/:storeId/:digest` requires `X-AXV-Apps-Store: <store-uuid>` (`409 app_store_changed` on mismatch); icon URLs pin `:storeId` in the path.
- Install, inspect, enable/disable/grant updates, uninstall, and data purge are local-only (`403 app_forbidden` on remote transports). Authenticated remote owners may list apps, export data, load icons, open/renew/release sessions, call granted RPCs, and load static bundle assets.
- All `/api/*` routes reject `Origin: null` and cross-site/same-site Fetch Metadata; sandboxed bundle frames load static assets solely from `/app-bundle/:token/*` using an unguessable per-session read-only bundle token separate from the host-held RPC `sessionId`.

## Routes

| Method | Route | Access & Contract |
| --- | --- | --- |
| GET | `/api/apps` | Local/owner; `{ storeId, apps }` (includes uninstalled records with retained data) |
| GET | `/api/apps/events` | Local/owner SSE stream (`event: connected`, `event: catalog` with `{ storeId, appId, generation, action, autoReload? }`) |
| POST | `/api/apps/inspect` | Local; `application/zip` or `multipart/form-data` (`bundle`) → `{ summary, existing? }` |
| POST | `/api/apps/install` | Local; `application/zip` (+ optional `X-AXV-App-Grants` / `X-AXV-Expected-Generation` / `X-AXV-App-Dev: 1`) or `multipart/form-data` → `201`/`200 { app }` |
| POST | `/api/apps/services` | Local; `{ id, title, description?, icon?, window?, service, expectedGeneration? }` → `201`/`200 { app }` (creates or updates a `local`, `vm`, or `url` service app) |
| PUT | `/api/apps/:id` | Local; `{ enabled?, grants?, expectedGeneration }` → `{ app }` |
| DELETE | `/api/apps/:id?generation=N` | Local; uninstalls (`installed: false, enabled: false`), retains KV/blob data, stops active service proxies, and GCs unreferenced bundles |
| POST | `/api/apps/:id/launch` | Local/owner; resolves a service app into `{ mode, embedUrl?, externalUrl?, localUrl?, reachable, note?, error? }` |
| GET | `/api/apps/:id/data` | Local/owner; exports `{ appId, exportedAt, kv, blobs }` |
| DELETE | `/api/apps/:id/data?generation=N` | Local; deletes all KV & blob data (uninstalled apps only) |
| GET | `/api/apps/:id/icon/:storeId/:digest` | Local/owner; serves declared bundle icon (`PNG`/`SVG`/`WebP`) with sandbox CSP |
| POST | `/api/apps/:id/sessions` | Local/owner; `{ digest, generation, clientId, windowId }` → `201 { sessionId, bundleUrl, expiresAt }` |
| POST | `/api/apps/:id/sessions/:session/renew` | Local/owner; sliding renewal → `{ ok, expiresAt }` |
| POST | `/api/apps/:id/sessions/:session/rpc` | Local/owner; `{ method, params? }` → method result (auto-renews session) |
| DELETE | `/api/apps/:id/sessions/:session` | Local/owner; releases session and revokes bundle token → `{ ok: true }` |
| GET/HEAD | `/app-bundle/:token/*path` | Local/owner (including opaque `Origin: null`); serves `/_axv/sdk.js` or static bundle files with strict per-token CSP |

## Bundle format (`axv-app.json`)

- Archive: `.zip` up to **16 MiB** compressed, **32 MiB** unpacked, at most **512** files. A single shared top-level directory is stripped automatically. Symlinks, traversal paths, and the reserved `_axv/` prefix are rejected.
- `axv-app.json` requires `schemaVersion: 2`, `apiVersion: 2`, namespaced `id` (e.g. `local.checklist`), `title` (1–80 chars), `version`, optional `description`, `entry` (default `index.html`), `icon` (curated Nextstep icon), `iconFile` (`.png`/`.svg`/`.webp` ≤ 256 KiB), `window` (`mode: "single" | "multi"`, default/min dimensions), and `capabilities` (`storage`, `clipboard`, `notifications`, `http: { domains }`).

## Browser broker

- Each mounted window creates a host-held `sessionId` and receives a separate read-only `bundleUrl` (`/app-bundle/<bundleToken>/<entry>`).
- HTML responses enforce `sandbox allow-scripts allow-forms; default-src 'none'; script-src <origin>/app-bundle/<token>/ 'wasm-unsafe-eval'; ...` with no `'unsafe-inline'` in `script-src`, `form-action 'none'`, and `connect-src` restricted strictly to the app's own bundle prefix.
- The host transfers a `MessagePort` via nonce handshake (`{ axv: 'connect', version: 2, nonce }`), pushes `init` and `theme` (`--ns-*` CSS variables), renews active sessions every 10 minutes, and brokers:
  - `kv.get`, `kv.set`, `kv.delete`, `kv.list` (1 MiB/key, optional `expectedRevision`)
  - `blob.put`, `blob.get`, `blob.delete`, `blob.list` (4 MiB/blob, 32 MiB total per app across KV + blobs)
  - `http.fetch` (host-proxied HTTPS to user-granted domains with private/loopback/CGNAT SSRF blocking)
  - `notifications.send` (attributed desktop notification toast after server grant check)
  - `clipboard.writeText`, `clipboard.readText` (active-window gated after server grant check)
  - `window.focus`, `window.setTitle`

## Service applications

- Service apps (`kind: "service"`) bind one of three targets via `POST /api/apps/services`:
  - `local`: Host loopback HTTP/WebSocket service (`127.0.0.1:<port><path>`, port `1024–65535`) with optional `remoteUrl` HTTPS fallback.
  - `vm`: VM project service (`projectId`, guest loopback port `1024–65535`, `path`) with optional published `remoteUrl` HTTPS fallback.
  - `url`: External public HTTPS web app (`https://...`, rejecting private/loopback hosts and embedded credentials).
- On the local desktop, `POST /api/apps/:id/launch` starts an ephemeral isolated `.localhost` loopback reverse proxy (`http://svc-<hex>.localhost:<ephemeralPort>`) for `local` and `vm` targets, enforcing exact Host/loopback verification, host-only cookies, and `frame-ancestors <desktopOrigin>`. Upgrading, disabling, uninstalling, or shutting down closes the proxy immediately.
- On remote transports (Tailscale / Cloudflare), `local` and `vm` services never expose loopback listeners; they open their configured `remoteUrl` (`mode: "remote-fallback"`) or return `mode: "local-only"` with guidance.

## CLI and live development

`axv app` talks to the verified local desktop recorded under `AXV_HOME/run/desktop.json` (see [Application command line](../startup.md#application-command-line) and the [starter template](../../examples/apps/starter/README.md)):

- `axv app init <dir>` scaffolds a CSP-compliant multi-file app (`axv-app.json`, `index.html`, `app.js`, `styles.css`, `icon.svg`).
- `axv app install <dir|zip>` packs a directory or reads a `.zip`, inspects requested capabilities (requiring explicit `--grant-all` or `--grants '<json>'` for new capabilities), and installs or upgrades the bundle.
- `axv app dev <dir>` watches `<dir>` for edits, re-packs and installs with `X-AXV-App-Dev: 1`, and broadcasts an SSE `catalog` event (`autoReload: true`) so open desktop windows hot-reload automatically without affecting normal upgrade prompts.
- `axv app connect`, `axv app list`, `axv app enable`, `axv app disable`, and `axv app uninstall [--purge-data]` manage both bundle and service apps from the terminal.
