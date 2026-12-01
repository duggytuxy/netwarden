<picture>
  <source media="(prefers-color-scheme: dark)" srcset="branding/watchcat/banner-dark.svg">
  <img src="branding/watchcat/banner-light.svg" alt="NETwarden and its WatchCat mascot">
</picture>

# NETwarden

[![Plumber Score](https://score.getplumber.io/github.com/duggytuxy/netwarden.svg)](https://score.getplumber.io/github.com/duggytuxy/netwarden)
[![Plumber pipeline on main](https://github.com/duggytuxy/netwarden/actions/workflows/plumber.yml/badge.svg?branch=main)](https://github.com/duggytuxy/netwarden/actions/workflows/plumber.yml?query=branch%3Amain)
[![CI on main](https://github.com/duggytuxy/netwarden/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/duggytuxy/netwarden/actions/workflows/ci.yml?query=branch%3Amain)

NETwarden is a mini firewall for Chrome, Chromium and compatible desktop browsers. It uses Manifest V3 to stop an external link before you leave your inbox, block known advertising and tracking requests, and reclaim space occupied by recognizable ads. Rules run locally. The interface is available in English, French, Italian and Spanish.

When Google removed the original uBlock Origin from the Chrome Web Store as part of the Manifest V2 phase-out, I decided to build my own little tool. I wanted to stop a suspicious link before it took me out of my inbox. [Chrome's Manifest V2 timeline](https://developer.chrome.com/docs/extensions/develop/migrate/mv2-deprecation-timeline) · [uBlock Origin](https://github.com/gorhill/uBlock)

## Download NETwarden 0.1.3

| Package | Installation |
| --- | --- |
| [NETwarden 0.1.3 ZIP](https://github.com/duggytuxy/netwarden/releases/download/v0.1.3/netwarden-0.1.3.zip) | Extract and load in Developer mode on desktop Chrome or Chromium 119 or later. |
| [NETwarden 0.1.3 signed CRX](https://github.com/duggytuxy/netwarden/releases/download/v0.1.3/netwarden-0.1.3.crx) | Install as an external extension on Linux. See the Fedora Chromium walkthrough below. |

### Install the ZIP

1. Download the file named **netwarden-0.1.3.zip** in the release assets. [Release v0.1.3](https://github.com/duggytuxy/netwarden/releases/tag/v0.1.3)
2. Extract its contents to a folder you can leave in place, such as `NETwarden` in your Documents folder. Open that folder and check that it contains `manifest.json`.
3. Open `chrome://extensions`, turn on **Developer mode**, select **Load unpacked**, then choose the folder containing `manifest.json`. If you downloaded GitHub's source archive or cloned this repository, that folder is named `extension`.
4. Pin NETwarden from the browser's Extensions menu, open WatchCat, and select **Enable**. Reload pages that were open during installation. [Chrome installation guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)

To update an unpacked installation, replace the extension files in the original folder, then select **Reload** on its card at `chrome://extensions`. Keeping the folder at the same path preserves the installation ID, preferences, imported lists and unexpired cache entries.

### Install the signed CRX on Fedora Chromium

1. Download **netwarden-0.1.3.crx** from the release. Move it to a permanent folder and note its absolute path.
2. Open `chrome://version` and find **Profile Path**. The parent of that profile folder is the user data directory, normally `~/.config/chromium` on Fedora. Inside the user data directory, create a folder named `External Extensions` if needed.
3. Save the JSON below in that folder as `cabfdgebfbmllpfkbnjebfggmgidngkp.json`. Replace the example path with the full path to your CRX, including the filename.

```json
{
  "external_crx": "/absolute/path/to/netwarden-0.1.3.crx",
  "external_version": "0.1.3"
}
```

4. Quit Chromium completely and reopen it. Open `chrome://extensions` and confirm that **NETwarden 0.1.3** appears. Pin WatchCat, open it and select **Enable**.

For a signed update, download the new CRX, change the file path and version in this JSON file, and restart Chromium. The CRX signing key preserves the extension ID across releases. Other Linux builds may use a system-wide external-extension directory. [Chrome Linux packaging](https://developer.chrome.com/docs/extensions/how-to/distribute/host-on-linux) · [Chrome external installations](https://developer.chrome.com/docs/extensions/how-to/distribute/install-extensions)

When switching from an unpacked installation to the signed CRX, each ID has its own storage. Update the original unpacked folder first, export your configuration from its settings, then restore the file in the signed installation. The export includes preferences, manual rules, imported filters and their HTTPS subscription addresses. Keep it private, as it can contain domains, exact URLs and query tokens. Reconnect linked local files after restoring to grant the new installation read access.

### Verify your download

Download your package, its matching `.asc` signature, `SHA256SUMS`, `SHA256SUMS.asc` and the public release key into one folder. For example, the ZIP's signature is `netwarden-0.1.3.zip.asc`. The same OpenPGP key signs the packages, the checksum file and the Git tag `v0.1.3`. Chromium also verifies the CRX's extension signature during installation. [Release assets](https://github.com/duggytuxy/netwarden/releases/tag/v0.1.3) · [Download the public release key](https://raw.githubusercontent.com/duggytuxy/netwarden/v0.1.3/keys/netwarden-release.asc)

On Fedora, run these commands from the download folder. For the CRX, change the first line to `package=netwarden-0.1.3.crx`. Compare the displayed fingerprint with your trusted copy of the maintainer's release fingerprint. For version 0.1.3 it is `D137 DDFC 74D3 67F3 F4F2 BBAF 5362 0CB3 A2E4 9B81`.

```sh
package=netwarden-0.1.3.zip
gpg --show-keys --with-fingerprint netwarden-release.asc
gpg --dearmor --output netwarden-release.gpg netwarden-release.asc
gpgv --keyring ./netwarden-release.gpg "${package}.asc" "$package"
gpgv --keyring ./netwarden-release.gpg SHA256SUMS.asc SHA256SUMS && sha256sum --check --ignore-missing SHA256SUMS
```

Continue with installation once GnuPG reports a good signature for both the package and the checksum file, and the checksum next to your package reports `OK`.

### Use the extension

Protection starts **off**. Select **Enable** in the toolbar popup to apply your settings across accessible websites. On a recognized webmail page, you can also turn it on from the in-page reminder. **External links** blocks navigation to a different origin by default. To browse normally while blocking known ads, trackers and listed destinations, open the gear, select **Blocklist only**, then **Save changes**. **Disable** turns filtering off and keeps your preferences.

**Browser language** uses the first supported language from Chromium's interface language, preferred languages and default browser language, in that order. Regional variants use their base language, so French Canadian selects French. English is the fallback. You can also choose English, French, Italian or Spanish explicitly. The popup, settings and in-page notices follow the system theme by default, with **Light** and **Dark** overrides.

## Toolbar badge

In signed CRX and unpacked installations, WatchCat counts blocked page interactions and observable network requests that match its active rules for each tab while protection is on. The badge appears after the first block, shows the exact count through 1000 and uses **1000+** for higher counts. Reloading a page keeps that tab's total. Closing the tab, restarting the browser or disabling protection clears the extension's session count.

Chromium gives the toolbar icon a 16 × 16 device-independent pixel slot. WatchCat uses artwork sized for different display scales, with its eyes above the badge. The badge uses compact digits for **¹⁰⁰⁰⁺** so the plus sign fits at standard display scale. The toolbar title and **Blocked in this tab** field show **1000+** at full text size in your chosen interface language. [Chrome toolbar icons and badges](https://developer.chrome.com/docs/extensions/reference/api/action)

Chromium applies declarative network rules before loading the resource. NETwarden listens for terminal HTTP(S) request errors and checks client-blocked requests against the current local rules. Successful requests never enter its reporting code. When two blockers cover the same request, Chrome's error does not identify which one acted. Withheld site access can limit reporting. For script-only navigation where the browser's site boundary is ambiguous, the counter can omit a block. This affects reporting only. [Chrome webRequest API](https://developer.chrome.com/docs/extensions/reference/api/webRequest)

## Automatic blocklist

Open **Firewall settings** and find **Automatic blocklist** to inspect a domain, the reason for its block and its local expiry time. It holds up to **5,000 distinct hostnames** from automatic protections for advertising, tracking, misleading links and imported filters. A hostname expires 24 hours after its first recorded block. Further hits keep the original deadline. At capacity, a new hostname replaces the oldest entry. Settings show 50 domains per page. Select **Clear list** to empty the cache. Existing filter rules continue to apply.

Chromium enforces every active native rule. The page guard can also stop a repeated same-tab link early for up to 256 exact hostnames confirmed by imported domain rules. Individual resource and URL matches retain their original scope, so a tracking link on a social network never makes the whole site a blocked destination. The cache excludes private browsing and retains the original expiry when a hostname appears again.

## Choose what to block

| Filter mode | What happens when you follow a link |
| --- | --- |
| **External links** (default) | Blocks links that change the scheme, hostname or port. For example, a link from `mail.example.com` to `accounts.example.com` changes the origin. |
| **All links** | Also blocks same-origin links, including links to a section of the current page. |
| **Blocklist only** | Allows ordinary navigation. Manual blocks, imported rules and enabled additional protections still apply. |

Enter one hostname per line under **Allowed domains** or **Blocked domains**, up to 256 distinct entries per list. An entry covers that host and its subdomains. For example, allowing `example.com` permits `docs.example.com`. Adding `accounts.example.com` to the blocklist still blocks that host and its subdomains. Manual blocks take priority over manual allows. Both take priority over automatic network rules and the navigation mode. Use hostnames without a scheme, port, path or wildcard.

## Additional protections

These settings are selected by default and take effect when the firewall is enabled.

- **Block ad and tracker requests** uses a small offline starter set for known endpoints, including DoubleClick ad delivery, Google Analytics and the Facebook tracking pixel. On LinkedIn it blocks the sponsored `/li/tscp/sct` redirect. On YouTube it targets ad requests, including `/pagead/`, ad statistics and player ad-break requests. On YouPorn it targets dedicated ad delivery and requests to advertising partners. Regular player and job URLs remain accessible in Blocklist only mode. Chromium can stop matching scripts, images, frames and other page requests before loading them. With this setting on, manual domain rules and imported lists also cover eligible resource requests. Turning it off keeps link filtering available.
- **Block misleading links** checks for a username or password embedded in an HTTP or HTTPS address. In `https://accounts.example@shop.test/`, the destination host is `shop.test`. Legitimate services can also use this syntax. For a trusted destination, allow the specific hostname or turn off this check. It also detects an official domain embedded in another hostname and selected single-character Greek or Cyrillic lookalikes of Apple, GitHub, Google, Microsoft, Outlook, PayPal and Proton domains. These hostname checks also cover direct address-bar visits. Ordinary internationalized names are supported. New phishing sites can use ordinary-looking URLs. To block domains reported by a threat feed, import the optional **HaGeZi Threat Intelligence mini** preset.
- **Hide ad spaces** collapses recognizable AdSense, Google Publisher Tag, AMP and Ezoic placements, including ones inserted after the page loads. On IT-Connect, an empty Ezoic element can reserve height and margins below the menu or inside a paragraph. NETwarden removes that space while preserving article text, links and sidebar widgets. It also handles explicitly marked empty ad wrappers and recognized sponsored slots on LinkedIn, YouTube and YouPorn. An allowlist entry for the document host or turning off **Hide ad spaces** restores the original layout. Unmarked placeholders and ads embedded in the video stream can still appear.

If a legitimate widget stops loading, allow the hostname serving the blocked resource. Allowing the page's own hostname still leaves requests to other destinations subject to their rules.

## Import a text list

Open the gear, find **Imported filter lists**, choose a UTF-8 `.txt` file or a direct HTTPS address, and select **Import list**. The **HaGeZi Multi PRO** preset imports the standard full PRO domain list. **AdGuard DNS filter** also extends ad and tracker coverage. **HaGeZi Threat Intelligence mini** is a separate, optional source for domains reported for phishing, malware and other threats. [HaGeZi Multi PRO download](https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/pro-onlydomains.txt) · [HaGeZi list descriptions](https://github.com/hagezi/dns-blocklists) · [AdGuard DNS filter](https://github.com/AdguardTeam/AdGuardSDNSFilter)

NETwarden checks subscribed presets and custom HTTPS addresses **every hour**, including while filtering is off. Chromium can defer alarms during sleep. Overdue lists are checked when the browser wakes or next starts. Servers that supply an ETag or Last-Modified header can confirm that a list is current without sending its contents again. Identical contents keep the active rules. A failed download, invalid replacement or rule limit leaves the last working filters active. Removing a source ends its subscription. For custom addresses with the same host and path, distinct query strings produce separate subscriptions. The list shows numbered labels to keep the query private. [Chrome alarm timing](https://developer.chrome.com/docs/extensions/reference/api/alarms#device-sleep)

Choose **Link a file** to refresh a local file hourly while Chromium grants read access. Choosing a one-time copy stores a snapshot. Settings show each source's last check, last update and any access problem. For an older installation, recognized presets resume automatically. Reimport a previous custom HTTPS address or reconnect a local file once to enable hourly updates. The previous rules stay active during reconnection. Create subscriptions in a regular browser window. Private windows can still remove a subscription or import a one-time copy. [Chrome file access and stored handles](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access#storing_file_handles_or_directory_handles_in_indexeddb)

| Text in a list | Effect while protection is on |
| --- | --- |
| `ads.example.org`, `0.0.0.0 ads.example.org` or `\|\|ads.example.org^` | Blocks that hostname and its subdomains. |
| `@@\|\|login.ads.example.org^` | Exempts that host and subdomains from this source's rules. Other sources and the selected mode still apply. |
| `https://example.org/offer?id=42` | Blocks that exact network URL, preserving the path and query. |

Imported rules apply to eligible top-level HTTP and HTTPS navigations. With **Block ad and tracker requests** on, they also apply to supported page resources. Chromium can display its blocked-page message or reject a resource in the Network panel. If a list blocks a legitimate service, a narrow manual allow can restore it while the rest of the snapshot stays active.

An import accepts up to 32 MiB and one million entries, subject to Chromium's rule budget. Domain rules are grouped. Each distinct exact URL needs its own native rule. The parser skips unsupported syntax, including scoped modifiers, conditional blocks and imported cosmetic filters. It honors whole-rule `$badfilter` cancellation within the source. A failed replacement leaves the previous import in place. HTTPS downloads require a direct link, permission to access its host and a successful response. For a host that redirects or requires sign-in, download the file yourself and choose the local copy.

## Webmail reminder

While protection is off, NETwarden can offer to enable it from a recognized top-level HTTPS mailbox. It checks the address locally. Enabling from the reminder applies protection to other websites too. **Dismiss** hides the reminder for the current page.

| Service | Recognized hosts | Paths |
| --- | --- | --- |
| Gmail, Fastmail | `mail.google.com`, `app.fastmail.com` | Root or the `/mail` section |
| Outlook | `outlook.live.com`, `outlook.office.com`, `outlook.office365.com`, `outlook.cloud.microsoft` | Root, `/mail` or `/owa` sections |
| Yahoo Mail, AOL Mail, Proton Mail | `mail.yahoo.com`, `mail.aol.com`, `mail.proton.me`, `mail.protonmail.com` | Any path |

Addresses must use the standard HTTPS port and contain no embedded username or password. You can enable the firewall from the toolbar on other mail services.

## Coverage and privacy

- On accessible HTTP and HTTPS pages and eligible frames, NETwarden checks identifiable anchors, image-map links, form submissions and buttons with explicit URL attributes. It handles keyboard activation, middle-clicks and links added after the page loads. It also suppresses the context menu and drag action on blocked links. External and All links modes block identifiable links using other schemes, such as `mailto:`.
- For page scripts that open a destination without declaring a link, Chromium's network rules cover eligible top-level HTTP and HTTPS navigations. In External links mode these rules use Chromium's third-party site classification. A script-only button that changes subdomain or port within one site can therefore open, even though a normal link to that destination would be stopped. Typed addresses and browser-controlled navigation without a web initiator bypass link modes. Explicitly blocked domains, imported rules and enabled known hostname impersonation rules still apply to direct visits. Manual exceptions keep their usual precedence.
- The page guard reads preferences asynchronously at document startup. Native navigation filtering needs the initiating document's host group to be registered. A very early navigation can precede either step. Native resource rules start with their installation on enablement and cover matching requests without waiting for the page guard or registration.
- Browser-restricted pages and withheld site access limit in-page protection. Webmail recognition uses the page address. Filters operate on link destinations and request URLs, without scanning message text or page response bodies. Host and URL lists can contain errors or miss new threats. Ads served through unrecognized endpoints and slots can still appear.
- Preferences and domain lists are stored in the local browser profile. While enabled, the worker temporarily retains the final DNS label, the last IPv4 octet, an IPv6 literal or a single-label network name, for network rules. Disabling protection clears those entries. Imported filters are stored locally in the extension database. Importing an HTTPS source and its scheduled updates contact the exact address you chose, including its query string. Requests omit cookies and referrers and reject redirects. Source addresses are stored in the extension database. Page visits do not trigger reputation lookups.

## Try it manually on Fedora 45

1. Open a familiar page containing both a same-origin link and an external link. In the popup, enable protection with the default **External links** mode. The first link should open and the second should display a blocked notice. Try tabbing to the external link and pressing Enter.
2. Open the gear and add the external hostname to **Allowed domains**. Save and try the link again. Add the same hostname to **Blocked domains** and save. It should now be blocked.
3. Switch to **All links**. On a domain outside your allowlist, try an internal link. Disable protection and confirm it opens.
4. In **Blocklist only** mode, import a text file containing the full HTTPS URL of a link on your test page. Follow that link, try another path on the same host, then remove the list and repeat.
5. To check a resource block without contacting an advertising service, use a local test page with an image request to your own test server on a different hostname. Add the image hostname to **Blocked domains**, enable **Block ad and tracker requests** and reload. Chromium's Network panel should show a blocked request. Remove that hostname, reload and confirm the image loads.
6. On a test page containing `<div data-ad-slot="sample">Ad slot</div>` next to ordinary content, toggle **Hide ad spaces**. The slot should collapse and return while the adjacent content stays visible.
7. With protection off, open a recognized mailbox. Use the reminder to enable protection and confirm the popup shows **Protection on**. Change the interface language and appearance, save and reopen the popup.

## Test and package

Run these commands from the repository root with Node.js 24. The browser test requires Chromium and OpenSSL. It starts a temporary profile and serves its HTTPS fixtures on loopback. Set `CHROMIUM` to the browser executable path if it differs from Fedora's `chromium-browser`.

```sh
node --test --test-isolation=none tests/*.test.cjs
node --test tests/chromium.mjs
```

To build the ZIP and artwork kit, run `python3 scripts/package.py`. To produce and verify a Linux CRX3 with an existing release key, run `python3 scripts/sign_crx.py`. A new distributor can initialize a separate identity once with `python3 scripts/sign_crx.py --init-key`. Store a private backup of `.signing/netwarden.pem`. Every update of the same extension requires that key and a higher manifest version.

```sh
NETWARDEN_CRX=dist/netwarden-0.1.3.crx node --test tests/chromium.mjs
node --test tests/chromium-update.mjs
```

The update test uses the previous signed CRX and a fresh Chromium profile. Set `NETWARDEN_PREVIOUS_CRX` and `NETWARDEN_CRX` to test a different release pair. To measure click handling, run `node scripts/benchmark-navigation.mjs /path/to/old/extension extension`. It reports the median of nine rounds of 10,000 synthetic allowed clicks for each version, first with empty manual lists and then with 256 allowed and 256 blocked domains. The browser suite separately times 100 successful loopback requests with the firewall enabled and disabled.

## WatchCat assets

The WatchCat kit includes the avatar, light and dark repository banners, an interface preview and a 1280 × 640 social image for GitHub. [Brand assets](branding/watchcat/) · [Interface preview](branding/watchcat/interface-preview.png) · [GitHub social preview](branding/watchcat/github-social.png)

NETwarden uses the [MIT License](LICENSE). See the [contribution guide](CONTRIBUTING.md) and [security policy](SECURITY.md).
