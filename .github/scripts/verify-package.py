"""Verify the permissions, tracked release inputs and contents of the built ZIP."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
from zipfile import ZipFile


def verify_version(version, expected_tag=None):
    part = r"(?:0|[1-9][0-9]{0,4})"
    if not isinstance(version, str) or not re.fullmatch(rf"{part}\.{part}\.{part}", version):
        raise SystemExit("Use a three-part MAJOR.MINOR.PATCH version without leading zeros.")
    parts = [int(value) for value in version.split(".")]
    if not any(parts) or max(parts) > 65535:
        raise SystemExit("Chromium requires version components from 0 to 65535 and at least one nonzero component.")
    ref = os.environ.get("GITHUB_REF", "")
    if ref.startswith("refs/tags/"):
        actual_tag = ref.removeprefix("refs/tags/")
    elif os.environ.get("GITHUB_REF_TYPE") == "tag":
        actual_tag = os.environ.get("GITHUB_REF_NAME", "")
    else:
        actual_tag = None
    for tag in (actual_tag, expected_tag):
        if tag is not None and tag != f"v{version}":
            raise SystemExit(f"The release tag must match the manifest version exactly: v{version}")


def verify_manifest(manifest):
    allowed = {"storage", "declarativeNetRequest", "webRequest", "alarms", "scripting"}
    hosts = {"http://*/*", "https://*/*"}
    if manifest["manifest_version"] != 3:
        raise SystemExit("Expected a Manifest V3 extension.")
    for key in ("permissions", "optional_permissions"):
        if not set(manifest.get(key, [])) <= allowed:
            raise SystemExit(f"Review the new capabilities in {key}.")
    for key in ("host_permissions", "optional_host_permissions"):
        if not set(manifest.get(key, [])) <= hosts:
            raise SystemExit(f"Review the new URL schemes in {key}.")
    allowed_csp = {
        "default-src": "'self'", "script-src": "'self'", "object-src": "'none'",
        "connect-src": "https:", "base-uri": "'none'", "frame-ancestors": "'none'",
        "form-action": "'none'",
    }
    directives = [part.split() for part in manifest["content_security_policy"]["extension_pages"].split(";") if part.strip()]
    if sorted(directives) != sorted([name, value] for name, value in allowed_csp.items()):
        raise SystemExit("Review the extension page content security policy.")


def release_inputs():
    private_key = re.compile(rb"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----")
    names = subprocess.check_output(["git", "ls-files", "-z"]).split(b"\0")
    files = {"LICENSE": Path("LICENSE")}
    for name in filter(None, names):
        path = Path(os.fsdecode(name))
        if path.name == "AGENTS.md" or path.parts[0] in {".signing", "dist"}:
            raise SystemExit(f"Local-only file tracked: {path}")
        if path.is_symlink() or private_key.search(path.read_bytes()):
            raise SystemExit(f"Unexpected symlink or private signing material: {path}")
        if path.parts[0] == "extension":
            files[path.relative_to("extension").as_posix()] = path
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", help="Check a proposed release tag against the manifest version.")
    args = parser.parse_args()
    files = release_inputs()
    manifest = json.loads(files["manifest.json"].read_text(encoding="utf-8"))
    verify_version(manifest.get("version"), args.tag)
    version = manifest["version"]
    release_link = f"[{version}](https://github.com/duggytuxy/netwarden/releases/tag/v{version})"
    policy = Path("SECURITY.md").read_text(encoding="utf-8")
    supported = policy.partition("## Supported versions\n")[2].split("\n## ", 1)[0]
    if release_link not in supported:
        raise SystemExit(f"Update the supported release in SECURITY.md to {version}.")
    verify_manifest(manifest)
    with ZipFile(f"dist/netwarden-{version}.zip") as archive:
        if sorted(archive.namelist()) != sorted(files):
            raise SystemExit("The ZIP file list differs from the tracked release inputs.")
        for name, path in files.items():
            if archive.read(name) != path.read_bytes():
                raise SystemExit(f"The packaged file differs from its source: {name}")
    print(f"Verified the security policy and {len(files)} packaged files.")


if __name__ == "__main__":
    main()
