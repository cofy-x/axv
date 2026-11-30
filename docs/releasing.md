# Releases and distribution

Build, verify and publish AXV application and Guest releases here. See [development](development.md#verification) for CI, [acceptance](acceptance.md) for native checks, and [project status](../README.md#project-status) for supported capabilities.

## Version and source

- Use `major.minor.patch` with an optional prerelease suffix (`-rc.<n>` for applications, `-guest.<n>` for Guest images). Choose an unused `v<version>` tag after checking [Releases](https://github.com/cofy-x/axv/releases), remote tags and maintainer drafts. Never reuse a published tag or mix Guest assets into an application release.
- Keep the three private JS manifests aligned on the shared base version (`private: true` stays enabled). Supply the full `VERSION` to build, smoke, E2E and packaging; ordinary source builds report `dev`.
- Prepare releases only from a reviewed commit on `main` with passing required CI and a clean checkout. Confirm [project status](../README.md#project-status) claims and document breaking [AXV-store baseline changes](storage.md#desktop-database-baseline) in release notes.
- When changing a default Guest, publish and verify the Guest first. Merge the reviewed [pin update](#update-a-default-guest), then build the application candidate from that commit on `main`.

For a personal deployment, install the verified [application archive](startup.md#install-a-release-archive) and select the matching [local Lima Guest bundle](../images/guest/README.md#lima-cloud-disk) during setup.

## Build a candidate

Run the [Release candidate workflow](../.github/workflows/release.yml) to build and smoke-test native Linux amd64, Linux arm64 and macOS arm64. Use its combined `axv-<version>-release-bundle` artifact for publication.

- [`scripts/package-release.mjs`](../scripts/package-release.mjs) also supports local native packaging (including macOS amd64).
- [`scripts/render-homebrew-formula.mjs`](../scripts/render-homebrew-formula.mjs) renders a multi-platform Homebrew Formula from published checksums.

For local native packaging with the [pinned toolchain](../README.md#install-and-use):

```sh
axv_candidate_version='<unused-application-version>'
make deps
VERSION="$axv_candidate_version" node scripts/package-release.mjs --check-version
VERSION="$axv_candidate_version" make build
VERSION="$axv_candidate_version" make smoke-production
VERSION="$axv_candidate_version" node scripts/package-release.mjs
```

The packager verifies the binary's version, production build tags (`production,ts_omit_webclient`), target, `CGO_ENABLED=0`, pinned Go version and clean VCS metadata (`vcs.modified=false`), writes `dist/release/<version>/` (refusing to overwrite an existing candidate directory), and checks checkout cleanliness again afterward.

| Bundle output | Contents |
| --- | --- |
| `axv_<version>_<os>_<arch>.tar.gz` | Executable with embedded UI, MIT license, third-party policy, collected dependency licenses, dependency inventory, `build-info.json` and startup pointers (`linux_amd64`, `linux_arm64`, `darwin_arm64`) |
| `SHA256SUMS` | Combined SHA-256 manifest of the release archives |
| `provenance.json` | Original GitHub Sigstore build-provenance bundle covering the archives and combined `SHA256SUMS` |

Archives bundle neither Node, VM providers, kernels, Codex nor credentials. Local packaging does not issue GitHub attestations; platform code signing and notarization remain unavailable.

## Verify build provenance

The candidate workflows attest the final files built on `main` in `cofy-x/axv`.

| Producing workflow | Attested subjects |
| --- | --- |
| `.github/workflows/release.yml` | `axv_<version>_<os>_<arch>.tar.gz` (`linux_amd64`, `linux_arm64`, `darwin_arm64`) and combined `SHA256SUMS` |
| `.github/workflows/guest-images.yml` | `axv_guest_<version>_firecracker_amd64.tar.gz`/`.ext4` or `axv_guest_<version>_lima_arm64.tar.gz`/`.qcow2`, `candidate.json`, `SHA256SUMS` |

`provenance.json` is neither its own subject nor listed in `SHA256SUMS`. Record a separate SHA-256 digest in the release notes for each source companion.

Set `SOURCE_SHA` independently from the reviewed candidate run's full `head_sha` (not from the bundle or current `main`), and run [`scripts/verify-release-provenance.mjs`](../scripts/verify-release-provenance.mjs) with the pinned Node toolchain and GitHub CLI (`2.102.0` validated):

```sh
# Complete multi-platform application bundle (all 3 archives + combined SHA256SUMS):
node scripts/verify-release-provenance.mjs --kind app --version "$VERSION" \
  --all-targets --source "$SOURCE_SHA" --directory "$DOWNLOAD_DIRECTORY"

# Single platform archive + combined SHA256SUMS:
node scripts/verify-release-provenance.mjs --kind app --version "$VERSION" \
  --os linux --arch amd64 --source "$SOURCE_SHA" --directory "$DOWNLOAD_DIRECTORY"

# Guest candidates (Firecracker amd64 or Lima arm64):
node scripts/verify-release-provenance.mjs --kind guest --version "$VERSION" \
  --source "$SOURCE_SHA" --directory "$DOWNLOAD_DIRECTORY"
node scripts/verify-release-provenance.mjs --kind guest --provider lima --arch arm64 \
  --version "$VERSION" --source "$SOURCE_SHA" --directory "$DOWNLOAD_DIRECTORY"
```

The verifier checks the signed repository identity, source commit, workflow and artifact digests against the [build provenance](https://docs.github.com/en/actions/concepts/security/artifact-attestations).

## License review

For application archives, check `licenses/manifest.json` and the included license texts against [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). The [notice collector](../scripts/release-notices.mjs) verifies and packages the Go, dashboard and asset notices during the build.

## Review and publish

Publication is an explicit maintainer action after candidate review. Keep approved originals untouched (never rebuild, recompress, edit or re-attest during promotion).

### Preserve and approve the candidate

1. Verify the tag is unused, record the candidate run's `head_sha`, and confirm required CI passed for that exact SHA.
2. Download the candidate bundle before Actions artifact expiry; extract the outer Actions ZIP wrapper and preserve the inner archives, `SHA256SUMS` and `provenance.json` untouched.
3. Verify [build provenance](#verify-build-provenance) and checksums for the preserved assets. For an application, use `--all-targets` and test [archive installation](startup.md#install-a-release-archive) in a fresh directory and isolated `AXV_HOME`, including `axv version`, foreground startup and native checks for capabilities claimed in the notes. For a Guest, follow the [image checks](#review-and-publish-the-guest).
4. Record source SHA, candidate run/artifact IDs, provenance verification and acceptance evidence in the release notes or release PR. Preserve the local asset set for the upload checks below.

### Prepare the tag, draft and publish

Ensure repository [release immutability](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/establish-provenance-and-integrity/prevent-release-changes) is enabled **before creating the draft**. Create and push an annotated tag at the exact `SOURCE_SHA`, then verify `^{}` peels to `SOURCE_SHA`:

```sh
git tag -a "$TAG" "$SOURCE_SHA" -m "AXV $TAG"
git push origin "refs/tags/$TAG"
git ls-remote origin "refs/tags/$TAG" "refs/tags/$TAG^{}"
```

Upload the preserved release assets as a draft prerelease. Set `ARCHIVES` to the application archives or to the Guest bundle archive, disk and `candidate.json`. Include any source companions in that array. Each file must be strictly `< 2 GiB`.

```sh
gh release create "$TAG" "${ARCHIVES[@]}" "$SUMS" "$PROVENANCE" \
  --repo cofy-x/axv --verify-tag --draft --prerelease --latest=false \
  --notes-file "$NOTES"
```

Before publishing, select the release's numeric ID for `$TAG` and confirm `draft=true` and `prerelease=true`. Compare the [GitHub asset metadata](https://docs.github.com/en/rest/releases/assets#list-release-assets) with the preserved local files. Match the exact set of asset names and check that each asset has state `uploaded` and the expected byte size and SHA-256 digest. Download an asset by ID and compare its bytes if its digest is unavailable.

```sh
gh api --paginate 'repos/cofy-x/axv/releases?per_page=100' \
  --jq '.[] | {id, tag_name, draft, prerelease}'
gh api --paginate "repos/cofy-x/axv/releases/$RELEASE_ID/assets?per_page=100" \
  --jq '.[] | {id, name, state, size, digest}'
```

Use `gh release edit "$TAG" --repo cofy-x/axv --notes-file "$NOTES"` for draft note edits. Recheck the peeled remote tag before publishing.

Publish explicitly (include `--tag "$TAG"` so `gh` enforces `--verify-tag`):

```sh
gh release edit "$TAG" --repo cofy-x/axv --tag "$TAG" --verify-tag \
  --draft=false --prerelease --latest=false
```

After publication, confirm `draft=false` and `immutable=true`. Run `gh release verify "$TAG" --repo cofy-x/axv` and `gh release verify-asset "$TAG" "$FILE" --repo cofy-x/axv` against each preserved local file. Smoke-test the public installation path on a supported host before updating release links. For a Guest, verify a download of the standalone public disk against the recorded digest before updating its pin. Issue a new version for fixes to an immutable release.

## VM image publication

Guest images have independent versions and releases. [Image recipes](../images/guest/README.md#per-machine-initialization-and-release-work) own generated guest notices, OS package inventories and identity sanitization.

### Build and retain the Guest candidate

[`.github/workflows/guest-images.yml`](../.github/workflows/guest-images.yml) builds either **`firecracker-amd64`** (from a reviewed Ubuntu 24.04 OCI digest) or **`lima-arm64`** (from a reviewed Ubuntu 24.04 arm64 cloud image URL and SHA-256), runs [`scripts/package-guest-release.mjs`](../scripts/package-guest-release.mjs), attests the four core assets into `provenance.json` and uploads the candidate (14-day retention).

For local packaging of an image-builder output (add `--local` when testing uncommitted changes; outputs go to `.data/test/guest-candidate-*` marked `localOnly`):

```sh
axv_guest_release_version='<unused-guest-version>'
VERSION="$axv_guest_release_version" node scripts/package-guest-release.mjs --bundle /absolute/new-guest-bundle
```

| Guest asset | Contents |
| --- | --- |
| `axv_guest_<version>_<provider>_<arch>.tar.gz` | Complete disk, `manifest.json`, base identity, bundle checksums and `distribution/` |
| `axv_guest_<version>_<provider>_<arch>.<ext4\|qcow2>` | Byte-identical standalone disk (`< 2 GiB`; Firecracker uses 2047 MiB raw ext4, Lima uses compressed qcow2) |
| `candidate.json` | Exact image contract, base identity, archive/disk names and VCS/build metadata |
| `SHA256SUMS` | SHA-256 of the three assets above |
| `provenance.json` | Original build-provenance bundle covering the four core assets |

### Review and publish the Guest

Follow the [publication procedure](#review-and-publish) for the five Guest candidate files and any source companions. Use `--kind guest` or `--kind guest --provider lima --arch arm64` for build provenance. Before publishing a Guest draft, complete these checks.

1. Match the build metadata to the reviewed source and base. Verify the image contract, declared capabilities and guest executable digest.
2. Keep the original Go and OS notices in the bundle. Use `os-distribution/source-review.json` to identify the exact source versions and include the source or other materials required by the applicable [Guest distribution terms](../images/guest/THIRD_PARTY_NOTICES.md).
3. Directly inspect the disk image for cleared machine IDs and global SSH host keys, with no AXV machine config/token, dedicated SSH keys/clients or initialized task state.
4. Run native acceptance against the exact downloaded candidate and approved application binary ([Linux Firecracker](acceptance.md#linux-firecracker) or [macOS Lima](acceptance.md#macos-lima)) covering lifecycle, enhanced Guest/SSH, project files, persistent tasks, initialization, previews and backups as applicable.

### Update a default Guest

Use the verified public asset URL, size and digest and the matching image contract from `candidate.json`. The macOS Lima pin is in [`catalog.go`](../apps/server/internal/compute/artifacts/catalog.go) and the Linux Firecracker installer pin is in [`firecracker.go`](../apps/server/internal/compute/artifacts/firecracker.go). Run [native acceptance](acceptance.md) for the affected default with the application that consumes the pin.
