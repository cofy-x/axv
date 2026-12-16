# AXV guest images

Explicit recipes for building immutable Linux guest images for **Firecracker** (`ext4`) and **Lima** (`qcow2`). Image builds run on a dedicated native Linux builder separately from AXV application startup; `axv` never mutates or updates an existing guest image on VM start.

Authoritative references:

- Image capability contract & runtime handshake: [VM platform](../../docs/vm-platform.md#image-and-capability-contract)
- Guest protocol, project files, and cgroup task enforcement: [Guest API](../../docs/api/guest.md)
- Default image selection, mirrors, and Linux bundle installation: [Startup](../../docs/startup.md)
- Release packaging, provenance, and publication: [Releasing](../../docs/releasing.md#vm-image-publication)
- Native acceptance checklists and platform status: [Acceptance](../../docs/acceptance.md) · [Project status](../../README.md#project-status)

## Layout

| Path | Lifecycle | Purpose |
| --- | --- | --- |
| `build-firecracker.sh` | Host builder | Builds a `2047 MiB` ext4 Firecracker bundle via Docker |
| `build-lima.sh` | Host builder | Builds a compressed qcow2 Lima bundle via offline loop-mount chroot |
| `lib/common.sh` | Host builder | Shared validation, temp workspace, Go build, manifest, notices, and checksum helpers |
| `build/` | Build-time only | `Dockerfile`, `install-base.sh`, and `package-inventory.py` (staged under `/tmp/axv-build` and removed before finalizing the image) |
| `rootfs/bin/` | Guest runtime | `/usr/local/lib/axv/prepare-guest` (Firecracker) and `/usr/local/lib/axv/prepare-tasks` (shared) |
| `rootfs/systemd/` | Guest runtime | Systemd units for Firecracker (`axv-guest-firecracker.service`, `axv-prepare.service`), Lima (`axv-guest-lima.service`), and private SSH (`axv-ssh.service`) |
| `templates/` | Release artifact | `THIRD_PARTY_NOTICES.md` copied into `/usr/share/doc/axv-guest/` |

Shared scripts owned by `apps/server` and bundled at build time:

- [`apps/server/internal/compute/ubuntu_configure.sh`](../../apps/server/internal/compute/ubuntu_configure.sh) — build-time APT source configuration (removed from image after install)
- [`apps/server/internal/guest/internal/access/provision.sh`](../../apps/server/internal/guest/internal/access/provision.sh) — installed as `/usr/local/lib/axv/prepare-ssh`

## Prerequisites and environment

Run both builders as **root** on a native Linux (`amd64` or `arm64`) host with the pinned Go and Node.js toolchains (`.go-version`, `.node-version`). Frontend dependencies are not required.

| Target | Required host tools |
| --- | --- |
| Firecracker | `docker`, `go`, `node`, `mkfs.ext4`, `tar`, `truncate`, `sha256sum` |
| Lima | `qemu-img`, `losetup`, `blkid`, `growpart`, `e2fsck`, `resize2fs`, `mount`, `umount`, `mountpoint`, `chroot`, `install`, `go`, `node`, `sha256sum` |

| Variable | Applies to | Default | Description |
| --- | --- | --- | --- |
| `BASE_IMAGE` | Firecracker | _(required)_ | Pinned native `ubuntu:24.04@sha256:<64-hex>` OCI digest |
| `CLOUD_IMAGE_SHA256` | Lima | _(required)_ | Reviewed 64-char SHA-256 of the base Ubuntu cloud image |
| `AXV_GUEST_PACKAGE_SOURCE` | Both | `preserve` | `preserve`, `official`, or `aliyun` (see [Package source selection](#package-source-selection)) |
| `AXV_IMAGE_BUILD_TMPDIR` | Both | `${TMPDIR:-/tmp}` | Parent directory for private build scratch workspaces (removed on exit) |

## Build Firecracker image

```sh
sudo env "PATH=$PATH" \
  BASE_IMAGE=ubuntu:24.04@sha256:<reviewed-native-image-digest> \
  bash images/guest/build-firecracker.sh /absolute/new-firecracker-bundle
```

- Pins Docker to the builder's native platform (`linux/amd64` or `linux/arm64`) with `--no-cache` and rejects platform mismatches before export.
- Creates a fresh **2047 MiB** ext4 image to stay under GitHub's 2 GiB release asset limit; never truncate an existing ext4 image to shrink it. VM creation expands each machine's private copy to the requested GiB size.
- Supply and verify a compatible Firecracker kernel separately. On supported Linux hosts, [`axv host install-service`](../../docs/startup.md#linux-privilege-boundary) provisions the pinned guest image and kernel; see [manual bundle installation](../../docs/startup.md#linux-guest-bundle-installation) for custom bundles.

## Build Lima image

Fetch a reviewed native Ubuntu cloud base (`ubuntu-arm64` or `ubuntu-amd64`), then build into a new bundle directory without modifying the input disk:

```sh
axv cache fetch ubuntu-arm64 --output /absolute/build-input/base.img
sudo env "PATH=$PATH" \
  CLOUD_IMAGE_SHA256=<reviewed-base-sha256> \
  bash images/guest/build-lima.sh /absolute/build-input/base.img /absolute/new-lima-bundle
```

Select the finished bundle explicitly with:

```sh
axv setup --image-source bundle --image-bundle /absolute/new-lima-bundle/manifest.json
```

## Package source selection

Set `AXV_GUEST_PACKAGE_SOURCE=preserve|official|aliyun` (unset defaults to `preserve`). When set to `official` or `aliyun`, `install-base.sh` bootstraps `ca-certificates` and `python3` if absent from the base image, applies the shared [Ubuntu source script](../../apps/server/internal/compute/ubuntu_configure.sh), refreshes APT indexes with `--error-on=any`, upgrades installed base packages, and installs declared dependencies before capturing the final OS package inventory.

[Source policy](../../docs/startup.md#download-mirrors-and-guest-package-sources) owns supported Ubuntu releases, mirror URLs, signing checks, and running-VM maintenance (`axv vm package-source`).

## Bundle outputs and immutability

Each completed bundle directory contains:

| Output | Contents |
| --- | --- |
| `root.ext4` or `root.qcow2` | Immutable root filesystem with cleared `/etc/machine-id` (zero-byte regular file) and no SSH host keys or per-machine AXV state |
| `manifest.json` | Provider, architecture, rootfs digest, and guest capability metadata |
| `base-image.txt` / `base-image.sha256` | Pinned base OCI reference (Firecracker) or base cloud-image SHA-256 (Lima) |
| `distribution/axv-guest/` | Exported copy of `/usr/share/doc/axv-guest/`: `LICENSE`, [THIRD_PARTY_NOTICES.md](templates/THIRD_PARTY_NOTICES.md), `build-info.json`, Go `licenses/`, `os-packages.tsv`, `os-release`, and `os-distribution/` (with its own `SHA256SUMS`) |
| `SHA256SUMS` | Top-level checksums covering the disk, manifest, base identity, and exported distribution files (`sha256sum --check SHA256SUMS`) |

Invariants enforced at build time:

- **Clean base only:** `install-base.sh` refuses any input already containing `/etc/axv/guest.json`, `/etc/ssh/axv`, `/var/lib/axv-ssh`, `/var/lib/axv`, or a conflicting `axv` UID/GID (must be `1000`).
- **No build-tool leakage:** Only runtime binaries (`/usr/local/bin/axv-guest`), helpers (`/usr/local/lib/axv/prepare-{ssh,tasks}` plus `prepare-guest` on Firecracker), `/usr/share/axv/image.json`, `/usr/share/doc/axv-guest`, and systemd units are installed into the image.
- **Keep bundles outside the repository** and follow [VM image publication](../../docs/releasing.md#vm-image-publication) before releasing any candidate.
