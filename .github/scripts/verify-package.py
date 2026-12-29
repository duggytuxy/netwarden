"""Verify the permissions, tracked release inputs and contents of the built ZIP."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryFile

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from package import ROOT, archives, chromium_archive, firefox_archive, git, inventory, ladybird_archive, source_bytes, write_archive


def verify_version(version, supported, expected_tag=None):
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
    release_link = f"[{version}](https://github.com/duggytuxy/netwarden/releases/tag/v{version})"
    if release_link in supported:
        return
    candidate = f"Local release candidate: **{version}**."
    if actual_tag is not None or expected_tag is not None or candidate not in supported.splitlines():
        raise SystemExit(f"Update the supported release in SECURITY.md to {version}.")


def verify_manifest(manifest, *, firefox=False, ladybird=False):
    if manifest.get("manifest_version") != 3:
        raise SystemExit("Expected a Manifest V3 extension.")
    required = {
        "permissions": {"storage", "declarativeNetRequest", "webRequest", "alarms", "scripting"},
        "host_permissions": {"http://*/*", "https://*/*"},
    }
    if ladybird:
        required["permissions"] = {"storage", "webRequestBlocking", "webRequest", "alarms", "scripting"}
        required["host_permissions"].update({"ws://*/*", "wss://*/*"})
        if manifest.get("browser_specific_settings") != {"gecko": {"id": "netwarden-ladybird@data-shield.eu"}}:
            raise SystemExit("Review the Ladybird test identity.")
        scripts = manifest.get("background", {}).get("scripts", [])
        if ("declarative_net_request" in manifest or scripts[-2:] != ["ladybird-dnr.js", "background.js"]
                or scripts.count("ladybird-dnr.js") != 1 or "firefox-update.js" in scripts):
            raise SystemExit("Review the Ladybird network engine and event page.")
    for key, expected in required.items():
        values = manifest.get(key)
        if (not isinstance(values, list) or len(values) != len(expected)
                or not all(isinstance(value, str) for value in values) or set(values) != expected):
            raise SystemExit(f"Review changes to the required {key}.")
    for key in ("optional_permissions", "optional_host_permissions"):
        if manifest.get(key, []) != []:
            raise SystemExit(f"Review the additional capabilities in {key}.")
    for key in ("externally_connectable", "web_accessible_resources"):
        if key in manifest:
            raise SystemExit(f"Review external access through {key}.")
    if "chrome_settings_overrides" in manifest:
        raise SystemExit("Review the browser settings override.")
    scripts = manifest.get("content_scripts")
    if not isinstance(scripts, list) or not scripts:
        raise SystemExit("Expected the packaged content script.")
    for script in scripts:
        if not isinstance(script, dict) or script.get("world", "ISOLATED") != "ISOLATED":
            raise SystemExit("Keep declared content scripts in the isolated world.")
        matches = script.get("matches")
        if (not isinstance(matches, list) or not matches or
                any(not isinstance(pattern, str) or not pattern.startswith(("https://", "http://")) for pattern in matches)):
            raise SystemExit("Review the URL patterns for the content script.")
    if firefox:
        gecko = manifest.get("browser_specific_settings", {}).get("gecko", {})
        if gecko.get("id") != "netwarden@data-shield.eu":
            raise SystemExit("Review the Firefox add-on identity.")
        if gecko.get("data_collection_permissions") != {"required": ["none"], "optional": ["authenticationInfo"]}:
            raise SystemExit("Review the Firefox data collection permissions.")
    allowed_csp = {
        "default-src": "'self'", "script-src": "'self'", "object-src": "'none'",
        "connect-src": "https:", "base-uri": "'none'", "frame-ancestors": "'none'",
        "form-action": "'none'",
    }
    policy = manifest.get("content_security_policy", {})
    pages = policy.get("extension_pages") if isinstance(policy, dict) else None
    if not isinstance(pages, str):
        raise SystemExit("Expected an extension page content security policy.")
    directives = [part.split() for part in pages.split(";") if part.strip()]
    if sorted(directives) != sorted([name, value] for name, value in allowed_csp.items()):
        raise SystemExit("Review the extension page content security policy.")


def check_repository():
    private_key = re.compile(rb"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----")
    names = subprocess.check_output(["git", "ls-files", "-z"]).split(b"\0")
    for name in filter(None, names):
        path = Path(os.fsdecode(name))
        if path.name == "AGENTS.md" or path.parts[0] in {".signing", "dist"}:
            raise SystemExit(f"Local-only file tracked: {path}")
        if path.is_symlink() or private_key.search(path.read_bytes()):
            raise SystemExit(f"Unexpected symlink or private signing material: {path}")


def verify_archive(path, files, entries):
    # Compare canonical ZIP bytes. Never parse or inflate an externally supplied archive.
    with TemporaryFile() as expected, path.open("rb") as supplied:
        write_archive(expected, files, entries)
        if expected.tell() != os.fstat(supplied.fileno()).st_size:
            raise SystemExit(f"The archive size differs from the trusted build: {path.name}")
        expected.seek(0)
        while chunk := expected.read(65536):
            if chunk != supplied.read(len(chunk)):
                raise SystemExit(f"The archive differs from the trusted build: {path.name}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", help="Check a proposed release tag against the manifest version.")
    target = parser.add_mutually_exclusive_group()
    target.add_argument("--firefox", action="store_true", help="Verify the Firefox ZIP for desktop and Android.")
    target.add_argument("--ladybird", action="store_true", help="Verify the local Ladybird test package.")
    args = parser.parse_args()
    check_repository()
    revision = os.environ.get("GITHUB_SHA")
    ref = os.environ.get("GITHUB_REF", "")
    tag = ref.removeprefix("refs/tags/") if ref.startswith("refs/tags/") else args.tag
    if tag or os.environ.get("GITHUB_REF_TYPE") == "tag":
        revision = revision or "HEAD"
    if revision and git("rev-parse", "--verify", revision + "^{commit}") != git("rev-parse", "HEAD^{commit}"):
        raise SystemExit("The checked-out commit differs from the release revision.")
    if tag and subprocess.run(["git", "show-ref", "--verify", "--quiet", "refs/tags/" + tag]).returncode == 0:
        if git("rev-parse", "refs/tags/" + tag + "^{commit}") != git("rev-parse", "HEAD^{commit}"):
            raise SystemExit("The specified tag does not identify this checkout.")
    entries = inventory(revision, firefox=args.firefox, ladybird=args.ladybird)
    extension, artwork = archives(entries)
    source = extension["manifest.json"]
    manifest = json.loads(source_bytes(source, entries[source]))
    version = manifest.get("version")
    policy = source_bytes("SECURITY.md", entries["SECURITY.md"]).decode("utf-8")
    supported = policy.partition("## Supported versions\n")[2].split("\n## ", 1)[0]
    verify_version(version, supported, args.tag)
    verify_manifest(manifest)
    for ruleset in manifest.get("declarative_net_request", {}).get("rule_resources", []):
        if ruleset.get("path") not in extension:
            raise SystemExit("A declared ruleset is missing from the tracked extension files.")
    if args.ladybird:
        files = ladybird_archive(extension, entries, manifest)
        verify_manifest(json.loads(files["manifest.json"]), ladybird=True)
        verify_archive(ROOT / "dist" / f"netwarden-{version}-ladybird.zip", files, entries)
        print(f"Verified the local Ladybird test package and {len(files)} extension files.")
        return
    if args.firefox:
        firefox = firefox_archive(extension, entries, manifest)
        verify_manifest(json.loads(firefox["manifest.json"]), firefox=True)
        # Inspect the selected scripts after adapter substitution. Reuse these exact
        # bytes for the canonical ZIP comparison without opening the supplied ZIP.
        for name, source in firefox.items():
            if name.lower().endswith((".js", ".mjs", ".cjs")):
                script = source if isinstance(source, bytes) else source_bytes(source, entries[source])
                if b"onExtensionLoaded" in script:
                    raise SystemExit(f"Chromium-only load event in Firefox script: {name}")
                firefox[name] = script
        verify_archive(ROOT / "dist" / f"netwarden-{version}-firefox.zip", firefox, entries)
        print(f"Verified the security policy and {len(firefox)} Firefox extension files.")
        return
    verify_archive(ROOT / "dist" / f"netwarden-{version}.zip", chromium_archive(extension, entries), entries)
    verify_archive(ROOT / "dist" / "netwarden-watchcat-kit.zip", artwork, entries)
    print(f"Verified the security policy, {len(extension)} extension files and {len(artwork)} artwork files.")


if __name__ == "__main__":
    main()
