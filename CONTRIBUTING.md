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

To try a change in the browser, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and select the `extension` directory. After editing a script, reload NETwarden on the extensions page and refresh the page you are testing. The browser suite uses Chromium and OpenSSL. [Browser test instructions](docs/development.md#test-and-package)

## Code style

Use two spaces for indentation in JavaScript and four in Python. Match the surrounding module's naming and keep browser scripts local to the extension. Run `npm run lint` before submitting JavaScript changes. Keep user-facing strings in the locale resources and update the translations when changing their meaning.

## Report a bug or suggest a feature

Describe the behavior you expected, what happened, the browser and extension versions, the active filter mode and relevant domain rules. For an incorrectly blocked link, failed widget or missing page element, identify the protection switch or list that changes the outcome. A synthetic hostname, a single sample rule or a small ad-slot fixture can help reproduce the problem. Remove personal URLs, email content and credentials. For a security concern, follow the [security policy](SECURITY.md).

## Propose a change

1. Discuss changes to permission scope, stored data or filtering behavior during design. Explain which page or browser action the change should cover and how it affects ordinary navigation.
2. Keep the patch focused. Write code, comments and documentation in English. When changing user-visible text, update the English source and every supported locale. Keep scripts and assets local to the extension. [Supported interface languages](README.md#interface-languages)
3. Run the unit suite and the Chromium integration suite. Cover the specific behavior that could regress. For filtering changes, include an ordinary link, widget or layout that should continue to work. For appearance changes, check light, dark and system-following modes. Include the browser version and test results with your patch. [Test instructions](docs/development.md#test-and-package)
4. Describe the user-visible impact and any new permissions in the pull request. Include screenshots for interface changes with all personal browsing data removed. During review, check message sender validation, domain matching, data handling and behavior when protection is off.

Use GitHub Issues for bugs and feature requests. Submit changes through a pull request. [Issues](https://github.com/duggytuxy/netwarden/issues) · [Pull requests](https://github.com/duggytuxy/netwarden/pulls)

Sign your commits with a key registered to your GitHub account. The default branch requires the **Verify extension** check. It runs the unit tests, checks the release package and runs the browser tests with Chrome for Testing. [GitHub commit signature verification](https://docs.github.com/en/authentication/managing-commit-signature-verification/about-commit-signature-verification)

## Release versions

NETwarden uses three numbers in the order `MAJOR.MINOR.PATCH`. Increment the major number for incompatible changes, the minor number for backwards-compatible features and the patch number for backwards-compatible fixes. Reset the lower numbers to zero when incrementing a higher number. The initial `0.x.y` series is in active development. [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html)

For version `0.1.18`, the extension manifest uses `0.1.18`, the OpenPGP-signed Git tag is `v0.1.18`, and the downloads are `netwarden-0.1.18.zip` and `netwarden-0.1.18.crx`. Before tagging, run `python3 scripts/package.py` and `python3 .github/scripts/verify-package.py --tag v0.1.18` with the intended version. Publish the detached package signatures and signed checksums with the immutable release.

By contributing, you agree to license your contribution under the project's [MIT License](LICENSE).
