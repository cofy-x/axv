# Releases and distribution

Build, verify, and publish AXV application and Guest releases. See [Development](development.md#verification) for CI and [Acceptance](acceptance.md) for native checks.

## Version and source

- Use `major.minor.patch` with optional prerelease suffix (`-rc.<n>` for application prereleases; `-guest.<n>` for Guest releases so the Lima picker discovers them). Never reuse a tag or mix Guest assets into an application release.
- Keep the three JS manifests aligned on the shared base version (`private: true`). Release only from a reviewed commit on `main` with passing CI and a clean checkout, and note breaking [store baseline changes](storage.md#desktop-database-baseline) in release notes.

## Application releases

Push an annotated tag on `main` — or run [`.github/workflows/release.yml`](../.github/workflows/release.yml) via `workflow_dispatch` (pass `-f publish=true` to publish directly without an extra step). A single `ubuntu-24.04` runner builds the dashboard once, cross-compiles `linux/amd64`, `linux/arm64`, and `darwin/arm64`, runs Linux `make smoke-production`, attests all archives + `SHA256SUMS`, and stages a GitHub **Draft** release with auto-generated notes:

```sh
VERSION='0.1.0-rc.15'
TAG="v$VERSION"
git tag -a "$TAG" HEAD -m "AXV $TAG"
git push origin "refs/tags/$TAG"
```

After downloading `axv_${VERSION}_darwin_arm64.tar.gz` from the draft on Apple Silicon, run production smoke and publish:

```sh
VERSION="$VERSION" AXV_SMOKE_BINARY='/absolute/extracted/axv' make smoke-production
gh release edit "$TAG" --repo cofy-x/axv --tag "$TAG" --verify-tag \
  --draft=false --prerelease --latest=false
gh release verify "$TAG" --repo cofy-x/axv
```

| Release asset | Contents |
| --- | --- |
| `axv_<version>_<os>_<arch>.tar.gz` | Embedded binary (`linux_amd64`, `linux_arm64`, `darwin_arm64`), `LICENSE`, `THIRD_PARTY_NOTICES.md`, `build-info.json`, `README.txt` |
| `SHA256SUMS` | Combined SHA-256 manifest of the release archives |
| `provenance.json` | GitHub Sigstore build-provenance bundle covering the archives and `SHA256SUMS` |

For local native packaging:

```sh
VERSION='<unused-application-version>' make build
VERSION='<unused-application-version>' make smoke-production
VERSION='<unused-application-version>' node scripts/release/package-release.mjs
```

Archives bundle neither Node, VM providers, kernels, Codex, nor credentials; platform code signing/notarization remain unavailable.

## Verify build provenance

Verify any published release tag and its immutable assets directly with `gh`:

```sh
gh release verify "v$VERSION" --repo cofy-x/axv
```

Or verify downloaded files offline against `provenance.json` and `SHA256SUMS`:

```sh
(cd "$DOWNLOAD_DIRECTORY" && sha256sum --check --strict SHA256SUMS)
gh attestation verify "$DOWNLOAD_DIRECTORY/SHA256SUMS" \
  --repo cofy-x/axv --bundle "$DOWNLOAD_DIRECTORY/provenance.json"
```

## VM image publication

Guest images have independent versions and releases ([image recipes](../images/guest/README.md#bundle-outputs-and-immutability)). Push an annotated `v*-guest.*` tag to trigger [`.github/workflows/guest-images.yml`](../.github/workflows/guest-images.yml) for `lima-arm64` (using its pinned Ubuntu 24.04 minimal arm64 default), or dispatch manually for `firecracker-amd64` / custom base digests:

```sh
VERSION='0.1.0-guest.7'
TAG="v$VERSION"
git tag -a "$TAG" HEAD -m "AXV $TAG"
git push origin "refs/tags/$TAG"
```

The workflow packages `axv_guest_<version>_<provider>_<arch>.{tar.gz,qcow2|ext4}`, `candidate.json`, `SHA256SUMS`, and `provenance.json` via `scripts/release/package-guest-release.mjs`, attests them, and stages a **Draft** release.

Before publishing (`gh release edit "$TAG" --draft=false --prerelease --latest=false` + `gh release verify "$TAG"`):

1. Run native acceptance against the exact candidate bundle and verified app binary ([macOS Lima](acceptance.md#macos-lima) or [Linux Firecracker](acceptance.md#linux-firecracker)).
2. After publication, verify Lima official picker discovery (`axv setup --image-source official`) or Firecracker [manual bundle install](startup.md#linux-guest-bundle-installation); update `apps/server/internal/compute/artifacts/firecracker.go` when changing the Linux installer default.

For local Guest packaging (add `--local` for uncommitted changes):

```sh
VERSION='<unused-guest-version>' node scripts/release/package-guest-release.mjs --bundle /absolute/new-guest-bundle
```
