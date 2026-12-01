"""Build the unpacked extension archive and the WatchCat artwork kit."""

import json
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def package(destination, files):
    for path, name in files:
        if path.is_symlink():
            raise SystemExit(f"Cannot package a symbolic link: {name}")
    destination.parent.mkdir(exist_ok=True)
    with NamedTemporaryFile(dir=destination.parent, delete=False) as handle:
        temporary = Path(handle.name)
    try:
        with ZipFile(temporary, "w") as archive:
            for path, name in sorted(files, key=lambda item: item[1]):
                entry = ZipInfo(name)
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, path.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
        temporary.chmod(0o644)
        temporary.replace(destination)
    finally:
        temporary.unlink(missing_ok=True)
    print(f"Packaged {destination.name} ({destination.stat().st_size:,} bytes)")


root = Path(__file__).resolve().parents[1]
extension = root / "extension"
brand = root / "branding" / "watchcat"
version = json.loads((extension / "manifest.json").read_text(encoding="utf-8"))["version"]
license_file = (root / "LICENSE", "LICENSE")
extension_files = [license_file]
for path in extension.rglob("*"):
    relative = path.relative_to(extension)
    if path.is_file() and not any(part.startswith(".") for part in relative.parts):
        extension_files.append((path, relative.as_posix()))
package(root / "dist" / f"netwarden-{version}.zip", extension_files)

artwork = [license_file]
artwork.extend((path, name) for path, name in extension_files if name.startswith("icons/"))
artwork.extend((path, path.name) for path in brand.iterdir() if path.suffix in {".svg", ".png"})
package(root / "dist" / "netwarden-watchcat-kit.zip", artwork)
