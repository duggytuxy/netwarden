# Security policy

## Supported versions

The experimental [Ladybird target](docs/development.md#ladybird-local-tests) has a separate identity and a blocking request listener. Use a disposable profile and synthetic data. The test package is outside the release and store channels. Report any mismatch between a policy decision and the requests received by a controlled server.

NETwarden [0.2.15](https://github.com/duggytuxy/netwarden/releases/tag/v0.2.15) is the supported release for Chrome, Chromium, desktop Firefox and Firefox for Android. Store approval and distribution can take longer. Security fixes are maintained in the current development tree. [Latest published release](https://github.com/duggytuxy/netwarden/releases/latest)

The [outbound restriction](docs/threat-model.md#0214-outbound-destination-controls) is opt-in. Test narrow destination names with synthetic data before deploying it. Report missing blocks and broken legitimate flows with the initiating hostname, request type, browser version and a sanitized example. Do not send real payloads, logs with tokens, complete profiles or backup files.

The [local link check](docs/threat-model.md#0213-local-link-checks) can inspect one embedded address without visiting it. A parameter is only a hint. Actual redirects can differ or be absent. A site can be unsafe even if no blocking rule matches. Treat the input field as sensitive if the link contains a token.

During live XPI replacement in local Firefox ESR tests, HTTP requests could reach the destination even after the installation end event. Both manual and advertising rules resumed without reloading the tab. This release keeps the existing permissions and bounded update delay. For sensitive work, finish the task before requesting a manual update.

On LinkedIn, NETwarden checks placement evidence in the embedding page. It does not read the contents of third-party frames. A named preview stays visible. A theme change or a move between boxes can trigger another local check. The Chromium cache holds only the extension's selector text for the current document. [Scope and limits](docs/threat-model.md#0212-sidebar-changes)

NETwarden accepts an update signal only from the Firefox runtime. NETwarden 0.2.15 can also detect the start of a tab request during a pending update. This passive signal can defer an early handover. Only sustained completions or errors with a verified fallback alarm qualify for up to 9.9 extra seconds beyond the normal 20-second limit. Both deadlines are tied to the first notification. A page cannot renew the delay. One-shot alarms can wake a suspended background page. Firefox controls scheduling, installation and the interval in which rules may be inactive. Only the installed version can schedule a later update. A forced replacement can bypass this protection. [Firefox update controls](docs/threat-model.md#scope-of-the-0211-update)

Use a separate profile for development builds. The [local verification procedure](docs/verify-releases.md#verify-a-local-build) checks the package against the checkout. A disposable signing key gives a test CRX its own identity.

The built-in Meta Pixel rule targets the loader on its shared host. It leaves the login SDK outside the rule and adds no permission, external lookup or executable content. Site pauses and manual rules retain their existing priority. When a large list is unchanged, Chromium can restore a verified live pause and a temporary tracker block together. A failed batch gets one fresh recovery attempt without the combined write. A saved navigation exception alone cannot authorize a live pause.

During a Chromium update, NETwarden rechecks missing preferences and can retry a missed document registration. A temporary failure of the optional video helper no longer prevents unrelated pages from receiving their policy. A persistent browser failure can still limit that helper. Document recovery stays in the extension's isolated world and never forces a reload or clears browser storage.

Chromium handles its extension load event in a separate adapter. Firefox uses the standard installation event on desktop and Android. The Firefox package check rejects Chromium's load event in any bundled script. It adds no permissions or remote code. A tab with a paused site must keep its pause without overriding manual blocks. Brief gaps can occur while the browser replaces the extension. See the [update risk assessment](docs/threat-model.md#scope-of-the-0210-update).

Firefox keeps eligible ad rules in its persistent dynamic pool. If a catalog needs the reserved capacity, the packaged fallback is enabled before redundant copies are removed. A browser-controlled replacement can interrupt protection, particularly during an upgrade from a version that used packaged rules. The default on an inactive profile stays off.

A backup restore checks the browser’s core rules and list generation before confirming success. If a restore stops before the new catalog commits, NETwarden attempts to recover the previous configuration. Provisional rules can remain active during recovery. Check the current configuration before retrying.

When a cached page returns without a settings response, NETwarden retries once within the browser. A newer settings change takes priority. The TV guide layout changes use packaged filters. Browser permissions and subscription sources are unchanged.

The [threat model](docs/threat-model.md) describes the extension's trust boundaries, defensive controls, residual risks and validation steps. Only the packaged filters can change page layout. Temporary backup transfers expire after one hour. Exported files remain under your control and can contain private subscription addresses.

If you use an earlier version, upgrade through your installation channel when the update is available. The Chrome Web Store and Firefox Add-ons review updates independently.

## Report a vulnerability

Use **Report a vulnerability** in the repository's Security tab to contact the maintainer privately. If the private reporting form is unavailable, ask the maintainer for a secure reporting channel and keep the technical details private. [Report a vulnerability](https://github.com/duggytuxy/netwarden/security/advisories/new) · [GitHub private reporting guide](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately)

Include the affected version, browser version, filter mode, relevant protections, domain settings, the expected behavior and the observed impact. For a list-related problem, include a minimal sample rule and its expected scope. For a badge, cache or network issue, include whether the extension was loaded unpacked or installed as a package, and whether the request was a link navigation or a page resource. A local fixture can demonstrate the issue without exposing a live threat URL. Remove cookies, tokens, private messages, personal hostnames and browser-profile contents before sharing. Coordinate public disclosure with the maintainer while the fix is being assessed.

## Security by design

Changes to permissions, message handlers, rule precedence, imported syntax or storage receive security review during design and code review before release. Treat imported lists as untrusted data. Review rule updates for accidental scope expansion, cross-source exception leakage and recovery after failed imports. Keep cosmetic selectors narrow enough to preserve ordinary page content. The [coverage and privacy notes](docs/user-guide.md#coverage-and-privacy) describe when the page guard and native network rules take effect.

On extension updates, the service worker uses the `scripting` permission to restore the packaged page guard in Chromium's isolated world on eligible open tabs. The update handler does not read form contents, move the caret or navigate tabs. [Chrome scripting API](https://developer.chrome.com/docs/extensions/reference/api/scripting)

An explicit protection switch in the extension popup can reload one accessible HTTP or HTTPS page after the settings commit. The worker checks the original visible top-level document, focused window, active tab and exact address. Saving preferences, restoring a backup and opening the controls from the webmail reminder preserve the current page.

With network protection enabled, the worker also registers a packaged script in the page world on eligible top-level YouTube HTTPS pages. It removes recognized ad arrays from playable video metadata. Player data stays in the page. The script has no extension messaging bridge, and the worker binds each update to a verified Chromium document ID and passes that document a single enablement flag. Disabling protection or allowing the host restores the page hooks for subsequent player responses.

The built-in rules filter known video advertising and measurement endpoints while allowing ordinary media delivery. On the regular YouTube web player, playback and watch-time requests can reach YouTube regardless of sign-in state. The privacy-enhanced embed hosts block those requests. Sponsor filtering on supported Dailymotion, Vimeo and Twitch recordings uses the player's local chapter track and only seeks when the following chapter confirms the end of a labeled sponsor segment. [Video filtering guide](docs/user-guide.md#dailymotion-vimeo-and-twitch)

## List subscriptions and filtering in 0.2.15

On a fresh installation, the first activation offers [seven HTTPS subscriptions](README.md#default-lists) with the checkbox selected. Clear it to start offline. Upgrading does not add subscriptions. The providers see the downloading IP address. Checks continue approximately hourly even with protection off. Remove a subscription to stop future checks. [Privacy policy](PRIVACY.md)

Only compatible data rules are imported. Publisher-provided scripts and visual selectors do not run. A grouped update of uBlock filters keeps the previous rules if a component fails. Format 8 backups distinguish a named default subscription from an address entered manually. A change of source requires review on restore. Counting distinct domains is local and on demand in regular settings. It does not merge exceptions or change enforcement.

The new script rules are restricted to the TV guide and specific request paths. The packaged visual rules address unused placements on that guide and orphaned advertising labels on an IP lookup site. They do not operate consent controls.

The built-in video filters match specific hosts and paths. Failure reporting is restricted to POST requests from the supported sites to their reporting endpoint. A match on a shared host does not add that site to the automatic blocklist. These changes require no additional permissions.

Layout filtering recognizes paired notice and dismissal markers. It does not activate the dismissal control or change consent. The inline placement detector observes known slots and their creative hosts. Cosmetic cleanup alone provides no evidence that a network request was blocked.

## Site controls and diagnostics

The toolbar checks the active web tab, regular window and browser document before changing the site level. Manual blocks retain priority. A content script receives the applicable level without the stored list of overrides. Restores validate canonical hostnames, allowed values, duplicates and entry count. The additional visual selectors ship in the package. External lists cannot supply executable code or visual selectors.

When the browser provides a native regular expression probe, the worker checks new built-in patterns before changing the active rules. A failed check rejects the update. If the browser refuses a move to a static ruleset, NETwarden can retain an identical installed dynamic policy. Recovery restores the previous rule storage type before retrying interrupted preference writes. Imports use domain and literal URL rules. The browser remains responsible for enforcing native rule limits.

Treat diagnostic figures as partial observations. Version 0.2.4 requires a matching document identifier for network rows. Observations from a direct child use the browser's parent document identifier. Additional public list matches do not create extra blocks. The popup reads the main document's bounded interaction counters separately. [Measurement coverage](docs/user-guide.md#tab-diagnostics) They are unsuitable for incident attribution or audit evidence. External styles can affect an estimate, and another extension may also block a request. Firefox omits network attribution. [Scope and retention](PRIVACY.md#what-stays-in-your-browser)

## Destination tests

[Testing a destination](docs/user-guide.md#test-a-destination) is a local simulation of a direct visit in a regular window. It requires no additional browser permission. The test excludes link modes and redirects. A result cannot establish that a site is safe.

## Protection dashboard

The [dashboard](docs/user-guide.md#protection-dashboard) accepts a fixed aggregate schema. The background script checks the calling extension, page, frame and regular tab. It samples up to three imported browser rules outside the policy write queue. Unknown or excessive exclusion counts, an API failure or a concurrent configuration change make the sample unavailable. The dashboard does not use browser history or the automatic block cache. Neither export includes rule contents or URLs.

The PDF contains the SHA-256 digest of the matching JSON. Both files are unsigned and editable. Compare the digest, independently test allowed and blocked cases and protect the original pair in an access-controlled repository. An attacker who replaces both files can recalculate the digest. A local sample cannot establish fleet coverage, rule content integrity or compliance.

## Category subscriptions in 0.2.1

Each of the 18 [optional categories](README.md#category-subscriptions) uses a fixed HTTPS source. The provider can infer the selected category. Its entries are untrusted data. Category switches accept domain lists. If a refresh includes recognized exceptions or exact URL rules, NETwarden rejects that update and keeps the last working rules. A successful HTTPS check establishes neither the age of the underlying classification nor the safety of the destination. Review the publisher, mirror and scope before rollout. Test shared services, federated sign-in and support tools for false positives. A browser domain filter cannot enforce device-wide restrictions on VPN applications.

A matching URL alone does not authorize a switch to remove a manually added or restored subscription. Check ownership, exact address and current source identity before changing an existing subscription. Keep offline snapshots offline. The 15 new addresses remain subject to Firefox’s custom-source permission when entered manually or restored for updates. Switching them on from the category controls requires no new browser permission.

Review source validation, stale updates and parsing limits against [OWASP browser extension guidance](https://cheatsheetseries.owasp.org/cheatsheets/Browser_Extension_Vulnerabilities_Cheat_Sheet.html), [CWE-863](https://cwe.mitre.org/data/definitions/863.html), [CWE-367](https://cwe.mitre.org/data/definitions/367.html) and [CWE-400](https://cwe.mitre.org/data/definitions/400.html). For managed deployments, compare the browser’s scope with [ANSSI gateway recommendations R28 to R30](https://messervices.cyber.gouv.fr/documents-guides/anssi-guide-passerelle_internet_securisee-v3.pdf#page=36).

## Optional protections in 0.1.21

All three controls start off. They require no additional permissions. The [user guide](docs/user-guide.md#optional-domain-form-and-script-protections) explains setup and limitations.

- The domain guard compares user-activated links and forms against protected names locally. It blocks selected embedded names and visual imitations. Spelling similarities and mismatched labels are advisory. A protected name is separate from the destination allowlist.
- The password destination guard records origins at first password focus without reading values. It checks ordinary form submissions and can remove a named password field during a late change. It cannot stop arbitrary page scripts from sending data.
- Script profiles restrict HTTP(S) script requests by initiating document hostname. Approved domains include subdomains. A generic allow cannot expand a profile, and adding a source does not cancel other blocks. This cannot verify code from an approved origin. The optional inspector samples untrusted script tags in one matching regular tab. It never saves an observed domain automatically.

Backups that include these options or profiles use format 6 or later. Review domain and script rules before trusting a backup. Restoring an older format leaves these protections off.

## Site pauses in 0.1.20

The extension checks the active web document and the previously displayed site rule before committing a site pause. The popup cannot add or remove a site pause in private browsing. Pauses apply to the saved hostname and its subdomains. A manual block still takes priority. The extension stores pauses separately from the destination allowlist, so allowing a resource on the paused page does not allow that resource on other sites.

The browser applies a single persistent top-level frame rule for up to 256 paused hosts. A first pause needs one available rule slot. If a full catalog leaves no room, NETwarden keeps the existing rules. The two stricter link modes still restrict navigation from a protected site to a paused destination unless a destination exception applies. A stale change to the pause list from another settings window is rejected. [Site pause controls](docs/user-guide.md#pause-one-site)

## Filter subscriptions and navigation rules

HTTPS subscriptions are read as bounded UTF-8 data. The parser accepts supported domain and exact URL formats and never evaluates downloaded code or selectors. Revalidation uses the exact configured URL, with redirects disabled and credentials omitted. A transfer timeout, partial response, ineffective replacement or lost file permission keeps the installed rules. This applies to manual reimports and scheduled updates. Two local files sharing a name require an explicit choice before one replaces the other. Removing or replacing a subscription invalidates outstanding work for its old identity. Local file checks use a read handle granted by the user. Reconnecting after a backup restore requires a fresh permission.

A configuration backup includes saved site pauses and the full addresses of its HTTPS subscriptions and can contain private query parameters. In 0.1.16, restoring a backup checks subscription identities using their full canonical URLs. Before enabling new or changed subscriptions, the options page displays their origins and asks for a decision. A snapshot restored offline grants no permission to contact its source. The backup excludes operating system file handles, browsing history and the automatic domain cache.

Enabled manual, imported and built-in network rules persist across browser restarts and cover the first eligible requests from restored tabs. External links and All links use web initiators to distinguish clicks from direct visits. Once the mode rules are installed for the session, bundled public DNS suffixes are covered before the page guard receives its preferences. Chromium also covers IPv4 initiators at this stage. Firefox registers individual IPv4 initiators on demand. Unrecognized or local initiators can require session registration. Private-tab initiators have separate session records that expire on tab closure. Page-generated events that do not navigate receive no rule verdict from the page guard. A page can still observe an actual network outcome or the cancellation of an unsafe form. The catalog marker used to reconcile rules after worker suspension has no matching HTTP(S) destination. Explicit manual blocks and threat-feed matches therefore also apply to direct navigations. Changes to rule ordering should be checked with direct visits, redirects, allowlisted exceptions and ordinary unlisted pages.

## Navigation warnings

The worker checks misleading-link rules and imported domain or exact URL matches locally, with manual precedence and source-specific exceptions. Chromium's `ERR_BLOCKED_BY_CLIENT` does not identify which blocker acted. The warning lists the verified rules that apply. Each detailed warning page is bound to a regular tab and a random token. Its URL contains only that token after the fragment delimiter.

Since 0.2.3, NETwarden leaves Chromium's error page in place after a network rule blocks a direct visit. This avoids a race in which a delayed warning could replace a new visit between the worker's last tab check and its navigation request. The worker requires a browser-observed failure of an eligible top-level HTTP or HTTPS GET in a regular tab before offering **Review block**. A page message or an imported rule alone cannot authorize this action.

A temporary `webRequest.onBeforeRequest` listener cancels an outstanding check if another top-level HTTP or HTTPS request starts in that tab. The listener can be active while the worker checks the tab's privacy status. It expires with the check. Only a confirmed regular tab can retain a pending review. Pending records cannot grant single-visit exceptions.

Only the toolbar popup can request **Review block** for the active tab. The worker checks the tab and window, privacy status, loading state, expiry, blocked hostname and current rule evidence. It checks the exact address when the record includes an eligible target. Opening the details replaces the pending token with a new warning token and makes no request to the destination. Chromium enforces the block independently of the review. No new browser permission or history access is required.

On Chromium and Firefox, the page guard still cancels deceptive clicks immediately. Before showing an automatic warning, the worker verifies the original top-level document and checks the destination against built-in misleading-link criteria. A private tab can show a generic notice without saving a warning record. The brief wait for a click warning runs outside the settings queue. Checking a tab and opening a warning are separate browser operations, so a concurrent navigation can still race an intercepted click or an explicit review.

The worker accepts a continuation only from the matching warning page after rechecking the evidence. Credentials and addresses longer than 2,000 characters are ineligible. A temporary session rule permits an extension-initiated top-level GET to the exact network address in one tab. Manual blocks have higher priority. The worker removes the permit on response headers, completion, an error or a URL change, with a five-second fallback. Settings and catalog changes revoke outstanding permits, and worker startup attempts to remove orphaned rules. In 0.2.4, orphaned warning and download permissions each get one independent retry. Persistent failures or unavailable trusted storage can delay cleanup until a later wake or the end of the session. At most 16 permits and 64 warning records are active at once. New catalogs reserve space for all permits, subscription downloads and the optional document rules on Chromium 119. On that browser the fixed advertising rules use a separately budgeted static ruleset. Restoring a legacy catalog preserves the old admission limit. A full legacy catalog can allow fewer concurrent temporary requests until slots are released. Warning records expire after five minutes. [Warning data in session storage](PRIVACY.md#what-stays-in-your-browser)

## Local block reporting

The signed and unpacked Chromium builds register a read-only HTTP(S) request-error listener for matching site origins. Chromium enforces the rules in DNR. The listener examines client-blocked requests and compares the request with local enabled rules, including manual precedence and source-scoped exceptions. Another extension can block the same destination. Chrome does not identify the winning extension in this error. The listener requests neither headers nor body data. The counter stores an aggregate per tab.

The automatic blocklist retains up to 5,000 hostnames for 24 hours from first observation. Entries contain a category and expiry. Imported entries can also retain a rule identifier and eligibility for same-host navigation checks. Request paths, queries, credentials, referrers and private browsing hostnames are excluded from this cache. Matches against exact URLs, credential-bearing links or tracking paths preserve the rule's original scope. The extension stores imported filter definitions separately, including exact URLs deliberately supplied by the user.

Review changes to the cache for fixed expiry, private browsing exclusion, manual allowlist precedence, list replacement and removal, and cleanup when users clear the cache. The worker restricts local storage to trusted extension contexts. The options page can request or clear the automatic blocklist. Content scripts receive their filtering preferences through messages. The worker uses browser request evidence for hostname history and records DOM interaction totals separately.

## Firefox on desktop and Android

The 0.2.15 Firefox ZIP declares a minimum browser version of 153.0 on both platforms. The Android target uses the same add-on ID and permissions as desktop Firefox. [Inspect the package](docs/verify-releases.md#firefox-build-for-desktop-and-android) · [Test on Android](docs/development.md#test-firefox-for-android)

Firefox reduces repeated domain entries only inside a single imported rule. It handles blocked names and exclusions separately. This preserves manual priorities, source-specific exceptions and the exact entries used for backups and diagnostics. When migrating an existing catalog marker, the add-on replaces its reserved list rules and the marker together. If Firefox rejects this dynamic update, the previous list rules stay in place. The ten-second idle timer affects only the in-memory lookup index used by previews and warnings. The index stores list entries. The extension discards each preview's temporary matches after use and never adds submitted addresses to that index. [Large-list checks](docs/development.md#large-lists-in-firefox)

The Firefox event page and extension UI store preferences and blocked-host records in extension-origin IndexedDB. Content scripts receive only the settings they need. The warning broker verifies extension identity and the internal Firefox host assigned to the installed add-on. On desktop and Android, Firefox can report both blocks and ordinary cancellations as `NS_ERROR_ABORT`. This error alone never opens a warning page. The add-on asks for optional authentication information permission before contacting a custom HTTPS subscription that might include a token. Users can withdraw this permission in Firefox. [Firefox user guide](docs/user-guide.md#desktop-firefox)

## Release identity

CRX updates use the same private extension key and a higher manifest version. In 0.1.18, the Linux signer opens inputs without following symbolic links and copies each regular file from the descriptor it checked. It signs in a private directory, verifies the CRX3 with Chromium and compares each packaged member with its staged source. Only then does it atomically publish the CRX in a signer-owned output directory with group and other write access disabled. [Signing tool](scripts/sign_crx.py)

An OpenPGP release key signs the published packages and checksums. The 0.2.15 Git tag uses the separate [SSH signing key](keys/netwarden-commits.pub). Keep the private keys in owner-only storage and back them up separately. Chromium isolates extension storage by ID. Use the local configuration export to transfer preferences and filters between installation IDs. [Verify a release download](docs/verify-releases.md)
