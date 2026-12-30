"""Build Chromium and WatchCat, Firefox, or the experimental Ladybird package."""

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
FIREFOX_SCRIPTS = ("firefox-api.js", "firefox-storage.js")
FIREFOX_UPDATE = "firefox-update.js"
LADYBIRD_ENGINE = "ladybird-dnr.js"
WINDOWS_DEVICES = re.compile(r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", re.I)


def git(*args):
    return subprocess.check_output(["git", "-C", str(ROOT), *args])


def inventory(revision=None, firefox=False, ladybird=False):
    inputs = (*INPUTS, "firefox") if firefox or ladybird else INPUTS
    if ladybird:
        inputs = (*inputs, "ladybird")
    if revision:
        listing = git("ls-tree", "-r", "-z", "--full-tree", revision, "--", *inputs)
    else:
        listing = git("ls-files", "--stage", "-z", "--", *inputs)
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


def chromium_worker(files, read):
    # Older revisions keep their original loader. Only join an explicitly
    # marked list of tracked local scripts, preserving order and source text.
    if "background.js" not in files:
        return None
    worker = read("background.js")
    marker = b"// Inline local worker dependencies in the Chromium package."
    if marker not in worker:
        return None
    header, _, body = worker.partition(marker)
    match = re.match(rb'\s*if \(typeof importScripts === "function"\) \{\s*importScripts\(([^()]*)\);\s*\}', body)
    if not match or header.strip() != b'"use strict";':
        raise SystemExit("Review the Chromium worker loader.")
    names = json.loads(b"[" + match[1] + b"]")
    if (not names or not all(isinstance(name, str) and re.fullmatch(r"[a-z0-9-]+\.js", name)
                             and name in files and name != "background.js" for name in names)
            or len(names) != len(set(names))):
        raise SystemExit("Expected distinct tracked local worker scripts.")
    parts = [header]
    for name in names:
        parts.append(b"// " + name.encode("ascii") + b"\n" + read(name) + b"\n;\n")
    parts.append(body[match.end():])
    return b"".join(parts)


def chromium_archive(files, entries):
    worker = chromium_worker(files, lambda name: source_bytes(files[name], entries[files[name]]))
    return files if worker is None else {**files, "background.js": worker}


def firefox_archive(files, entries, manifest):
    def read(name):
        path = files[name]
        return source_bytes(path, entries[path])

    def json_bytes(value):
        return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()

    adapter = "browser-api.js"
    firefox_adapter = f"firefox/{adapter}"
    if adapter not in files or firefox_adapter not in entries:
        raise SystemExit("Both browser API adapters must be tracked")
    files[adapter] = firefox_adapter

    for name in (*FIREFOX_SCRIPTS, FIREFOX_UPDATE):
        path = f"firefox/{name}"
        if path not in entries or name in files:
            raise SystemExit(f"Expected a unique tracked Firefox script: {path}")
        files[name] = path
    portable_names(files)

    # An event page loads the same modules as the Chromium service worker in order.
    worker = manifest["background"]["service_worker"]
    imports = re.findall(r"^\s*importScripts\(([^()]*)\);", read(worker).decode(), re.M)
    if len(imports) != 1:
        raise SystemExit("Expected one importScripts list in the background worker.")
    modules = json.loads("[" + imports[0] + "]")
    if not all(name in files for name in modules):
        raise SystemExit("The background script list contains a missing module.")
    manifest["background"] = {"scripts": [*FIREFOX_SCRIPTS, *modules, worker, FIREFOX_UPDATE]}
    del manifest["minimum_chrome_version"]
    # Both Firefox targets use document IDs to bind actions to the original page.
    minimum_gecko = "153.0"
    manifest["browser_specific_settings"] = {
        "gecko": {
            "id": "netwarden@data-shield.eu",
            "strict_min_version": minimum_gecko,
            "data_collection_permissions": {"required": ["none"], "optional": ["authenticationInfo"]},
        },
        "gecko_android": {"strict_min_version": minimum_gecko},
    }
    for group in manifest["content_scripts"]:
        if group.get("world", "ISOLATED") == "ISOLATED" and group.get("js"):
            group["js"].insert(0, FIREFOX_SCRIPTS[0])
    files["manifest.json"] = json_bytes(manifest)

    for page in ("popup.html", "options.html", "warning.html"):
        html = read(page)
        first = re.search(rb"^([ \t]*)<script\b", html, re.M)
        if not first:
            raise SystemExit(f"Missing script entry point in {page}")
        scripts = FIREFOX_SCRIPTS[:1] if page == "warning.html" else FIREFOX_SCRIPTS
        prefix = b"".join(first[1] + f'<script defer src="{name}"></script>\n'.encode() for name in scripts)
        files[page] = html[:first.start()] + prefix + html[first.start():]

    # Gecko distinguishes beacon, responsive image and several other request types.
    resource_types = {
        "image": ["image", "imageset"], "ping": ["ping", "beacon"],
        "webtransport": [], "webbundle": [],
        "other": ["other", "xslt", "xml_dtd", "web_manifest", "speculative", "json"],
    }
    for resource in manifest["declarative_net_request"]["rule_resources"]:
        path = resource["path"]
        rules = json.loads(read(path))
        for rule in rules:
            for key in ("resourceTypes", "excludedResourceTypes"):
                if key in rule["condition"]:
                    types = rule["condition"][key]
                    rule["condition"][key] = list(dict.fromkeys(t for name in types for t in resource_types.get(name, [name])))
        files[path] = json_bytes(rules)
    return files


def ladybird_archive(files, entries, manifest):
    # Keep the experimental target independent of Firefox signing and storage.
    files = firefox_archive(files, entries, manifest)
    path = f"ladybird/{LADYBIRD_ENGINE}"
    if path not in entries or LADYBIRD_ENGINE in files:
        raise SystemExit(f"Expected a unique tracked Ladybird engine: {path}")
    files[LADYBIRD_ENGINE] = path
    portable_names(files)
    del files[FIREFOX_UPDATE]
    scripts = manifest["background"]["scripts"]
    if scripts[-2:] != ["background.js", FIREFOX_UPDATE]:
        raise SystemExit("Review the Ladybird event page order.")
    scripts[-2:] = [LADYBIRD_ENGINE, "background.js"]
    manifest["browser_specific_settings"] = {"gecko": {"id": "netwarden-ladybird@data-shield.eu"}}
    manifest["permissions"].remove("declarativeNetRequest")
    manifest["permissions"].append("webRequestBlocking")
    manifest["host_permissions"].extend(["ws://*/*", "wss://*/*"])
    resources = manifest.pop("declarative_net_request")["rule_resources"]
    if resources != [{"id": "legacy_ad_routes", "enabled": False, "path": "legacy-ad-rules.json"}]:
        raise SystemExit("Review Ladybird ruleset support before adding static rules.")

    # Bind only the event page to the local engine. Never patch the browser API.
    expected = {"background.js": 1, "auto-blocks.js": 1, "warning-broker.js": 4}
    if any(scripts.count(name) != 1 for name in expected):
        raise SystemExit("Review missing or duplicate Ladybird network modules.")
    needle = b"chrome.declarativeNetRequest"
    for name in scripts:
        source = files[name]
        data = source_bytes(source, entries[source])
        if data.count(needle) != expected.get(name, 0):
            raise SystemExit(f"Review the Ladybird network binding in {name}.")
        if name in expected:
            files[name] = data.replace(needle, b"globalThis.NetwardenLadybird.dnr")
    # Reuse the authenticated message path. Keep UI recovery and mutations
    # in the worker, and only consult the adapter on a failed document read.
    anchor = b'    current = await load();\n  } catch (error) {\n'
    read = b'    const read = message.type === "getSettings"'
    if files["background.js"].count(anchor + read) != 1:
        raise SystemExit("Review the Ladybird document recovery binding.")
    recovery = (b'    if (message.type === "getSettings" && source.topLevelWebDocument && !(error instanceof RejectedPolicy)) {\n'
                b'      const reply = await globalThis.NetwardenLadybird.documentPolicy?.(message, source, error);\n'
                b'      if (reply) return reply;\n'
                b'    }\n')
    files["background.js"] = files["background.js"].replace(anchor + read, anchor + recovery + read)
    files["manifest.json"] = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode()
    return files


def write_archive(stream, files, entries):
    with ZipFile(stream, "w") as archive:
        for name, path in sorted(files.items()):
            entry = ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            data = path if isinstance(path, bytes) else source_bytes(path, entries[path])
            archive.writestr(entry, data, compress_type=ZIP_DEFLATED, compresslevel=9)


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
    target = parser.add_mutually_exclusive_group()
    target.add_argument("--firefox", action="store_true", help="Build the Firefox package for desktop and Android for AMO.")
    target.add_argument("--ladybird", action="store_true", help="Build the local Ladybird test package.")
    args = parser.parse_args()
    entries = inventory(args.revision or os.environ.get("GITHUB_SHA"), firefox=args.firefox, ladybird=args.ladybird)
    extension, artwork = archives(entries)
    path = extension["manifest.json"]
    manifest = json.loads(source_bytes(path, entries[path]))
    version = manifest["version"]
    if not isinstance(version, str) or not re.fullmatch(r"[0-9]+(?:\.[0-9]+){2}", version):
        raise SystemExit("Invalid extension release version.")
    if args.ladybird:
        files = ladybird_archive(extension, entries, manifest)
        package(ROOT / "dist" / f"netwarden-{version}-ladybird.zip", files, entries)
        return
    if args.firefox:
        firefox = firefox_archive(extension, entries, manifest)
        package(ROOT / "dist" / f"netwarden-{version}-firefox.zip", firefox, entries)
        return
    package(ROOT / "dist" / f"netwarden-{version}.zip", chromium_archive(extension, entries), entries)
    package(ROOT / "dist" / "netwarden-watchcat-kit.zip", artwork, entries)


if __name__ == "__main__":
    main()
