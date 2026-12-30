# NETwarden privacy policy

This policy covers NETwarden 0.1.9 through 0.2.15 for Chrome and Chromium and 0.1.18 through 0.2.15 for desktop Firefox. Coverage for Firefox on Android runs from NETwarden 0.1.20 through 0.2.15. See the [supported release](SECURITY.md#supported-versions).

NETwarden filters links, page requests and advertising elements using rules in your browser. It works without a NETwarden account.

The separate [Ladybird test build](docs/development.md#ladybird-local-tests) processes request URLs, request types and available site or tab information in the extension's background page. For document responses, the browser can also provide headers to enforce the optional base URI policy. The adapter does not log the traffic or send it to the developer. It stores a local rule cache in the extension profile and temporary rules in browser session storage. Use a disposable profile with synthetic data. Remove the profile after testing. The sections on Chromium and Firefox permissions and store distribution apply to those browsers only.

For WS and WSS, the Ladybird adapter checks the connection request. It does not decrypt the stream or read messages. A storage interruption can require rebuilding a temporary index from local settings and imported rules. The recovery path does not upload those records or record a browsing history.

While Firefox has an extension update pending, NETwarden uses tab changes, loading status and the timing of HTTP(S) requests in tabs to estimate a quiet moment. It observes completions and errors. Starting with 0.2.15 it can also notice when a request starts. This includes activity in private tabs if Firefox grants access. The scheduler checks whether the request belongs to a tab and keeps only shared timing values in memory. It keeps no tab or request IDs, addresses, request log or browsing history. Up to two one-time browser alarms carry the installed version and fixed deadlines. Neither the activity signal nor the alarms are sent to a server or included in backups.

During an update, NETwarden can compare a limited number of stylesheets in the current document with its packaged rules. The comparison stays in memory. It sends no stylesheet, URL or page content to a server and creates no browsing history.

The browser can register a temporary script to hide common advertising slots and identified LinkedIn placements as a regular page starts. Its registration contains no saved domains, settings or history. Sites can observe layout changes and their timing. Private windows and embedded frames wait for the regular settings check.

After a Chromium update, NETwarden keeps eligible tab IDs in memory for up to five seconds to reconnect missed pages. It checks registered scripts and compares locally stored filters with browser rules without fetching the lists again for this check. On LinkedIn it observes layout changes to restore removed styles. NETwarden retries a missing settings response inside the browser. This retry sends no page data to a server and requires no browsing history. NETwarden 0.2.15 keeps the latest notified set of paused sites in Chromium worker memory to narrow obsolete exceptions if settings change during an interrupted update.

Since 0.2.4, the background context resolves site pauses before sending settings to isolated scripts. It omits the pause list and withholds manual rule lists from inactive documents. Custom HTTPS list labels omit the path and query in the options page. The full address remains in local subscription storage and in exported backups. Temporary transfers expire after one hour. This limit does not delete exported files.

On Chromium, NETwarden can reuse its own filter text after a site pause in the same document. This text contains no site data, frame addresses or user settings.

On LinkedIn, NETwarden checks a limited number of sidebar components, including closed shadow roots. It looks for frame labels and advertising feedback controls on the embedding page. It uses iframe load notifications to repeat the check without reading the resource URLs or accessing the contents of a third-party frame from its parent.

The ad placement and notice filters use page elements in your browser. They do not send page text or media to the developer, select cookie choices or read browsing history.

## Destination tests

Since 0.2.2, [Test a destination](docs/user-guide.md#test-a-destination) runs only when you request it in a regular window. NETwarden compares the address you enter with saved rules locally. It does not contact the destination or a reputation service, read your browsing history, keep a history of tests or include them in dashboard exports.

In 0.2.15 this same local test can also check one web address embedded in a recognized query parameter. Both full addresses are used for exact rules. Results display hostnames and rule evidence without paths, parameters or fragments. No redirect is followed. The original input remains visible until you edit it or leave the page. Avoid pasting sensitive links on a shared screen.

## Counting list domains

**Count unique domains** runs only when you request it in a regular settings window. The browser reads the domain rules from your imported lists locally, one list at a time. The settings page receives totals for unique names and duplicates. The count makes no network requests and uses no browsing history, open tabs or visited URLs. It leaves the original lists separate.

## Protection dashboard

**The dashboard never queries browser history.** Neither browser package requests the `history` permission. Measurements do not use open-tab addresses, page content, per-tab activity counters, the local automatic blocklist or warning records. The dashboard is restricted to regular windows.

When you open or refresh it, the background script reads the profile's settings and list metadata. If protection is on, it can also ask the browser for up to three imported rules. The rules can contain destinations and exclusions. These stay in the background context. The dashboard receives only counts, settings flags, the mode, display preferences and the capture time. It does not record a timeline, contact a reporting service or change the list update schedule.

**Exports are optional and local.** The JSON contains the snapshot, its schema and the installed extension version. The PDF includes the measurements, audit type, reference notes and a SHA-256 digest of that JSON. Neither contains names of sites, lists, files, users or devices, subscription addresses, tokens or rule contents. The timestamp, settings and counts can still reveal details of a deployment. Check both files before sharing. They remain where you save them until you delete them, even after uninstalling NETwarden. A managed deployment should define who can access reports, why and for how long.

These limits apply to the metrics. The filtering engine still needs the checks described below. An optional [category subscription](docs/user-guide.md#block-by-category) makes a separate request to the list provider when enabled and during updates.

## What the extension reads

On websites where you grant access, NETwarden uses page addresses, link destinations and request URLs to apply your settings. Its link guard checks actions such as a click, pressing Enter on a link, or submitting a form. For a form, it checks the destination address without reading the values you typed into the fields. The misleading-link check detects whether a URL contains a username or password. While protection is off, NETwarden can recognize a supported webmail address and offer to enable protection.

Since 0.2.3, Chromium keeps its own error page when a network rule blocks a direct visit. NETwarden compares the blocked address with enabled rules on your device. In a regular tab, choose [Review block](docs/user-guide.md#navigation-warnings) from the toolbar to see the matching rules when available. Opening the details does not contact the blocked site or a reputation service. This feature uses existing permissions and does not read browsing history.

While checking a blocked top-level GET request, NETwarden can briefly listen for the next top-level HTTP or HTTPS request in the same Chromium tab. This lets it discard a stale check without reading or storing the new address through that listener. The listener can be active while NETwarden checks whether the tab is private. It is removed when the check finishes, is cancelled or expires. Only a confirmed regular tab can retain a network block for review.

You can optionally block unsafe password forms. The check uses the form destination, submission method and presence of an enabled, named password field. It does not read field values. A separate option applies domain rules to new WebSocket connections inside the browser. NETwarden does not read WebSocket messages. Both settings start off.

In version 0.1.13, you can also restrict a document's base URL to its own origin. The browser enforces this optional policy locally when loading the document. NETwarden does not collect link destinations or form values for this protection.

Starting with 0.1.21, the optional domain and script protections store only your configured rules locally and include them in your backups. The script preview runs only on request in one matching regular tab. It inspects script tag addresses in the top document and returns hostnames for manual review. It does not save observations or send them to a server. A page can supply misleading script tags. Check each hostname before adding it.

The optional password destination check remembers origins in memory for the lifetime of the form. It does not read field values. The optional domain check compares destination hostnames and short, plain link labels locally when you interact with a link. As with other content filters, a page may notice a blocked action or a warning.

When you switch protection from the extension popup, NETwarden uses the current tab, window, document identifier and address to reload the page you selected. These checks take place in memory. Starting with 0.1.20, pausing a site in a regular window saves its hostname locally until you remove it. Site pauses are included in exported settings. Their entries contain no paths, query strings or page contents.

Since 0.2.2, choosing Essential or Enhanced stores the exact hostname and level in the profile and in exported settings. Switching that host to Balanced removes the choice. A pause is stored separately. NETwarden does not query browser history to set a level or generate a diagnostic.

To hide ads, NETwarden checks page elements, including their attributes and labels. On supported YouTube pages, it examines player responses, ad controls and chapter titles and times to remove recognized placements or skip a labeled sponsor segment. On supported Dailymotion, Vimeo and Twitch recordings, NETwarden can also use the title and timing of an active chapter supplied by the player. These checks happen inside the tab. The built-in rules allow the regular YouTube player to send playback and watch-time reports to YouTube and block those reports on its privacy-enhanced embed hosts. YouTube's history settings determine whether it records views. NETwarden applies the same rules regardless of sign-in state. NETwarden does not send page contents, interactions or the addresses you visit to the developer or to a reputation service.

## What stays in your browser

| Information | Purpose and retention |
| --- | --- |
| Preferences and rules | Since 0.2.2, NETwarden saves preferences on change and valid rules when you finish editing a field. Your browser profile holds your settings, paused hostnames, manual domain lists and imported filter definitions. An import can contain exact URLs. You can edit manual rules and remove imports in Firewall settings. |
| Subscription details | The extension stores the list address or selected filename, its update status and related update information. If you link a file, it retains read access to that file while permission lasts. Removing a list ends its subscription. |
| Blocked hostnames | The automatic blocklist keeps up to 5,000 hostnames from matching browser-observed request errors, with a reason and expiry. Content scripts have no direct access to this history. Entries expire 24 hours after the first recorded block. Some entries also keep a local rule identifier. This cache excludes private browsing, request paths, queries and credentials. Select Clear list in Firewall settings to empty it. |
| Tab diagnostics (since 0.2.2) | Chromium keeps a bounded breakdown in background memory using tab and opaque document identifiers, rule numbers, counts and categories. It clears entries on navigation, tab closure and worker restart. It looks up recognized public list labels on demand. Pending requests can briefly contain addresses in worker memory for matching. The retained diagnostic counters contain no addresses, cookie values, page text or subscription details. The placement estimate is calculated on demand in the main document and is never saved. The diagnostic is unavailable in private tabs and excluded from backups and dashboard exports. |
| Blocked interaction details (since 0.2.4) | In a confirmed non-private main document, the isolated script holds eight bounded counters by reason. The popup reads these totals on demand. They contain no field values, URLs, text or timestamps. Replacing the document, returning from the back-forward cache, changing effective interaction rules or disabling protection clears them. A session badge uses a separate count signal without the reason. No interaction breakdown is written to storage or exported. |
| Block counts | NETwarden keeps a session total for each tab so the toolbar can display it. Closing the tab, restarting the browser or turning protection off globally clears the relevant counts. A site pause keeps the tab’s existing count. |
| Navigation warnings (since 0.1.13) | For a regular tab, NETwarden can keep the hostname, rule details and a random token in browser session storage. Since 0.2.3, this includes eligible Chromium network blocks even before you open the toolbar. To support a single visit, the record can contain a full URL with a path, query and fragment. These can reveal private information. NETwarden omits the target URL if it contains a username or password or exceeds 2,000 characters. Private tabs can show a generic notice without saving a destination. Each record expires five minutes after creation. Navigating away clears a pending review. Continuing, leaving the warning or closing the tab clears the associated record. A browser restart clears session storage. |
| Network rule information | External links and All links use a bundled list of public DNS suffixes to distinguish site-initiated visits from typed addresses. Your browser uses this list offline. For addresses outside its coverage, the extension can retain an initiating host suffix, an IPv6 literal or a single-label network name with numeric tab and frame IDs in session storage. Private registrations stay separate. Closing a tab releases its references. Disabling protection or switching to Blocklist only clears these registrations, as does a browser restart. |

The Firefox package uses the same permissions on desktop and Android. On both platforms, preferences and blocked-host records use a database accessible to extension pages. Firefox can report both cancelled and blocked requests as `NS_ERROR_ABORT`. This error alone never opens a warning. NETwarden excludes these errors from its counter and blocked-host history. Its Firefox counter records blocked page interactions. In the two stricter link modes, Firefox can also store a complete IPv4 initiating address temporarily to apply the session rules.

## When your browser contacts another service

On a fresh installation of 0.2.15, a regular window shows **7 HTTPS lists with automatic updates** checked before first activation. Opening the popup or settings does not subscribe you. Clear the box before activating protection to avoid these downloads. Leaving it checked when you activate protection queues requests to the providers of the [seven default lists](README.md#default-lists). An upgrade does not subscribe an existing profile.

**Add default lists** requests missing subscriptions. You can also import individual lists. **Remove** stops future checks for that list. Restarting or reactivating protection leaves it removed. The other five presets and all 18 categories remain optional. Each provider sees the requests for the files it serves. NETwarden sends providers no page content, visited addresses or browsing history.

If you import a list from an HTTPS address, your browser requests that address on import and approximately hourly while the browser is running, including when filtering is off. The host receives your connection's IP address, the requested path and any query parameters. If a subscription URL contains an access token, the host receives that token. Updates can also send cache validators that the host supplied on an earlier download. Requests omit cookies and referrers and reject redirects.

On Firefox, adding a custom HTTPS subscription can require the optional authentication information permission because its path or query may contain an access token. The recipient is the list provider you choose. You can revoke this permission in the add-on’s Firefox permissions. Subsequent custom downloads stop while existing rules remain on your device. The named presets and local file imports work without this permission. On Firefox, manually entering the address of one of the seven presets still counts as a custom subscription. NETwarden 0.2.15 adds no browser permissions.

All 18 [category switches](README.md#category-subscriptions) are optional. Turning one on immediately requests its fixed HTTPS address. The server can infer the selected category from the path. The browser checks listed domains locally and sends no visited addresses or browsing history to classify a site. Opening the dashboard does not trigger a list download.

| Download host | Lists requested when selected |
| --- | --- |
| `easylist.to` | EasyList and EasyPrivacy |
| `pgl.yoyo.org` | Peter Lowe, including the fixed query that requests a plain text hosts file |
| `ublockorigin.github.io` | uBlock filters (five files checked together) and uBlock filters - Badware risks (one separate file) |
| `malware-filter.gitlab.io` | Malicious URL Blocklist (URLhaus) |
| `raw.githubusercontent.com` | AdGuard French (FR, BE, CA), StevenBlack Unified Hosts and three StevenBlack categories, seven Université Toulouse Capitole categories via the olbat mirror, and three ShadowWhisperer categories |
| `cdn.jsdelivr.net` | HaGeZi Multi PRO and Threat Intelligence mini presets, plus four HaGeZi categories |
| `hole.cert.pl` | CERT Polska warning list for phishing |
| `adguardteam.github.io` | AdGuard DNS preset |
| `big.oisd.nl` | oisd big preset |

On desktop Firefox and Firefox for Android, the category switches need no new permission. If you enter one of the 15 new addresses manually or restore it as a subscription, Firefox still treats it as a custom source for the optional authentication information permission. An offline snapshot keeps its rules without contacting the provider.

For a custom URL, the recipient is the host you choose. To stop further scheduled checks for a source, remove it from Imported filter lists. The built-in rules and local file imports work without a list provider. If you follow the GitHub or PayPal link in settings, that service handles your visit under its own privacy policy.

## Backups and removal

The optional outbound restriction in 0.2.15 stores the site and destination names you enter locally. The browser matches them against supported requests. This adds no request body, form, clipboard or history collection, permission, remote classification or payload analysis. The existing diagnostic processing still applies. These rule matches do not populate the automatic blocklist. Dashboard exports include the switch and a profile count, without the names.

Backup format 9 stores this setting and the names when enabled or configured. These names can identify sensitive services. Treat the file as confidential. With neither setting in use, the earliest compatible format is retained.

Backup format 8 records a public preset identifier and its HTTPS address only for subscriptions added as one of the seven presets. This lets a restore distinguish a named preset from a custom address and resume the five fixed downloads for **uBlock filters** when authorized. A change between a custom URL and a named preset requires review even if the address stays the same. Restored entries with no saved rules stay offline. Without those subscriptions or outbound settings, backups use an earlier compatible format. Formats 1 through 7 remain readable.

When you select Export backup, NETwarden creates a file containing your preferences, saved site pauses, manual domains, imported rules and subscription addresses. These may include private URLs and tokens. Backups exclude warning records and one-time permissions, the automatic blocklist, tab counts and file permissions. From 0.1.16, previously subscribed addresses can resume checks after restoration. Since 0.2.1, Firefox also asks for review when the profile currently manages one of the 15 addresses added in that release through a category switch. A backup does not transfer control of the subscription to a switch. You can keep the saved rules offline without granting the optional permission. For new or changed subscriptions, the options page shows their server origins. You can keep the new sources offline or authorize hourly checks. The review omits URL paths and query strings. Linked files require fresh permission. You control any exported copies and can delete them like other files.

You can remove NETwarden from your browser to clear the extension's local browser storage. Delete any exported backups separately if you no longer need them.

## Use of information and contact

NETwarden uses information accessed through Chrome APIs only to provide the filtering and controls described here. This use complies with the Chrome Web Store User Data Policy, including its Limited Use requirements. NETwarden does not sell user data or use it for advertising, credit decisions or lending. [Chrome Web Store Limited Use policy](https://developer.chrome.com/docs/webstore/program-policies/limited-use)

For general privacy questions, contact the maintainer through the project's issue tracker. Issues are public, so leave out private addresses, tokens and backup files. The project's security policy gives the private reporting route for vulnerabilities. [NETwarden support](https://github.com/duggytuxy/netwarden/issues) · [Security reporting](https://github.com/duggytuxy/netwarden/security/policy)
