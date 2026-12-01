"""Sign NETwarden with a persistent local key and verify the resulting CRX3."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
from tempfile import NamedTemporaryFile, TemporaryDirectory
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
KEY = ROOT / ".signing" / "netwarden.pem"


def signing_key(initialize):
    directory = KEY.parent
    directory.mkdir(mode=0o700, exist_ok=True)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise SystemExit("The signing directory must be owned by this user with mode 0700.")
    if initialize:
        if os.path.lexists(KEY):
            raise SystemExit("The signing key already exists. Omit --init-key to reuse it.")
        with NamedTemporaryFile(dir=directory) as pending:
            subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt",
                            "rsa_keygen_bits:3072", "-out", pending.name], check=True,
                           stderr=subprocess.PIPE)
            os.link(pending.name, KEY)
    if not os.path.lexists(KEY):
        raise SystemExit("Restore the release key, or use --init-key to create a new extension identity.")
    info = KEY.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise SystemExit("The signing key must be a regular file owned by this user with mode 0600.")
    public = subprocess.check_output(["openssl", "pkey", "-in", str(KEY), "-pubout", "-outform", "DER"])
    return hashlib.sha256(public).hexdigest()[:32].translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))


def build(initialize):
    identifier = signing_key(initialize)
    source = ROOT / "extension"
    version = json.loads((source / "manifest.json").read_text())["version"]
    destination = ROOT / "dist" / f"netwarden-{version}.crx"
    destination.parent.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=destination.parent) as temp:
        workspace = Path(temp)
        staged = workspace / "netwarden"
        files = {"LICENSE": ROOT / "LICENSE"}
        for path in source.rglob("*"):
            relative = path.relative_to(source)
            if any(part.startswith(".") for part in relative.parts):
                continue
            if path.is_symlink():
                raise SystemExit(f"Cannot sign a symbolic link: {relative}")
            if path.is_file():
                files[relative.as_posix()] = path
        for name, path in files.items():
            target = staged / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, target)

        chrome = [os.environ.get("CHROMIUM", "chromium-browser"), "--headless=new",
                  "--no-first-run", "--disable-background-networking", f"--user-data-dir={workspace / 'profile'}"]
        subprocess.run([*chrome, f"--pack-extension={staged}", f"--pack-extension-key={KEY}"],
                       check=True, capture_output=True, timeout=60)
        artifact = staged.with_suffix(".crx")
        # Chromium can return exit status zero on an invalid signature.
        check = subprocess.run([*chrome, f"--validate-crx={artifact}"], capture_output=True,
                               check=True, timeout=60)
        if b"ValidateCrx Success" not in check.stdout.splitlines() + check.stderr.splitlines():
            raise SystemExit("Chromium rejected the CRX signature.")
        with artifact.open("rb") as stream:
            if stream.read(8) != b"Cr24\x03\x00\x00\x00":
                raise SystemExit("Chromium produced an unexpected package format.")
        with ZipFile(artifact) as archive:
            entries = [entry for entry in archive.infolist() if not entry.is_dir()]
            if sorted(entry.filename for entry in entries) != sorted(files):
                raise SystemExit("The signed archive has an unexpected file list.")
            if any(archive.read(entry) != files[entry.filename].read_bytes() for entry in entries):
                raise SystemExit("The signed archive differs from the release sources.")
        artifact.chmod(0o644)
        artifact.replace(destination)
    print(f"Verified CRX3: {destination.name}")
    print(f"Extension ID: {identifier}")
    print(f"SHA-256: {hashlib.sha256(destination.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--init-key", action="store_true", help="create the release signing key once")
    build(parser.parse_args().init_key)
