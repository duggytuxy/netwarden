<picture>
  <source media="(prefers-color-scheme: dark)" srcset="branding/watchcat/banner-dark.svg">
  <img src="branding/watchcat/banner-light.svg" alt="NETwarden and its WatchCat mascot">
</picture>

# NETwarden

[![Plumber Score](https://score.getplumber.io/github.com/duggytuxy/netwarden.svg)](https://score.getplumber.io/github.com/duggytuxy/netwarden)
[![Plumber pipeline on main](https://github.com/duggytuxy/netwarden/actions/workflows/plumber.yml/badge.svg?branch=main)](https://github.com/duggytuxy/netwarden/actions/workflows/plumber.yml?query=branch%3Amain)
[![CI on main](https://github.com/duggytuxy/netwarden/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/duggytuxy/netwarden/actions/workflows/ci.yml?query=branch%3Amain)

NETwarden is a mini firewall for Chrome, Chromium and compatible desktop browsers on Windows, Linux and macOS. It uses Manifest V3 to stop an external link before you leave your inbox, block known advertising and tracking requests, and reclaim space occupied by recognizable ads. Rules run locally. The interface is available in English, French, Italian and Spanish.

When Google removed the original uBlock Origin from the Chrome Web Store as part of the Manifest V2 phase-out, I decided to build my own little tool. I wanted to stop a suspicious link before it took me out of my inbox. [Chrome's Manifest V2 timeline](https://developer.chrome.com/docs/extensions/develop/migrate/mv2-deprecation-timeline) · [uBlock Origin](https://github.com/gorhill/uBlock)

[User guide](docs/user-guide.md) · [Privacy policy](PRIVACY.md) · [Verify releases](docs/verify-releases.md) · [Development](docs/development.md)

## Install the ZIP on Windows, Linux or macOS

1. Use Chrome or Chromium 119 or later. Download the [NETwarden 0.1.9 ZIP](https://github.com/duggytuxy/netwarden/releases/download/v0.1.9/netwarden-0.1.9.zip).
2. Extract its contents to a folder you can leave in place, such as `NETwarden` in your Documents folder. Open that folder and check that it contains `manifest.json`.
3. Open `chrome://extensions`, turn on **Developer mode**, select **Load unpacked**, then choose the folder containing `manifest.json`. If you downloaded GitHub's source archive or cloned this repository, that folder is named `extension`.
4. Pin NETwarden from the browser's Extensions menu, open WatchCat, and select **Enable**. Protection applies to open web pages where NETwarden has site access. [Chrome installation guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)

## Install the signed CRX on Linux

These steps use Chromium on Fedora. If you already use an unpacked copy, [export its configuration](docs/user-guide.md#updates-and-configuration-transfer) before switching.

1. Download the [signed NETwarden 0.1.9 CRX](https://github.com/duggytuxy/netwarden/releases/download/v0.1.9/netwarden-0.1.9.crx). Move it to a permanent folder and note its absolute path.
2. Open `chrome://version` and find **Profile Path**. The parent of that profile folder is the user data directory, normally `~/.config/chromium` on Fedora. Other Linux builds may use a system-wide folder for [external extensions](https://developer.chrome.com/docs/extensions/how-to/distribute/install-extensions). Inside the user data directory, create a folder named `External Extensions` if needed.
3. Save the JSON below in that folder as `cabfdgebfbmllpfkbnjebfggmgidngkp.json`. Replace the example path with the full path to your CRX, including the filename.

   ```json
   {
     "external_crx": "/absolute/path/to/netwarden-0.1.9.crx",
     "external_version": "0.1.9"
   }
   ```

4. Quit Chromium completely and reopen it. Open `chrome://extensions` and confirm that **NETwarden 0.1.9** appears. Pin WatchCat, open it and select **Enable**.

## Support NETwarden

[Donate via PayPal](https://www.paypal.com/donate/?hosted_button_id=MHZQVBNAVDEDE)
