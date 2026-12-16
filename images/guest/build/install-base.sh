#!/bin/sh
# Build-time base OS installer shared by Firecracker and Lima guest images.
# Runs inside the target rootfs (Docker build or offline chroot), never at VM start.
set -eu

SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)

die() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

verify_clean_base() {
  for path in /etc/axv/guest.json /etc/ssh/axv /var/lib/axv-ssh /var/lib/axv; do
    if [ -e "$path" ] || [ -L "$path" ]; then
      die "Image input contains per-machine AXV state at ${path}; use a clean base."
    fi
  done

  if id axv >/dev/null 2>&1 && [ "$(id -u axv)" != 1000 ]; then
    die "Image input has an axv account with an incompatible UID."
  fi

  if getent group axv >/dev/null && [ "$(getent group axv | cut -d: -f3)" != 1000 ]; then
    die "Image input has an axv group with an incompatible GID."
  fi
}

configure_package_sources() {
  source_name=${AXV_GUEST_PACKAGE_SOURCE:-preserve}

  case "$source_name" in
    preserve)
      return 0
      ;;
    official | aliyun)
      # Minimal OCI bases can lack TLS roots or Python 3. Bootstrap them from
      # the base's signed APT sources before switching to an HTTPS mirror.
      if [ ! -s /etc/ssl/certs/ca-certificates.crt ] || ! command -v python3 >/dev/null 2>&1; then
        apt-get update --error-on=any
        apt-get install -y --no-install-recommends ca-certificates python3
      fi
      sh "${SCRIPT_DIR}/configure-package-sources" apply "$source_name"
      ;;
    *)
      die "AXV_GUEST_PACKAGE_SOURCE must be preserve, official, or aliyun."
      ;;
  esac
}

install_packages() {
  export DEBIAN_FRONTEND=noninteractive

  apt-get update --error-on=any

  # The pinned base can predate security updates; upgrade installed base
  # packages before recording the final OS package inventory.
  apt-get upgrade -y --with-new-pkgs --no-install-recommends

  apt-get install -y --no-install-recommends \
    systemd \
    systemd-sysv \
    udev \
    sudo \
    bash \
    ca-certificates \
    iproute2 \
    util-linux \
    e2fsprogs \
    python3 \
    python3-venv \
    git \
    curl \
    tmux \
    openssh-server \
    "$@"

  apt-get autoremove --purge -y
  apt-get clean
}

setup_axv_account_and_dirs() {
  if getent passwd 1000 >/dev/null; then
    existing_user=$(getent passwd 1000 | cut -d: -f1)
    existing_home=$(getent passwd 1000 | cut -d: -f6)
    if [ "$existing_user" != axv ]; then
      userdel "$existing_user"
      if [ -n "$existing_home" ] && [ "$existing_home" != / ] && [ "$existing_home" != /root ] && [ -d "$existing_home" ]; then
        rm -rf -- "$existing_home"
      fi
    fi
  fi

  if getent group 1000 >/dev/null; then
    existing_group=$(getent group 1000 | cut -d: -f1)
    if [ "$existing_group" != axv ]; then
      groupmod --new-name axv "$existing_group"
    fi
  else
    groupadd --gid 1000 axv
  fi

  if ! id axv >/dev/null 2>&1; then
    useradd --uid 1000 --gid axv --create-home --shell /bin/bash axv
  fi

  # Lock root and assign an impossible (but unlocked) password to axv so SSH
  # public-key authentication continues to work with UsePAM=no.
  passwd --lock root
  usermod --password '*NP*' axv

  install -d -m 0755 /etc/axv /projects /usr/share/axv /usr/local/lib/axv /var/lib/dbus
  install -d -o root -g root -m 0755 /var/lib/axv
  install -d -o axv -g axv -m 0700 /var/lib/axv/tasks
  install -d -m 0755 /usr/share/doc/axv-guest
}

record_os_inventory() {
  output_dir=/usr/share/doc/axv-guest
  install -d -m 0755 "$output_dir"
  {
    printf 'Status\tBinary-Package\tVersion\tArchitecture\tSource-Package\tSource-Version\n'
    LC_ALL=C dpkg-query --show \
      --showformat='${db:Status-Abbrev}\t${binary:Package}\t${Version}\t${Architecture}\t${source:Package}\t${source:Version}\n' \
      | LC_ALL=C sort
  } > "${output_dir}/os-packages.tsv"
  cp /etc/os-release "${output_dir}/os-release"
  chmod 0644 "${output_dir}/os-packages.tsv" "${output_dir}/os-release"
}

reset_machine_identity() {
  rm -rf /var/lib/apt/lists/*
  truncate -s 0 /etc/machine-id
  rm -f /var/lib/dbus/machine-id
  ln -s /etc/machine-id /var/lib/dbus/machine-id
  rm -f /etc/ssh/ssh_host_*
}

main() {
  if [ "$#" -ne 1 ]; then
    die "Usage: install-base.sh firecracker|lima"
  fi

  case "$1" in
    firecracker)
      set --
      ;;
    lima)
      set -- socat
      ;;
    *)
      die "Select firecracker or lima for the guest provider."
      ;;
  esac

  verify_clean_base
  configure_package_sources
  install_packages "$@"
  setup_axv_account_and_dirs
  record_os_inventory
  reset_machine_identity
}

main "$@"
