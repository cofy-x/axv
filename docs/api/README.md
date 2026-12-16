# AXV API & security boundaries

Owns shared HTTP/WebSocket access boundaries, transport error contracts, and non-obvious feature invariants across the desktop service. Exact routes, JSON fields, validation limits, and error codes live in the Go `apps/server/internal/*/httpapi` handlers and their contract tests.

## External and cross-version contracts

- [Installed applications API](apps.md): Public manifest (`axv-app.json`), sandbox broker (`window.axv` SDK), Service Apps, and `axv app` CLI.
- [Guest execution API](guest.md): Host↔Guest protocol v3 (exec, terminals, project files, tasks, GitHub reads, in-VM Codex, SSH).

## Transport and error envelope

- The desktop service exposes `/api/*` on the same origin as the production UI (Vite proxies `/api` in dev). The private compute host exposes `/v1/*` over a local Unix socket; SSH metadata and streams stay private-host-only.
- Application JSON failures return `{ "error": "Readable message", "code": "stable_code" }` with `Cache-Control: no-store`. Check HTTP status before decoding; interpret error codes within their route domain (`409` is not always a revision conflict).
- Never auto-retry uncertain mutations (compute ops, guest exec/writes, Codex start/continue, notification sends, Cloudflare publications): inspect durable status/receipts first.

## Access and identity boundaries

- **Local loopback boundary:** `platform/httpaccess` requires an actual loopback peer and loopback `Host` (`localhost` or loopback IP). Forwarded headers never override peer identity. Mutations and WebSocket upgrades require an exact matching `Origin` (ordinary desktop-state mutations permit an omitted `Origin`).
- **Cross-origin / sandbox isolation:** All `/api/*` routes reject `Origin: null` and `Sec-Fetch-Site: cross-site` or `same-site` (even simple GETs), preventing sandboxed app frames and preview pages from calling desktop APIs directly.
- **Database & store preconditions:** Desktop-store routes require `X-AXV-Database-ID` (`409 database_changed` halts writes without re-bootstrapping). Installed-app routes require `X-AXV-Apps-Store`. Compute project routes require `X-AXV-Host-ID` plus exact environment bindings.
- **Tailscale remote access (`tailnet/access`):** Authenticates every request (UI and API) via the embedded node's `WhoIs`, requiring an unexpired untagged peer with a stable node ID matching the bound owner's numeric user ID. Active requests (including WebSockets) recheck peer authorization every **5 seconds** (5s timeout). Never trusts `Tailscale-*` or forwarded headers.
- **Cloudflare Access (`cloudflare/access`):** Verifies `Cf-Access-Jwt-Assertion` (`type: app`, RS256 against team JWKS, exact issuer, audience, and configured owner `sub`—never auto-enrolls first visitor) on a dedicated loopback listener with exact public HTTPS `Host`/`Origin`. Rejects JWTs with `exp - iat > 15 minutes` and terminates HTTP/SSE/WS streams at the original signed expiry without renewal on reconnect.
- **Remote route allowlist (`server/remote_policy.go`):** New API families default to denied on remote transports. VM preparation, remote/Cloudflare/Pocket Alert setup, app install/uninstall/grants, GitHub Review account/settings/VM-target config, `/api/runtime`, `/v1/*`, local previews, and Guest SSH remain strictly machine-local (`403 remote_local_only` / `404`).

## Feature-specific API invariants

- **Cloudflare service publishing (`cloudflare/publish`):** Every publication receives a generated `<name>-<32-hex>.<domain>` hostname on a dedicated registrable domain or PSL suffix (ordinary subdomains rejected) and **permanently reserves** its cookie site even after Unpublish. `/__axv/isolation` verifies host-only cookie enforcement before proxying; service workers are rejected, `Set-Cookie` is rewritten host-only, and Access/AXV headers are stripped. Unpublish revokes local streams before cloud cleanup; desktop restarts leave retained routes closed until explicit Resume.
- **Work notifications (`internal/notifications`):** Disabled by default; content-free observations only (never approves requests or controls execution). Each send persists a durable `sending` receipt before HTTP I/O (10s timeout, no redirects, max 3 attempts; lost responses become `uncertain`). Web Push permits only Google FCM, Mozilla Autopush, and dot-boundary `push.apple.com` endpoints with RFC 8291 encrypted minimal payloads (≤ 2 KiB) and a narrow notification-only worker at `/axv-push/worker.js` (`connect-src 'none'`, zero fetch interception or caching). Return links grant no authority.
- **GitHub Review (`internal/githubreview`):** Jobs key on `(githubLogin, repository, number, baseSha, headSha)`. PR titles/descriptions are treated as untrusted author context; non-interactive Codex runs with no GitHub credentials or shell. Daily budget (`dailyLimit`, default 10) reserves transactionally on Codex start only—reopens, check refreshes, VM tests, and draft edits consume no quota. `publishRepositories` must stay empty (AXV never auto-posts comments to GitHub). Two-leg candidate comparisons run the operator-confirmed assertion on both merge base and PR head in the same VM boot.
- **VM project previews (`compute/preview`):** Local-only ephemeral `.localhost` reverse proxies bound to exact `(host, project, boot, guestInstance)` identities, rechecked per request; Stop revokes forwarding without killing the guest process.
