# NETwarden development

## TV guide and IP lookup regression checks

Run the Chromium and Firefox suites below. Their local fixtures use synthetic schedules, ad placements and a documentation IP address. Check the script receipts separately from box visibility. A blocked request alone can leave a visible label or a reserved column. Check late insertions, a reused sidebar and the return of the original layout when visual filtering is off.

For NETwarden 0.2.6, restore a page from the back/forward cache and simulate a missing settings response. Check that a single retry applies the next valid response without a manual reload. A newer settings change must take precedence over a delayed reply. Repeat with a paused site and with protection off. On the TV guide fixture, compare Balanced and Enhanced with Essential. Check the last rows with an empty sidebar, then add an editorial link to the sidebar and verify that it remains usable. Measure the schedule width separately from the visibility of the ad box. Verify that a sponsored link becomes visible when reused for editorial content. Remove, disable or empty the filter sheet and check recovery after navigation, returning to the tab and the end of a scroll. Keep the search panel accessible. The floating invitation must return if the main search link is hidden or disabled.

For Firefox, use a temporary profile with no account and no subscriptions. Compare the previous package and the candidate in alternating order. Run one series with a blank badge and another after a blocked click. Record the first visit separately from subsequent loads and history restores. Measure from layout creation to the first animation callback with the correct width and no reserved ad box. A callback runs before presentation. Report the median and 95th percentile, frame intervals over 50 ms, missing controls and server receipts. Repeat with the Android emulator while the desktop tests are idle.

The Firefox integration suite replaces the TV rail on consecutive frames. A direct sponsored link must stay hidden with the ad unit. Removing its sponsored marker must restore the ordinary link immediately. Essential and Pause must leave the entire rail alone. The worker tests hold the toolbar response open to check that document policy arrives first and closing the tab clears the counter in order.

When changing built-in ad routes, keep `extension/legacy-ad-rules.json` in sync with the Chromium resource rules. Verify that a full catalog survives a restart and restore on browsers with a shared pool or a separate 5,000-rule pool. Keep partner paths scoped to the publisher. Do not copy real page content, addresses or network logs into fixtures.

## Test and package

