# Third-party software

AXV's own source is licensed under the [MIT License](LICENSE). Dependencies, downloaded tools, and VM contents retain their own copyrights and licenses; AXV's MIT license does not relicense them.

## Visual references

The `mesh-network` icon is original AXV artwork under the MIT License informed by the [official Tailscale icon](https://github.com/tailscale/tailscale/blob/main/client/web/src/assets/icons/tailscale-logo.svg) (BSD-3-Clause); AXV includes no upstream SVG paths. The `cloud-tunnel` icon is original AXV artwork with no Cloudflare logo or third-party artwork. Tailscale and Cloudflare names and marks remain their own.

## Application distributions

The production executable embeds the React dashboard and links Go dependencies. Exact locked versions live in [pnpm-lock.yaml](pnpm-lock.yaml) and [apps/server/go.mod](apps/server/go.mod), and each release archive includes `build-info.json` recording the linked Go modules for that target.

Key bundled components:

- **Tailscale (`tailscale.com`, BSD-3-Clause):** Built with `ts_omit_webclient` so Tailscale's separate Web UI frontend is excluded.
- **CodeMirror 6 & Lezer (MIT):** Syntax-aware editor and diff views in Project Files.
- **xterm.js 6.0.0 (MIT):** Terminal emulation with a [pinned patch](patches/@xterm__xterm@6.0.0.patch) fixing empty alternate-screen buffer resize ([upstream issue #6163](https://github.com/xtermjs/xterm.js/issues/6163), [PR #6164](https://github.com/xtermjs/xterm.js/pull/6164/commits/86d30d7e88968d27b898838cf1b1885cdad109ea)). See [Development](docs/development.md#dependency-updates-and-patches) for patch maintenance.
- **go-oidc & go-jose (Apache-2.0):** Cloudflare Access JWT verification.

## Separately installed software and VM images

Application archives do not bundle Lima, Firecracker/jailer, Ubuntu base images, Linux kernels, `tmux`, Codex CLI, or `cloudflared`. Each retains its upstream license when installed separately. Guest image bundles include `LICENSE`, `build-info.json`, `os-packages.tsv`, and `os-release`, and preserve Ubuntu package copyright files under `/usr/share/doc`.
