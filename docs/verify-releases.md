# Verify your NETwarden download

## Verify a local build

To verify a local Chromium build of NETwarden 0.2.15, run `python3 scripts/package.py` followed by `python3 .github/scripts/verify-package.py` from the checkout root. The verifier rebuilds the Chromium extension ZIP and WatchCat artwork ZIP from tracked inputs and compares the complete archives. For a local working tree, omit `--tag`. Tagged verification requires a supported release link and uses the selected Git commit. Use the same Python and compression library for this reproducibility check. Build the Firefox ZIP separately with `python3 scripts/package.py --firefox`. The package files are `dist/netwarden-0.2.15.zip` and `dist/netwarden-0.2.15-firefox.zip`. A local test ZIP has no release signature. If you also build `netwarden-0.2.15.crx` with a disposable signing key, follow the [local CRX test instructions](development.md#test-and-package). Verify the Firefox archive with `python3 .github/scripts/verify-package.py --firefox`.

For Chromium 0.2.15, the packaged `background.js` includes the readable local scripts in the order of the source loader. Compare the worker in the CRX with the worker in the verified ZIP. The individual dependencies remain in both packages. The unpacked source uses the original loader. Firefox loads its separate event page scripts. Only the Firefox background page loads `firefox-update.js`, after `background.js`.

The [local Ladybird build](development.md#ladybird-local-tests) uses `python3 scripts/package.py --ladybird` and `python3 .github/scripts/verify-package.py --ladybird`. This checks the separate `netwarden-0.2.15-ladybird.zip` against the working tree. The ZIP is unsigned and has no GitHub release or store attestation.

## Verify the GitHub downloads

Select the release matching your version. Download your package, its matching `.asc` signature, `SHA256SUMS`, `SHA256SUMS.asc` and the public release key into one folder. For the 0.2.15 example, the ZIP signature filename is `netwarden-0.2.15.zip.asc`. Check the OpenPGP signatures on the packages and checksum file. The Git tag `v0.2.15` has a separate SSH signature. Verify it with Git using a trusted allowed signers file and an independently confirmed [SSH signing key](../keys/netwarden-commits.pub). Chromium also verifies the CRX's extension signature during installation. [Published releases](https://github.com/duggytuxy/netwarden/releases) · [Repository public release key](../keys/netwarden-release.asc)

On Fedora with a GnuPG version that supports `--assert-signer`, run the following in the download folder. For the Linux CRX, set `package=netwarden-0.2.15.crx`. For the Firefox submission ZIP, set `package=netwarden-0.2.15-firefox.zip`. Confirm the primary key fingerprint through an independently trusted copy. The repository key fingerprint is `D137 DDFC 74D3 67F3 F4F2 BBAF 5362 0CB3 A2E4 9B81`.

```sh
(
  set -eu
  package=netwarden-0.2.15.zip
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

## Firefox build for desktop and Android

The [0.2.15 release](https://github.com/duggytuxy/netwarden/releases/tag/v0.2.15) includes one Firefox submission ZIP for both platforms alongside the Chromium packages. To inspect the published Firefox ZIP with `unzip` and `jq`, run the following command from the folder containing the verified download.

```sh
unzip -p netwarden-0.2.15-firefox.zip manifest.json | jq '.browser_specific_settings'
```

Check that `gecko.id` is `netwarden@data-shield.eu` and that both `gecko.strict_min_version` and `gecko_android.strict_min_version` are `153.0`. Both platforms use the same permissions. These manifest checks establish the intended targets. They do not verify a package signature or Mozilla approval.

To reproduce the Firefox submission ZIP, check out the verified tag `v0.2.15`. Run `python3 scripts/package.py --firefox --revision HEAD` and compare `dist/netwarden-0.2.15-firefox.zip` with the submission archive using `sha256sum`. Both builds must use the same source revision, Python version and compression library for a byte-for-byte comparison.

The maintainer’s detached OpenPGP signature verifies the ZIP on GitHub. Mozilla adds its own signature to the distributed Firefox package. Firefox checks this signature when installing it. The signed package has different bytes from the local submission ZIP. [Mozilla’s signing and distribution guide](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/)
