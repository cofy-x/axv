# Native, device, and live acceptance

Manual checklists for physical devices, native hypervisors, and real-provider checks. Automated CI and unit/E2E verification live in [Development](development.md#verification).

Always use isolated profiles, synthetic data, and `.data/test` (or `AXV_TEST_TMPDIR`). Record commit SHA, OS/browser/device versions, commands, and sanitized results in the PR—never treat mocked fixtures as native acceptance.

## Browser installation & online reopen

Target desktop Chrome/Edge and physical iPhone Safari over an enrolled [Tailscale HTTPS](remote-access.md#tailscale) origin:

- **Install & reopen:** Verify OS icon/standalone launch, cold reopen, and existing-window activation across service restarts.
- **Auth & offline resilience:** Revoke/restore owner access and disconnect Wi-Fi/Tailscale while a dirty editor is open; verify drafts stay intact and `.draft.txt` download works offline without silent replay.
- **Upgrade & DB switch:** Replace production build A with B (different chunk hashes) at the same address/DB, and separately switch databases; verify no forced reload over dirty drafts and explicit new-page load. Run the automated Chromium reopen harness:

```sh
node scripts/verify/verify-online-reopen.mjs \
  --before .data/test/build-a/axv --before-report .data/test/build-a/dashboard-bundle.json \
  --after .data/test/build-b/axv --after-report .data/test/build-b/dashboard-bundle.json
```

Regenerate install PNGs from `apps/dashboard/public/favicon.svg` via `node scripts/build/render-install-icons.mjs` when updating the brand mark.

## Web Push acceptance

Use an isolated production profile, synthetic work, and a separately enrolled Tailscale HTTPS origin (never real profiles or public test listeners):

1. Open **Notifications** before opting in—confirm zero worker registration, permission prompt, subscription, or sender key.
2. On desktop Chrome/Edge and an installed iPhone/iPad Home Screen app, explicitly subscribe and send a synthetic test; record vendor acceptance separately from actual background/lock-screen display.
3. Disconnect only the receiving device's Tailscale (keeping Internet up), send a synthetic test from another owner client, confirm the minimal alert arrives, then reconnect Tailscale and click through to verify exact target resolution without discarding open dirty editors.
4. Verify worker has no fetch interception/caching, test **Disable server delivery** vs **Unsubscribe**, and confirm key rotation / store replacement never adopts prior endpoints.

## Physical touch & narrow-screen acceptance

Test on owner-controlled physical iPhone Safari, iPad Safari, or Android Chrome over Tailscale HTTPS (using a disposable synthetic workspace):

- **Software keyboard & viewport:** Focus VM file editor and Host Terminal; test IME composition, keyboard show/hide, and rotation—verify caret visibility, reachable controls, and restored geometry.
- **Touch & menus:** Scroll long file lists and overflowing Dock without accidental activation; test long-press selection/paste, modal focus return, and hidden-terminal inertness across workspace switches.
- **Drafts & terminal:** Confirm dirty edits survive rotation/keyboard toggle/workspace switches and terminal touch scroll produces no duplicate input.
- _(No device-cloud job is configured; any future cloud device run must use strictly synthetic fixtures and never weaken local access rules or touch personal tailnets.)_

## Live Tailscale and Cloudflare acceptance

On Linux, capture and compare the host network baseline before/after Tailscale tests to verify AXV leaves host networking untouched:

```sh
node scripts/verify/verify-tsnet-host.mjs capture
node scripts/verify/verify-tsnet-host.mjs compare --before /absolute/capture.json
```

- **Live Tailscale:** From an independent owner device over `.ts.net` HTTPS, verify normal TLS, owner access, local-only route denial, a ≥ 90s Host Terminal session, remote-only disconnect on **Disable**, and identity preservation on re-enable.
- **Live Cloudflare:** With an admin-provisioned Access app (≤ 15-minute session) and external tunnel, verify owner access, non-owner rejection, Host Terminal, Codex reattach, local-only denial, and expiry termination without lease extension. For service publishing, test `owner` and `public` publications on an exclusive cookie site, restart-closed behavior until explicit **Resume**, live stream teardown on **Unpublish**, and preservation of unrelated tunnel rules.

## Native daemon smoke

After `make build`, run `node scripts/verify/smoke-daemon.mjs` inside a macOS GUI login or Linux systemd user session when changing background supervision or env propagation.

## Real Codex acceptance

Ensure host Codex CLI is signed in and the project is trusted, build `dist/axv`, install Chromium, and run:

```sh
make verify-codex-live   # or: pnpm verify:codex-live /absolute/project
```

For full TUI activity checks (isolated profile + tmux socket), verify concurrent `on-request` approvals, pending user-input persistence across desktop restart, exact interrupted-event dismissal, and controlled transport faults (loopback listener closing before TLS).

## Live workflow acceptance

Use the official Codex CLI, Git and Python 3 on a host where the provider sandbox works. This opt-in test consumes provider quota, runs real commands and writes only synthetic acceptance projects. Start in the AXV checkout. Create a private test root **outside** the checkout and sign in to a disposable provider profile. Keep the test root private and use it only for this check.

```sh
mkdir -p "$HOME/.cache"
export AXV_TEST_TMPDIR="$(mktemp -d "$HOME/.cache/axv-workflows.XXXXXX")"
mkdir -m 700 "$AXV_TEST_TMPDIR/live-home" "$AXV_TEST_TMPDIR/provider"
HOME="$AXV_TEST_TMPDIR/live-home" CODEX_HOME="$AXV_TEST_TMPDIR/provider" codex login
AXV_TEST_LIVE_PROJECTS=1 fnm exec --using="$(cat .node-version)" -- \
  node scripts/ci/test-go.mjs -timeout 50m -count=1 -v \
  -run '^TestLiveWorkflowProjects$' ./apps/server/internal/workflows
AXV_TEST_LIVE_CYCLE=1 fnm exec --using="$(cat .node-version)" -- \
  node scripts/ci/test-go.mjs -timeout 30m -count=1 -v \
  -run '^TestLiveProjectCycle$' ./apps/server/internal/workflows
```

Inspect the printed evidence directory under `AXV_TEST_TMPDIR`. Keep the generated drafts, template and run records private. Record only sanitized results. Sign out of the disposable Codex profile when finished and unset `AXV_TEST_TMPDIR` in your shell.

1. **Duration parser** starts with a small Git repository, compatibility instructions and passing seconds and minutes checks. Verify two distinct iterations add hours and days, the independent Python assertions pass, and the second selection receives the first accepted handoff in a new thread.
2. **Field guide** adapts the portable method to a non-Git documentation collection. Confirm a linked CSV walkthrough, a separate validation command, review, retrospective and handoff. Inspect the adapted prompts for project separation.
3. **Lengths** runs the fixed cycle with two local Git commits. Check the original metre conversion, the new units, the project rule and both trusted checks per round. Compare the writer identity with the topic and handoff threads. Confirm a fresh second writer received the exact accepted prompt and skipped selection.
4. In a separate disposable profile, repeat a short run in the browser. Close the window and reload, inspect an approval, pause after an iteration and verify the same run reopens. Interrupt the desktop while a stage is active. On restart inspect the interrupted attempt before authorizing recovery. Verify another workflow cannot take the project while recovery is pending.

The [Workflows guide](workflows.md) covers the first owner-run trial. Deterministic browser fixtures and process tests remain available without a provider account.

## Native VM acceptance

### macOS Lima

Verify warm-cache reuse, package-source isolation, and VM lifecycle across two isolated profiles (honors user [shared download cache](startup.md#shared-download-cache); set `AXV_VM_VERIFY_KEEP_FAILURE=1` to inspect failures):

```sh
node scripts/verify/verify-vm-cache.mjs --yes
AXV_VM_VERIFY_IMAGE_BUNDLE=/absolute/bundle/manifest.json node scripts/verify/verify-vm-preparation.mjs --yes
```

Pass `--executable /absolute/verified-application/axv` when verifying a Guest release candidate.

### Linux Firecracker

Run as **root** on a Linux KVM host with [host prerequisites](startup.md#linux-privilege-boundary), systemd 254+, OpenSSH, and Playwright Chromium (`pnpm exec playwright install --with-deps chromium`). Exercises Firecracker lifecycle, retained-volume Git/file confinement, cgroup v2 persistent tasks, initialization, local previews, and offline backups:

```sh
node scripts/verify/verify-vm-firecracker.mjs --yes \
  --image-bundle /absolute/bundle/manifest.json \
  --executable /absolute/verified-application/axv \
  --kernel /absolute/vmlinux --kernel-sha256 <reviewed-sha256> \
  --firecracker /absolute/firecracker --jailer /absolute/jailer \
  --version <firecracker-version> --subnet <unused-private-/22>
```

Add `--docker-uplink <interface>` on Docker hosts with restrictive forwarding, or omit `--executable` to test the current checkout. Before approving a new kernel/runtime pair, verify `CONFIG_FHANDLE`, ext4 export handles, virtio/vsock, unified cgroup v2 (`cpu`/`memory`/`pids`), `cgroup.kill`, and atomic `clone3`.

- **Reviewed Linux amd64 inputs:** Pinned Firecracker/jailer digests live in `apps/server/internal/compute/hostinstall/runtime_linux.go` and the pinned Linux kernel digest lives in `apps/server/internal/compute/artifacts/firecracker.go`.
- **Focused kernel firewall test (root, no VM image):** `AXV_TEST_FIRECRACKER_NETWORK=1 node scripts/ci/test-go.mjs -race -run TestNativeFirewallIPv4Egress -v ./apps/server/internal/compute/provider/firecracker`
- **Local OpenSSH framing test (no VM):** `AXV_TEST_TMPDIR=.data/test AXV_TEST_OPENSSH=1 node scripts/ci/test-go.mjs -race -run TestNativeOpenSSH -v ./apps/server/internal/platform/sshstream`