Use the [0.2.6 release](https://github.com/duggytuxy/netwarden/releases/tag/v0.2.6) for both browser packages and their signatures. Review the [threat model](threat-model.md) and its test matrix before changing trust boundaries. After building both packages, run `python3 .github/scripts/verify-package.py` and `python3 .github/scripts/verify-package.py --firefox`. Use a disposable key for local update tests.

Use the Node.js 24 release recorded in `.nvmrc` and run the following from the repository root. npm installs the development tools. The unpacked extension can be loaded directly from `extension/`.

```sh
npm ci --ignore-scripts
npm run lint
npm test
```

The release documentation test compares the manifest version with the package names, privacy coverage, issue template and installation examples. The previous CRX in the update test remains tied to the previous release.

The Chromium and Firefox suites use OpenSSL to generate temporary test certificates. The Firefox reader test uses an isolated profile with local host resolution and a WebDriver certificate exception for that test session. It does not install a trusted certificate on the system. The Chromium suite serves its HTTPS fixtures on loopback in a temporary profile. On Fedora it looks for `chromium-browser` on your path.

```sh
node --test --test-concurrency=1 tests/chromium.mjs tests/chromium-restart.mjs tests/chromium-private.mjs tests/chromium-contracts.mjs
```

To use another browser executable or local filter list fixtures, copy [the example environment file](../.env.example) to `.env`, edit the relevant paths and run `node --env-file=.env --test tests/chromium.mjs`. These settings are optional and used only by the development tools.

Run `npm run build` with Python 3 on your path as `python3` to build the extension archive `dist/netwarden-0.2.6.zip` and the WatchCat artwork kit. You can also invoke `python3 scripts/package.py` directly. From the repository root, run `python3 .github/scripts/verify-package.py` to check the local ZIP's version, file list, file contents and manifest permissions.

Run `python3 scripts/package.py --firefox` to build a single Firefox Add-ons (AMO) package for desktop and Android. The command writes `dist/netwarden-0.2.6-firefox.zip` from tracked extension and Firefox sources. To reproduce a saved release revision, add `--revision <commit>`. The packager selects `firefox/browser-api.js` for Firefox and `extension/browser-api.js` for Chromium. Both load the adapter before the content guard and toolbar counter. The package uses an event page. The manifest sets `strict_min_version` to `153.0` under both `browser_specific_settings.gecko` and `browser_specific_settings.gecko_android`. Desktop and Android share the add-on ID `netwarden@data-shield.eu` and the same permissions. Its isolated content scripts, popup and options use the Firefox WebExtension APIs. The optional authentication data permission covers credentials a user may include in a custom subscription URL. Firefox users can manage this permission in the add-on's Permissions and data settings. For temporary testing on desktop Firefox, open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select the ZIP. AMO issues the Mozilla signature for public distribution. [Mozilla submission guide](https://extensionworkshop.com/documentation/publish/submitting-an-add-on/)

Use an isolated Firefox profile to verify the local package. Set `FIREFOX` to the path of a desktop Firefox executable.

```sh
python3 tests/firefox.py --firefox "$FIREFOX" --package dist/netwarden-0.2.6-firefox.zip
```

To produce and verify a Linux CRX3 with an existing signing key, run `python3 scripts/sign_crx.py`. The signer needs a checkout owned by the signing user or root and a `dist/` directory owned by the signing user. Both must deny write access to the group and other users. Release signing requires tracked inputs matching HEAD. For a local candidate with pending edits and a disposable test identity, use `python3 scripts/sign_crx.py --working-tree`. Both modes reject untracked extension files. The signer stages regular inputs privately, verifies the package and writes `dist/netwarden-0.2.6.crx`. A new distributor can initialize a separate identity once with `python3 scripts/sign_crx.py --init-key`. Store a private backup of `.signing/netwarden.pem`. Every update of the same extension requires that key and a higher manifest version.

```sh
NETWARDEN_CRX=dist/netwarden-0.2.6.crx node --test --test-concurrency=1 tests/chromium.mjs tests/chromium-restart.mjs
NETWARDEN_PREVIOUS_CRX=dist/netwarden-0.2.5.crx NETWARDEN_CRX=dist/netwarden-0.2.6.crx node --test tests/chromium-update.mjs
```

The update test uses two CRX files signed with the same key and a fresh Chromium profile. For a test identity, sign both versions with the same disposable key. Set `NETWARDEN_PREVIOUS_CRX` and `NETWARDEN_CRX` to test a different release pair. To measure click handling, run `node scripts/benchmark-navigation.mjs /path/to/old/extension extension`. It reports the median of nine rounds of 10,000 synthetic allowed clicks for each version, first with empty manual lists and then with 256 allowed and 256 blocked domains. The browser suite separately times 100 successful loopback requests with the firewall enabled and disabled.

To test NETwarden 0.2.6, open the [Protection dashboard](user-guide.md#protection-dashboard) in a regular test profile. Check the empty state, a failed HTTPS refresh and a successful check of unchanged content. Change a setting in another tab, wait for the save confirmation and refresh. Check the bounded rule sample with protection on and off, missing rules, large exclusions and a concurrent edit. Verify that private windows cannot retrieve a snapshot and that neither manifest requests browser history.

Export all three PDF stages and the matching JSON from one snapshot. Compare the SHA-256 digest, both pages and all measurements. Verify translated labels and mobile widths. Check that no hostnames, list addresses, filenames or tokens from the fixtures appear in either export. Exercise each optional category independently with synthetic hosts, confirm the allowed control reaches the test origin and confirm the blocked request does not. Retest after removal, restoration and an interrupted update.

For the [18 category switches](../README.md#category-subscriptions), test a clean installation and an upgrade from 0.2.0. Confirm the new categories make no automatic subscription requests. Check one listed domain, a subdomain and an unrelated control per category on a local server. Exercise shared domains, manual precedence, paused sites in two tabs, private windows and concurrent replacement. Verify that restoring a backup does not give a category control ownership of a custom URL. On both Firefox targets, check that a manually added or restored address from the 15 new categories still needs the optional custom-source permission. Test revocation and an offline restore.

Record the base revision, reviewed diff, list sizes, import time, memory and navigation latency on the same workload. Compare with the baseline and include failed or untested cases. Keep publisher snapshots in a private temporary directory outside the repository. Route test requests for listed domains to loopback and never visit a live threat. [Web filtering pilot](web-filter-pilot.md)

Run the local video fixtures with both browser packages. Check server receipts for ad delivery, tag requests and ad failure reports. Check GET and POST separately. Verify that playback and user controls remain available when a creative changes its class, when a dismissible notice gains a form and after filtering is disabled. Compare visible placements with network receipts separately.

Check the 0.2.6 toolbar popup near the right edge at 125% display scaling and at a narrow width. Verify that the hostname, protection state, settings button and site controls remain readable and usable. Change a mode and confirm that it saves automatically. Edit a domain list and pause mid-entry. The previous rules must stay active while typing. Test leaving the field and pressing Ctrl+Enter or Cmd+Enter separately. Reopen settings and confirm valid rules persisted. Verify that an invalid entry leaves the previously saved list intact. Check that typing a subscription URL does not start an import.

In a regular test profile, add `blocked.example` to **Blocked domains**. Use **Test a destination** to compare that domain with `https://control.example/`. Check the decision with protection on and off and with **All links** selected. Confirm that testing an address makes no request to it and that private windows cannot run the test. Verify that changing the language or theme keeps pending edits intact.

For site-level changes, use an isolated regular window and a second site in another tab. Test all four levels with an ordinary control, a known ad slot and an empty two-signal slot. Reuse the empty slot for a button. Confirm the button is visible, the second site remains filtered and only the active web tab reloads. Check both themes and a short viewport. Verify that Firefox explains its network counting limit and Chromium shows only public list names. Exercise a rejected native expression, a failed write and a format 7 restore. Compare filter state and native rules before and after each failure.

The Chromium toolbar test opens the actual action popup over HTTP, HTTPS and a browser-controlled page. The Chromium and desktop Firefox suites fetch the same local resource from two sites. They verify that a site pause reloads only the selected page, allows the resource there and keeps it blocked on the other site. Resuming protection removes the pause. The Chromium suite also exercises conflicting settings edits, both restrictive modes and the first requests after a full restart. For an eligible network block, verify that Chromium keeps its own error page until you open the toolbar and choose **Review block**. Check the hostname, rule and overlapping imported sources on the resulting warning page. Opening the details alone must not grant a permit or reach the destination. Exercise Back, list exceptions and single-use continuation separately. They check that a blocked resource keeps its document open and that a subsequent reload or a visit in another tab is filtered again. [Toolbar fixture](../tests/helpers/toolbar-reload.mjs) · [Warning fixture](../tests/helpers/warning-navigation.mjs)

The linked-file test waits for the import controls to become available after a source update. In Chromium tests that expect an in-page notice, wait for the saved content settings before clicking. The separate first-click test still dispatches its click as soon as the document becomes interactive.

The LinkedIn regression test uses a local profile page with upper and lower sponsored slots and an ordinary card between them. It checks that both slots release their space when profiles change, that a regular preview stays visible, and that allowing the host or disabling cosmetic filtering restores the slots. [Chromium fixtures](../tests/helpers/site-cosmetics.mjs)

The video tests use Chromium and a local HTTPS server to check network arrivals, playback, sponsor chapters, manual replay and domain exceptions. They check which YouTube playback and watch-time requests reach the server from the regular site and privacy-enhanced embed hosts. Dailymotion, Vimeo and Twitch fixtures exercise player controls, labeled chapters and ordinary media requests. The chapter fixture waits for a visible player and loaded metadata before adding the tracks. It plays through the opening chapter without seeking and records the browser’s chapter changes for failure diagnostics. Short subtitle cues cross the four-second chapter transition. The disabled and live controls retain one continuous twelve-second subtitle. With skipping enabled it also waits for an ad slot to collapse. The Dailymotion embed fixture includes a skippable ad and its companion banner. [Streaming player fixtures](../tests/helpers/streaming-players.mjs) · [Dailymotion embed fixture](../tests/helpers/dailymotion-player.mjs)

The [Chromium list tests](../tests/helpers/preset-filtering.mjs) exercise twelve presets and 18 categories individually. Each case checks navigation and subresource requests before import, while active and after removal. Before reusing a tab, verify the allowed address and response text or the native Chromium error document for the exact failed address and a pending review with a matching list rule. Check the server receipts independently. Remove the imported source through the settings UI even if a probe fails.

### Default subscriptions and domain counts

- Test first activation in a fresh regular profile. Check that the popup and settings offer **7 HTTPS lists with automatic updates** and that opening them generates no downloads. Clear the box and confirm activation works offline. On a separate fresh profile leave it checked and verify [seven subscriptions](../README.md#default-lists) backed by eleven file requests. Check that no other preset or category starts downloading. Verify that upgrades keep existing choices and that private windows cannot add the default group.
- Test **Remove**, restart and toggle protection. Only an explicit import, **Add default lists** or an approved restore should reintroduce a removed subscription. Check that adding missing lists leaves existing sources intact. Verify the initial pending state, individual failures, recovery, and hourly refresh while protection is off.
- In [the parser](../extension/list-parser.js), `adblockOnly` accepts explicit whole-host rules and exceptions for EasyList, EasyPrivacy, AdGuard French and both uAssets presets. Check that bare strings, URLs, paths, cosmetic rules and contextual modifiers stay out. Only the two uAssets presets use `ublockAll` to accept a single `$all` modifier on whole-host rules and exceptions. Test both orders of the matching `badfilter` cancellation. Keep AdGuard DNS parsing separate. Reject URL rules or exceptions in Peter Lowe and URLhaus replacements.
- Verify that **uBlock filters** fetches all five fixed files in order within one 25-second timeout and one 32 MiB budget. Fail one response and confirm that the previous group survives. **Badware risks** stays independent. Compare a preset selection with an identical manually entered URL. Check Firefox consent and confirm that only a named selection carries the new preset identifier.
- Restore backups in formats 1 through 7. Check that format 8 is used only when a named default subscription is present and preserves its identity. Test offline restoration and an approved refresh. Verify that deleting the final default subscription allows the earliest compatible export format again.
- Use two lists with overlapping names. Click **Count unique domains** and compare the totals with an independent count of stored domain entries. Include a parent and subdomain, exact URLs, exceptions and repeated names. Check that a list change invalidates a delayed result. Above one million entries or 32 MiB of ASCII hostnames, expect an unavailable result. Do not merge the sources or count during page load.

The [rapid navigation test](../tests/helpers/warning-navigation.mjs) starts an allowed visit in the same tab immediately after Chromium reports the block. The local server holds the response while another tab opens its own block details from the toolbar. Verify that neither blocked destination received a request, the first tab never opened a warning and the allowed page loaded exactly once in its original tab.

Check that **Review block** stays hidden in private tabs and for destinations blocked solely by a manual rule. Navigate away before requesting details and confirm that a stale review cannot open the earlier warning. On Chromium and Firefox, try a deceptive link in the page and check the automatic warning and Back action. Repeat with an immediate legitimate follow-up. On Firefox desktop and Android, verify that an ordinary cancellation does not trigger a network warning.

To test full publisher snapshots, set `NETWARDEN_PRESET_FIXTURES` to a directory containing `hagezi.txt`, `adguard.txt`, `threats.txt`, `oisd.txt` and `stevenblack.txt`. Optional files are `easylist.txt`, `easyprivacy.txt`, `peterlowe.txt`, `ublockads.txt`, `ublockbadware.txt`, `urlhaus.txt` and `adguardfr.txt`. Missing optional files fall back to synthetic samples. Use the direct downloads in the [filter list table](../README.md#filter-lists-and-sources). For `ublockads.txt`, combine the five files in table order with a newline between them. The fixture serves that sample as the main file and uses comment-only responses for the four companion files. The browser routes all probe domains to the local HTTPS server.

The bundled public DNS suffixes come from IANA root zone snapshot `2026120900` (December 9, 2026). The upstream file has SHA-256 `3d18e06965f235b5fc7e9a1a1ada361ef04f7827670d4e912b5bdcc408e93243`. When refreshing the snapshot, check its version and digest, keep the ASCII labels, and run the first-click redirect, direct navigation and private-tab tests. The extension makes no network request for this list. [IANA root zone list](https://data.iana.org/TLD/tlds-alpha-by-domain.txt)

## Test Firefox for Android

Use a dedicated emulator or test device with Firefox for Android 153.0 or later. Install Android SDK Platform Tools and Mozilla’s `web-ext` on your computer. Enable USB debugging in Android and remote debugging via USB in Firefox. Authorize the test computer and open a regular web tab. No account is required. [Mozilla’s Android testing guide](https://extensionworkshop.com/documentation/develop/developing-extensions-for-firefox-for-android/) · [web-ext command reference](https://extensionworkshop.com/documentation/develop/web-ext-command-reference/)

Build the Firefox ZIP from the checkout root. Extract it to an empty directory so `web-ext` loads the Firefox manifest and adapter. Replace `emulator-5554` with the authorized device shown by `adb devices`. The package name below selects stable Firefox.

```sh
python3 scripts/package.py --firefox
firefox_dir=$(mktemp -d)
python3 -m zipfile -e dist/netwarden-0.2.6-firefox.zip "$firefox_dir"
web-ext lint --source-dir "$firefox_dir"
adb devices
web-ext run --target firefox-android --source-dir "$firefox_dir" \
  --adb-device emulator-5554 --firefox-apk org.mozilla.firefox
```

For a live 0.2.6 check, use a disposable regular profile. Only proceed if you can contact the [listed publishers](../README.md#category-subscriptions). Confirm all switches are off and enable each one separately. Wait for each HTTPS status before moving on. Activate the firewall and compare the dashboard with a private backup. Check the exact subscription addresses, nonempty domain counts, skipped rows, rule capacity and sample. Counts vary with publisher updates. Do not visit listed sites.

Disconnect only the test device. Restore its backup with new sources offline and compare the saved rules with a second export. On Firefox, expect a review for the 15 newly added addresses when previously controlled by switches. Do not store either backup in the repository. Reconnect the device and remove the test profile.

On 12 December 2026, Firefox 162.0 on an Android 14 x86_64 emulator loaded the local 0.2.1 ZIP through `web-ext`. All 18 category switches fetched their HTTPS lists. The dashboard showed 18 recent checks, 122 of 4,981 rule slots used and three of three sampled rules present. The backup contained 460,267 entries across 451,550 distinct domains. The importer skipped 70 rows. With the emulator disconnected, a same-profile restore retained every domain and count. A second backup contained 15 offline copies and three subscriptions. On reconnect, declining the optional Firefox permission showed a consent notice. Approving it on a separate restore brought all 18 subscriptions back to a successful check. These results cover one emulator. They do not measure detection rates, physical device performance or a full hourly refresh cycle.

For 0.2.0, a temporary Android 14 x86_64 emulator running Firefox 162.0 loaded the submission ZIP through `web-ext`. The smoke test covered activation from the toolbar, the default link mode, access to settings and the dashboard, and saving the JSON and two-page PDF. The Firefox viewer opened the PDF first. After selecting Download, the JSON digest matched both PDF pages. This test did not require a Firefox account or any browsing history.

The local 0.1.20 smoke test used `web-ext run` with Firefox 158.0.2 on an Android 14 emulator. It confirmed global activation without signing in, opening settings, importing a local text file and restoring the list from an exported backup after removing it. Two tabs loaded pages from separate test hosts. Pausing one host allowed a request to the emulator's host loopback alias and revealed the test ad only there. Resuming protection reloaded that tab, blocked the request and hid the ad again. The same-tab link to `github.com.fixture.test` displayed rule 56 and returned to the local page via the back button. The panel was checked in portrait and landscape.

Firefox for Android reports a hidden document while the extension panel covers the page. Only the Firefox build on Android accepts that state. It still checks the focused window, active tab, completed navigation, top frame and exact URL. Reloads also verify the original document ID. A private tab cannot save a site pause.

For release testing, record the Firefox and Android versions, device type and results for each check.

- Open the popup on a narrow screen, check the hostname and open settings. Confirm the controls remain reachable in both orientations.
- Use two unrelated test sites that fetch the same blocked resource. Pause one site and confirm only its tab reloads, its request succeeds and the other site remains protected. Resume protection and check the resource again.
- Check that manual blocks retain priority and private tabs cannot edit site pauses. Switch apps, return to Firefox and verify the active tab and protection state.
- After an intercepted deceptive click, test both a normal warning and a rapid visit to an allowed page. Confirm the blocked target never reaches the local server and the allowed page stays visible even when its response is delayed.
- Export settings with fictional data, check that the file exists and restore it in a separate test profile. Check local list import and the prompts for a custom HTTPS subscription.

Stop `web-ext`, remove the temporary extraction directory and turn off debugging when finished.

## Diagnostic and recovery checks

Use the local HTTPS fixture to compare the 18 category sources with server receipts, a neutral request and an independent blocked gesture. Verify the rule IDs and public labels in the real Chromium panel. In Firefox, verify the same block and allow behavior separately from the panel's gesture counts. Follow the [diagnostic coverage table](user-guide.md#tab-diagnostics) for the nine protections. Check that the dashboard never presents configured switches as actual block totals.

Run the rapid video fixture with four full visits followed by four same-document transitions, roughly one second apart. Check the visible player and an allowed request on every transition. Include a replaced stylesheet and a rebuilt document.

## Large lists in Firefox

The stored list and backups keep the canonical entries. Summaries keep their counts. Firefox can enforce a blocked domain and its subdomains using one [domain condition](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/declarativeNetRequest/RuleCondition). For a group of up to 4,096 names, NETwarden checks at most four parent labels per name. It omits a child only if a parent in the same group already covers it. It checks excluded domains separately. It keeps both DNS spellings for each retained name and leaves IP literals and exact URLs unchanged.

When migrating an existing catalog marker, Firefox replaces the reserved import IDs from 100 through 5,099 and the catalog marker in one [atomic update](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/declarativeNetRequest/updateDynamicRules). This avoids reading all old domain arrays back into the extension. Check the first wake, a rejected update, the next wake and the removal of an obsolete rule. Trigger a preview twice, wait more than ten seconds and retry. The event page releases the idle index while native blocking continues. The next preview that needs imported rules reads the saved lists again. Firefox builds one membership set per imported domain rule. For each lookup it tests the requested hostname first, followed by its parents, and keeps only the most specific match per rule. It checks each rule's own exclusions and methods. Exact URL matches use a separate index. Nothing in that index records which addresses were checked.

Compare the previous and candidate ZIP files in fresh, isolated profiles on desktop and Android. Alternate the order and record the browser version, device and sample times.

1. Import 100,001 independent names with 1,000 exceptions. Repeat with 25,000 parents, three children per parent and one control name. Group each parent with its children. Keep the same number of exceptions.
2. Record the browser process tree's proportional set size (PSS) before import, during import, after completion and after an idle period. Compare the increase from each run's own starting value. Sampled peaks can miss short allocations. An idle index becoming collectible does not guarantee immediate release of memory to the operating system.
3. Check list counts, server receipts for both DNS spellings, exceptions in different rules, manual blocks, unrelated traffic, backup and restore. Time imports, cold and warm previews and repeated interactions separately. Record any timeouts. Avoid storing real subscription URLs or browsing data in results.
4. Check the first preview again after 12 idle seconds and verify that the local server receives no preview requests. Include a child listed under a blocked parent and an allowed child from the same source. Test overlapping sources, a deep hostname and a URL with mixed case.
5. On Android compare the same local page with static content and with small batches of articles and ad slots arriving during scrolling. Record frame intervals, the 95th percentile and the number over 50 ms. Check that the articles stay readable, ads collapse and a regular link still works. Run the tests in both orders. Emulated animation callbacks are a proxy for responsiveness.
6. With password protection enabled, insert a host with a closed shadow root but no light DOM children. Pause the protection and re-enable it. Check the guard on a newly inserted form and ensure that safe submissions still work.

## Workflow security checks

On pull requests and merge queue revisions, **Verify workflow security** runs Plumber against the checked-out integration commit. It uses a read-only GitHub token and enforces a score of 100. To update Plumber, authorize the new upstream commit in the repository's Actions policy and check the pull request result. The pinned action supplies its matching CLI version.

On pushes to `main`, **Plumber Score** publishes the public score and archives the reports. For a redistributed bundle, locate the matching commit and run attempt in the official NETwarden workflow. Compare the SHA-256 of `SHA256SUMS` with the evidence manifest digest in that GitHub job summary, then run `sha256sum -c SHA256SUMS` from the extracted bundle. The publishing job requires a completed transfer and an HTTP 2xx response from the hosted Agent. The archive includes `agent-delivery.json` with the full commit ID, HTTP status and acceptance result, including when a delivery fails.

## Publish a release

1. Prepare one release commit for Chrome, Chromium, desktop Firefox and Firefox for Android. Use `extension/manifest.json` as the version source for both builds. Update the issue template, README, privacy policy, contribution guide, user guide, package verification steps and the previous CRX fixture. Keep the published release in `SECURITY.md` alongside the local candidate until release preparation. For the release commit, replace the candidate marker with the supported release link, check the tag and refresh the download examples and screenshots. Run the Chromium and desktop Firefox suites and the [Firefox for Android checks](#test-firefox-for-android) on that revision.
2. Have cyberdefense specialists review every code change, including new features. Require a reviewer other than the author for each affected area. Use relevant OWASP and ANSSI guidance and CWE classifications. Check dependencies, permissions, privacy, site isolation and browser behavior. Record the reviewed revision, test evidence, findings, fixes and remaining limitations in the release PR. Repeat the affected checks and independent review after fixes.
3. Build both browser packages from the reviewed revision. Prepare **one GitHub draft release** for the signed tag `v<manifest version>`. Attach the Chromium ZIP, signed Linux CRX, Firefox submission ZIP and reproducible Firefox reviewer sources. Label the Firefox ZIP for temporary testing. Include the release public key, detached signatures and a signed SHA-256 checksum file covering both browser editions. Verify the draft downloads against the local builds before publishing. GitHub locks the assets of a published immutable release.
4. Submit the matching packages and user-facing notes to the Chrome Web Store and Firefox Add-ons. If distributing a signed Firefox installer on GitHub, add the Mozilla-signed XPI to the same draft and finish verifying its checksum and signature before publishing that release. Record each store’s review status independently. Announce availability and update the README once the corresponding version is publicly installable.

Keep the two official installation badges together in the README. Each badge links directly to the corresponding store listing. Keep the Chrome Web Store link in the GitHub **About** website field and use Google’s unmodified bordered badge. [Chrome Web Store listing](https://chromewebstore.google.com/detail/netwarden/epdidllhepjmfdcknneibamkhafmigjm) · [Firefox Add-ons listing](https://addons.mozilla.org/firefox/addon/netwarden/) · [Google badge guidance](https://developer.chrome.com/docs/webstore/branding)

## Try it manually on Fedora 45

1. Load the local NETwarden build in a fresh Chromium profile. Confirm that the popup shows **Blocklist only** and protection is off. Enable protection and try ordinary same-origin and external links on a familiar page. Both should open. Choose **External links** in settings and wait for confirmation. The same-origin link should still open and the external link should display a blocked notice, including when you focus it and press Enter.
2. Open the gear and add the external hostname to **Allowed domains**. Wait for confirmation and try the link again. Add the same hostname to **Blocked domains** and wait for confirmation. It should now be blocked.
3. Switch to **All links**. On a domain outside your allowlist, try an internal link. Select **Pause** on that site and confirm the link opens. Check **Allowed sites on pause** in settings and verify another hostname still blocks links. Select **Balanced** on the first site to resume filtering there.
4. In **Blocklist only** mode, import a text file containing the full HTTPS URL of a link on your test page. Follow that link, try another path on the same host, then remove the list and repeat.
5. To check a resource block without contacting an advertising service, use a local test page with an image request to your own test server on a different hostname. Add the image hostname to **Blocked domains**, enable **Block ad and tracker requests** and reload. Chromium's Network panel should show a blocked request. Remove that hostname, reload and confirm the image loads.
6. On a test page containing `<div data-ad-slot="sample">Ad slot</div>` next to ordinary content, toggle **Hide ad spaces**. The slot should collapse and return while the adjacent content stays visible.
7. Select **Turn off everywhere**. With protection off, open a recognized mailbox. Use the reminder to enable protection and confirm the popup shows **Protection on**. Change the interface language and appearance, wait for confirmation and reopen the popup.

## WatchCat assets

The WatchCat kit includes the avatar, light and dark repository banners, an interface preview and a 1280 × 640 social image for GitHub. [Brand assets](../branding/watchcat/) · [NETwarden 0.2.6 interface preview](../branding/watchcat/interface-preview.png) · [GitHub social preview](../branding/watchcat/github-social.png)

NETwarden uses the [MIT License](../LICENSE). See the [contribution guide](../CONTRIBUTING.md) and [security policy](../SECURITY.md).
