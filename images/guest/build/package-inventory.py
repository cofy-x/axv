#!/usr/bin/env python3
"""Retain build-time OS review inputs without deciding redistribution terms."""

from __future__ import annotations

import csv
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from typing import Any
from urllib.parse import urlsplit

NOTICE_NAME_RE = re.compile(
    r"^(?:copyright|licen[cs]es?|copying|notices?|patents"
    r"|third[-_ ]party[-_ ](?:licen[cs]es?|notices?))(?:[-_. ]|$)",
    re.IGNORECASE,
)
PRIVATE_KEY_RE = re.compile(r"-----BEGIN [^-\r\n]*PRIVATE KEY(?: BLOCK)?-----", re.IGNORECASE)
CREDENTIAL_TOKEN_RE = re.compile(
    r"(?i)\b(?:password|passwd|token|secret|authorization)(?:\s+|[:=])"
)
URL_SCHEME_RE = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*://[^\s<>]+")
APT_INDEX_NAME_RE = re.compile(r"[A-Za-z0-9_.%+:~-]+")
BINARY_PKG_NAME_RE = re.compile(r"[a-z0-9][a-z0-9+.-]*(?::[a-z0-9-]+)?")

IGNORED_APT_LIST_ENTRIES = frozenset({"lock", "partial", "auxfiles"})
OUTPUT_ENTRIES = ("os-packages.tsv", "os-release", "os-distribution")
DPKG_SHOW_FORMAT = (
    "${db:Status-Abbrev}\\t${binary:Package}\\t${Version}\\t"
    "${Architecture}\\t${source:Package}\\t${source:Version}\\n"
)
TSV_HEADER = b"Status\tBinary-Package\tVersion\tArchitecture\tSource-Package\tSource-Version\n"


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write_json(directory: Path, name: str, value: Any) -> None:
    (directory / name).write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")


def read_confined_file(path: Path, allowed_roots: tuple[Path, ...]) -> bytes:
    resolved = path.resolve(strict=True)
    if not any(resolved.is_relative_to(area) for area in allowed_roots):
        raise ValueError(f"Review input link escapes its allowed directory: {path}")
    if not resolved.is_file():
        raise ValueError(f"Review input must resolve to a regular file: {path}")
    return resolved.read_bytes()


def parse_source_uris(text: str, is_deb822: bool) -> list[str]:
    """Extract URI entries without treating deb822 field names as URI schemes."""
    uris: list[str] = []
    if is_deb822:
        field: str | None = None
        for line in text.splitlines():
            if not line.strip():
                field = None
            elif line.startswith("#"):
                continue
            elif line[0].isspace():
                if field == "uris":
                    uris.extend(line.split())
            else:
                match = re.fullmatch(r"([^:\s]+):[ \t]*(.*)", line)
                if not match:
                    raise ValueError("Malformed deb822 APT source field.")
                field = match[1].lower()
                if field == "uris":
                    uris.extend(match[2].split())
        return uris

    for line in text.splitlines():
        active = line.split("#", 1)[0].strip()
        if not active:
            continue
        match = re.fullmatch(r"deb(?:-src)?\s+(?:\[[^\]]*\]\s+)?(\S+)(?:\s+.*)?", active)
        if not match:
            raise ValueError("Malformed one-line APT source entry.")
        uris.append(match[1])
    return uris


