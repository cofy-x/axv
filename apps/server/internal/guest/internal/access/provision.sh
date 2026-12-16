#!/bin/sh
# Provision and maintain private AXV guest SSH host identity and sshd config.
# Installed into guest images as /usr/local/lib/axv/prepare-ssh.
set -eu

die() {
  printf '%s\n' "$*" >&2
  exit 1
}

repair_account() {
  # Lima's cloud-init may lock the account again on boot. Repair only the
  # impossible password originally installed by AXV, preserving other values.
  password=$(getent shadow axv)
  password=${password#*:}
  password=${password%%:*}
  case "$password" in
    '!*NP*') usermod --password '*NP*' axv ;;
  esac
}

ensure_ssh_dir() {
  ssh_dir=$1
  machine_id=$2
  mode=$3

  [ ! -L "$ssh_dir" ] || die 'The AXV SSH directory is a symlink'

  if [ "$mode" = --repair-account ]; then
    [ -d "$ssh_dir" ] && [ -f "$ssh_dir/initialized" ] && [ ! -L "$ssh_dir/initialized" ] && [ "$(cat "$ssh_dir/initialized")" = 1 ] \
      || die 'AXV SSH has not been initialized'
  fi

  if [ ! -d "$ssh_dir" ]; then
    install -d -o root -g root -m 0755 "$ssh_dir"
  fi
  [ "$(stat -c %u "$ssh_dir")" -eq 0 ] || die 'The AXV SSH directory must be root-owned'
  [ "$(stat -c %a "$ssh_dir")" = 755 ] || die 'The AXV SSH directory must have mode 0755'

  if [ -f "$ssh_dir/owner" ] && [ ! -L "$ssh_dir/owner" ]; then
    [ "$(cat "$ssh_dir/owner")" = "$machine_id" ] || die 'SSH host keys belong to a different machine'
  else
    [ "$mode" != --repair-account ] || die 'AXV SSH ownership is missing'
    [ -z "$(ls -A "$ssh_dir")" ] || die 'Refusing to adopt existing SSH files'
    printf '%s\n' "$machine_id" > "$ssh_dir/owner"
    chmod 0600 "$ssh_dir/owner"
  fi
}

provision_host_key() {
  ssh_dir=$1
  key="$ssh_dir/ssh_host_ed25519_key"

  if [ ! -e "$key" ] && [ ! -L "$key" ]; then
    [ ! -e "$ssh_dir/initialized" ] \
      || die 'The existing SSH host private key is missing; refusing to replace its identity'
    ssh-keygen -q -t ed25519 -N '' -C 'AXV guest host' -f "$key"
  fi

  [ -f "$key" ] && [ ! -L "$key" ] || die 'Invalid SSH host private key'
  [ "$(stat -c %u "$key")" -eq 0 ] || die 'The SSH host private key must be root-owned'
  chmod 0600 "$key"

  # OpenSSH may include the comment stored in its private-key format. Identity
  # comparisons use only the key type and bytes, just like the public-key file.
  raw_public_key=$(ssh-keygen -y -f "$key")
  public_key=$(printf '%s\n' "$raw_public_key" | awk '{print $1 " " $2}')
  case "$public_key" in
    'ssh-ed25519 '*) ;;
    *) die 'Expected an Ed25519 SSH host key' ;;
  esac

  if [ -e "$key.pub" ] || [ -L "$key.pub" ]; then
    [ -f "$key.pub" ] && [ ! -L "$key.pub" ] || die 'Invalid SSH host public key'
    existing_key=$(awk '{print $1 " " $2}' "$key.pub")
    [ "$existing_key" = "$public_key" ] || die 'The SSH host public key does not match its private key'
  fi

  printf '%s\n' "$public_key" > "$key.pub"
  chown root:root "$key.pub"
  chmod 0644 "$key.pub"
}

ensure_clients_dir() {
  clients_parent=/var/lib/axv-ssh
  clients="$clients_parent/clients"

  [ ! -L "$clients_parent" ] && [ ! -L "$clients" ] || die 'The SSH client directory is a symlink'
  if [ ! -d "$clients_parent" ]; then
    install -d -o root -g root -m 0755 "$clients_parent"
  fi
  [ "$(stat -c %u "$clients_parent")" -eq 0 ] && [ "$(stat -c %a "$clients_parent")" = 755 ] \
    || die 'The SSH client parent must be root-owned with mode 0755'

  if [ ! -d "$clients" ]; then
    install -d -o axv -g axv -m 0700 "$clients"
  fi
  [ "$(stat -c %u "$clients")" -eq 1000 ] && [ "$(stat -c %a "$clients")" = 700 ] \
    || die 'The SSH client directory must be private and axv-owned'
}

write_sshd_config() {
  ssh_dir=$1

  cat > "$ssh_dir/sshd_config" <<'AXV_SSH_CONFIG'
ListenAddress 127.0.0.1:22222
HostKey /etc/ssh/axv/ssh_host_ed25519_key
PidFile /run/axv-ssh/sshd.pid
AuthorizedKeysFile /var/lib/axv-ssh/clients/authorized_keys
AllowUsers axv
PermitRootLogin no
AuthenticationMethods publickey
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitEmptyPasswords no
UsePAM no
StrictModes yes
AllowTcpForwarding yes
GatewayPorts no
AllowAgentForwarding no
X11Forwarding no
PermitTunnel no
PermitUserEnvironment no
Subsystem sftp internal-sftp
LoginGraceTime 30
MaxAuthTries 3
MaxSessions 16
MaxStartups 10:30:32
PrintMotd no
UseDNS no
AXV_SSH_CONFIG
  chmod 0644 "$ssh_dir/sshd_config"
}

run_provision() {
  ssh_dir=${1:?Supply the AXV SSH directory}
  machine_id=${2:?Supply the AXV machine identity}
  mode=${3:-provision}

  case "$machine_id" in
    '' | *[!A-Za-z0-9_-]*) die 'Invalid AXV machine identity' ;;
  esac
  case "$mode" in
    provision | --repair-account) ;;
    *) die 'Invalid SSH provisioning mode' ;;
  esac

  [ "$(id -u)" -eq 0 ] || die 'SSH provisioning requires guest root'
  [ "$(id -u axv)" -eq 1000 ] || die 'The AXV guest user must have UID 1000'

  ensure_ssh_dir "$ssh_dir" "$machine_id" "$mode"

  if [ "$mode" = --repair-account ]; then
    repair_account
    return 0
  fi

  command -v ssh-keygen >/dev/null
  [ -x /usr/sbin/sshd ] || die 'The guest image needs openssh-server'

  provision_host_key "$ssh_dir"
  ensure_clients_dir

  if [ ! -e "$ssh_dir/initialized" ]; then
    # A leading ! locks public-key login with UsePAM=no too. *NP* is an
    # impossible password value without that Linux account-lock marker.
    usermod --password '*NP*' axv
  else
    repair_account
  fi

  write_sshd_config "$ssh_dir"
  install -d -o root -g root -m 0755 /run/sshd
  /usr/sbin/sshd -t -f "$ssh_dir/sshd_config"
  printf '1\n' > "$ssh_dir/initialized"
  chmod 0600 "$ssh_dir/initialized"
}

main() {
  # This root-owned directory is deliberately separate from axv-owned /etc/axv.
  run_provision /etc/ssh/axv "$@"
}

if [ "${AXV_PROVISION_LIB_ONLY:-0}" != 1 ]; then
  main "$@"
fi
