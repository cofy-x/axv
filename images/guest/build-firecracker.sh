#!/usr/bin/env bash
# Build an immutable AXV Firecracker ext4 guest image bundle.
# Run explicitly on a dedicated native Linux builder as root.
set -euo pipefail

IMAGE_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REPO_DIR=$(cd -- "${IMAGE_DIR}/../.." && pwd)

# shellcheck source=lib/common.sh
source "${IMAGE_DIR}/lib/common.sh"

readonly FIRECRACKER_USAGE="Usage: BASE_IMAGE=ubuntu:24.04@sha256:<digest> bash images/guest/build-firecracker.sh /absolute/new-bundle"
readonly FIRECRACKER_ROOTFS_SIZE="2047M"

BUILD_DIR=""
IMAGE_TAG=""
IMAGE_CREATED=false
CONTAINER_ID=""

cleanup() {
  set +e
  if [[ -n $CONTAINER_ID ]]; then
    docker rm "$CONTAINER_ID" >/dev/null 2>&1 || true
  fi
  if [[ $IMAGE_CREATED == true && -n $IMAGE_TAG ]]; then
    docker image rm "$IMAGE_TAG" >/dev/null 2>&1 || true
  fi
  if [[ -n $BUILD_DIR ]]; then
    rm -rf -- "$BUILD_DIR"
  fi
}

validate_base_image() {
  local base_image=${1:-}
  if [[ ! $base_image =~ ^ubuntu:24\.04@sha256:[a-f0-9]{64}$ ]]; then
    die "Set BASE_IMAGE to ubuntu:24.04@sha256:<verified image digest>."
  fi
}

stage_docker_context() {
  local repo_dir=$1
  local image_dir=$2
  local context_dir=$3

  local ubuntu_sources="${repo_dir}/${AXV_UBUNTU_SOURCES_SCRIPT}"
  local ssh_provision="${repo_dir}/${AXV_SSH_PROVISION_SCRIPT}"
  require_repo_asset "$ubuntu_sources"
  require_repo_asset "$ssh_provision"

  mkdir -p "${context_dir}/build" "${context_dir}/runtime"

  cp "${image_dir}/build/Dockerfile" "${context_dir}/Dockerfile"
  cp "$ubuntu_sources" "${context_dir}/build/configure-package-sources"
  cp "${image_dir}/build/install-base.sh" "${context_dir}/build/install-base.sh"
  cp "${image_dir}/build/package-inventory.py" "${context_dir}/build/package-inventory.py"

  cp "${image_dir}/rootfs/bin/prepare-guest.sh" "${context_dir}/runtime/prepare-guest"
  cp "$ssh_provision" "${context_dir}/runtime/prepare-ssh"
  cp "${image_dir}/rootfs/bin/prepare-tasks.py" "${context_dir}/runtime/prepare-tasks"
  cp "${image_dir}/rootfs/systemd/axv-prepare.service" "${context_dir}/runtime/axv-prepare.service"
  cp "${image_dir}/rootfs/systemd/axv-guest-firecracker.service" "${context_dir}/runtime/axv-guest.service"
  cp "${image_dir}/rootfs/systemd/axv-ssh.service" "${context_dir}/runtime/axv-ssh.service"
}

build_and_create_container() {
  local guest_arch=$1
  local base_image=$2
  local package_source=$3
  local image_tag=$4
  local context_dir=$5

  # Re-resolve signed APT indexes and base updates on every explicit build.
  docker build \
    --no-cache \
    --platform "linux/${guest_arch}" \
    --build-arg "BASE_IMAGE=${base_image}" \
    --build-arg "AXV_GUEST_PACKAGE_SOURCE=${package_source}" \
    --tag "$image_tag" \
    "$context_dir"
  IMAGE_CREATED=true

  local image_platform
  image_platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image_tag")
  if [[ $image_platform != "linux/${guest_arch}" ]]; then
    die "Built image platform ${image_platform} does not match linux/${guest_arch}."
  fi

  CONTAINER_ID=$(docker create --platform "linux/${guest_arch}" "$image_tag")
}

export_ext4_image() {
  local container_id=$1
  local rootfs_dir=$2
  local ext4_path=$3

  docker export "$container_id" | tar --numeric-owner -xpf - -C "$rootfs_dir"

  # Keep raw release assets below GitHub's 2 GiB limit. Create the target size
  # before mkfs; never shorten an existing ext4 filesystem afterward.
  truncate -s "$FIRECRACKER_ROOTFS_SIZE" "$ext4_path"
  mkfs.ext4 -F -q -L axv-root -d "$rootfs_dir" "$ext4_path"
}

main() {
  local package_source
  package_source=$(validate_package_source "${AXV_GUEST_PACKAGE_SOURCE:-preserve}")

  require_linux_root "Firecracker"
  validate_base_image "${BASE_IMAGE:-}"

  if [[ $# -ne 1 ]]; then
    die "$FIRECRACKER_USAGE"
  fi
  local output_dir=$1
  require_new_absolute_dir "$output_dir" "$FIRECRACKER_USAGE"

  require_commands docker go node mkfs.ext4 tar truncate sha256sum

  local guest_arch
  guest_arch=$(detect_guest_arch)

  BUILD_DIR=$(create_build_dir)
  trap cleanup EXIT
  configure_build_temp_env "$BUILD_DIR"

  IMAGE_TAG="axv-guest-build:$(basename -- "$BUILD_DIR" | tr '[:upper:]' '[:lower:]')"
  local context_dir="${BUILD_DIR}/context"
  local rootfs_dir="${BUILD_DIR}/rootfs"
  mkdir -p "$context_dir" "$rootfs_dir"

  stage_docker_context "$REPO_DIR" "$IMAGE_DIR" "$context_dir"

  build_guest_artifacts \
    "$REPO_DIR" \
    firecracker \
    "$guest_arch" \
    "${context_dir}/runtime/axv-guest" \
    "${context_dir}/runtime/image.json" \
    "${context_dir}/runtime/guest-distribution"

  build_and_create_container \
    "$guest_arch" \
    "$BASE_IMAGE" \
    "$package_source" \
    "$IMAGE_TAG" \
    "$context_dir"

  export_ext4_image "$CONTAINER_ID" "$rootfs_dir" "${BUILD_DIR}/root.ext4"

  mkdir -- "$output_dir"
  mkdir -- "${output_dir}/distribution"
  cp --sparse=always "${BUILD_DIR}/root.ext4" "${output_dir}/root.ext4"
  cp -a "${rootfs_dir}/usr/share/doc/axv-guest" "${output_dir}/distribution/"

  write_bundle_manifest \
    "$REPO_DIR" \
    firecracker \
    "$guest_arch" \
    "${context_dir}/runtime/axv-guest" \
    "${output_dir}/root.ext4" \
    "AXV Firecracker ${guest_arch}" \
    "${output_dir}/manifest.json"

  printf '%s\n' "$BASE_IMAGE" > "${output_dir}/base-image.txt"
  write_bundle_checksums "$output_dir" root.ext4 base-image.txt

  printf 'Created %s Firecracker guest bundle in %s. Supply and verify a compatible kernel separately.\n' \
    "$guest_arch" "$output_dir"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
