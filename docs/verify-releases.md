# Verify your NETwarden download

## Verify the GitHub downloads

To verify a local Chromium build of NETwarden 0.1.19, run `python3 scripts/package.py` followed by `python3 .github/scripts/verify-package.py` from the checkout root. The verifier rebuilds the Chromium extension ZIP and WatchCat artwork ZIP from tracked inputs and compares the complete archives. In CI or with `--tag`, it uses the selected Git commit. Use the same Python and compression library for this reproducibility check. The steps below verify the maintainer’s signature on the published 0.1.19 downloads.

Download your package, its matching `.asc` signature, `SHA256SUMS`, `SHA256SUMS.asc` and the public release key into one folder. For example, the ZIP's signature is `netwarden-0.1.19.zip.asc`. The same OpenPGP key signs the packages, the checksum file and the Git tag `v0.1.19`. Chromium also verifies the CRX's extension signature during installation. [Release assets](https://github.com/duggytuxy/netwarden/releases/tag/v0.1.19) · [Download the public release key](https://raw.githubusercontent.com/duggytuxy/netwarden/v0.1.19/keys/netwarden-release.asc)

On Fedora with a GnuPG version that supports `--assert-signer`, run the following in the download folder. For the Linux CRX, set `package=netwarden-0.1.19.crx`. For the Firefox submission ZIP, set `package=netwarden-0.1.19-firefox.zip`. Confirm the primary key fingerprint through an independently trusted copy. For version 0.1.19 it is `D137 DDFC 74D3 67F3 F4F2 BBAF 5362 0CB3 A2E4 9B81`.

```sh
(
  set -eu
  package=netwarden-0.1.19.zip
  fingerprint=D137DDFC74D367F3F4F2BBAF53620CB3A2E49B81
  keyhome=$(mktemp -d)
  trap 'rm -rf -- "$keyhome"' EXIT
  gpg --no-options --batch --no-autostart --homedir "$keyhome" --import netwarden-release.asc
  gpg --no-options --batch --no-autostart --homedir "$keyhome" --no-auto-key-retrieve --assert-signer "$fingerprint" --verify "${package}.asc" "$package"
  gpg --no-options --batch --no-autostart --homedir "$keyhome" --no-auto-key-retrieve --assert-signer "$fingerprint" --verify SHA256SUMS.asc SHA256SUMS
  sha256sum --check --ignore-missing SHA256SUMS
)
```

Continue with installation once GnuPG reports a good signature for both the package and the checksum file, and the checksum next to your package reports `OK`.

## Desktop Firefox build

To reproduce the Firefox submission ZIP, check out the verified tag `v0.1.19`. Run `python3 scripts/package.py --firefox --revision HEAD` and compare `dist/netwarden-0.1.19-firefox.zip` with the submission archive using `sha256sum`. Both builds must use the same source revision, Python version and compression library for a byte-for-byte comparison.

The maintainer’s detached OpenPGP signature verifies the ZIP on GitHub. Mozilla adds its own signature to the distributed Firefox package. Firefox checks this signature when installing it. The signed package has different bytes from the local submission ZIP. [Mozilla’s signing and distribution guide](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/)
