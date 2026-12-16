#!/bin/sh
# Firecracker boot-time initializer (run by axv-prepare.service as root).
# Drive order is part of the AXV Firecracker image contract:
#   /dev/vda = root, /dev/vdb = projects, /dev/vdc = seed, /dev/vdd = optional tools.
set -eu

wait_for_required_drives() {
  remaining=30
  while [ "$remaining" -gt 0 ]; do
    if [ -b /dev/vdb ] && [ -b /dev/vdc ]; then
      return 0
    fi
    remaining=$((remaining - 1))
    sleep 1
  done

  printf 'Error: timed out waiting for /dev/vdb and /dev/vdc.\n' >&2
  exit 1
}

mount_guest_volumes() {
  mkdir -p /projects /run/axv-seed /etc/axv

  mountpoint -q /projects || mount -t ext4 -o nosuid,nodev /dev/vdb /projects
  mountpoint -q /run/axv-seed || mount -t ext4 -o ro,nosuid,nodev,noexec /dev/vdc /run/axv-seed

  if [ -b /dev/vdd ]; then
    mkdir -p /opt/axv-tools
    mountpoint -q /opt/axv-tools || mount -t ext4 -o ro,nosuid,nodev /dev/vdd /opt/axv-tools
  fi

  chown axv:axv /projects
  install -o axv -g axv -m 0600 /run/axv-seed/guest.json /etc/axv/guest.json
}

configure_dns_and_read_machine_id() {
  python3 - <<'PY'
import ipaddress
import json
import os
from pathlib import Path
import re
import tempfile

config = json.loads(Path("/etc/axv/guest.json").read_text(encoding="utf-8"))

resolver = ipaddress.IPv4Address(config["dns"])
if not resolver.is_global:
    raise ValueError("Guest DNS must be a public IPv4 address")

machine_id = config.get("machineId")
if not isinstance(machine_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", machine_id):
    raise ValueError("Guest config contains an invalid machineId")

resolv_path = Path("/etc/resolv.conf")
fd, temporary = tempfile.mkstemp(prefix=".axv-resolv-", dir=resolv_path.parent)
try:
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        os.fchmod(handle.fileno(), 0o644)
        handle.write(f"nameserver {resolver}\n")
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, resolv_path)
finally:
    if os.path.exists(temporary):
        os.unlink(temporary)

print(machine_id)
PY
}

main() {
  wait_for_required_drives
  mount_guest_volumes
  machine_id=$(configure_dns_and_read_machine_id)
  /usr/local/lib/axv/prepare-ssh "$machine_id"
}

main "$@"
