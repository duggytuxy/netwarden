"""Sign NETwarden with a persistent local key and verify the resulting CRX3."""

import argparse
from contextlib import contextmanager, ExitStack
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import stat
import subprocess
from tempfile import NamedTemporaryFile, TemporaryDirectory
from zipfile import ZipFile
import sys

sys.dont_write_bytecode = True
from package import archives, chromium_worker, git, inventory, source_bytes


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


@contextmanager
def open_directory(path, parent_fd=None):
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent_fd)
    try:
        yield descriptor
    finally:
        os.close(descriptor)


def stage_file(name, parent_fd, target):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    try:
        descriptor = os.open(name, flags, dir_fd=parent_fd)
    except OSError as error:
        raise SystemExit(f"Cannot open signing input {name}: {error.strerror}") from error
    with os.fdopen(descriptor, "rb") as source:
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise SystemExit(f"Signing input must be a regular file: {name}")
        with target.open("xb") as output:
            shutil.copyfileobj(source, output)


def stage_inputs(root_fd, staged, working_tree):
    local = inventory()
    files, _ = archives(local)
    extra = git("ls-files", "--others", "-z", "--", "extension")
    if any(not any(part.startswith(".") for part in Path(os.fsdecode(path)).parts)
           for path in extra.split(b"\0") if path):
        raise SystemExit("Untracked extension files are not allowed in a signing checkout.")
    committed = None if working_tree else inventory("HEAD")
    if committed is not None and files != archives(committed)[0]:
        raise SystemExit("Signing inputs differ from the selected commit.")
    for name, path in files.items():
        relative = Path(path)
        target = staged / name
        target.parent.mkdir(parents=True, exist_ok=True)
        with ExitStack() as parents:
            descriptor = root_fd
            for part in relative.parts[:-1]:
                descriptor = parents.enter_context(open_directory(part, descriptor))
            stage_file(relative.name, descriptor, target)
        if committed is not None and target.read_bytes() != source_bytes(path, committed[path]):
            raise SystemExit(f"The staged signing input differs from HEAD: {path}")
    # Match the ZIP using only the verified regular files already copied to
    # the private signing directory. Never reopen paths in the checkout.
    worker = chromium_worker(files, lambda name: (staged / name).read_bytes())
    if worker is not None:
        (staged / "background.js").write_bytes(worker)


def pack_and_verify(workspace, staged):
    expected = {path.relative_to(staged).as_posix(): hashlib.sha256(path.read_bytes()).digest()
                for path in staged.rglob("*") if path.is_file()}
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
        if sorted(entry.filename for entry in entries) != sorted(expected):
            raise SystemExit("The signed archive has an unexpected file list.")
        if any(hashlib.sha256(archive.read(entry)).digest() != expected[entry.filename] for entry in entries):
            raise SystemExit("The signed archive differs from the staged release sources.")
    return artifact


def publish(artifact, output_fd, filename):
    # The output may be on another filesystem. Rename only within the pinned directory.
    pending = f".netwarden-{secrets.token_hex(16)}.tmp"
    descriptor = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=output_fd)
    digest = hashlib.sha256()
    try:
        with os.fdopen(descriptor, "wb") as output, artifact.open("rb") as source:
            while chunk := source.read(1024 * 1024):
                output.write(chunk)
                digest.update(chunk)
            os.fchmod(descriptor, 0o644)
        os.replace(pending, filename, src_dir_fd=output_fd, dst_dir_fd=output_fd)
    except BaseException:
        os.unlink(pending, dir_fd=output_fd)
        raise
    return digest.hexdigest()


def build(initialize, working_tree):
    with open_directory(ROOT) as root_fd:
        root_info = os.fstat(root_fd)
        if root_info.st_uid not in (0, os.getuid()) or root_info.st_mode & 0o022:
            raise SystemExit("The signing checkout must be controlled by the signing user or root.")
        (ROOT / "dist").mkdir(mode=0o755, exist_ok=True)
        with open_directory("dist", root_fd) as output_fd:
            info = os.fstat(output_fd)
            if info.st_uid != os.getuid() or info.st_mode & 0o022:
                raise SystemExit("The output directory must be owned by the signing user and writable only by that user.")
            identifier = signing_key(initialize)
            with TemporaryDirectory(dir=KEY.parent) as temp:
                workspace = Path(temp)
                staged = workspace / "netwarden"
                staged.mkdir()
                stage_inputs(root_fd, staged, working_tree)
                version = json.loads((staged / "manifest.json").read_text(encoding="utf-8"))["version"]
                filename = f"netwarden-{version}.crx"
                if Path(filename).name != filename:
                    raise SystemExit("Invalid package version in the staged manifest.")
                artifact = pack_and_verify(workspace, staged)
                digest = publish(artifact, output_fd, filename)
    print(f"Verified CRX3: {filename}")
    print(f"Extension ID: {identifier}")
    print(f"SHA-256: {digest}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--init-key", action="store_true", help="create the release signing key once")
    parser.add_argument("--working-tree", action="store_true", help="sign tracked working files for a local development test")
    args = parser.parse_args()
    build(args.init_key, args.working_tree)
