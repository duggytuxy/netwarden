# NETwarden user guide

This guide covers NETwarden 0.2.15. Check your version in the popup or settings. If the [outbound setting](#limit-outbound-requests) is missing, your store may still offer an earlier release.

The [Ladybird preview](development.md#ladybird-local-tests) is a local developer experiment. Use a separate profile with synthetic data. The installation instructions below cover Chrome, Chromium and Firefox.

## Use the extension

To install in desktop Chrome, open the official listing, select **Add to Chrome** and pin NETwarden from the Extensions menu. The popup shows the installed version. To try a local build of NETwarden 0.2.15, open `chrome://extensions` in a separate test profile, enable **Developer mode**, select **Load unpacked** and choose the checkout's `extension/` directory. [NETwarden on the Chrome Web Store](https://chromewebstore.google.com/detail/netwarden/epdidllhepjmfdcknneibamkhafmigjm)

On a fresh installation, protection starts **off** and **Blocklist only** is selected. Open the extension popup on a web page. On a recognized webmail page, the reminder opens the same controls in a separate tab. Controls opened in a separate tab apply globally.

### Updating with pages open

NETwarden 0.2.15 can detect the start of a slow request while Firefox has an update pending. For example, a page may be waiting for a response that will trigger several more requests. NETwarden now gives that page time to respond even if the first request has yet to finish. This takes effect for later updates once 0.2.15 is installed.

Once NETwarden 0.2.15 is installed, Firefox on desktop and Android can briefly wait for a quiet moment before applying a later extension update. It looks for three seconds without observed activity. After a burst of requests it waits up to one more second to see if traffic resumes. This extra interval varies between updates to reduce repeated overlap with periodic traffic. After 18 seconds it looks for a shorter pause. NETwarden checks loading tabs, pending settings changes, backup decoding and list downloads before applying an update early. It normally requests installation within 20 seconds. During sustained traffic, NETwarden looks for a half-second pause for up to 9.9 more seconds. This leaves 100 ms of the 30-second budget for Firefox. Further activity cannot extend the delay. The browser may take longer to wake or finish the installation. You can keep your pages open.

This applies when Firefox announces an available update to the installed extension. Updating from 0.2.10, reloading manually or replacing a temporary add-on can skip the wait. Continuous traffic can outlast the wait. In local Firefox ESR tests with a prototype of NETwarden 0.2.13, a brief interruption affected both manual and advertising blocks while Firefox replaced the extension. Filtering resumed automatically. For a sensitive task, wait until the task ends before manually checking for an update. A quiet interval cannot guarantee that every request has finished. No new permission, history access or settings change is required.

When you update to NETwarden 0.2.15, the extension asks the browser to restore filtering on eligible tabs without reloading them or discarding a draft. Open the popup to check the installed version and the site's protection level. Updating does not turn protection on if you had it off.

On Chromium, the extension checks saved settings and browser rules after an update. It checks imported lists against their local copies separately. On LinkedIn it can restore visual filtering after a theme change or a replacement of the feed or profile sidebar. If you change a pause while Chromium is restoring protection, the extension checks the latest settings before applying it. A brief empty space can remain while a frame is being identified. Keep the cache intact. If a placement persists, note the version, site level and whether the issue affects the feed or sidebar. Avoid sharing personal browsing data.

Let Chromium finish the update automatically. During replacement, the browser may let requests through or cancel legitimate requests. Local tests reproduced this during forced reloads and during an automatic update on Vivaldi. Save important work before manually reloading the extension. When the browser reports a reload, NETwarden reconnects eligible tabs and checks manual blocks and pauses. A paused tab may briefly filter resources before its exception takes effect. If a form submission was interrupted, check its status before trying again. NETwarden never resends it.

On Firefox, NETwarden uses persistent rules when there is enough space for every built-in protection. Existing large lists keep their slots. If the browser lost or changed your manual block rule, NETwarden can repair it before loading lists or checking ad filters. A replacement happens in one browser operation. It checks the core rules and can retry once using the latest saved settings. Firefox can briefly interrupt blocking while it unloads the old extension, including blocks you added yourself. No reimport or settings change is needed after a successful recovery.

### If Firefox cannot apply a filter

If you see **Protection unverified**, open **Settings** in a regular Firefox tab. A saved switch shows your preference. Firefox may still enforce only some rules. The editor stays read-only and the list, activity and backup tools stay hidden while the policy is unavailable.

1. Choose **Retry** first. NETwarden checks the rules again. A successful retry restores editing and asks existing pages to refresh their own settings.
2. If you need to change your configuration while a rule is still refused, **Turn off everywhere** stops protection for all sites, including manual blocking. Your preferences and lists are retained. The button does not unsubscribe you from scheduled list updates.
3. Review the settings or install a corrected version. Turn protection back on and check the status. If the browser still rejects a rule, activation can fail. A storage error or an unfinished backup restoration needs separate recovery.

The browser controls when it replaces an extension. Some requests can pass during that interval. If an older browser still filters a paused page, or if a custom theme keeps an old hidden space, save any work and reload that tab once. For a sensitive operation, wait for the new version and the expected protection level before proceeding.

### First page layout

With cosmetic filtering enabled, Balanced and Enhanced can hide common advertising slots while the regular settings load. This first step only runs on ordinary top-level web pages. If the profile has a paused site, an allowlist entry or a site set to Essential, all pages wait for their own settings. You can keep your exceptions. No new switch or permission is needed.

On a large list, Chromium can restore a saved site pause and start blocking the updated tracker rule in one operation. Manual blocks still apply to the paused site. During the browser's replacement step, a newly covered request may pass or an older paused tab may briefly lose access to a resource. Check the popup before retrying an action. If you sent a form, check its status first.

### First activation in 0.2.15

1. In a regular window, review **7 HTTPS lists with automatic updates** in the popup or settings. The box starts checked on a new profile with no imported lists. [Review the seven sources and download addresses](../README.md#default-lists).
2. Clear the box to start without subscriptions, or leave it checked to have your browser contact the providers. Select **Turn on globally** or **Enable** in the separate tab. Changing the checkbox alone starts no downloads.
3. Under **Imported filter lists**, check the status of each download. A pending list contributes no rules until the import succeeds. Your browser checks subscriptions about once an hour, even with protection off. [What providers receive](../PRIVACY.md#when-your-browser-contacts-another-service)

The first activation offer does not appear in private windows or on upgrades. To add the missing lists later, use **Add default lists** in regular settings. To subscribe to just one, select it under **List source** and choose **Import list**. Select **Remove** to stop its checks. Restarting or turning protection on again leaves it removed. Other subscriptions and their exceptions stay separate.

### Automatic saving

NETwarden saves your filter mode, switches, language and theme as soon as you change them in **Firewall settings**. For domain lists, paused sites, script profiles and outbound profiles, finish editing and leave the field or press Ctrl+Enter (Cmd+Enter on macOS). Pausing while typing leaves your existing rules in place. If a line is invalid, correct it before relying on the change. Wait for confirmation before closing settings or reloading a page.

When enabling a profile switch, NETwarden checks that the saved list matches the one you reviewed. If an edit fails, a draft remains invalid or a different window changes that list, check the saved entries and correct the field before trying again. An invalid edit does not stop you from turning the switch off. Previously committed profiles can still apply until a change succeeds.

Selecting a category switch still starts or stops its subscription immediately. To import a list, inspect script sources, clear the automatic blocklist, export or restore a backup, or download a report, use the corresponding button.

### Choose a site level

Turn protection on and open the toolbar on an ordinary HTTP or HTTPS page. Check the hostname above the status. Save any unfinished work before selecting a level. The active web tab reloads after a change.

| Level | When to use it | Scope |
| --- | --- | --- |
| **Pause** | Temporarily allow a site that needs blocked resources. Manual domain blocks still apply. | This hostname and its subdomains, until you resume. |
| **Essential** | A page has a broken layout or player. Keep your network and link rules while disabling ad hiding and player adjustments. | Exact hostname, including its embedded documents. |
| **Balanced** | Everyday use. Apply the existing ad and tracker rules and standard visual filters you enabled. | Default when protection is on. Removes an explicit level for this hostname. |
| **Enhanced** | Empty ad spaces remain. Apply additional selectors for marked advertising frames and empty containers with several matching signals. | Exact hostname. A reused empty container with new content stops matching the empty-slot rule. |

A level does not turn on a disabled global protection or change **Blocklist only**, **External links** or **All links**. The domain allowlist and manual blocks keep their existing priority. Essential and Enhanced share a limit of 256 saved hostnames. Choose Balanced to free a slot. Private tabs cannot change site levels. An upgrade leaves existing settings and pauses intact.

### Tab diagnostics

In a regular web tab, open **Tab diagnostics**. Read the three measurements separately. A placement may issue several requests and a canceled click can prevent a request entirely. The [toolbar badge](#toolbar-badge) accumulates blocks over the life of the tab. The breakdown has a shorter lifetime. **Partial count** means that some observations are pending, incomplete or beyond a sampling limit.

Chromium compares recent HTTP(S) request errors with active rules. A counted request has one primary explanation. A recognized public list can be shown by name. Other compatible public lists can be shown separately without adding more blocks. This is a sample. An integrated match only consults a ready list index. Another extension may have blocked the same request. Navigation, filtering changes, a list replacement or a background restart can reset this breakdown. Custom addresses and filenames stay out of the report.

Firefox cannot reliably distinguish a network refusal from a canceled request. The panel omits network counts there. Both browsers can show confirmed interactions and an estimate of hidden placements on the main page. The enhanced count is included in that estimate. Layout changes and a page's own styles can affect it.

| Control or rule | What the diagnostic can show | What to check independently |
| --- | --- | --- |
| Advertising and tracking requests | Recent Chromium network observations and separate intercepted ad links | Check that permitted resources and the player still work. |
| Misleading links | Intercepted gestures and matching Chromium network errors | A redirect and a canceled click can follow different paths. |
| Cosmetic filtering | Estimated hidden placements in the main document when you open the report | Check the layout and neighboring controls. A hidden placement need not have made a request. |
| Unsafe password forms | Confirmed blocked submission gestures | Programmatic submissions and fields removed late are outside the gesture counter. |
| WebSocket filtering | No reliable handshake counter | Check the denied and permitted connections at the server. |
| Relative link protection | No separate counter for the base URI policy | Check that a relative destination stays on the intended origin. |
| Domain imitations | Blocked gestures matching the protected-domain policy | Advice alone does not count. |
| Password destinations | Canceled gestures after a recipient change | No field value is collected. |
| Outbound requests | Eligible Chromium blocks matching a configured initiator and a destination outside its profile | Confirm the request type and destination independently. This count cannot establish that data was sensitive. |
| Script sources | Matching Chromium HTTP(S) script rules | Verify a permitted script from the same document. |
| Manual domains and link modes | Separate reasons for observed requests and actions | Site pauses and allowlist entries can change the decision. |
| [18 categories](../README.md#category-subscriptions) and other lists | Matching rule number and recognized public source on Chromium | A source may overlap another. The dashboard counts configuration and samples installed IDs, independently of traffic. |

A rising badge does not mean that every ad is hidden. A page may still display an embedded promotion after a network request is blocked. With cosmetic filtering enabled, NETwarden can restore its styles on supported video pages when a layout changes after navigation, even before you play or scroll. The rule only collapses recognized dismissible notices. The notice filter does not click dismissal, access or consent controls. Essential mode omits cosmetic filtering.

### Pause one site

With protection on, open NETwarden on an HTTP or HTTPS page in a regular window. Check the hostname above the status and select **Pause**. NETwarden remembers the hostname and its subdomains across visits. For example, pausing `news.example.com` leaves `shop.example.com` protected. Manual blocks still apply. Choosing any active level removes the matching pause. If a parent domain is involved, the popup shows the wider scope before you resume.

NETwarden reloads the selected web page after saving. Save unfinished work first. Other tabs stay in place. Reload other open pages on the same site to apply all changes there. **Turn off everywhere** stops protection globally and keeps your settings, including site pauses.

Under **Allowed domains**, **Allowed sites on pause** appears when you have saved a pause. Remove a hostname, wait for confirmation and reload the site to resume. This list holds up to 256 entries. A paused site can load a tracker that remains blocked elsewhere. Adding the tracker itself to the ordinary destination allowlist would allow requests to it from other sites too. Backups with site pauses require 0.1.20 or later. Older backups restore with no pauses.

![NETwarden 0.2.15 first activation with seven optional HTTPS lists](../branding/watchcat/interface-preview.png)

![A saved site pause below Allowed domains in the domain settings](paused-sites.png)

### Protection dashboard

In a regular window, wait for any pending changes to finish saving and open **Firewall settings → Protection dashboard**. The report covers this profile at the displayed time. Select **Refresh** to read the current state again. This action does not fetch list updates. The metrics never query browser history or the automatic block cache. See [Privacy](../PRIVACY.md#protection-dashboard).

| Indicator | Calculation and source | What to check |
| --- | --- | --- |
| Selected protections | Enabled preference flags divided by ten available switches. Global state and link mode appear separately. | Check that protection is on and the selections match the approved policy. More switches do not necessarily mean better coverage. |
| Recent HTTPS checks | Subscriptions with a successful latest check in the last two hours, including the boundary, divided by all HTTPS subscriptions. An unchanged response counts. | Investigate failures, late checks and unknown or future timestamps. Files and offline copies are excluded. A recent check does not date the underlying data. |
| Rules from recently checked sources | Compiled rules belonging to the successful sources above divided by all compiled HTTPS rules. | Prioritize a stale source that accounts for many rules. A single rule may cover many domains. This ratio does not describe traffic. |
| Browser rule sample | Matching rules divided by up to three expected imported rules. With protection on, the worker sorts imported IDs numerically and checks the first, middle and last distinct IDs. It verifies the ID, block action, priority 2 and main navigation scope. | Compare with total compiled rules. Investigate any shortfall and test allowed and denied destinations independently. Built-in and manual rules are outside the sample. It does not verify destination contents or effective precedence. |
| Import capacity used | Compiled rules across all imported lists divided by the rule budget available for imports on this browser. | Review the list mix at 80% or higher. Check whether enough capacity remains for updates. |
| Sources, exceptions and entries | Counts from the catalog and settings. Category subscriptions include manual and restored subscriptions to the exact category addresses. Counts of imported entries can include duplicates across lists. | Reconcile paused sites, allowed destinations, manual blocks, list exclusions, skipped entries and saved profiles with their approved scope. Review changes against a previous snapshot. |

The two-hour window and 80% warning are local operating thresholds. They are not ISO or NIS2 requirements. No denominator means no rate. An unavailable value is not a zero. The sample is skipped when protection is off, no rules exist or a sampled source has an unknown exclusion count or more than 4,096 exclusions. If the browser read fails or settings change during it, refresh and investigate persistent gaps.

In 0.2.15 the JSON export uses schema version 2. Check the switch separately from the number of saved outbound profiles. Neither value measures how many transfers were stopped. The report omits the domain names.

#### Save audit evidence

1. Confirm the scope, capture time, global state and active mode. Pick **Initial audit**, **Surveillance audit** or **Recertification audit** in the report. The choice changes the supporting evidence checklist. It does not change the measurements.
2. Select **Export JSON** and **Export PDF** without refreshing in between. The PDF records UTC and the SHA-256 digest of the exact JSON bytes. Replace the example filename with the saved name. Compare the digest using `sha256sum NETwarden-1234567890000.json` on Linux, `shasum -a 256 NETwarden-1234567890000.json` on macOS or `Get-FileHash NETwarden-1234567890000.json -Algorithm SHA256` in PowerShell. A mismatch calls for a new pair. Neither file is signed.
3. Record the scope, policy revision, owner, review date and findings separately. Archive both files under access control. Use independent allowed and denied cases to establish filtering behavior. Retain prior snapshots under your retention policy for trend analysis. The extension does not create that history.
4. For an initial audit, include the risk assessment, Statement of Applicability, approved policy and tests. For surveillance, compare the previous snapshot, changes, incidents, exceptions and retests. For renewal, attach cycle trends, management reviews and verification of corrective actions.

See the [control mapping and pilot protocol](web-filter-pilot.md#audit-mapping). An export is one unsigned piece of evidence. It does not establish compliance, total blocked traffic or deployment coverage. Use a [configuration backup](#updates-and-configuration-transfer) to restore settings.

### Language and appearance

**Browser language** uses the first supported language from the browser's interface language, preferred languages and default browser language, in that order. Regional variants use their base language, so Belgian Dutch selects Dutch and Brazilian Portuguese selects the Portuguese interface. English is the fallback. Choose a language explicitly under **Preferences** to override automatic selection. You can change the language and theme without reopening settings. The popup, settings and in-page notices follow the system theme by default, with **Light** and **Dark** overrides. [Supported interface languages by version](../README.md#interface-languages)

## Desktop Firefox

On a computer, use Firefox 153 or later. Open the Extensions menu, pin NETwarden, and turn protection on globally in its popup to begin filtering. Fresh installations select **Blocklist only**. Give the extension access to the sites you want it to protect. Private windows also require Firefox's separate private browsing permission.

Firefox applies network rules directly. Intercepted same-tab links can show NETwarden's warning with the matching evidence. Firefox uses the same error for several kinds of cancelled navigation. For an ambiguous cancellation, the browser handles the result and NETwarden omits it from blocked-host history and the request counter. The counter can therefore show fewer blocks than the network filter enforces.

In External links and All links modes, Firefox registers a numeric IP initiator after the page guard starts. An early script navigation on a newly opened IP address can precede this step.

Import local text files as snapshots. To refresh one, select the updated file again. The twelve named presets and the category switches use fixed HTTPS addresses. Firefox requires the optional authentication information permission for custom URLs, which may contain access tokens. Pasting a default list address into the custom URL field counts as a custom subscription, even if it matches the preset address. The same applies to the 15 categories added in 0.2.1 when entered manually or restored. The three original StevenBlack category addresses retain their existing permission behavior. Removing that permission in Firefox stops subsequent custom downloads. Existing imported rules continue to filter.

## Firefox for Android

NETwarden 0.2.15 supports Firefox for Android 153 or later. Open the [Firefox Add-ons listing](https://addons.mozilla.org/firefox/addon/netwarden/) in Firefox on your device to check availability and install the Mozilla-signed version. Developers can [test the Firefox ZIP with web-ext](development.md#test-firefox-for-android).

1. Open a regular web page in Firefox. Save any unfinished work before switching protection.
2. Open the Firefox menu, tap **Extensions** and select **NETwarden**.
3. On a fresh installation, review the [first activation choice](#first-activation-in-0214) and tap **Turn on globally** to start with **Blocklist only**. You can do this without signing in.

Check the hostname in the popup before using the [site controls](#pause-one-site). Pause also affects subdomains. Essential and Enhanced apply to the exact hostname. **Turn off everywhere** affects all sites.

Tap the gear to open **Firewall settings**. Use the Android file picker to import a local list or restore a saved `.netwarden` file. Local lists are saved copies. Select the file again to import an updated copy.

To keep a local audit record, tap **Protection dashboard** in settings and select **Export JSON**. Choose the audit stage, then tap **Export PDF** from the same snapshot. If Firefox opens the PDF in its viewer, select **Download** in the viewer to save the file. See [Save audit evidence](#save-audit-evidence) for the integrity check.

A misleading link tapped in the same tab can show [Navigation blocked](#navigation-warnings) with an explanation and a back button. Opening a blocked address directly from another app can leave an empty tab. Firefox does not always distinguish these blocks from cancelled requests, so the counter can stay at zero. Close the empty tab or return to the previous page.

## Choose what to block

Open **Firewall settings → Filter mode**. The modes are listed from least to most restrictive, each with an example in all eight interface languages. Choose a mode to apply it automatically.

| Filter mode | When to use it | What happens when you follow a link |
| --- | --- | --- |
| **Blocklist only** (fresh installation) | Read an article and follow the sources it cites. | Links can open within a site or across sites. Manual blocks, imported rules and enabled additional protections still apply. |
| **External links** | Read webmail and open messages while preventing an accidental click from taking you elsewhere. | Blocks links that change the scheme, hostname or port. For example, going from `mail.example.com` to `accounts.example.com` changes the origin. |
| **All links** | Read an article without accidentally following a link, even to another page on the same site. | Blocks external and same-origin links, including links to a section of the current page. |

Enter one hostname per line under **Allowed domains** or **Blocked domains**, up to 256 distinct entries per list. An entry covers that host and its subdomains. For example, allowing `example.com` permits `docs.example.com`. Adding `accounts.example.com` to the blocklist still blocks that host and its subdomains. Manual blocks take priority over manual allows. Both take priority over built-in filters, imported rules and the navigation mode. An allowed destination does not add a source to a script profile. Use hostnames without a scheme, port, path or wildcard.

## Advertising requests and page layout

Request filtering also covers selected video ad delivery routes, popunders, tag loaders and ad failure reports. These checks are scoped to the supported hosts and endpoints. Other sites can still use the same tag service.

**Balanced** and **Enhanced** recognize additional embedded ads and dismissible ad blocker banners by their markup. NETwarden does not click their controls or unlock restricted content. If you need a hidden element, choose **Essential** for the site to retain network protection without layout changes. A hidden placement can have been embedded in the original page. Its absence does not prove a network block.

The packaged network rule includes the 24 dedicated hosts added in 0.2.2. Nine handle analytics or conversion reporting, seven accept advertising bids and eight match advertising identifiers across services. These rules cover HTTP and HTTPS subresources, including supported pixels, scripts, beacons and frames. They leave the address bar and the parent domains of those services outside this rule. Use **Automatic blocklist** to investigate observed blocks. **Test a destination** checks direct visits, so it cannot reproduce an embedded request.

Blocking a request before transmission also prevents that response from setting a cookie. NETwarden does not inspect cookie values, erase existing cookies or make a consent choice. Browser privacy settings still apply. The rules do not cover every tracking method or server-to-server exchange.

**Hide ad spaces** recognizes specific combinations of provider attributes, frame addresses and surrounding markup, including slots inserted by page scripts after scrolling. A class such as `banner` or `sticky` is insufficient on its own. If a reader or consent control appears in a shared reservation, the layout can change back automatically. To isolate a display issue, disable **Hide ad spaces** while keeping **Block ad and tracker requests** on.

## Reader ads and privacy

On Scribd, **Hide ad spaces** removes identified bottom and sidebar ads and marked promotional cards inserted between pages. It also hides a specific promotional ad blocker notice on supported video pages. The filter leaves reader controls, access requirements and cookie choices in place. To see the original layout again, pause protection for the site or turn off **Hide ad spaces**.

**Block ad and tracker requests** separately filters requests to the dedicated Scribd measurement host and a recognized ad measurement script path. It does not delete cookies, select consent options or block all analytics.

## Test a destination

In a regular window, open **Firewall settings → Test a destination**. Enter a domain such as `shop.example` or an HTTP or HTTPS address without a username or password. Select **Test locally**. NETwarden treats a bare domain as an HTTPS address. To check a rule for a particular path or protocol, enter the full address.

The result shows how your saved rules would handle a direct visit. Check the reason, including any manual exception or site pause. If several rules match, the panel may show only the first matches. A site with no matching block can still be unsafe.

This test uses the address you enter, independently of your current tab. It does not simulate clicking a link, apply **External links** or **All links**, or follow redirects. NETwarden does not visit the site, send the address to a provider, read browsing history or add the test to a report. [Privacy details](../PRIVACY.md#destination-tests)

### Address inside the link

Try adding `blocked.example` to **Blocked domains** in a test profile with protection on. Test `https://news.example/?next=https%3A%2F%2Fblocked.example%2F`. The first result applies to `news.example`. The second shows the manual block for `blocked.example`. Allowing the first host does not give the second one an exception.

NETwarden checks one explicit HTTP(S) address on a different host in a recognized query parameter. It decodes the parameter once. It does not unwrap another link inside that address. Repeated, conflicting or invalid parameters produce a notice instead of a second decision. If the second test fails, the first result still applies to the original address only. A sign-in link may legitimately include another host. The site decides whether it actually redirects you.

## Navigation warnings

**Network blocks in Chromium.** Since 0.2.3, Chromium keeps its own error page after a blocked visit, including an address you entered directly. You can go back or open another address immediately. NETwarden does not automatically replace the tab or retry the request.

1. To investigate a block, stay in the affected regular tab and select the NETwarden toolbar icon.
2. If the popup shows **Navigation blocked**, choose **Review block** to see the details. This leaves the destination blocked.
3. Check the hostname, rule and list before deciding whether to leave or, if offered, continue once.

Only visits that match an enabled deceptive-link rule or an imported list qualify for review. Chromium must report a blocked top-level HTTP or HTTPS GET request. The review expires after five minutes. Leaving the error page clears the pending review. Private tabs do not offer it. A manual domain block or link mode alone does not qualify. A blocked image or script leaves the page in place.

**Deceptive links on a page.** On Chromium and Firefox, NETwarden can still show a warning automatically when it intercepts a deceptive link in the same tab. It cancels the click immediately and checks that the original document is still current before opening the warning. Private tabs can show a generic notice without the destination. Firefox on desktop and Android handles direct network blocks itself. A network cancellation alone does not trigger a NETwarden warning.

**Requested destination** shows the hostname. **Matching rules and lists** gives the rule number and explains what matched, such as a lookalike hostname, an imported domain or an exact address. Presets appear by name, custom HTTPS subscriptions by hostname, and file imports by filename when suitable for display. Other file labels appear as **Filter list**. Each list's own exceptions apply. Chromium's `ERR_BLOCKED_BY_CLIENT` can also come from another blocker, so a matching rule identifies what NETwarden would block.

**Go back to the previous page** returns to the page you were on, skipping Chromium's failed navigation entry when necessary. With no usable previous entry, the extension opens a blank page. **Accept the risk and continue**, when available, permits one visit to the requested address in this tab. A later reload or a visit in another tab is checked again. Manual blocks take priority. Addresses containing credentials, addresses over 2,000 characters, expired warnings and warnings whose matching evidence has changed cannot be continued. [Warning data and retention](../PRIVACY.md#what-stays-in-your-browser)

## Additional protections

**Additional protections** has ten on/off switches. Click a switch or its label, or use Tab to focus it and Space to toggle it.

The following three protections are on by default and take effect when the firewall is enabled.

- **Block ad and tracker requests** uses a small offline starter set for known endpoints, including DoubleClick ad delivery, Google Analytics, the Meta Pixel and the LinkedIn and Pinterest conversion tags. On `connect.facebook.net`, the built-in rule blocks `/fbevents.js` and localized paths such as `/fr_FR/fbevents.js`, including query strings. The rule leaves `sdk.js` and direct visits available. Your manual rules and imported lists can also affect these requests. On LinkedIn it blocks the sponsored `/li/tscp/sct` redirect. On supported video sites it also targets ad delivery and click redirects. Regular player and job URLs remain accessible in Blocklist only mode. Chromium can stop matching scripts, images, frames and other page requests before loading them. With this setting on, manual domain rules and imported lists also cover eligible resource requests. Turning it off keeps link filtering available.
- **Block misleading links** checks for a username or password embedded in an HTTP or HTTPS address. In `https://accounts.example@shop.test/`, the destination host is `shop.test`. Legitimate services can also use this syntax. For a trusted destination, allow the specific hostname or turn off this check. It also detects an official domain embedded in another hostname and lookalikes of Apple, GitHub, Google, Microsoft, Outlook, PayPal and Proton domains formed by replacing one or two Latin letters with selected Greek or Cyrillic characters. These hostname checks also cover direct address-bar visits. Ordinary internationalized names are supported. New phishing sites can use ordinary-looking URLs. To block domains reported by a threat feed, import the optional **HaGeZi Threat Intelligence mini** preset.
- **Hide ad spaces** collapses recognizable AdSense, Google Publisher Tag, AMP and Ezoic placements, including ones inserted after the page loads. On IT-Connect, it removes empty Ezoic placements below the menu and inside articles. On supported video sites it hides recognized inline ads even after the original placeholder is replaced, and pauses their autoplay videos. An allowlist entry for the document host or turning off **Hide ad spaces** restores the original layout. Unmarked placeholders can still appear.

The following seven protections are off by default.

- **Block unsafe password forms** stops a standard HTML form from sending a named, enabled password field over HTTP or including it in a GET URL, even on HTTPS. The check uses the destination and method of the button you submit with. A regular HTTPS POST can proceed. To make an exception, add the receiving hostname to **Allowed domains**. A manual block still takes priority. The guard checks the native submission and checks the transport again when the browser assembles the form data. If the destination or method has become unsafe, it removes named password fields from that data. Site scripts can still read fields, change the destination later or send their own requests.
- **Filter WebSocket connections** applies manual domain rules and eligible imported domain rules, including their exceptions, when a site opens a WS or WSS connection. Unlisted hosts remain available, including chat and live updates. An exact HTTP or HTTPS URL in a list keeps its original scope. Changing the switch affects new connections. The extension does not inspect messages or close connections already open. Chromium enforces these blocks without reporting them to NETwarden's tab counter or automatic blocklist.
- **Prevent relative link hijacking** adds a Content Security Policy (`base-uri 'self'`) to HTTP and HTTPS document responses, including embedded frames. With the switch on, Chromium ignores a `<base href>` that points to another host. A same-host upgrade from HTTP to HTTPS can also satisfy Chromium’s CSP rules. For example, a relative form action on a sign-in page still resolves on that page's origin. The site's own policies also apply. If a site relies on an external base, you can turn the switch off or add the document hostname to **Allowed domains**. Reload the page after changing the setting. Documents served entirely by a site's service worker can bypass network rules.

### Optional domain, form and script protections

NETwarden 0.1.21 introduced three independent settings. They default to off. Wait for confirmation and reload open pages.

- **Block domain imitations** checks user interactions with links and forms against built-in names and up to 32 additional DNS names, one per line. A protected name embedded before a different domain or a recognized internationalized lookalike can stop the action. Selected spelling changes and mismatched plain link labels naming a protected domain trigger advice. This check covers selected character substitutions and ordinary user interactions. It cannot verify every spelling, redirect, typed address or scripted navigation. An allowed destination can bypass the extra check.
- **Check password destinations** remembers the form origin and existing submit button overrides when a password field first receives focus. It checks the protocol, hostname and effective port on ordinary form submission. An unchanged origin can use a different path. NETwarden remembers overrides for the first 128 controls in the browser's form collection. Image submitters, later controls and newly added buttons fall back to the original form destination. A legitimate alternate recipient on those buttons may be blocked. Explicitly allowed destinations are exempt. A legitimate sign-in flow that changes providers after focus may need review. Direct JavaScript requests, submissions without a focus event and some late form changes can escape this check. Keep the separate unsafe password protection enabled to cover insecure transport.
- **Limit script sources** applies to web script requests initiated by a configured document, including a frame with that hostname. Use one profile per line. For example, `shop.example cdn.example` admits scripts from the shop and that CDN. Each entry includes its subdomains, regardless of port. A site alone admits only its own domain tree. Use specific hostnames, never a public suffix or shared hosting parent. Configure up to 16 non-overlapping sites and 32 extra sources per site. Unlisted sites keep their usual rules. A site pause takes precedence. A generic allow cannot add a script source. Approving a source cannot cancel a separate block.

- **[Limit outbound requests](#limit-outbound-requests)** restricts where selected sites can send supported requests. It starts off.

**Inspect script sources in an open tab** samples script tags from one regular tab matching the exact hostname. The preview is untrusted. Check each name independently before manually copying a profile. Pages with more than 512 script tags or 32 additional sources may not produce a preview. This sample can miss dynamically loaded scripts. The network rule cannot detect harmful inline code, code on an approved host or requests initiated by an unrelated frame. A missing source can break sign-in or playback. Review the profile and reload.

For other protections, if a legitimate widget stops loading, check the hostname serving the blocked resource. Allowing the page's own hostname still leaves requests to other destinations subject to their rules.

### Limit outbound requests

In a regular window, open **Additional protections**. Under **Destinations by site**, enter one initiating site per line followed by any additional destinations, separated by spaces. For example, enter `hr.example api.payroll.example` and enable **Limit outbound requests**. Also enable the firewall. The switch is off on new installs and upgrades. An empty list protects no sites. Turning the switch off keeps your profiles.

![NETwarden 0.2.15 with one saved site and a payroll API as its additional destination](outbound-profiles.png)

With the switch on and an empty list, settings report that no sites are configured. The dashboard and PDF show **No sites** for a selected outbound or script control without profiles. The selection still counts in the configuration total. Saved profile counts do not measure actual network blocks or account for pauses.

A warning identifies the first saved line where an extra destination is a parent of the initiating site or another destination. For example, `hr.team.example team.example` also permits requests to `other.team.example` under this restriction. Choose a narrower destination if possible. This local comparison does not look up public suffixes or identify every shared service.

The example with the payroll API lets the application contact itself and its payroll API, while preventing an HTTP(S) Fetch to `collector.example`. The restriction also covers XHR and browser-reported ping and Beacon requests, including GET where applicable. A redirect to a disallowed destination can be blocked even if the first server has already received a request. Rules follow the initiating document, which may be an embedded frame. Other documents in the same tab can have a different policy.

Use up to 16 non-overlapping site names with up to 32 additional destinations each. Enter DNS names without wildcards, schemes, ports or paths. All entries cover subdomains and all HTTP(S) ports. Avoid shared hosting domains, broad parent domains and public suffixes. Verify the smallest necessary names with your service administrator. A missing login or API destination can break a workflow. Test with non-sensitive data. Review the destination before retrying. NETwarden does not replay blocked requests.

Script sources and outbound destinations are independent. General allowed domains do not bypass this control. A site pause suspends it. An approved destination can still be blocked by another applicable rule, including a manual block. Disabling ad filtering alone does not disable this control.

Approved servers can still receive sensitive information. The restriction does not inspect content or cover ordinary form submissions, images, top-level navigation, WebSocket messages or every worker and frame. Browser updates can interrupt filtering. Firefox does not always distinguish canceled requests from blocked ones.

## LinkedIn profiles

In NETwarden 0.2.15, a third-party frame in a LinkedIn sidebar component stays visible when it moves beside an unrelated control. If it returns to a dedicated position with both feedback choices, NETwarden can restore the filter after a theme change. A named preview stays visible. Turning off cosmetic filtering or pausing the site removes the filter.

In Balanced and Enhanced, NETwarden 0.2.15 can release space reserved for a labeled ad inside an open or closed web component when the frame shares the profile page's origin and has matching feedback controls. A dedicated outer frame returns to view when LinkedIn adds ordinary content or opens a dialog there.

For a third-party frame, NETwarden looks for two specific ad feedback options together on LinkedIn. This also works inside a closed sidebar component. Opening the feedback dialog or switching the frame to a named preview brings the slot back. Pausing NETwarden on LinkedIn restores the original layout.

This visual check does not read the embedded document or stop its download. Missing feedback options, unfamiliar layouts or deeply nested components can still leave a gap.

Enable the firewall and turn on **Hide ad spaces** to collapse recognized sponsored slots at the top and bottom of the right column. Version 0.1.12 also recognizes an ad frame labeled in French or identified by the ad feedback controls beside it. The frame and the space reserved for it collapse even when LinkedIn replaces them as you switch profiles. This works alongside the existing Spotlight and Work With Us filters. Profile links, suggestions between the slots and ordinary embedded previews stay visible.

Cosmetic exceptions apply to each document’s own site. To restore an embedded player’s original layout, allow its hostname as well as the publisher when they differ. To restore the layout on LinkedIn, add `www.linkedin.com` to **Allowed domains**. To turn off cosmetic filtering across sites, turn off **Hide ad spaces**. An embedded ad without a recognizable marker on the profile page can still leave a gap.

## YouTube

With **Block ad and tracker requests** enabled, NETwarden removes recognized ad placements from YouTube's initial player data and supported player responses on the desktop and mobile websites. This lets the player start the selected video directly when those placements are its source of ads. Adding the YouTube host to **Allowed domains** turns off this part of the filter there.

NETwarden blocks dedicated ad delivery requests, ad impressions, streaming statistics beacons and web player event logging through Chromium. On `youtube.com`, `www.youtube.com` and `m.youtube.com`, the built-in rules allow the playback and watch-time reports that YouTube uses for watch history and resume position. The rule applies to everyone and does not read your sign-in state. Your YouTube history settings and any additional filter lists still apply. [YouTube Help on playback progress](https://support.google.com/youtube/answer/7174115?hl=en)

On the privacy-enhanced player at `youtube-nocookie.com` and `www.youtube-nocookie.com`, NETwarden continues to block these playback and watch-time beacons. Video streams, player configuration and captions remain eligible to load.

With **Hide ad spaces** enabled, promoted cards collapse in the home grid, search results and recommendations. NETwarden also collapses ad-only Shorts and mobile companion slots and hides shopping stickers over the player. Ordinary videos can fill the space. If an ad still plays, NETwarden activates the visible Skip control as soon as the player makes it available. If the player ignores the click, the extension can advance the separate ad media to its end after checking both the ad clock and the duration of the selected video. An ad without a Skip control can play to completion.

For a sponsorship recorded inside the video, NETwarden uses chapters on the watch page. It looks for a timed chapter explicitly labeled as a sponsor or paid promotion, including titles beginning with “Sponsored by” and the corresponding French, Italian or Spanish wording. The current player chapter must match, and the next chapter must supply an end time. NETwarden skips that passage once, so you can rewind to see it. Some descriptions expose their timestamps only when expanded. Unmarked sponsorships play normally. Chapter detection runs on the device.

## Dailymotion, Vimeo and Twitch

With **Block ad and tracker requests** enabled, NETwarden filters known destinations for Dailymotion audience measurement, Vimeo player analytics and Twitch ad delivery and telemetry. The built-in rules leave player configuration, content delivery and Twitch's GraphQL API accessible. Other enabled lists still apply their own rules.

With **Hide ad spaces** enabled, NETwarden collapses recognized Dailymotion display banners, Twitch display ad wrappers and image-only placements explicitly linked as sponsored. In the Dailymotion embed, NETwarden can activate the player's visible, enabled **Skip Ad** button and hide a separate companion banner. On supported recording pages it also checks the player's active HTML chapter track. A single explicitly labeled sponsor chapter can be skipped once when its end is seekable and matches the start of the next chapter. Rewind to play it. Ordinary subtitles, unmarked paid segments and ads stitched into a stream without a recognized chapter can still play. Twitch live channels do not use this chapter skip.

## Webmail reminder

While protection is off, NETwarden can offer to enable it from a recognized top-level HTTPS mailbox. It checks the address locally. Select the reminder to open NETwarden in a separate tab. Choose **Enable** in that tab to apply protection across your profile. **Dismiss** hides the reminder for the current page.

| Service | Recognized hosts | Paths |
| --- | --- | --- |
| Gmail, Fastmail | `mail.google.com`, `app.fastmail.com` | Root or the `/mail` section |
| Outlook | `outlook.live.com`, `outlook.office.com`, `outlook.office365.com`, `outlook.cloud.microsoft` | Root, `/mail` or `/owa` sections |
| Yahoo Mail, AOL Mail, Proton Mail | `mail.yahoo.com`, `mail.aol.com`, `mail.proton.me`, `mail.protonmail.com` | Any path |

Addresses must use the standard HTTPS port and contain no embedded username or password. You can enable the firewall from the toolbar on other mail services.

## Import a text list

The seven [default subscriptions](../README.md#default-lists) are EasyList, EasyPrivacy, Peter Lowe, uBlock filters, uBlock filters - Badware risks, Malicious URL Blocklist (URLhaus) and AdGuard French (FR, BE, CA). The other five presets and all [18 category switches](#block-by-category) remain optional.

For EasyList, EasyPrivacy, AdGuard French and both uBlock presets, NETwarden reads explicit whole-host rules such as `||ads.example.org^` and exceptions such as `@@||login.ads.example.org^`. It skips bare patterns, URLs, paths, cosmetic rules, scriptlets and unsupported modifiers. A skipped site-specific exception can leave a legitimate request blocked. If this happens, check the source in diagnostics and review the affected list. The two uBlock presets also accept whole-host rules and exceptions with the single `$all` modifier. Peter Lowe and URLhaus supply host lists. A replacement for either that includes URL rules or exceptions is rejected.

**uBlock filters** downloads five fixed [uAssets files](../README.md#default-lists) as a group. You manage them as one list. If a file fails to download, the previous group stays active. **uBlock filters - Badware risks** updates separately and can be removed on its own. Choose the named preset to get this behavior. Pasting the main file's address imports only that file.

Open the gear, find **Imported filter lists**, choose a UTF-8 `.txt` file or a direct HTTPS address, and select **Import list**. The **HaGeZi Multi PRO** preset imports the standard full PRO domain list. **AdGuard DNS filter** also extends ad and tracker coverage. **HaGeZi Threat Intelligence mini** is a separate, optional source for domains reported for phishing, malware and other threats. [HaGeZi Multi PRO download](https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/pro-onlydomains.txt) · [HaGeZi list descriptions](https://github.com/hagezi/dns-blocklists) · [AdGuard DNS filter](https://github.com/AdguardTeam/AdGuardSDNSFilter)

**oisd big** offers broader ad, tracker and threat coverage. **StevenBlack Unified Hosts** uses the publisher's base adware and malware hosts file. NETwarden imports blockable domain entries and skips local system aliases. Installing either preset leaves existing subscriptions in place. [All lists, maintainers and downloads](../README.md#filter-lists-and-sources)

NETwarden checks subscribed presets and custom HTTPS addresses **every hour**, including while filtering is off. Chromium can defer alarms during sleep. Overdue lists are checked when the browser wakes or next starts. Servers that supply an ETag or Last-Modified header can confirm that a list is current without sending its contents again. Identical contents keep the active rules. A failed download, invalid replacement or rule limit leaves the last working filters active. Removing a source ends its subscription. For custom addresses with the same host and path, distinct query strings produce separate subscriptions. The list shows numbered labels to keep the query private. [Chrome alarm timing](https://developer.chrome.com/docs/extensions/reference/api/alarms#device-sleep)

Choose **Link a file** to refresh a local file hourly while Chromium grants read access. Choosing a one-time copy stores a snapshot. From 0.1.16, importing a different file with the same name lets you keep both lists or explicitly replace the existing one. Reimporting the same linked file updates its own list. If the file contains no effective blocking rules after exceptions, NETwarden keeps the previous rules. Settings show each HTTPS source's origin, last check, last update and any access problem. For an older installation, recognized presets resume automatically. Reimport a previous custom HTTPS address or reconnect a local file once to enable hourly updates. The previous rules stay active during reconnection. Create subscriptions in a regular browser window. Private windows can still remove ordinary lists or import a one-time copy. Category switches require a regular window. [Chrome file access and stored handles](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access#storing_file_handles_or_directory_handles_in_indexeddb)

| Text in a list | Effect while protection is on |
| --- | --- |
| `ads.example.org`, `0.0.0.0 ads.example.org` or `\|\|ads.example.org^` | Blocks that hostname and its subdomains. |
| `@@\|\|login.ads.example.org^` | Exempts that host and subdomains from this source's rules. Other sources and the selected mode still apply. |
| `\|\|ads.example.org^\|` or `@@\|\|login.ads.example.org^\|` in the AdGuard DNS preset | Blocks or exempts that hostname and its subdomains. |
| `https://example.org/offer?id=42` | Blocks that exact network URL, preserving the path and query. |

Imported rules apply to eligible top-level HTTP and HTTPS navigations. With **Block ad and tracker requests** on, they also apply to supported page resources. Chromium can display its blocked-page message or reject a resource in the Network panel. If a list blocks a legitimate service, a narrow manual allow can restore it while the rest of the snapshot stays active.

An import accepts up to 32 MiB and one million entries, subject to Chromium's rule budget. The parser also bounds processing to two million nonempty input lines and two million hostname tokens. The list counters show installed domains, exceptions and exact URLs. Automatic updates share the remaining rule slots with other subscriptions. Domain rules are grouped. Each distinct exact URL needs its own native rule. The parser skips unsupported syntax, including scoped modifiers, conditional blocks and imported cosmetic filters. The skipped count also includes exact-host DNS exceptions such as `@@|host.example^|`. A block for the parent domain can still apply to that host. It honors whole-rule `$badfilter` cancellation within the source. A failed replacement leaves the previous import in place. HTTPS downloads require a direct link, permission to access its host and a successful response. For a host that redirects or requires sign-in, download the file yourself and choose the local copy.

### Count unique domains

In a regular window with at least two imported lists containing blocked domains, select **Count unique domains** below the list rows. NETwarden counts each exact stored hostname once. Each additional occurrence adds one duplicate. For example, two lists containing the same three names yield three unique domains and three duplicates. A parent domain and a separately listed subdomain count as different names.

The calculation runs locally on demand. It excludes exceptions, exact URL rules and manual domains. It leaves lists and their exceptions separate. It reads no browsing history and counts no visits. After a list changes, run the count again. If the combined input exceeds one million domain entries or 32 MiB of ASCII hostnames, the result is unavailable. The limit includes repeated names.

### Block by category

In a regular window, open **Settings → Block by category**. NETwarden offers 18 [domain lists](../README.md#category-subscriptions). A new installation starts with all switches off. An upgrade preserves your existing lists without subscribing to new ones.

| Group in settings | Categories |
| --- | --- |
| Content and entertainment | Gambling, adult content, social media, online games, audio and video streaming, dating |
| Threats and unwanted ads | Phishing, malware and unwanted software, scams and fake shops, cryptojacking, stalkerware vendors, pop-up ads |
| Sites and online services | VPN and proxy sites, remote access, file hosting, AI services, URL shorteners, piracy sites |

1. Review the publisher and intended scope. Enable one switch at a time. The first download starts immediately. The host can see the requested category. [What the provider receives](../PRIVACY.md#when-your-browser-contacts-another-service)
2. Inspect **Imported filter lists** for errors and the last successful check. The normal import limits apply. Checks run about hourly, even with protection off. A failed update keeps the last working rules. A recent check cannot establish when the publisher last reviewed the domains.
3. With protection on, test a permitted page and a known, harmless example from the chosen category. Verify everyday sign-in, file sharing and embedded content before wider deployment. Never visit suspected malicious sites just to test a rule.

NETwarden matches listed domains and subdomains locally, including direct HTTP and HTTPS visits. **Block ad and tracker requests** extends coverage to supported page resources. **Filter WebSocket connections** applies domain rules to new WebSocket connections. Manual rules and site pauses still apply. A category cannot distinguish individual pages on the same host, inspect a VPN tunnel or disable a separate application. A listed host can support several services. Even a threat list may contain a false positive.

Turn off a switch to remove its subscription and stop its checks. Other lists can still block the same domain. A subscription you entered manually or restored with updates enabled appears checked and locked when the address matches exactly. Manage it under **Imported filter lists**. On Firefox, restoring any of the 15 new addresses requires review if the address is new to the profile or currently managed by a switch. Choose to allow updates as a custom subscription or keep an offline copy. An offline copy keeps its rules without checking the switch. Use a regular window to add or remove a subscription managed by a category switch.

## Toolbar badge

While protection is on, NETwarden counts blocked page interactions separately for each tab. Chromium also counts observable network blocks that match the active rules. The badge appears after the first block, shows the exact count through **9999** and switches to **9999+** at 10,000. Reloading a page keeps that tab's total. Pausing a site keeps that tab’s count. Closing the tab, restarting the browser or turning protection off globally clears the relevant session count.

Chromium gives the toolbar icon a 16 × 16 device-independent pixel slot. WatchCat uses artwork sized for different display scales, with its eyes above the badge. Firefox uses compact digits for four-digit counts. Both browsers use **⁹⁹⁹⁹⁺** to leave room for the plus sign. The toolbar tooltip and the popup counter show **9999+** at normal text size. [Chrome toolbar icons and badges](https://developer.chrome.com/docs/extensions/reference/api/action)

Chromium applies declarative network rules before loading the resource. NETwarden listens for terminal HTTP(S) request errors and checks client-blocked requests against the current local rules. The counter excludes successful requests. When two blockers cover the same request, Chrome's error does not identify which one acted. Withheld site access can limit reporting. For script-only navigation where the browser's site boundary is ambiguous, the counter can omit a block. These reporting limits do not disable network filtering. For an eligible blocked visit, the same toolbar icon opens the [review controls](#navigation-warnings). [Chrome webRequest API](https://developer.chrome.com/docs/extensions/reference/api/webRequest)

## Automatic blocklist

Open **Firewall settings** and find **Automatic blocklist** to inspect a domain, the reason for its block and its local expiry time. It holds up to **5,000 distinct hostnames** from automatic protections for advertising, tracking, misleading links and imported filters. A hostname expires 24 hours after its first recorded block. Further hits keep the original deadline. At capacity, a new hostname replaces the oldest entry. Settings show 50 domains per page. Select **Clear list** to empty the cache. Existing filter rules continue to apply.

Chromium applies imported rules on the first visit and on repeat visits. Pages receive their filtering preferences from the worker. Blocked-host history stays in the extension. The counter includes genuine blocked interactions, while hostname history uses browser-observed request errors that match a local rule.

## Updates and configuration transfer

When you go back or forward to a cached page, NETwarden 0.2.15 retries the settings request once if it gets no reply. With visual filtering on, Balanced and Enhanced reclaim empty sidebar space in the last rows of the TV guide. The search invitation stays visible if the main search link is unavailable. On Firefox, the page can apply its settings before the toolbar counter finishes updating.

NETwarden 0.2.15 adds no browser permissions and keeps existing subscriptions unchanged on upgrade. It can restore backup formats 1 through 9. With visual filtering on, Balanced and Enhanced collapse recognized TV guide ad placements and leftover ad labels on WhatsMyIP. Essential keeps the original layout. Network filtering remains a separate setting.

Updating to NETwarden 0.2.4 preserves the existing backup format and your choices. Custom HTTPS labels show the server origin and current list position. The number can change when lists are added or removed. Keep exported files private because they contain full subscription addresses. If an unfinished transfer expires after an hour, start the transfer again.

Upgrading from 0.2.2 to 0.2.3 keeps your site levels, link mode, protection state, lists and backup format. The update requires no additional browser permissions.

Updating from 0.2.1 to 0.2.2 keeps your protection state, filter mode, site pauses, rules and subscriptions. Sites without a pause use [Balanced](#choose-a-site-level) when protection is on. The update adds no browser permissions.

Updating from 0.2.0 to 0.2.1 keeps your mode, protection state, site pauses, manual rules and imported lists. A previously subscribed URL that now matches a new category stays under **Imported filter lists**. On Firefox, check the [custom subscription permission](#desktop-firefox) if updates are unavailable.

NETwarden 0.2.0 uses the existing 0.1.21 settings and backup formats. An update from 0.1.21 retains the global state, mode, site pauses, domain rules and imported lists. It does not subscribe to new categories. A matching existing HTTPS subscription stays under Imported filter lists. The PDF and JSON reports are separate from configuration backups.

Updating from 0.1.20 to 0.1.21 keeps your global protection state, filter mode, domain rules, subscriptions and imported lists. Your saved site pauses are retained. Previously allowed destinations remain destination exceptions.

When you update from 0.1.14 to 0.1.15 in the same installation, NETwarden keeps your filter mode and the current on/off state. If you never changed any settings in 0.1.14, you keep its **External links** default.

Chrome handles updates for the Chrome Web Store installation.

Before a manual update or forced reload, save any drafts and close sensitive tabs. During replacement, some requests can get through and a paused site can briefly lose its exception. Check the version and protection state in NETwarden before reopening those tabs. Let the browser apply automatic updates normally.

To update an unpacked installation, replace the extension files in the original folder, then select **Reload** on its card at `chrome://extensions`. Keeping the folder at the same path preserves the installation ID, preferences, imported lists and unexpired cache entries.

Starting with 0.1.5, NETwarden automatically restores its link guard in open HTTP and HTTPS tabs where Chromium grants site access. Starting with 0.1.8, pages already open during a first installation also receive the guard. Use **Turn on globally** to start filtering. When NETwarden restores protection in an open tab, it leaves the page, draft text and selection in place. If protection was off, it stays off. Chromium starts the new extension before it can restore the page guard. A discarded tab receives the guard when Chromium loads its document again.

For a signed update, download the new CRX, change the file path and version in this JSON file, and restart Chromium. The CRX signing key preserves the extension ID across releases. Other Linux builds may use a system-wide external-extension directory. [Chrome Linux packaging](https://developer.chrome.com/docs/extensions/how-to/distribute/host-on-linux) · [Chrome external installations](https://developer.chrome.com/docs/extensions/how-to/distribute/install-extensions)

The Chrome Web Store installation, the GitHub release CRX and an unpacked copy normally have different extension IDs and separate storage. When switching between them, export your configuration from the original installation, then restore the file in the new one. If the original unpacked copy predates configuration export, update it in its existing folder first. The export includes preferences, manual rules, saved site pauses, imported filters and their HTTPS subscription addresses. Keep it private, as it can contain domains, exact URLs and query tokens. Reconnect linked local files after restoring to grant the new installation read access.

NETwarden 0.2.15 checks the browser's core filtering rules before completing a restore. If the browser stops before the new list catalog is saved, NETwarden attempts to restore your previous settings and lists at the next start. If the catalog was already saved, the backup becomes the saved configuration even if the confirmation did not appear. Check your manual blocks, pauses and lists before retrying. To retry, select the backup file again. Keep the original file until you have verified the result.

If Firefox loses the reply during a restore, the settings page clears the file selection and requests the active settings once. The file stays on your device. NETwarden does not repeat the import or reuse a subscription decision. If the page cannot confirm the result, reopen settings and check which rules and lists are active before selecting the file again.

In 0.1.16, restoring a backup shows the servers for new or changed HTTPS subscriptions before any of those sources are contacted. Select **Restore with new sources offline** to keep their saved filters, **Restore and enable updates** to authorize the downloads, or **Cancel** to keep your current configuration. Previously subscribed addresses can resume their checks. Since 0.2.1, Firefox prompts again if the current profile manages the address through one of the 15 [category switches](#block-by-category) added in that release. An existing manual subscription to the same address keeps its permission requirements. From 0.1.18, each address schedules one update. Additional copies retain their offline rules. Warnings label restored rules as a restored filter snapshot until the source has been read again successfully. A manual import of an HTTPS address keeps an existing offline copy with the same display name. A change to the path or query of an address requires review even on the same host.

NETwarden 0.2.15 reads formats 1 through 9. Enabling outbound protection or saving any outbound profile selects format 9, even with no subscriptions. Older backups restore this setting to off with no profiles. Profiles can name internal systems. Keep backups private.

Without these outbound settings, a backup uses format 8 only when it contains at least one of the seven new subscriptions added as a named preset. Format 8 preserves that choice, including the five-file update for **uBlock filters**, and requires NETwarden 0.2.5 or later. A manually entered URL remains a custom subscription. Removing the last default subscription lets NETwarden export the earliest format compatible with your remaining settings.

Restoring a named preset over a manually entered address, or the reverse, requires review even when the URL is identical. This matters for **uBlock filters**, where changing the source type changes how many files are downloaded. Wait for initial downloads to finish before exporting. A subscription with no saved rules restores as an offline snapshot. To start its checks again, import the preset explicitly.

Without outbound settings or a named default subscription, a backup containing an Essential or Enhanced site choice uses format 7 and requires 0.2.2 or later. Restoring formats 1 through 6 clears these choices. Switching the last override to Balanced restores the earliest compatible export format.

A backup containing domain or script profiles without outbound settings, a named default subscription or a site level override uses format 6 and requires 0.1.21 or later, even if a saved profile is inactive. Restoring formats 1 to 5 clears these new settings and profiles. A backup with only the older options and paused sites uses format 5 and requires NETwarden 0.1.20 or later. Restoring a backup in formats 1 through 4 clears any saved pauses.

Backups made with **Prevent relative link hijacking** enabled require version 0.1.13 or later. Restoring an older backup leaves this switch off.

![Transfer settings with the Export backup, Choose backup and Restore backup buttons](transfer-settings.png)

## Coverage and privacy

NETwarden filters browser requests by hostname and URL. To help protect LAN devices against DNS rebinding, enable rebinding protection on the DNS resolver Chromium actually uses. A resolver can reject upstream answers containing private addresses and allow exceptions for trusted intranet or VPN domains. Chromium's extension rules do not expose the resolved address before the request is sent. [Chromium network rule conditions](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#type-RuleCondition) · [dnsmasq rebinding protection](https://thekelleys.org.uk/dnsmasq/docs/dnsmasq-man.html)

- On accessible HTTP and HTTPS pages and eligible frames, NETwarden checks identifiable anchors, image-map links, form submissions and buttons with explicit URL attributes. It handles keyboard activation, middle-clicks and links added after the page loads. It also suppresses the context menu and drag action on blocked links. External and All links modes block identifiable links using other schemes, such as `mailto:`.
- For page scripts that open a destination without declaring a link, Chromium's network rules cover eligible top-level HTTP and HTTPS navigations. In External links mode these rules use Chromium's third-party site classification. A script-only button that changes subdomain or port within one site can therefore open, even though a normal link to that destination would be stopped. Typed addresses and browser-controlled navigation without a web initiator bypass link modes. Explicitly blocked domains, imported rules and enabled known hostname impersonation rules still apply to direct visits. Manual exceptions keep their usual precedence.
- The page guard reads preferences asynchronously at document startup. When either stricter mode is active, a native rule covers bundled public DNS suffixes. Chromium includes IPv4 initiators in this rule. Firefox registers them on demand. Chromium clears session rules on restart, and NETwarden restores the mode rule when its background worker starts. This lets Chromium block an eligible external redirect even when the first link is clicked before the page guard receives its settings. Hosts outside the bundled coverage need to register with the extension first, so an early navigation there can precede protection. From 0.1.16, enabled manual, imported and built-in network rules persist across browser restarts. They protect the first requests from restored tabs without waiting for the service worker or the page guard. Turning protection off globally removes these rules from future sessions. A site pause keeps the network rules active elsewhere.
- From 0.1.16, page-generated keyboard, context menu, drag and synthetic submit events receive no filtering verdict. For programmatic links and native form submissions without a user gesture, eligible HTTP and HTTPS requests are filtered by Chromium. A site can still observe a cancelled action when the page guard must enforce a stricter link mode or stop an unsafe password form. It can also observe the result of a real request.
- Browser-restricted pages and withheld site access limit in-page protection. Webmail recognition uses the page address. Link and network rules use destinations and request URLs. The YouTube player filter processes placement fields inside the tab. Host and URL lists can contain errors or miss new threats. Ads served through unrecognized endpoints and slots can still appear.
- Preferences and domain lists are stored in the local browser profile. External links and All links use a bundled list of public DNS suffixes. Where session registration is needed, the browser can retain a host suffix, an IPv6 literal or a single-label network name. Private tabs have separate session records that expire on tab closure. Blocklist only mode and turning protection off globally clear these identifiers. Imported filters are stored locally in the extension database. Importing an HTTPS source and its scheduled updates contact the exact address you chose, including its query string. Requests omit cookies and referrers and reject redirects. Source addresses are stored in the extension database. Page visits do not trigger reputation lookups.

To report a security issue privately, follow the [security policy](../SECURITY.md#report-a-vulnerability).
