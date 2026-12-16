#!/usr/bin/env python3
"""Initialize machine-owned task state once; never repair or reset it implicitly."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
from typing import Any

MACHINE_ID_RE = re.compile(r"[A-Za-z0-9_-]{1,128}")


@dataclass(frozen=True)
class ProvisionConfig:
    state_dir: Path = Path("/var/lib/axv")
    config_path: Path = Path("/etc/axv/guest.json")
    root_uid: int = 0
    root_gid: int = 0
    axv_uid: int = 1000
    axv_gid: int = 1000
    require_root: bool = True


def require_entry(path: Path, owner_uid: int, mode: int, *, directory: bool = False) -> None:
    info = path.lstat()
    is_expected_type = stat.S_ISDIR if directory else stat.S_ISREG
    if (
        not is_expected_type(info.st_mode)
        or info.st_uid != owner_uid
        or stat.S_IMODE(info.st_mode) != mode
    ):
        raise ValueError(f"Unsafe task state ownership, type or permissions: {path}")
    if not directory and info.st_nlink != 1:
        raise ValueError(f"Task state must not be hard-linked: {path}")


def publish_json(path: Path, value: dict[str, Any], mode: int, uid: int, gid: int) -> None:
    descriptor, temporary = tempfile.mkstemp(prefix=".axv-init-", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as output:
            os.fchmod(output.fileno(), mode)
            os.fchown(output.fileno(), uid, gid)
            json.dump(value, output, separators=(",", ":"))
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
        dir_fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def read_machine_id(config_path: Path) -> str:
    machine = json.loads(config_path.read_text(encoding="utf-8"))["machineId"]
    if not isinstance(machine, str) or not MACHINE_ID_RE.fullmatch(machine):
        raise ValueError("Invalid AXV task-store machine identity")
    return machine


def provision_task_store(config: ProvisionConfig) -> None:
    if config.require_root and os.geteuid() != 0:
        raise SystemExit("Task state provisioning requires guest root")

    parent = config.state_dir
    tasks_root = parent / "tasks"
    marker = parent / "tasks.owner"

    require_entry(parent, config.root_uid, 0o755, directory=True)
    require_entry(tasks_root, config.axv_uid, 0o700, directory=True)

    owner = {"version": 1, "machineId": read_machine_id(config.config_path)}

    if marker.exists() or marker.is_symlink():
        require_entry(marker, config.root_uid, 0o644)
        if json.loads(marker.read_text(encoding="utf-8")) != owner:
            raise ValueError("Task store belongs to another machine or baseline")
        # A missing established journal is data loss, never first use.
        require_entry(tasks_root / "state.json", config.axv_uid, 0o600)
        return

    if any(tasks_root.iterdir()):
        raise ValueError("Refusing to adopt nonempty task state without ownership")

    publish_json(
        tasks_root / "state.json",
        {**owner, "attempts": {}},
        0o600,
        config.axv_uid,
        config.axv_gid,
    )
    publish_json(marker, owner, 0o644, config.root_uid, config.root_gid)


def parse_args(argv: list[str] | None = None) -> ProvisionConfig:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state-dir", type=Path, default=Path("/var/lib/axv"))
    parser.add_argument("--config", type=Path, default=Path("/etc/axv/guest.json"))
    parser.add_argument("--root-uid", type=int, default=0)
    parser.add_argument("--root-gid", type=int, default=0)
    parser.add_argument("--axv-uid", type=int, default=1000)
    parser.add_argument("--axv-gid", type=int, default=1000)
    parser.add_argument("--allow-non-root", action="store_true")
    parsed = parser.parse_args(argv)
    return ProvisionConfig(
        state_dir=parsed.state_dir,
        config_path=parsed.config,
        root_uid=parsed.root_uid,
        root_gid=parsed.root_gid,
        axv_uid=parsed.axv_uid,
        axv_gid=parsed.axv_gid,
        require_root=not parsed.allow_non_root,
    )


def main(argv: list[str] | None = None) -> None:
    provision_task_store(parse_args(argv))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, json.JSONDecodeError) as error:
        sys.exit(f"Task state provisioning failed: {error}")
