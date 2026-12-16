# Releases and distribution

Build, verify, and publish AXV application and Guest releases. See [Development](development.md#verification) for CI and [Acceptance](acceptance.md) for native checks.

## Version and source

- Use `major.minor.patch` with optional prerelease suffix (`-rc.<n>` for application prereleases; `-guest.<n>` for Guest releases so the Lima picker discovers them). Never reuse a tag or mix Guest assets into an application release.
- Keep the three JS manifests aligned on the shared base version (`private: true`). Release only from a reviewed commit on `main` with passing CI and a clean checkout, and note breaking [store baseline changes](storage.md#desktop-database-baseline) in release notes.

## Build a candidate

Run [`.github/workflows/release.yml`](../.github/workflows/release.yml) to build/smoke Linux amd64/arm64 and cross-build macOS arm64. After [verifying provenance](#verify-build-provenance), extract the macOS archive on Apple Silicon and run:

```sh
VERSION='<candidate-version>' AXV_SMOKE_BINARY='/absolute/extracted/axv' make smoke-production
```

For local native packaging (uses `scripts/release/package-release.mjs`; `render-homebrew-formula.mjs` renders a Homebrew Formula from published checksums):

```sh
axv_candidate_version='<unused-application-version>'
make deps
VERSION="$axv_candidate_version" node scripts/release/package-release.mjs --check-version
VERSION="$axv_candidate_version" make build
VERSION="$axv_candidate_version" make smoke-production
VERSION="$axv_candidate_version" node scripts/release/package-release.mjs
```

| Bundle output | Contents |
| --- | --- |
| `axv_<version>_<os>_<arch>.tar.gz` | Embedded binary (`linux_amd64`, `linux_arm64`, `darwin_arm64`), license/notices (`THIRD_PARTY_NOTICES.md` + `licenses/`), `build-info.json` |
| `SHA256SUMS` | Combined SHA-256 manifest of the release archives |
| `provenance.json` | GitHub Sigstore build-provenance bundle covering the archives and `SHA256SUMS` |

Archives bundle neither Node, VM providers, kernels, Codex, nor credentials; platform code signing/notarization remain unavailable.

## Verify build provenance

Take `SOURCE_SHA` (40 lowercase hex chars) from the reviewed candidate run's `head_sha` independently of the downloaded bundle, then verify with `gh` CLI:

```sh
# Full multi-platform application bundle (or replace --all-targets with --os linux --arch amd64):
node scripts/release/verify-release-provenance.mjs --kind app --version "$VERSION" \
  --all-targets --source "$SOURCE_SHA" --directory "$DOWNLOAD_DIRECTORY"

# Guest candidates (Firecracker amd64 or Lima arm64):
node scripts/release/verify-release-provenance.mjs --kind guest --version "$VERSION" \
  --source "$SOURCE_SHA" --directory "$DOWNLOAD_DIRECTORY"
node scripts/release/verify-release-provenance.mjs --kind guest --provider lima --arch arm64 \
  --version "$VERSION" --source "$SOURCE_SHA" --directory "$DOWNLOAD_DIRECTORY"
```

Verify `licenses/manifest.json` against [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) (`scripts/release/release-notices.mjs` collects notices at build time).

## Review and publish

1. Confirm the tag is unused, CI passed on `SOURCE_SHA`, release immutability is enabled, and provenance + checksums pass (for apps, also test [archive installation](startup.md#install-a-release-archive) in an isolated `AXV_HOME`).
2. Tag `SOURCE_SHA` and run [`.github/workflows/release-draft.yml`](../.github/workflows/release-draft.yml) to stage a private draft (fast CDN download for local acceptance; pass `-f publish=true` to publish directly after acceptance):

```sh
TAG="v$VERSION"
git tag -a "$TAG" "$SOURCE_SHA" -m "AXV $TAG"
git push origin "refs/tags/$TAG"
gh workflow run release-draft.yml --repo cofy-x/axv --ref main \
  -f run_id="$CANDIDATE_RUN_ID" -f version="$VERSION"
```

3. Update release notes (`gh release edit`) and verify tag peel to `SOURCE_SHA` plus asset sizes/digests:

```sh
git ls-remote origin "refs/tags/$TAG^{}"
gh release view "$TAG" --repo cofy-x/axv --json isDraft,isPrerelease,assets \
  --jq '{isDraft, isPrerelease, assets: [.assets[] | {name, state, size, digest}]}'
```

4. Publish the reviewed draft and verify immutability + attestations:

```sh
gh release edit "$TAG" --repo cofy-x/axv --tag "$TAG" --verify-tag \
  --draft=false --prerelease --latest=false
gh release verify "$TAG" --repo cofy-x/axv
```

Smoke-test public [application installation](startup.md#installation-and-updates) or [Guest discovery](#review-and-publish-the-guest) after publishing; issue a new version for fixes.

## VM image publication

Guest images have independent versions and releases ([image recipes](../images/guest/README.md#bundle-outputs-and-immutability)). [`.github/workflows/guest-images.yml`](../.github/workflows/guest-images.yml) builds `firecracker-amd64` or `lima-arm64` (with pinned default Ubuntu 24.04 minimal arm64 inputs), packages via `scripts/release/package-guest-release.mjs` (`axv_guest_<version>_<provider>_<arch>.{tar.gz,ext4|qcow2}`, `candidate.json`, `SHA256SUMS`, `provenance.json`), and attests the four core assets.

For local packaging (add `--local` for uncommitted changes):

```sh
VERSION='<unused-guest-version>' node scripts/release/package-guest-release.mjs --bundle /absolute/new-guest-bundle
```

### Review and publish the Guest

Follow [Review and publish](#review-and-publish) and complete these image checks before publishing:

1. Verify build metadata, declared capabilities, guest executable digest, and bundled Go/OS notices (`os-distribution/SHA256SUMS`).
2. Inspect the disk image for cleared machine IDs and SSH host keys, with no AXV config, tokens, SSH client keys, or task state.
3. Run native acceptance against the exact candidate image and verified app binary ([Linux Firecracker](acceptance.md#linux-firecracker) or [macOS Lima](acceptance.md#macos-lima)).
4. After publication, verify Lima official picker discovery ([VM setup](vm-platform.md#environment-preparation)) or Firecracker [manual bundle install](startup.md#linux-guest-bundle-installation); update `apps/server/internal/compute/artifacts/firecracker.go` when changing the Linux installer default.
