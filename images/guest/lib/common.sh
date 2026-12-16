#!/usr/bin/env bash
# Shared host-side helpers for AXV guest image builders.
# Sourced by build-firecracker.sh and build-lima.sh; never installed in images.

# Cross-repository source files owned by apps/server and bundled into images.
# shellcheck disable=SC2034
readonly AXV_UBUNTU_SOURCES_SCRIPT="apps/server/internal/compute/ubuntu_configure.sh"
# shellcheck disable=SC2034
readonly AXV_SSH_PROVISION_SCRIPT="apps/server/internal/guest/internal/access/provision.sh"

die() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

validate_package_source() {
  local source_name=${1:-preserve}
  case "$source_name" in
    preserve | official | aliyun)
      printf '%s\n' "$source_name"
      ;;
    *)
      die "Select preserve, official, or aliyun for AXV_GUEST_PACKAGE_SOURCE."
      ;;
  esac
}

require_linux_root() {
  local target_label=$1
  if [[ $(uname -s) != Linux || $EUID -ne 0 ]]; then
    die "Run on a native Linux image builder as root to build the ${target_label} guest image."
  fi
}

detect_guest_arch() {
  case "$(uname -m)" in
    x86_64) printf 'amd64\n' ;;
    aarch64) printf 'arm64\n' ;;
    *) die "Only native amd64 and arm64 builders are supported." ;;
  esac
}

require_commands() {
  local tool
  for tool in "$@"; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      die "Missing required image-build tool: ${tool}"
    fi
  done
}

require_new_absolute_dir() {
  local dir=$1
  local usage=$2
  if [[ -z $dir || $dir != /* ]]; then
    die "Output directory must be an absolute path. ${usage}"
  fi
  if [[ -e $dir || -L $dir ]]; then
    die "Output directory already exists: ${dir}"
  fi
}

require_repo_asset() {
  local path=$1
  if [[ ! -f $path ]]; then
    die "Missing required repository asset: ${path}"
  fi
}

create_build_dir() {
  local tmp_base=${AXV_IMAGE_BUILD_TMPDIR:-${TMPDIR:-/tmp}}
  if [[ ! -d $tmp_base ]]; then
    die "Temporary base directory does not exist: ${tmp_base}"
  fi

  local dir
  dir=$(mktemp -d "${tmp_base%/}/axv-image-build-XXXXXX")
  chmod 0700 "$dir"
  mkdir -m 0700 "$dir/tmp"
  printf '%s\n' "$dir"
}

configure_build_temp_env() {
  local build_dir=$1
  export TMPDIR="${build_dir}/tmp"
  export GOTMPDIR="${build_dir}/tmp"
  export AXV_TEST_TMPDIR="${build_dir}/tmp"
}

build_guest_artifacts() {
  local repo_dir=$1
  local provider=$2
  local guest_arch=$3
  local binary_out=$4
  local manifest_out=$5
  local distribution_out=$6

  (
    cd -- "$repo_dir" || exit 1
    CGO_ENABLED=0 GOOS=linux GOARCH="$guest_arch" \
      go build -trimpath -o "$binary_out" ./apps/server/cmd/guest

    go run ./apps/server/cmd/image-manifest \
      --provider "$provider" \
      --arch "$guest_arch" \
      --guest "$binary_out" \
      --output "$manifest_out"

    mkdir -p -- "$distribution_out"
    cp -- "${repo_dir}/LICENSE" "${distribution_out}/LICENSE"
    cp -- "${repo_dir}/images/guest/templates/THIRD_PARTY_NOTICES.md" "${distribution_out}/THIRD_PARTY_NOTICES.md"

    local binary_sha256
    binary_sha256=$(sha256sum "$binary_out" | awk '{print $1}')
    go version -m -json "$binary_out" \
      | BINARY_SHA256="$binary_sha256" \
        MANIFEST_PATH="$manifest_out" \
        OUTPUT_PATH="${distribution_out}/build-info.json" \
        node -e '
          const fs = require("node:fs");
          const image = JSON.parse(fs.readFileSync(process.env.MANIFEST_PATH, "utf8"));
          const build = JSON.parse(fs.readFileSync(0, "utf8"));
          const sha256 = process.env.BINARY_SHA256;
          if (image.guest?.binarySHA256 !== sha256) {
            throw new Error("Guest binary digest does not match image.json.");
          }
          const info = {
            repository: "https://github.com/cofy-x/axv",
            image,
            binary: { path: "/usr/local/bin/axv-guest", sha256 },
            build,
          };
          fs.writeFileSync(process.env.OUTPUT_PATH, JSON.stringify(info, null, 2) + "\n");
        '
  )
}

write_bundle_manifest() {
  local repo_dir=$1
  local provider=$2
  local guest_arch=$3
  local guest_binary=$4
  local rootfs_path=$5
  local bundle_name=$6
  local manifest_out=$7

  (
    cd -- "$repo_dir" || exit 1
    go run ./apps/server/cmd/image-manifest \
      --provider "$provider" \
      --arch "$guest_arch" \
      --guest "$guest_binary" \
      --rootfs "$rootfs_path" \
      --name "$bundle_name" \
      --output "$manifest_out"
  )
}

write_bundle_checksums() {
  local bundle_dir=$1
  local rootfs_file=$2
  local base_file=$3

  (
    cd -- "$bundle_dir" || exit 1
    {
      sha256sum "$rootfs_file" manifest.json "$base_file"
      find distribution -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum
    } > SHA256SUMS
  )
}
