# Verify your NETwarden download

Download your package, its matching `.asc` signature, `SHA256SUMS`, `SHA256SUMS.asc` and the public release key into one folder. For example, the ZIP's signature is `netwarden-0.1.12.zip.asc`. The same OpenPGP key signs the packages, the checksum file and the Git tag `v0.1.12`. Chromium also verifies the CRX's extension signature during installation. [Release assets](https://github.com/duggytuxy/netwarden/releases/tag/v0.1.12) · [Download the public release key](https://raw.githubusercontent.com/duggytuxy/netwarden/v0.1.12/keys/netwarden-release.asc)

On Fedora, run these commands from the download folder. For the CRX, change the first line to `package=netwarden-0.1.12.crx`. Compare the displayed fingerprint with your trusted copy of the maintainer's release fingerprint. For version 0.1.12 it is `D137 DDFC 74D3 67F3 F4F2 BBAF 5362 0CB3 A2E4 9B81`.

```sh
package=netwarden-0.1.12.zip
gpg --show-keys --with-fingerprint netwarden-release.asc
gpg --dearmor --output netwarden-release.gpg netwarden-release.asc
gpgv --keyring ./netwarden-release.gpg "${package}.asc" "$package"
gpgv --keyring ./netwarden-release.gpg SHA256SUMS.asc SHA256SUMS && sha256sum --check --ignore-missing SHA256SUMS
```

Continue with installation once GnuPG reports a good signature for both the package and the checksum file, and the checksum next to your package reports `OK`.
