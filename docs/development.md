# NETwarden development

## Test and package

Use the Node.js 24 release recorded in `.nvmrc` and run the following from the repository root. npm installs the development tools. The unpacked extension can be loaded directly from `extension/`.

```sh
npm ci --ignore-scripts
npm run lint
npm test
```

The browser suite requires Chromium and OpenSSL. It starts a temporary profile and serves its HTTPS fixtures on loopback. On Fedora it finds `chromium-browser` on your path.

```sh
node --test --test-concurrency=1 tests/chromium.mjs tests/chromium-restart.mjs tests/chromium-private.mjs
```

To use another browser executable or local filter list fixtures, copy [the example environment file](../.env.example) to `.env`, edit the relevant paths and run `node --env-file=.env --test tests/chromium.mjs`. These settings are optional and used only by the development tools.

Run `npm run build` with Python 3 on your path as `python3` to build the ZIP and artwork kit in `dist/`. You can also invoke `scripts/package.py` directly with your Python interpreter. To produce and verify a Linux CRX3 with an existing release key, run `python3 scripts/sign_crx.py`. A new distributor can initialize a separate identity once with `python3 scripts/sign_crx.py --init-key`. Store a private backup of `.signing/netwarden.pem`. Every update of the same extension requires that key and a higher manifest version.

```sh
NETWARDEN_CRX=dist/netwarden-0.1.17.crx node --test --test-concurrency=1 tests/chromium.mjs tests/chromium-restart.mjs
NETWARDEN_PREVIOUS_CRX=dist/netwarden-0.1.16.crx NETWARDEN_CRX=dist/netwarden-0.1.17.crx node --test tests/chromium-update.mjs
```

The update test uses the previous signed CRX and a fresh Chromium profile. Set `NETWARDEN_PREVIOUS_CRX` and `NETWARDEN_CRX` to test a different release pair. To measure click handling, run `node scripts/benchmark-navigation.mjs /path/to/old/extension extension`. It reports the median of nine rounds of 10,000 synthetic allowed clicks for each version, first with empty manual lists and then with 256 allowed and 256 blocked domains. The browser suite separately times 100 successful loopback requests with the firewall enabled and disabled.

The toolbar test opens the actual action popup over HTTP, HTTPS and a browser-controlled page. It checks the saved setting, navigation type, document identity and server requests across tabs. The warning tests exercise overlapping imported sources, exceptions, Back and a single permitted visit. They check that a blocked resource keeps its document open and that a subsequent reload or a visit in another tab is filtered again. [Toolbar fixture](../tests/helpers/toolbar-reload.mjs) · [Warning fixture](../tests/helpers/warning-navigation.mjs)

The LinkedIn regression test uses a local profile page with upper and lower sponsored slots and an ordinary card between them. It checks that both slots release their space when profiles change, that a regular preview stays visible, and that allowing the host or disabling cosmetic filtering restores the slots. [Chromium fixtures](../tests/helpers/site-cosmetics.mjs)

The video tests use Chromium and a local HTTPS server to check network arrivals, playback, sponsor chapters, manual replay and domain exceptions. They check which YouTube playback and watch-time requests reach the server from the regular site and privacy-enhanced embed hosts. Dailymotion, Vimeo and Twitch fixtures exercise player controls, labeled chapters and ordinary media requests. The Dailymotion embed fixture includes a skippable ad and its companion banner. [Streaming player fixtures](../tests/helpers/streaming-players.mjs) · [Dailymotion embed fixture](../tests/helpers/dailymotion-player.mjs)

The browser suite imports each preset on its own and checks a navigation and a resource request before import, after import and after removal. To test full publisher snapshots, set `NETWARDEN_PRESET_FIXTURES` to a directory containing `hagezi.txt`, `adguard.txt`, `threats.txt`, `oisd.txt` and `stevenblack.txt`. Use the direct downloads in the [filter list table](../README.md#filter-lists-and-sources). The browser routes all probe domains to the local HTTPS server.

## Workflow security checks

On pull requests and merge queue revisions, **Verify workflow security** runs Plumber against the checked-out integration commit. It uses a read-only GitHub token and enforces a score of 100. To update Plumber, authorize the new upstream commit in the repository's Actions policy and check the pull request result. The pinned action supplies its matching CLI version.

On pushes to `main`, **Plumber Score** publishes the public score and archives the reports. The separate delivery receipt in the archive records whether the hosted Agent accepted the full commit ID. A known HTTP 400 response for a Git SHA-256 revision produces a warning and a rejected receipt. Other unexpected delivery errors fail the publishing job. [Upstream Agent issue](https://github.com/getplumber/plumber/issues/672)

## Publish a release

Before tagging a release, update the supported version in `SECURITY.md`, the installation examples and the signed download links so the tag includes the matching documentation. Include the user-facing changes in the GitHub release notes and the Chrome Web Store listing. Verify the version on the public listing after Google publishes it.

Use the same public listing for the README installation badge and the **Website** field under **About** on GitHub. The badge is Google's unmodified bordered artwork. [NETwarden on the Chrome Web Store](https://chromewebstore.google.com/detail/netwarden/epdidllhepjmfdcknneibamkhafmigjm) · [Google's badge artwork and guidance](https://developer.chrome.com/docs/webstore/branding)

## Try it manually on Fedora 45

1. Install 0.1.17 in a fresh Chromium profile. Confirm that the popup shows **Blocklist only** and protection is off. Enable protection and try ordinary same-origin and external links on a familiar page. Both should open. Choose **External links** in settings and save. The same-origin link should still open and the external link should display a blocked notice, including when you focus it and press Enter.
2. Open the gear and add the external hostname to **Allowed domains**. Save and try the link again. Add the same hostname to **Blocked domains** and save. It should now be blocked.
3. Switch to **All links**. On a domain outside your allowlist, try an internal link. Disable protection and confirm it opens.
4. In **Blocklist only** mode, import a text file containing the full HTTPS URL of a link on your test page. Follow that link, try another path on the same host, then remove the list and repeat.
5. To check a resource block without contacting an advertising service, use a local test page with an image request to your own test server on a different hostname. Add the image hostname to **Blocked domains**, enable **Block ad and tracker requests** and reload. Chromium's Network panel should show a blocked request. Remove that hostname, reload and confirm the image loads.
6. On a test page containing `<div data-ad-slot="sample">Ad slot</div>` next to ordinary content, toggle **Hide ad spaces**. The slot should collapse and return while the adjacent content stays visible.
7. With protection off, open a recognized mailbox. Use the reminder to enable protection and confirm the popup shows **Protection on**. Change the interface language and appearance, save and reopen the popup.

## WatchCat assets

The WatchCat kit includes the avatar, light and dark repository banners, an interface preview and a 1280 × 640 social image for GitHub. [Brand assets](../branding/watchcat/) · [Interface preview](../branding/watchcat/interface-preview.png) · [GitHub social preview](../branding/watchcat/github-social.png)

NETwarden uses the [MIT License](../LICENSE). See the [contribution guide](../CONTRIBUTING.md) and [security policy](../SECURITY.md).
