# Contributing to NETwarden

## Getting started

Clone the repository, then use the Node.js version specified by `.nvmrc`.

```sh
git clone https://github.com/duggytuxy/netwarden.git
cd netwarden
```

Install the development tools and check your checkout from the repository root.

```sh
npm ci --ignore-scripts
npm run lint
npm test
```

In Chrome or Chromium 119 or later, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and select the `extension` directory. After an edit, reload NETwarden and refresh the page under test.

In desktop Firefox 153 or later, build the Firefox ZIP with `python3 scripts/package.py --firefox`. In `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select `dist/netwarden-0.2.15-firefox.zip`. Rebuild after an edit and reload the temporary add-on. [Browser test instructions](docs/development.md#test-and-package) · [Mozilla’s temporary installation guide](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/)

For Firefox for Android 153.0 or later, use the same Firefox ZIP with `web-ext run --target firefox-android`. Record the Firefox and Android versions and whether you used an emulator or a physical device. Keep device serial numbers out of reports. [Android test instructions](docs/development.md#test-firefox-for-android)

## Code style

Use two spaces for indentation in JavaScript and four in Python. Match the surrounding module's naming and keep browser scripts local to the extension. Run `npm run lint` before submitting JavaScript changes. Keep user-facing strings in the locale resources and update the translations when changing their meaning.

## Report a bug or suggest a feature

Describe the behavior you expected, what happened, the browser and extension versions, the active filter mode, the site pause status and relevant domain rules. For an incorrectly blocked link, failed widget or missing page element, identify the protection switch or list that changes the outcome. A synthetic hostname, a single sample rule or a small ad-slot fixture can help reproduce the problem. Remove personal URLs, email content and credentials. For a security concern, follow the [security policy](SECURITY.md).

## Propose a change

1. Discuss changes to permission scope, stored data or filtering behavior during design. Explain which page or browser action the change should cover and how it affects ordinary navigation.
2. Keep the patch focused. Write code, comments and documentation in English. When changing user-visible text, update the English source and every supported locale. Keep scripts and assets local to the extension. [Supported interface languages](README.md#interface-languages)
3. Run the unit suite and the integration tests for the browsers your change affects. Exercise shared filtering changes in both Chromium and Firefox. Cover the specific behavior that could regress. For filtering changes, include an ordinary link, widget or layout that should continue to work. For appearance changes, check light, dark and system-following modes. Include the browser version and test results with your patch. [Test instructions](docs/development.md#test-and-package)
4. Describe the user-visible impact and any new permissions in the pull request. Include screenshots for interface changes with all personal browsing data removed. During review, check message sender validation, domain matching, data handling and behavior when protection is off.

For changes to [category subscriptions](README.md#category-subscriptions), record the publisher, license, direct HTTPS endpoint, scope and likely false positives. Use synthetic domains for browser checks. Review the complete change with an independent cyberdefense specialist and repeat affected tests after any correction. [Category security checks](SECURITY.md#category-subscriptions-in-021)

Use GitHub Issues for bugs and feature requests. Submit changes through a pull request. [Issues](https://github.com/duggytuxy/netwarden/issues) · [Pull requests](https://github.com/duggytuxy/netwarden/pulls)

Sign your commits with a key registered to your GitHub account. The default branch requires the **Verify extension** check. It runs the unit tests, checks the Chromium release package and runs the Chromium suite with Chrome for Testing. The **Verify the Firefox package** job builds the Firefox archive and tests it in a fresh desktop Firefox ESR profile. Run mobile checks separately for changes affecting Firefox for Android. [GitHub commit signature verification](https://docs.github.com/en/authentication/managing-commit-signature-verification/about-commit-signature-verification)

## Release versions

NETwarden uses three numbers in the order `MAJOR.MINOR.PATCH`. Increment the major number for incompatible changes, the minor number for backwards-compatible features and the patch number for backwards-compatible fixes. Reset the lower numbers to zero when incrementing a higher number. The initial `0.x.y` series is in active development. [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html)

This checkout builds NETwarden 0.2.15. Run `python3 scripts/package.py` and `python3 scripts/package.py --firefox` to produce `netwarden-0.2.15.zip` and `netwarden-0.2.15-firefox.zip` in `dist/`. For a Chromium update test, build `netwarden-0.2.15.crx` with the same disposable key used for the previous test version. [Local build verification](docs/verify-releases.md#verify-a-local-build)

Follow the [Ladybird local tests](docs/development.md#ladybird-local-tests) to build the separate experimental ZIP. Keep its blocking listener, identity and permissions out of the store packages. Check both rejected and accepted requests at the receiving server.

Keep [0.2.15](https://github.com/duggytuxy/netwarden/releases/tag/v0.2.15) as the supported release in `SECURITY.md` during development. Before tagging a release, update the supported version and verify both packages against the release revision.

Use the same manifest version for both stores. Include Firefox reviewer sources, detached signatures and signed checksums in the GitHub release. Mozilla signs the Firefox distribution package. [Release process](docs/development.md#publish-a-release) · [Release verification](docs/verify-releases.md)

By contributing, you agree to license your contribution under the project's [MIT License](LICENSE).
