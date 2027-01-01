# Remote access and service publishing

Operator setup and CLI reference for optional **Tailscale** private HTTPS and **Cloudflare Access / service publishing**. Both transports are disabled by default; local access remains primary. See [security boundaries](api/README.md#access-and-identity-boundaries) for authorization invariants and [acceptance](acceptance.md#live-tailscale-and-cloudflare-acceptance) for live verification.

## Tailscale

AXV embeds its own [tsnet](https://tailscale.com/docs/features/tsnet) node and serves the production desktop over HTTPS on macOS and Linux without requiring the system Tailscale service or modifying host DNS, routes, or firewall rules.

### Enable via desktop or CLI

- **Desktop:** Open **Tailscale** and choose **Enable**, then complete **Authorize** with the workstation owner's Tailscale account.
- **CLI (local or headless):**

```bash
axv remote status [--json]
axv remote enable [--hostname axv-workstation] [--owner-user-id 12345]
axv remote disable
```

When the desktop is running, `axv remote enable` starts the embedded node immediately and prints the authorization or `.ts.net` HTTPS URL; when stopped, it persists `remote.enabled: true` in `AXV_HOME/config.json`.

### Configuration and prerequisites

```json
{
  "remote": {
    "enabled": false,
    "hostname": "axv-workstation",
    "owner_user_id": "12345"
  }
}
```

- Enable **MagicDNS** and **HTTPS certificates** in [Tailscale DNS settings](https://login.tailscale.com/admin/dns) and allow owner devices to reach this node on TCP 443.
- First enrollment binds the stable untagged owner user ID and node ID under `AXV_HOME/tailscale/` (treat as credentials; never copy across profiles). Editing `config.json` requires disable + re-enable to apply.
- Certificates renew in the background while a valid certificate remains active; an expired certificate or identity mismatch withdraws the listener until resolved locally.
- **Disable** immediately closes remote browsers (ending remote Host Terminal shells while Codex runs, VMs, and local clients continue) and retains credentials for re-enabling.

## Cloudflare Access

Optional alternative for browser access without a Tailscale client (can coexist with Tailscale). AXV exposes an authenticated loopback listener; you operate Cloudflare Access and `cloudflared` on the same machine.

### Desktop Access setup

1. Create a self-hosted [Cloudflare Access application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) covering the **entire** desktop hostname with an explicit owner policy and MFA (no Bypass/public policies). Set session duration to **at most 15 minutes** on both the application and every matching Allow policy; AXV rejects longer JWTs.
2. Obtain your stable Access user ID (`sub` claim—inspect tokens locally; never paste JWTs into online decoders or logs). AXV never auto-enrolls the first visitor.
3. Configure and enable locally via **Cloudflare → Setup → Desktop access**, or add to `AXV_HOME/config.json`:

```json
{
  "cloudflare": {
    "enabled": false,
    "listen": "127.0.0.1:3002",
    "origin": "https://axv.example.com",
    "issuer": "https://your-team.cloudflareaccess.com",
    "audience": "your-access-application-aud",
    "owner_subject": "your-stable-access-user-id"
  }
}
```

4. Point `cloudflared` to the loopback listener while preserving the public `Host` header (never route to the ordinary local desktop port):

```yaml
ingress:
  - hostname: axv.example.com
    service: http://127.0.0.1:3002
  - service: http_status:404
```

5. Verify from another browser that the owner succeeds, other users are denied, and local-only settings stay rejected (`axv remote cloudflare status [--json]`).

Connections terminate at the original signed JWT expiry (≤ 15 minutes) without renewal on reconnect. Editing settings requires disabling and re-enabling locally.

## Cloudflare publishing

Publishes selected VM project HTTP services on isolated hostnames independently of local `.localhost` previews.

### Account setup

Prepare a Cloudflare zone, an existing remotely managed Tunnel, and a running `cloudflared` connector on the host. Create a scoped API token with **DNS Edit** (zone), **Cloudflare Tunnel Edit** (account), zone/tunnel read permissions, and optional **Zone Analytics Read**. Connect locally via **Cloudflare → Setup → App publishing** (stored only in private `AXV_HOME/config.json`):

```json
{
  "cloudflare": {
    "management": {
      "api_token": "your-scoped-api-token",
      "account_id": "your-account-id",
      "zone_id": "your-zone-id",
      "tunnel_id": "your-existing-tunnel-id",
      "domain": "example.net",
      "listen": "127.0.0.1:3003",
      "audience": "your-publishing-access-application-aud"
    }
  }
}
```

- `domain` must be a dedicated registrable domain (distinct from the desktop domain) or a browser-recognized PSL suffix; ordinary subdomains like `apps.example.com` are rejected.
- Each publication gets `<name>-<32-hex>.<domain>` and **permanently reserves** its cookie site even after Unpublish. Ensure edge SSL covers the generated depth.
- `listen` defaults to `127.0.0.1:3003` (must differ from desktop listener). Owner-only publications require a ≤ 15-minute Access application `audience`; explicit `--visibility public` requires none.

### Publishing CLI

```bash
axv remote cloudflare config
axv remote cloudflare check --force
axv remote cloudflare traffic --hours 24
axv remote cloudflare publications
axv remote cloudflare publish PROJECT_ID --port 3000 --name editor --domain example.net
axv remote cloudflare unpublish PUBLICATION_ID
axv remote cloudflare retry PUBLICATION_ID
```

- Visibility defaults to `owner` (`--visibility public` for public visitors); `--binding-file` accepts a captured `axv vm project binding` file.
- Use `axv remote cloudflare configure --file SETTINGS.json` (or `-` for stdin) to apply config without putting tokens in argv; use **Rotate token** to replace credentials without removing publications.
- **Unpublish** closes local access before DNS/ingress cleanup without stopping the VM process. After a desktop restart, retained publications stay closed until explicitly **Resumed**.
