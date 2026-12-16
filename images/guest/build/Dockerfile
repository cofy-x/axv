# Firecracker rootfs builder.
# Lima keeps a bootable cloud disk; build-lima.sh runs the same install-base.sh
# inside an offline chroot against that disk.

ARG BASE_IMAGE
FROM ${BASE_IMAGE}

ARG AXV_GUEST_PACKAGE_SOURCE=preserve

# Stage build-time-only helpers outside /usr/local/lib/axv and remove them in
# the same RUN layer so no build tooling leaks into the exported rootfs.
COPY build/configure-package-sources /tmp/axv-build/configure-package-sources
COPY build/install-base.sh /tmp/axv-build/install-base.sh
COPY build/package-inventory.py /tmp/axv-build/package-inventory.py

RUN chmod 0755 \
      /tmp/axv-build/configure-package-sources \
      /tmp/axv-build/install-base.sh \
      /tmp/axv-build/package-inventory.py \
    && AXV_GUEST_PACKAGE_SOURCE="$AXV_GUEST_PACKAGE_SOURCE" \
      sh /tmp/axv-build/install-base.sh firecracker \
    && rm -rf /tmp/axv-build \
    && printf 'axv ALL=(root) NOPASSWD: /sbin/reboot\n' > /etc/sudoers.d/axv-shutdown \
    && chmod 0440 /etc/sudoers.d/axv-shutdown \
    && visudo -cf /etc/sudoers.d/axv-shutdown

# Install immutable runtime binaries, metadata, notices, and services.
COPY runtime/axv-guest /usr/local/bin/axv-guest
COPY runtime/image.json /usr/share/axv/image.json
COPY runtime/guest-distribution/ /usr/share/doc/axv-guest/
COPY runtime/prepare-guest /usr/local/lib/axv/prepare-guest
COPY runtime/prepare-ssh /usr/local/lib/axv/prepare-ssh
COPY runtime/prepare-tasks /usr/local/lib/axv/prepare-tasks
COPY runtime/axv-prepare.service /etc/systemd/system/axv-prepare.service
COPY runtime/axv-guest.service /etc/systemd/system/axv-guest.service
COPY runtime/axv-ssh.service /etc/systemd/system/axv-ssh.service

RUN chmod 0755 \
      /usr/local/bin/axv-guest \
      /usr/local/lib/axv/prepare-guest \
      /usr/local/lib/axv/prepare-ssh \
      /usr/local/lib/axv/prepare-tasks \
    && chmod 0644 \
      /usr/share/axv/image.json \
      /etc/systemd/system/axv-prepare.service \
      /etc/systemd/system/axv-guest.service \
      /etc/systemd/system/axv-ssh.service \
    && mkdir -p /etc/systemd/system/axv-ssh.service.d \
    && printf '[Unit]\nRequires=axv-prepare.service\nAfter=axv-prepare.service\n' \
      > /etc/systemd/system/axv-ssh.service.d/prepare.conf \
    && chmod 0644 /etc/systemd/system/axv-ssh.service.d/prepare.conf \
    && systemctl enable axv-prepare.service axv-guest.service axv-ssh.service \
    && systemctl mask ssh.service ssh.socket systemd-networkd.service systemd-resolved.service \
    && systemctl set-default multi-user.target

CMD ["/sbin/init"]
