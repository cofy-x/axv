#!/usr/bin/env bash
# Build an immutable AXV Lima qcow2 guest image bundle.
# Run explicitly on a dedicated native Linux builder as root so exported
# filesystem ownership is preserved without nested libguestfs VMs.
set -euo pipefail

IMAGE_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REPO_DIR=$(cd -- "${IMAGE_DIR}/../.." && pwd)

# shellcheck source=lib/common.sh
source "${IMAGE_DIR}/lib/common.sh"

readonly LIMA_USAGE="Usage: CLOUD_IMAGE_SHA256=<reviewed digest> bash images/guest/build-lima.sh /absolute/base-cloud.img /absolute/new-bundle"
readonly LIMA_SCRATCH_GROW="+2G"

BUILD_DIR=""
LOOP_DEV=""
MNT_DIR=""
MOUNTED=false
ROOT_PART=""
BOOT_PART=""
UEFI_PART=""
RESOLV_MODE="none"
RESOLV_LINK=""

cleanup() {
  set +e
  if [[ $MOUNTED == true && -n $MNT_DIR ]]; then
    umount --recursive "$MNT_DIR" || umount --recursive --lazy "$MNT_DIR"
  fi
  if [[ -n $LOOP_DEV ]]; then
    losetup -d "$LOOP_DEV"
  fi
  if [[ -n $BUILD_DIR ]]; then
    if [[ -z $MNT_DIR ]] || ! mountpoint -q "$MNT_DIR"; then
      rm -rf -- "$BUILD_DIR"
    fi
  fi
}

