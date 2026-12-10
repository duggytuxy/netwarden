"""Build the unpacked extension archive and the WatchCat artwork kit."""

import argparse
import json
import os
from pathlib import Path
import re
import stat
import subprocess
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
INPUTS = ("LICENSE", "extension", "branding/watchcat", "SECURITY.md")
WINDOWS_DEVICES = re.compile(r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", re.I)


def git(*args):
    return subprocess.check_output(["git", "-C", str(ROOT), *args])


def inventory(revision=None):
    if revision:
        listing = git("ls-tree", "-r", "-z", "--full-tree", revision, "--", *INPUTS)
    else:
        listing = git("ls-files", "--stage", "-z", "--", *INPUTS)
    entries = {}
    for record in filter(None, listing.split(b"\0")):
        fields, raw = record.split(b"\t", 1)
        mode, second, third = fields.split()
        path = os.fsdecode(raw)
        regular_entry = second == b"blob" if revision else third == b"0"
        if mode not in {b"100644", b"100755"} or not regular_entry:
            raise SystemExit(f"Release input must be a tracked regular file: {path}")
        entries[path] = third.decode("ascii") if revision else None
    if "LICENSE" not in entries or "extension/manifest.json" not in entries:
        raise SystemExit("The release inventory must include LICENSE and extension/manifest.json.")
    return entries


def source_bytes(path, blob):
    if blob:
        return git("cat-file", "blob", blob)
    source = ROOT / path
    if any((ROOT / relative).is_symlink() for relative in (Path(path), *Path(path).parents)):
        raise SystemExit(f"Cannot package a symbolic link: {path}")
    if not source.is_file():
        raise SystemExit(f"Missing regular release file: {path}")
    return source.read_bytes()


def portable_names(names):
    paths = {}
    for name in names:
        parts = name.split("/")
        for i, part in enumerate(parts):
            if (not re.fullmatch(r"[a-zA-Z0-9._-]{1,255}", part) or part.startswith(".") or part.endswith(".")
                    or WINDOWS_DEVICES.fullmatch(part)):
                raise SystemExit(f"Unsupported release filename: {name}")
            prefix = "/".join(parts[:i + 1])
            entry = (prefix, i + 1 == len(parts))
            if paths.setdefault(prefix.lower(), entry) != entry:
                raise SystemExit(f"Conflicting release filenames: {prefix}")


def archives(entries):
    extension = {"LICENSE": "LICENSE"}
    artwork = {"LICENSE": "LICENSE"}
    for path in entries:
        if path.startswith("extension/"):
            name = path.removeprefix("extension/")
            extension[name] = path
            if name.startswith("icons/"):
                artwork[name] = path
        elif Path(path).parent.as_posix() == "branding/watchcat" and Path(path).suffix in {".svg", ".png"}:
            artwork[Path(path).name] = path
    portable_names(extension)
    portable_names(artwork)
    return extension, artwork


def write_archive(stream, files, entries):
    with ZipFile(stream, "w") as archive:
        for name, path in sorted(files.items()):
            entry = ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, source_bytes(path, entries[path]), compress_type=ZIP_DEFLATED, compresslevel=9)


def package(destination, files, entries):
    directory = destination.parent
    directory.mkdir(exist_ok=True)
    for path in (ROOT, directory):
        info = path.lstat()
        if not stat.S_ISDIR(info.st_mode):
            raise SystemExit(f"Expected a regular release directory: {path.name}")
        if os.name == "posix" and (info.st_uid not in (0, os.getuid()) or info.st_mode & 0o022):
            raise SystemExit(f"The release directory must be controlled by the builder: {path.name}")
    # Keep the original file open through compression and permission changes.
    with NamedTemporaryFile(dir=directory, delete=False) as handle:
        temporary = Path(handle.name)
        try:
            write_archive(handle, files, entries)
            if os.name == "posix":
                os.fchmod(handle.fileno(), 0o644)
        except BaseException:
            handle.close()
            temporary.unlink(missing_ok=True)
            raise
    try:
        temporary.replace(destination)
    finally:
        temporary.unlink(missing_ok=True)
    print(f"Packaged {destination.name} ({destination.stat().st_size:,} bytes)")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", help="Build from a specific Git tree instead of local tracked inputs.")
    args = parser.parse_args()
    entries = inventory(args.revision or os.environ.get("GITHUB_SHA"))
    extension, artwork = archives(entries)
    manifest = extension["manifest.json"]
    version = json.loads(source_bytes(manifest, entries[manifest]))["version"]
    if not isinstance(version, str) or not re.fullmatch(r"[0-9]+(?:\.[0-9]+){2}", version):
        raise SystemExit("Invalid extension release version.")
    package(ROOT / "dist" / f"netwarden-{version}.zip", extension, entries)
    package(ROOT / "dist" / "netwarden-watchcat-kit.zip", artwork, entries)


if __name__ == "__main__":
    main()