def validate_public_apt_source(text: str, is_deb822: bool) -> list[str]:
    if PRIVATE_KEY_RE.search(text) or CREDENTIAL_TOKEN_RE.search(text):
        raise ValueError("APT source configuration contains possible private credentials.")

    uris = parse_source_uris(text, is_deb822)
    # Comments are retained verbatim, so reject credentialed or non-HTTP(S) URLs there too.
    for uri in [*uris, *URL_SCHEME_RE.findall(text)]:
        parsed = urlsplit(uri)
        if (
            parsed.scheme not in ("http", "https")
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError("APT source configuration requires public credential-free HTTP(S) URLs.")
    return uris


def collect_apt_sources(root: Path) -> list[dict[str, Any]]:
    apt_dir = root / "etc/apt"
    apt_root = (apt_dir.resolve(),) if apt_dir.exists() else ()

    source_files: list[Path] = []
    main_list = apt_dir / "sources.list"
    if main_list.exists():
        source_files.append(main_list)

    parts_dir = apt_dir / "sources.list.d"
    if parts_dir.exists():
        source_files.extend(
            sorted(path for path in parts_dir.iterdir() if path.suffix in (".list", ".sources"))
        )

    configurations: list[dict[str, Any]] = []
    configured_uris: list[str] = []
    for path in source_files:
        if path.is_symlink():
            raise ValueError("APT source configuration must not be a symlink.")
        data = read_confined_file(path, apt_root)
        text = data.decode("utf-8")
        configured_uris.extend(validate_public_apt_source(text, path.suffix == ".sources"))
        configurations.append(
            {
                "path": "/" + path.relative_to(root).as_posix(),
                "bytes": len(data),
                "sha256": sha256_hex(data),
                "content": text,
            }
        )

    if not configurations or not configured_uris:
        raise ValueError("No APT source configurations were retained.")
    return configurations


def collect_apt_indexes(root: Path) -> list[dict[str, Any]]:
    lists_dir = root / "var/lib/apt/lists"
    indexes: list[dict[str, Any]] = []
    if lists_dir.exists():
        lists_root = (lists_dir.resolve(),)
        for path in sorted(lists_dir.iterdir()):
            if path.name in IGNORED_APT_LIST_ENTRIES:
                continue
            if not APT_INDEX_NAME_RE.fullmatch(path.name):
                raise ValueError("Unsafe APT index filename.")
            data = read_confined_file(path, lists_root)
            indexes.append(
                {
                    "path": "/" + path.relative_to(root).as_posix(),
                    "bytes": len(data),
                    "sha256": sha256_hex(data),
                }
            )

    if not indexes:
        raise ValueError("Collect APT index identities before removing the package lists.")
    return indexes


def walk_notice_files(
    directory: Path,
    allowed_roots: tuple[Path, ...],
    common_dir: Path,
    excluded: Path,
    ancestors: tuple[Path, ...] = (),
    retain_all: bool = False,
) -> set[Path]:
    resolved = directory.resolve(strict=True)
    if not any(resolved.is_relative_to(area) for area in allowed_roots):
        raise ValueError(f"OS notice directory link escapes its allowed directory: {directory}")
    if resolved in ancestors:
        raise ValueError(f"OS notice directory link cycle: {directory}")

    collected: set[Path] = set()
    next_ancestors = (*ancestors, resolved)
    for path in sorted(directory.iterdir()):
        if path == excluded:
            continue
        if path.is_dir():
            selected = retain_all or bool(NOTICE_NAME_RE.match(path.name))
            target = path.resolve(strict=True)
            if not any(target.is_relative_to(area) for area in allowed_roots):
                if selected:
                    raise ValueError(f"OS notice directory link escapes its allowed directory: {path}")
                continue
            collected.update(
                walk_notice_files(path, allowed_roots, common_dir, excluded, next_ancestors, selected)
            )
        elif retain_all or NOTICE_NAME_RE.match(path.name) or directory.is_relative_to(common_dir):
            collected.add(path)
    return collected


def parse_packages_and_copyrights(
    tsv_path: Path,
    docs_dir: Path,
) -> tuple[dict[tuple[str, str], list[str]], set[Path]]:
    with tsv_path.open(encoding="utf-8") as handle:
        packages = list(csv.DictReader(handle, delimiter="\t"))
    if not packages:
        raise ValueError("The OS package inventory is empty.")

    source_packages: dict[tuple[str, str], list[str]] = {}
    required_copyrights: set[Path] = set()
    for package in packages:
        name = package["Binary-Package"]
        source = package["Source-Package"]
        version = package["Source-Version"]
        if not source or not version:
            raise ValueError(f"Missing source package/version for {name}.")
        if not BINARY_PKG_NAME_RE.fullmatch(name):
            raise ValueError("Invalid binary package name in OS inventory.")

        copyright_path = docs_dir / name.split(":")[0] / "copyright"
        if len(package["Status"]) > 1 and package["Status"][1] == "i":
            if not copyright_path.exists():
                raise ValueError(f"Installed package has no copyright file: {name}")
            required_copyrights.add(copyright_path)

        source_packages.setdefault((source, version), []).append(name)

    return source_packages, required_copyrights


def copy_notice_file(
    path: Path,
    root: Path,
    destination: Path,
    allowed_roots: tuple[Path, ...],
) -> dict[str, Any]:
    data = read_confined_file(path, allowed_roots)
    relative = path.relative_to(root).as_posix()
    if any(ord(char) < 32 or ord(char) == 127 or char == "\\" for char in relative):
        raise ValueError("Unsafe OS review input filename.")
    target = destination / "notices" / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    return {
        "path": "/" + relative,
        "file": "notices/" + relative,
        "bytes": len(data),
        "sha256": sha256_hex(data),
    }


def write_directory_checksums(destination: Path) -> None:
    lines = [
        f"{sha256_hex(path.read_bytes())}  {path.relative_to(destination).as_posix()}\n"
        for path in sorted(destination.rglob("*"))
        if path.is_file()
    ]
    (destination / "SHA256SUMS").write_text("".join(lines), encoding="utf-8")


def collect_os_distribution(stage: Path, root: Path, excluded: Path) -> None:
    destination = stage / "os-distribution"
    destination.mkdir()

    write_json(destination, "apt-sources.json", collect_apt_sources(root))
    write_json(destination, "apt-indexes.json", collect_apt_indexes(root))

    docs_dir = root / "usr/share/doc"
    common_dir = root / "usr/share/common-licenses"
    allowed_roots = tuple(area.resolve() for area in (docs_dir, common_dir) if area.exists())

    notice_paths: set[Path] = set()
    if docs_dir.exists():
        notice_paths.update(walk_notice_files(docs_dir, allowed_roots, common_dir, excluded))
    if common_dir.exists():
        notice_paths.update(
            walk_notice_files(common_dir, allowed_roots, common_dir, excluded, retain_all=True)
        )

    source_packages, required_copyrights = parse_packages_and_copyrights(
        stage / "os-packages.tsv", docs_dir
    )
    notice_paths.update(required_copyrights)

    notices = [
        copy_notice_file(path, root, destination, allowed_roots) for path in sorted(notice_paths)
    ]
    write_json(destination, "notices.json", notices)
    write_json(
        destination,
        "source-review.json",
        {
            "reviewRequired": True,
            "scope": "Review inputs only; no source archives downloaded or redistribution obligations approved.",
            "sourcePackages": [
                {
                    "package": name,
                    "version": version,
                    "binaryPackages": sorted(binary_names),
                    "reviewStatus": "pending",
                }
                for (name, version), binary_names in sorted(source_packages.items())
            ],
        },
    )
    write_directory_checksums(destination)


def query_dpkg_tsv() -> bytes:
    # Retain full status, including held and residual packages, from the selected database.
    result = subprocess.run(
        ["dpkg-query", "--show", f"--showformat={DPKG_SHOW_FORMAT}"],
        check=True,
        stdout=subprocess.PIPE,
        env={**os.environ, "LC_ALL": "C"},
    )
    if not result.stdout:
        raise ValueError("The OS package inventory is empty.")
    sorted_lines = b"".join(line + b"\n" for line in sorted(result.stdout.splitlines()))
    return TSV_HEADER + sorted_lines


def ensure_outputs_absent(output: Path) -> None:
    for name in OUTPUT_ENTRIES:
        if os.path.lexists(output / name):
            raise ValueError("Refusing to overwrite existing guest OS review inputs.")


def retain_inventory(output: Path, root: Path) -> None:
    if output.is_symlink() or not output.is_dir():
        raise ValueError("OS review output must be an existing real directory.")
    output = output.resolve()

    lock = output / ".os-inventory.lock"
    try:
        lock.mkdir(mode=0o700)
    except FileExistsError:
        raise ValueError(
            "Another OS inventory collection owns the output; refusing to change it."
        ) from None
    lock_state = lock.lstat()
    published: list[tuple[Path, int, int]] = []

    def remember(path: Path) -> None:
        state = path.lstat()
        published.append((path, state.st_dev, state.st_ino))

    try:
        ensure_outputs_absent(output)
        with tempfile.TemporaryDirectory(prefix=".os-inventory-", dir=output) as temporary:
            stage = Path(temporary)
            (stage / "os-packages.tsv").write_bytes(query_dpkg_tsv())
            (stage / "os-release").write_bytes((root / "etc/os-release").read_bytes())
            collect_os_distribution(stage, root, output)

            ensure_outputs_absent(output)
            # Exclusive claims never replace an existing file, directory, or dangling link.
            for name in ("os-packages.tsv", "os-release"):
                target = output / name
                os.link(stage / name, target)
                remember(target)

            dist_target = output / "os-distribution"
            dist_target.mkdir()
            remember(dist_target)
            for child in (stage / "os-distribution").iterdir():
                child.rename(dist_target / child.name)
        published.clear()
    finally:
        for path, device, inode in reversed(published):
            state = path.lstat()
            if (state.st_dev, state.st_ino) != (device, inode):
                raise ValueError(f"OS review output changed during cleanup; preserving it: {path}")
            if path.is_dir():
                shutil.rmtree(path)
            else:
                path.unlink()

        current_lock = lock.lstat()
        if (current_lock.st_dev, current_lock.st_ino) != (lock_state.st_dev, lock_state.st_ino):
            raise ValueError("OS inventory claim changed during collection; preserving it.")
        lock.rmdir()


def main(argv: list[str] | None = None) -> None:
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1:
        raise ValueError("Usage: package-inventory.py /existing/distribution-directory")
    dpkg_root = Path(os.environ.get("DPKG_ROOT") or "/").resolve()
    retain_inventory(Path(args[0]), dpkg_root)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        sys.exit(f"Cannot retain guest OS review inputs: {error}")