validate_inputs() {
  local base_image=$1
  local output_dir=$2
  local sha256=${3:-}

  if [[ $base_image != /* || ! -f $base_image ]]; then
    die "Base cloud image must be an existing absolute file path. ${LIMA_USAGE}"
  fi
  if [[ ! $sha256 =~ ^[a-f0-9]{64}$ ]]; then
    die "Set CLOUD_IMAGE_SHA256 to the reviewed 64-character SHA-256 digest. ${LIMA_USAGE}"
  fi
  require_new_absolute_dir "$output_dir" "$LIMA_USAGE"
}

verify_base_image_digest() {
  local base_image=$1
  local sha256=$2

  printf '%s  %s\n' "$sha256" "$base_image" | sha256sum --check --status \
    || die "Base cloud image SHA-256 digest mismatch: ${base_image}"
}

locate_partitions() {
  local loop_dev=$1
  local base_image=$2
  local part label

  ROOT_PART=""
  BOOT_PART=""
  UEFI_PART=""

  for part in "${loop_dev}"p*; do
    [[ -b $part ]] || continue
    label=$(blkid -s LABEL -o value "$part" 2>/dev/null || true)
    case "$label" in
      cloudimg-rootfs) ROOT_PART=$part ;;
      BOOT) BOOT_PART=$part ;;
      UEFI) UEFI_PART=$part ;;
    esac
  done

  if [[ -z $ROOT_PART ]]; then
    for part in "${loop_dev}"p*; do
      [[ -b $part ]] || continue
      if [[ $(blkid -s TYPE -o value "$part" 2>/dev/null || true) == "ext4" ]]; then
        ROOT_PART=$part
        break
      fi
    done
  fi

  if [[ -z $ROOT_PART ]]; then
    die "Could not locate ext4 root partition in ${base_image} (${loop_dev})."
  fi
}

expand_root_filesystem() {
  local loop_dev=$1
  local root_part=$2
  local part_num=${root_part#"${loop_dev}"p}

  growpart "$loop_dev" "$part_num"

  local fsck_status=0
  e2fsck -f -p "$root_part" || fsck_status=$?
  if [[ $fsck_status -ne 0 && $fsck_status -ne 1 ]]; then
    die "e2fsck failed with exit status ${fsck_status} on ${root_part}."
  fi

  resize2fs "$root_part"
}

mount_guest_rootfs() {
  local mnt=$1
  local root_part=$2
  local boot_part=$3
  local uefi_part=$4

  mkdir -- "$mnt"
  mount "$root_part" "$mnt"
  MOUNTED=true

  if [[ -n $boot_part ]]; then
    mkdir -p "${mnt}/boot"
    mount "$boot_part" "${mnt}/boot"
  fi
  if [[ -n $uefi_part ]]; then
    mkdir -p "${mnt}/boot/efi"
    mount "$uefi_part" "${mnt}/boot/efi"
  fi

  mount --bind /dev "${mnt}/dev"
  mount --bind /dev/pts "${mnt}/dev/pts"
  mount -t proc proc "${mnt}/proc"
  mount -t sysfs sysfs "${mnt}/sys"
}

override_resolv_conf() {
  local mnt=$1
  local build_dir=$2

  RESOLV_MODE="none"
  RESOLV_LINK=""

  if [[ -L "${mnt}/etc/resolv.conf" ]]; then
    RESOLV_MODE="symlink"
    RESOLV_LINK=$(readlink "${mnt}/etc/resolv.conf")
    rm -f "${mnt}/etc/resolv.conf"
  elif [[ -f "${mnt}/etc/resolv.conf" ]]; then
    RESOLV_MODE="file"
    cp -a "${mnt}/etc/resolv.conf" "${build_dir}/resolv.conf.orig"
    rm -f "${mnt}/etc/resolv.conf"
  fi

  cp -L /etc/resolv.conf "${mnt}/etc/resolv.conf"
}

restore_resolv_conf() {
  local mnt=$1
  local build_dir=$2

  rm -f "${mnt}/etc/resolv.conf"
  case "$RESOLV_MODE" in
    symlink) ln -s "$RESOLV_LINK" "${mnt}/etc/resolv.conf" ;;
    file) cp -a "${build_dir}/resolv.conf.orig" "${mnt}/etc/resolv.conf" ;;
    none) ;;
  esac
}

run_base_install_in_chroot() {
  local repo_dir=$1
  local image_dir=$2
  local mnt=$3
  local package_source=$4

  local ubuntu_sources="${repo_dir}/${AXV_UBUNTU_SOURCES_SCRIPT}"
  require_repo_asset "$ubuntu_sources"

  cat > "${mnt}/usr/sbin/policy-rc.d" <<'EOF'
#!/bin/sh
exit 101
EOF
  chmod 0755 "${mnt}/usr/sbin/policy-rc.d"

  # Stage build-time-only helpers under /tmp/axv-build and remove the entire
  # directory once installation completes so no build tooling leaks into the image.
  install -d -m 0755 "${mnt}/tmp/axv-build"
  install -m 0755 "$ubuntu_sources" "${mnt}/tmp/axv-build/configure-package-sources"
  install -m 0755 "${image_dir}/build/install-base.sh" "${mnt}/tmp/axv-build/install-base.sh"
  install -m 0755 "${image_dir}/build/package-inventory.py" "${mnt}/tmp/axv-build/package-inventory.py"

  chroot "$mnt" /usr/bin/env -i \
    PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    AXV_GUEST_PACKAGE_SOURCE="$package_source" \
    sh /tmp/axv-build/install-base.sh lima

  rm -rf "${mnt}/tmp/axv-build" "${mnt}/usr/sbin/policy-rc.d"
}

install_guest_runtime() {
  local repo_dir=$1
  local image_dir=$2
  local build_dir=$3
  local mnt=$4

  local ssh_provision="${repo_dir}/${AXV_SSH_PROVISION_SCRIPT}"
  require_repo_asset "$ssh_provision"

  install -d -m 0755 \
    "${mnt}/usr/local/bin" \
    "${mnt}/usr/local/lib/axv" \
    "${mnt}/usr/share/axv" \
    "${mnt}/usr/share/doc/axv-guest" \
    "${mnt}/etc/systemd/system"

  install -m 0755 "${build_dir}/axv-guest" "${mnt}/usr/local/bin/axv-guest"
  install -m 0644 "${build_dir}/image.json" "${mnt}/usr/share/axv/image.json"
  cp -a "${build_dir}/distribution/axv-guest/." "${mnt}/usr/share/doc/axv-guest/"

  install -m 0755 "$ssh_provision" "${mnt}/usr/local/lib/axv/prepare-ssh"
  install -m 0755 "${image_dir}/rootfs/bin/prepare-tasks.py" "${mnt}/usr/local/lib/axv/prepare-tasks"
  install -m 0644 "${image_dir}/rootfs/systemd/axv-guest-lima.service" "${mnt}/etc/systemd/system/axv-guest.service"
  install -m 0644 "${image_dir}/rootfs/systemd/axv-ssh.service" "${mnt}/etc/systemd/system/axv-ssh.service"
}

finalize_guest_rootfs() {
  local mnt=$1

  chroot "$mnt" /usr/bin/env -i \
    PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    sh -eu -c '
      apt-get clean
      systemctl enable axv-guest.service axv-ssh.service
      cloud-init clean --logs
      rm -rf /var/log/journal/* /tmp/* /var/tmp/*
    '

  # systemd requires a pre-existing zero-byte /etc/machine-id during early
  # read-only boot; cloud-init clean --machine-id deletes it in offline chroots.
  if [[ ! -f "${mnt}/etc/machine-id" || -L "${mnt}/etc/machine-id" || -s "${mnt}/etc/machine-id" ]]; then
    die "Expected zero-byte regular /etc/machine-id in finalized guest image."
  fi
}

main() {
  local package_source
  package_source=$(validate_package_source "${AXV_GUEST_PACKAGE_SOURCE:-preserve}")

  require_linux_root "Lima"

  if [[ $# -ne 2 ]]; then
    die "$LIMA_USAGE"
  fi
  local base_image=$1
  local output_dir=$2
  validate_inputs "$base_image" "$output_dir" "${CLOUD_IMAGE_SHA256:-}"

  require_commands \
    qemu-img losetup blkid growpart e2fsck resize2fs \
    mount umount mountpoint chroot install go node sha256sum

  require_repo_asset "${REPO_DIR}/${AXV_UBUNTU_SOURCES_SCRIPT}"
  require_repo_asset "${REPO_DIR}/${AXV_SSH_PROVISION_SCRIPT}"
  verify_base_image_digest "$base_image" "$CLOUD_IMAGE_SHA256"

  local guest_arch
  guest_arch=$(detect_guest_arch)

  BUILD_DIR=$(create_build_dir)
  MNT_DIR="${BUILD_DIR}/mnt"
  trap cleanup EXIT
  configure_build_temp_env "$BUILD_DIR"

  mkdir -- "${BUILD_DIR}/distribution"
  build_guest_artifacts \
    "$REPO_DIR" \
    lima \
    "$guest_arch" \
    "${BUILD_DIR}/axv-guest" \
    "${BUILD_DIR}/image.json" \
    "${BUILD_DIR}/distribution/axv-guest"

  qemu-img convert -O raw "$base_image" "${BUILD_DIR}/root.raw"
  # Expand the temporary raw disk so offline security upgrades fit cleanly;
  # unused blocks are trimmed before converting to compressed qcow2.
  qemu-img resize -f raw "${BUILD_DIR}/root.raw" "$LIMA_SCRATCH_GROW"

  LOOP_DEV=$(losetup --find --show --partscan "${BUILD_DIR}/root.raw")
  if command -v udevadm >/dev/null 2>&1; then
    udevadm settle || true
  fi

  locate_partitions "$LOOP_DEV" "$base_image"
  expand_root_filesystem "$LOOP_DEV" "$ROOT_PART"
  mount_guest_rootfs "$MNT_DIR" "$ROOT_PART" "$BOOT_PART" "$UEFI_PART"

  override_resolv_conf "$MNT_DIR" "$BUILD_DIR"
  run_base_install_in_chroot "$REPO_DIR" "$IMAGE_DIR" "$MNT_DIR" "$package_source"
  restore_resolv_conf "$MNT_DIR" "$BUILD_DIR"

  install_guest_runtime "$REPO_DIR" "$IMAGE_DIR" "$BUILD_DIR" "$MNT_DIR"
  finalize_guest_rootfs "$MNT_DIR"

  mkdir -- "$output_dir"
  mkdir -- "${output_dir}/distribution"
  cp -a "${MNT_DIR}/usr/share/doc/axv-guest" "${output_dir}/distribution/"

  if command -v fstrim >/dev/null 2>&1; then
    fstrim "$MNT_DIR" || true
    if [[ -n $BOOT_PART ]]; then
      fstrim "${MNT_DIR}/boot" || true
    fi
  fi

  sync
  umount --recursive "$MNT_DIR"
  MOUNTED=false
  losetup -d "$LOOP_DEV"
  LOOP_DEV=""

  qemu-img convert -O qcow2 -c "${BUILD_DIR}/root.raw" "${output_dir}/root.qcow2"

  write_bundle_manifest \
    "$REPO_DIR" \
    lima \
    "$guest_arch" \
    "${BUILD_DIR}/axv-guest" \
    "${output_dir}/root.qcow2" \
    "AXV Lima ${guest_arch}" \
    "${output_dir}/manifest.json"

  printf '%s\n' "$CLOUD_IMAGE_SHA256" > "${output_dir}/base-image.sha256"
  write_bundle_checksums "$output_dir" root.qcow2 base-image.sha256

  printf 'Built immutable Lima bundle: %s/manifest.json\n' "$output_dir"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
