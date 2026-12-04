# Releases and distribution

Build, verify and publish AXV application and Guest releases here. See [development](development.md#verification) for CI, [acceptance](acceptance.md) for native checks, and [project status](../README.md#project-status) for supported capabilities.

## Version and source

- Use `major.minor.patch` with an optional prerelease suffix of alphanumeric components separated by dots or hyphens. Numeric version components and numeric prerelease identifiers have no leading zeroes. The application installer automatically selects stable or `-rc.<n>` versions. Use `-guest.<n>` for Guest releases so the Lima version picker can discover them. Choose an unused `v<version>` tag after checking [Releases](https://github.com/cofy-x/axv/releases), remote tags and maintainer drafts. Never reuse a published tag or mix Guest assets into an application release.
- Keep the three private JS manifests aligned on the shared base version (`private: true` stays enabled). Supply the full `VERSION` to build, smoke, E2E and packaging. Source builds use an explicit `VERSION` first, then `git describe --tags --always --dirty` with a leading `v` removed. They fall back to `dev` when Git supplies no usable version.
- Prepare releases only from a reviewed commit on `main` with passing required CI and a clean checkout. Confirm [project status](../README.md#project-status) claims and document breaking [AXV-store baseline changes](storage.md#desktop-database-baseline) in release notes.

For a personal deployment, install the verified [application archive](startup.md#install-a-release-archive) and select the matching [local Lima Guest bundle](../images/guest/README.md#lima-cloud-disk) during setup.

## Build a candidate

Run the [Release candidate workflow](../.github/workflows/release.yml) to build and smoke-test Linux amd64 and Linux arm64 and cross-build macOS arm64. Use its signed `axv-<version>-release-bundle` artifact for publication.

After [verifying provenance](#verify-build-provenance), extract the macOS archive on Apple Silicon and run the production smoke against the extracted binary. Use the [native acceptance checks](acceptance.md) for the capabilities claimed in the release.

```sh
VERSION='<candidate-version>' AXV_SMOKE_BINARY='/absolute/extracted/axv' make smoke-production
```

- [`scripts/release/package-release.mjs`](../scripts/release/package-release.mjs) also supports local native packaging (including macOS amd64).
- [`scripts/release/render-homebrew-formula.mjs`](../scripts/release/render-homebrew-formula.mjs) renders a multi-platform Homebrew Formula from published checksums.

For local native packaging with the [pinned toolchain](../README.md#install-and-use):

```sh
axv_candidate_version='<unused-application-version>'
make deps
VERSION="$axv_candidate_version" node scripts/release/package-release.mjs --check-version
VERSION="$axv_candidate_version" make build
VERSION="$axv_candidate_version" make smoke-production
VERSION="$axv_candidate_version" node scripts/release/package-release.mjs
```

The packager checks the target, pinned Go toolchain, production build settings and the binary's clean Git revision against the checkout's `HEAD`. Local packaging accepts a full 40- or 64-character lowercase hexadecimal revision. Native packaging runs the staged executable and requires `axv version` to report the requested version. For cross-packaging, set `GOOS` and `GOARCH` for both build and packaging. The packager hashes the staged binary and checks its SHA-256 and the requested version against `dist/axv.build.json`.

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

Take `SOURCE_SHA` from the reviewed candidate run's `head_sha`, independently of the downloaded bundle. GitHub provenance verification requires all 40 lowercase hexadecimal characters. Run [`scripts/release/verify-release-provenance.mjs`](../scripts/release/verify-release-provenance.mjs) with the pinned Node toolchain and GitHub CLI (`2.102.0` validated):

```sh
# Complete multi-platform application bundle (all 3 archives + combined SHA256SUMS):
node scripts/release/verify-release-provenance.mjs --kind app --version "$VERSION" \
  --all-targets --source "$SOURCE_SHA" --directory "$DOWNLOAD_DIRECTORY"

# Single platform archive + combined SHA256SUMS:
node scripts/release/verify-release-provenance.mjs --kind app --version "$VERSION" \
  --os linux --arch amd64 --source "$SOURCE_SHA" --directory "$DOWNLOAD_DIRECTORY"

# Guest candidates (Firecracker amd64 or Lima arm64):
node scripts/release/verify-release-provenance.mjs --kind guest --version "$VERSION" \
  --source "$SOURCE_SHA" --directory "$DOWNLOAD_DIRECTORY"
node scripts/release/verify-release-provenance.mjs --kind guest --provider lima --arch arm64 \
  --version "$VERSION" --source "$SOURCE_SHA" --directory "$DOWNLOAD_DIRECTORY"
```

The verifier checks the signed repository identity, source commit, workflow and artifact digests against the [build provenance](https://docs.github.com/en/actions/concepts/security/artifact-attestations).

## License review

For application archives, check `licenses/manifest.json` and the included license texts against [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). The [notice collector](../scripts/release/release-notices.mjs) verifies and packages the Go, dashboard and asset notices during the build.

## Review and publish

When the maintainer requests publication, complete the pre-publication checks below and publish the original verified assets.

### Preserve and verify the candidate

1. Verify the tag is unused, record the candidate run's `head_sha`, and confirm required CI passed for that exact SHA.
2. Download and extract the Actions artifact before it expires. Retain the original release assets for staging and verification.
3. Verify [build provenance](#verify-build-provenance) and checksums. For an application, use `--all-targets` and verify [archive installation](startup.md#install-a-release-archive) and foreground startup in a fresh directory with an isolated `AXV_HOME`. For a Guest, follow the [image checks](#review-and-publish-the-guest).
4. Record the source SHA, candidate run and artifact IDs, provenance verification and acceptance evidence in the release notes or release PR.

### Prepare the tag, draft and publish

Confirm [release immutability](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/establish-provenance-and-integrity/prevent-release-changes) is enabled. Push an annotated tag at the verified candidate's `SOURCE_SHA` using maintainer credentials. [Prepare release draft](../.github/workflows/release-draft.yml) checks the tag, verifies the original assets and stages them on GitHub.

```sh
TAG="v$VERSION"
git tag -a "$TAG" "$SOURCE_SHA" -m "AXV $TAG"
git push origin "refs/tags/$TAG"
gh workflow run release-draft.yml --repo cofy-x/axv --ref main \
  -f run_id="$CANDIDATE_RUN_ID" -f version="$VERSION"
```

Reuse the same annotated tag when retrying. Add any source companions with `gh release upload "$TAG" "$SOURCE_COMPANION" --repo cofy-x/axv` and set final notes with `gh release edit "$TAG" --repo cofy-x/axv --notes-file "$NOTES"`. Fix a partial upload on the existing draft using the preserved original file. Each file must be strictly `< 2 GiB`.

Before publishing, confirm `isDraft=true`, `isPrerelease=true`, and that the annotated remote tag peels to `SOURCE_SHA`. Compare the [GitHub asset metadata](https://docs.github.com/en/rest/releases/assets#list-release-assets) with the exact local asset set for names, `uploaded` state, byte sizes and SHA-256 digests. Download and compare bytes for any asset missing a digest.

```sh
git ls-remote origin "refs/tags/$TAG^{}"
gh release view "$TAG" --repo cofy-x/axv --json isDraft,isPrerelease,assets \
  --jq '{isDraft, isPrerelease, assets: [.assets[] | {name, state, size, digest}]}'
```

Publish the reviewed draft:

```sh
gh release edit "$TAG" --repo cofy-x/axv --tag "$TAG" --verify-tag \
  --draft=false --prerelease --latest=false
```

After publication, confirm `isDraft=false` and `isImmutable=true` with `gh release view`. Run `gh release verify "$TAG" --repo cofy-x/axv` and `gh release verify-asset "$TAG" "$FILE" --repo cofy-x/axv` against each preserved local file. Smoke-test public [application installation](startup.md#installation-and-updates) or [Guest discovery and installation](#verify-guest-discovery) before updating release links. Issue a new version for fixes to an immutable release.

## VM image publication

Guest images have independent versions and releases. [Image recipes](../images/guest/README.md#per-machine-initialization-and-release-work) own generated guest notices, OS package inventories and identity sanitization.

### Build and retain the Guest candidate

[`.github/workflows/guest-images.yml`](../.github/workflows/guest-images.yml) builds either **`firecracker-amd64`** (from a reviewed Ubuntu 24.04 OCI digest) or **`lima-arm64`** (from a reviewed Ubuntu 24.04 arm64 cloud image URL and SHA-256), runs [`scripts/release/package-guest-release.mjs`](../scripts/release/package-guest-release.mjs), attests the four core assets into `provenance.json` and uploads the candidate (14-day retention).

For local packaging of an image-builder output (add `--local` when testing uncommitted changes; outputs go to `.data/test/guest-candidate-*` marked `localOnly`):

```sh
axv_guest_release_version='<unused-guest-version>'
VERSION="$axv_guest_release_version" node scripts/release/package-guest-release.mjs --bundle /absolute/new-guest-bundle
```

| Guest asset | Contents |
| --- | --- |
| `axv_guest_<version>_<provider>_<arch>.tar.gz` | Complete disk, `manifest.json`, base identity, bundle checksums and `distribution/` |
| `axv_guest_<version>_<provider>_<arch>.<ext4\|qcow2>` | Byte-identical standalone disk (`< 2 GiB`; Firecracker uses 2047 MiB raw ext4, Lima uses compressed qcow2) |
| `candidate.json` | Exact image contract, base identity, archive/disk names and VCS/build metadata |
| `SHA256SUMS` | SHA-256 of the three assets above |
| `provenance.json` | Original build-provenance bundle covering the four core assets |

### Review and publish the Guest

Follow the [publication procedure](#review-and-publish) for the Guest candidate and any source companions. Complete these image checks before publication.

1. Match the build metadata to the reviewed source and base. Verify the image contract, declared capabilities and guest executable digest.
2. Keep the original Go and OS notices in the bundle. Match the source materials required by the bundled licenses to the package versions in `os-distribution/source-review.json` and include them with the release.
3. Directly inspect the disk image for cleared machine IDs and global SSH host keys, with no AXV machine config/token, dedicated SSH keys/clients or initialized task state.
4. Run native acceptance against the exact candidate image and verified application binary ([Linux Firecracker](acceptance.md#linux-firecracker) or [macOS Lima](acceptance.md#macos-lima)). Cover the capabilities claimed in the release.

### Verify Guest discovery

For Lima, use the application build from candidate acceptance with a fresh profile. Confirm the release appears in the [official version picker](vm-platform.md#environment-preparation) and the setup plan shows its published disk SHA-256. When it is the newest compatible version, confirm the official source selects it by default. Install the public image and boot a VM to check Guest readiness.

For Firecracker, smoke-test the published [Guest bundle installation](startup.md#linux-guest-bundle-installation) and boot a VM. Update the reviewed [Guest and kernel pairing](../apps/server/internal/compute/artifacts/firecracker.go) together when changing the installer default.
