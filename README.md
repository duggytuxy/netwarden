<picture>
  <source media="(prefers-color-scheme: dark)" srcset="branding/watchcat/banner-dark.svg">
  <img src="branding/watchcat/banner-light.svg" alt="NETwarden and its WatchCat mascot">
</picture>

# NETwarden

[![Plumber Score](https://score.getplumber.io/github.com/duggytuxy/netwarden.svg)](https://score.getplumber.io/github.com/duggytuxy/netwarden)
[![Plumber pipeline on main](https://github.com/duggytuxy/netwarden/actions/workflows/plumber.yml/badge.svg?branch=main)](https://github.com/duggytuxy/netwarden/actions/workflows/plumber.yml?query=branch%3Amain)
[![CI on main](https://github.com/duggytuxy/netwarden/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/duggytuxy/netwarden/actions/workflows/ci.yml?query=branch%3Amain)

NETwarden is an open-source mini firewall for Chrome and Chromium on desktop and Firefox on desktop and Android. The Chromium build supports Windows, Linux and macOS. It uses Manifest V3 to stop an external link before you leave your inbox, block known advertising and tracking requests, and reclaim space occupied by recognizable ads. Rules run locally. [Interface languages](#interface-languages)

<p>
  <a href="https://chromewebstore.google.com/detail/netwarden/epdidllhepjmfdcknneibamkhafmigjm"><img src="branding/chrome-web-store.png" alt="Install NETwarden from the Chrome Web Store" height="46"></a>
  <a href="https://addons.mozilla.org/firefox/addon/netwarden/"><img src="branding/firefox-add-ons.png" alt="NETwarden on Firefox Add-ons" height="46"></a>
</p>

When Google removed the original uBlock Origin from the Chrome Web Store as part of the Manifest V2 phase-out, I decided to build my own little tool. I wanted to stop a suspicious link before it took me out of my inbox. [Chrome's Manifest V2 timeline](https://developer.chrome.com/docs/extensions/develop/migrate/mv2-deprecation-timeline) · [uBlock Origin](https://github.com/gorhill/uBlock)

[User guide](docs/user-guide.md) · [Privacy policy](PRIVACY.md) · [Verify releases](docs/verify-releases.md) · [Development](docs/development.md)

## What's new in [NETwarden 0.2.7](https://github.com/duggytuxy/netwarden/releases/tag/v0.2.7)

- **Keep working in open tabs.** After an update, NETwarden reconnects to eligible pages without reloading them or discarding a draft. It checks manual blocks and site pauses. A manual block still takes priority over a pause.
- **See fewer empty spaces.** When every site allows visual filtering, NETwarden can hide common ad slots as a page starts loading. If a site is paused, allowlisted or set to Essential, it waits for the page's settings. It also recovers its styles when a site replaces them during navigation.
- **Recover Firefox settings.** On desktop and Android, Firefox can keep built-in filters in persistent rules when capacity permits. If Firefox refuses a filter, [open settings in a regular tab](docs/user-guide.md#if-firefox-cannot-apply-a-filter) to inspect your preferences, retry or turn off protection without deleting lists.
- **Check a restored backup.** NETwarden checks the installed rules before confirming a restore. After an interruption, check your saved settings and lists before you try again. [Backup and recovery](docs/user-guide.md#updates-and-configuration-transfer)

This update preserves your settings, exceptions and subscriptions. It requests no new browser permissions. Filtering can pause briefly while the browser replaces the extension. [What to check on open tabs](docs/user-guide.md#updating-with-pages-open)

[Download both editions](https://github.com/duggytuxy/netwarden/releases/tag/v0.2.7) or use the store buttons above. Each store reviews updates separately. Check the installed version in the popup.

### Previously in [NETwarden 0.2.6](https://github.com/duggytuxy/netwarden/releases/tag/v0.2.6)

- **Returning to a page.** If the browser restores a page from its back/forward cache and the settings reply is missing, NETwarden tries once more. A newer change to protection takes priority.
- **Firefox on desktop and Android.** The page can apply its settings while the toolbar counter updates. The counter still follows tab closures and changes to protection.
- **TV schedules.** On `www.programme-tv.net`, Balanced and Enhanced hide recognized ad spaces as the schedule changes. The last rows fill the available width when the sidebar is empty. The floating search invitation disappears only when the header provides a usable search link.

### Previously in [NETwarden 0.2.5](https://github.com/duggytuxy/netwarden/releases/tag/v0.2.5)

- Review [seven default subscriptions](#default-lists) before turning on protection. You can start offline by clearing one checkbox. In a regular window, **Count unique domains** shows how much your imported lists overlap without merging them.
- Balanced and Enhanced clear leftover advertisement labels on `whatsmyip.com` and reclaim unused banner and sidebar space on the TV guide.

### Previously in [NETwarden 0.2.4](https://github.com/duggytuxy/netwarden/releases/tag/v0.2.4)

- Open [Tab diagnostics](docs/user-guide.md#tab-diagnostics) to see which protections stopped an interaction. Chromium also shows recent matching rules and recognized public sources without counting the same request twice. Firefox omits network counts when it cannot distinguish a block from a cancellation.
- On Firefox for desktop and Android, [large lists](docs/development.md#large-lists-in-firefox) can use less memory when a parent domain already covers its children in the same rule. Destination previews reuse the list data briefly. The browser continues to block requests when that index is released.
- Layout filtering recovers when a supported video page replaces its player or styles during rapid navigation. Controls and consent choices stay available in the tested layouts.
- Temporary backup transfers expire after an hour. Settings show the origin of custom HTTPS lists without exposing private paths and queries. Keep exported backups private because they contain complete subscription addresses.

The update keeps existing preferences, site levels and lists. It adds no permissions and requires no browsing history. [Threat model](docs/threat-model.md) · [Verify the downloads](docs/verify-releases.md)

## Using NETwarden

When a network rule blocks a direct visit, Chromium keeps its own error page so you can open another address immediately. To see which rules matched, select the NETwarden toolbar icon in the affected tab and choose [Review block](docs/user-guide.md#navigation-warnings) when available. Reviewing the evidence does not retry the request.

On supported video sites, NETwarden blocks selected ad and tracking requests and hides recognized placements and dismissible ad blocker notices. [How layout filtering works](docs/user-guide.md#advertising-requests-and-page-layout)

NETwarden lets you [choose a protection level for each site](docs/user-guide.md#choose-a-site-level) and open [Tab diagnostics](docs/user-guide.md#tab-diagnostics) to see what the extension filtered. On supported browsers, NETwarden checks new built-in regular expressions before activating them. The Chromium toolbar popup adapts to the available width near the edge of the window. NETwarden [saves your settings automatically](docs/user-guide.md#automatic-saving). You can also [test a destination](docs/user-guide.md#test-a-destination) against your saved rules without opening the site. This update keeps your settings and lists and adds no browser permissions.

**NETwarden 0.2.1** expanded [Block by category](docs/user-guide.md#block-by-category) from 3 to 18 optional domain lists. New filters start off. Upgrading keeps existing subscriptions and requires no additional browser permissions. Review the [sources and coverage](#filter-lists-and-sources) before enabling a category.

**NETwarden 0.2.0** introduced optional [gambling, adult content and social media subscriptions](docs/user-guide.md#block-by-category) and a [Protection dashboard](docs/user-guide.md#protection-dashboard). Check a sample of installed rules, recent list checks and import capacity for one profile. Save a paired PDF and JSON snapshot for an audit. These metrics require no browser history. The [web filtering pilot](docs/web-filter-pilot.md) separates the working features from the proposed enterprise controls and comparison with a proxy.

**Version 0.1.21** added three optional protections. Check links for imitations of domains you trust, stop password forms that switch recipients after focus, and limit which sites can supply scripts. All three start off. Your settings, site pauses and lists stay in place. No new browser permissions are required.

[Preview the 0.2.7 toolbar](branding/watchcat/interface-preview.png) · [Set up the optional protections](docs/user-guide.md#optional-domain-form-and-script-protections) · [Pause a site](docs/user-guide.md#pause-one-site) · [Chrome, Chromium and Firefox downloads for 0.2.7](https://github.com/duggytuxy/netwarden/releases/tag/v0.2.7)

## Features at a glance

| Feature | What you can do with NETwarden |
| --- | --- |
| **Browser and platform support** | Use Chrome or Chromium 119 or later on desktop, or Firefox 153 or later on desktop or Android. In-page protection covers HTTP and HTTPS pages and frames where the extension has site access. |
| **WatchCat popup** | See the current hostname, filter mode, tab block count and installed version. Open settings or use **Turn off everywhere** for a global pause. Protection starts off. |
| **Automatic saving** | NETwarden saves mode, switch and preference changes immediately. To save a valid domain list or script profile, leave the field or press Ctrl+Enter (Cmd+Enter on macOS). Imports, backups and exports still have separate controls. |
| **Test a destination** | In a regular window, enter a domain or HTTP(S) address to see how the saved rules would handle a direct visit. The test runs locally on request. It skips redirects and click modes. A lack of matching blocks does not establish safety. |
| **Site protection** | Pause a site, use Essential to keep network rules without ad hiding, use Balanced for the usual behavior or use Enhanced for additional marked placements. The three link modes stay independent. |
| **Tab diagnostics** | Separate blocked interactions from estimated hidden placements. On Chromium, inspect HTTP(S) observations by reason, rule ID and recognized public source. A request counts once even when several lists match. Firefox omits ambiguous network counts. [Coverage of the nine protections and 18 categories](docs/user-guide.md#tab-diagnostics) |
| **Site pauses** | Select **Pause** on an accessible web page to pause that hostname and its subdomains. Only the selected tab reloads. Other sites stay protected and manual blocks still apply. Choose a filtering level to resume or manage up to 256 entries under **Allowed sites on pause**. |
| **Three navigation modes** | Choose **Blocklist only** (the default on a fresh installation) to read an article and follow its sources with your rules active, **External links** to keep webmail links from opening a different origin, or **All links** to read a document without following links even within the same site. Updates keep your existing mode. |
| **Link and form protection** | Check links, image maps, form destinations and buttons with explicit URLs, including newly inserted elements. Page-generated events that do not navigate receive no filtering verdict. The guard handles keyboard and middle-click activation, shows a blocked notice and suppresses context-menu and drag actions on blocked links. In **External links** mode, the browser also blocks eligible script-initiated top-level requests to third-party sites, including redirects. |
| **Manual domain rules** | Allow or block up to 256 hostnames per list, including their subdomains. A manual block wins over a manual allow. Manual rules take precedence over built-in filters, imported rules and the navigation mode. An allowed destination does not add a source to a script profile. Blocked domains and matching imported rules also apply to direct address-bar visits. Enabled manual, imported and built-in network rules protect the first requests from restored tabs after a browser restart. |
| **Additional protections** | Nine switches control the additional protections. Ad and tracker request blocking, misleading link blocking and cosmetic filtering start on. Unsafe password form blocking, WebSocket filtering, relative link protection, domain imitation checks, password destination checks and script source limits start off. |
| **Unsafe password forms** | Optionally stop a standard form from sending a password over HTTP or putting it in the URL through GET, even on HTTPS. NETwarden honors the submit button's destination and method and checks no field values. |
| **WebSocket connections** | Optionally apply manual and imported domain rules to new WS and WSS connections. Unlisted destinations remain available for chat, live updates and other real-time features. The switch works independently of ad and tracker request blocking. |
| **Relative link protection** | Prevent a page or embedded frame from using another host as the base for relative links, form actions and resources. The browser enforces the policy when the document loads. |
| **Misleading links and phishing** | Detect embedded sign-in credentials, official domains disguised inside another hostname, and selected Greek or Cyrillic lookalikes of Apple, GitHub, Google, Microsoft, Outlook, PayPal and Proton. An optional threat feed adds domains reported for phishing or malware. |
| **Navigation warnings** | Both editions can show an automatic warning for a deceptive link intercepted on a page. For an eligible network block in a regular Chromium tab, choose **Review block** from the toolbar to see the hostname and matching rules or lists. You can go back or, when available, accept the risk for one visit to the exact address. [How to read a warning](docs/user-guide.md#navigation-warnings) |
| **Webmail reminder** | Open the extension controls from a dismissible reminder on recognized Gmail, Outlook, Yahoo Mail, AOL Mail, Proton Mail and Fastmail pages. Confirm activation inside NETwarden. Recognition uses the mailbox address locally. Enabling protection applies your rules across accessible sites. |
| **Ad and tracker requests** | Block known ad delivery, analytics, tracking pixels and conversion requests before they load, plus recognized ad redirects and popunders on supported video sites. Built-in rules cover DoubleClick, Google Analytics, the Meta pixel and LinkedIn and Pinterest conversion tags. The same switch extends manual and imported rules to page resources. The built-in rules include 24 dedicated hosts for measurement, ad auctions and advertising ID matching. |
| **Cosmetic filtering** | **Hide ad spaces** collapses recognized ad slots and empty containers, including placements added after load. It recognizes AdSense, Google Publisher Tag, AMP, Ezoic, Revive, EthicalAds and other marked placements. It also checks for controls and embedded content before collapsing shared reservations. On Scribd, it hides identified bottom banners and promotions between pages while keeping reader controls visible. On supported video sites it also hides inline ads and pauses their autoplay. Allow the page host or turn off this switch to restore its layout. |
| **LinkedIn profiles** | With **Hide ad spaces** on, recognized sponsored slots at the top and bottom of the right column collapse when you open or switch profiles. This includes Spotlight and Work With Us cards. The profile cards between the slots stay visible. Network filtering also blocks the sponsored click redirect. |
| **YouTube player and tracking** | Remove recognized player ads and block dedicated ad delivery, impressions, streaming statistics and player event logging. The built-in rules allow playback and watch-time reports on the regular YouTube site so that YouTube can save progress when watch history is enabled. NETwarden blocks those reports on privacy-enhanced embed hosts. |
| **YouTube ad controls and layout** | With **Hide ad spaces**, activate the player's visible **Skip Ad** button when available. If the click fails, NETwarden can advance separately identified ad media. Collapse promoted home, search and recommendation cards, ad-only Shorts and companion slots, and hide shopping stickers. These features work without YouTube Premium. |
| **YouTube sponsor chapters** | Skip a creator-labeled sponsor or paid-promotion chapter once when its title matches the current chapter and the next timestamp supplies an end. NETwarden recognizes English, French, Italian and Spanish sponsor labels locally. You can rewind to watch the segment. |
| **Dailymotion** | Block known audience-measurement requests, collapse recognized display ads and companion banners, and use the embedded player's visible, enabled **Skip Ad** button. |
| **Vimeo** | Block known player analytics requests while keeping ordinary player configuration and media delivery accessible under the built-in rules. |
| **Twitch** | Block known ad delivery and telemetry requests and collapse recognized display ads. The built-in rules keep the GraphQL player API and video playlists accessible. |
| **Sponsor chapters on Dailymotion, Vimeo and Twitch** | Skip a labeled sponsor chapter once on supported recordings when the player supplies a seekable end confirmed by the following chapter. You can rewind to replay it. Unmarked sponsorships and ads stitched into live streams can still play. [Video filtering guide](docs/user-guide.md#dailymotion-vimeo-and-twitch) |
| **Filter sources and presets** | Review the seven default lists on first activation. Choose any of the twelve presets individually, use one of the 18 [category subscriptions](docs/user-guide.md#block-by-category), import a text file or subscribe to your own HTTPS source. Chromium can also link a local file for automatic updates. Firefox asks for additional permission before downloading a custom HTTPS source. [Filter lists and sources](#filter-lists-and-sources) |
| **Filter formats and capacity** | Import hostnames, hosts-file entries, supported Adblock-style domain rules, source-specific exceptions and exact HTTP(S) URLs with paths and queries. The parser honors whole-rule `$badfilter` cancellations. Each import accepts up to 32 MiB and one million entries, within the browser's available rule budget. Unsupported rules are counted as skipped. |
| **List updates and status** | NETwarden checks subscriptions about hourly, even with filtering off. Chromium also checks linked files. On Firefox, reselect a local file to refresh it. Manual and scheduled reimports that yield no effective rules keep the last working list. When a different local file has the same name, choose whether to keep both lists or replace the original. Inspect rule counts, last check, last update and errors. Reconnect a file or remove a source. Private windows support one-time file imports and removal of ordinary lists. Manage category switches in a regular window. |
| **Unique domains** | With at least two lists containing domains, select **Count unique domains** in a regular settings window. The count compares exact stored names locally and reports repeated entries separately. It stops above one million entries or 32 MiB of ASCII hostname data. [How to read the count](docs/user-guide.md#count-unique-domains) |
| **Per-tab block counter** | The badge and popup count blocked page interactions. Chromium also counts observable network blocks that match the active rules. Counts survive page reloads, show **1000+** above 1,000 and reset when the tab closes, the browser restarts or protection is turned off globally. |
| **Automatic blocklist** | On Chromium, inspect up to 5,000 automatically blocked hostnames with the reason and expiry. Entries expire 24 hours after their first block. Browse or clear the cache in settings. Private browsing is excluded from this history. |
| **Domain imitations** | Block selected visual imitations and embedded protected names on links and forms. A simple spelling similarity is advisory. Add up to 32 protected domains. |
| **Password destinations** | Check for a changed form recipient after password focus, including changes between HTTPS origins, without reading field values. |
| **Script sources** | Limit HTTP(S) script requests by initiating domain on up to 16 sites. Preview script hosts in a regular tab and review each one before adding it. |
| **Web filtering metrics** | Check up to three imported rules in the browser when protection is on, the share of HTTPS rules from recently checked sources, update errors, exceptions and import capacity used. The dashboard reads no browsing history. |
| **Audit exports** | Save local JSON and PDF files for initial, surveillance or recertification audits. The report links measurements to ISO/IEC 27001:2022 and NIS2 references and shows the SHA-256 digest of the JSON. It is unsigned and covers only one profile. |
| **Backup and restore** | Export preferences, manual domains, paused sites, imported rules and subscription addresses to a `.netwarden` file. A backup containing a named default subscription uses format 8 and requires 0.2.5 or later. NETwarden 0.2.7 also reads formats 1 through 7. Otherwise, backups containing Essential or Enhanced overrides require 0.2.2 or later. Domain and script profiles alone require 0.1.21 or later. Backups with site pauses alone require 0.1.20 or later. Restoring replaces settings and lists. New or changed HTTPS subscriptions can be kept offline or approved after reviewing their origins. Linked files in Chromium need fresh permission. Subscription URLs in backups can contain private tokens. |
| **Updates with open tabs** | On installation or update, NETwarden restores its link guard without reloading accessible pages, so an unsent draft and its selection stay in place. Unpacked Chromium updates retain settings and lists when you keep the original folder path. |
| **Language and appearance** | Follow the browser language or choose a language in settings. The popup, settings and notices support light, dark and system themes. Settings include links to the GitHub project and the PayPal donation page. |
| **Privacy and local processing** | Use the built-in rules offline and without an account. Settings and imported lists stay in the browser profile. Closing a private tab clears the navigation identifiers associated with it. Page visits trigger no remote reputation lookup. HTTPS list downloads contact the provider you choose, omit cookies and referrers, and reject redirects. |
| **Resource use** | Chromium applies network rules while the Manifest V3 background worker sleeps. In three paired runs with NETwarden 0.1.9 on Linux with Chromium 158, one tab and 224,076 domain entries, median extra browser memory (PSS) was **24.6 MiB at idle**. Loading ten local pages with ten images each added **17 ms of CPU time per page** and **60.7 MiB of PSS** just after the last load. |
| **Installation and release verification** | For Chromium, use the Chrome Web Store, the unpacked ZIP, or the signed CRX on supported Linux installations. The GitHub release provides SHA-256 checksums and OpenPGP signatures for its downloads. Desktop and Android share one Firefox package in the same GitHub release. The source is available under the MIT License. [Desktop Firefox](#desktop-firefox) · [Firefox for Android](#firefox-for-android) · [Verify releases](docs/verify-releases.md) |

## Filter lists and sources

### Default lists

On a fresh 0.2.7 installation in a regular window, **7 HTTPS lists with automatic updates** is checked in the popup and settings. Opening either screen downloads nothing. Leave the box checked when turning on protection to queue these subscriptions, or clear it to start with the built-in rules alone. Existing profiles keep their current lists.

| List | What it covers | Publisher or maintainer | HTTPS source |
| --- | --- | --- | --- |
| EasyList | Advertising domains | [EasyList](https://easylist.to/) | [EasyList](https://easylist.to/easylist/easylist.txt) |
| EasyPrivacy | Tracking domains | [EasyList](https://easylist.to/) | [EasyPrivacy](https://easylist.to/easylist/easyprivacy.txt) |
| Peter Lowe | Advertising and tracking hosts | [Peter Lowe](https://pgl.yoyo.org/adservers/) | [Hosts file](https://pgl.yoyo.org/adservers/serverlist.php?hostformat=hosts&showintro=0&mimetype=plaintext) |
| uBlock filters | Advertising and tracking domains, with source-specific fixes | [uBlock Origin uAssets](https://github.com/uBlockOrigin/uAssets) | [Quick fixes](https://ublockorigin.github.io/uAssets/filters/quick-fixes.min.txt) · [Unbreak](https://ublockorigin.github.io/uAssets/filters/unbreak.min.txt) · [Filters](https://ublockorigin.github.io/uAssets/filters/filters.min.txt) · [Privacy](https://ublockorigin.github.io/uAssets/filters/privacy.min.txt) · [uBOL filters](https://ublockorigin.github.io/uAssets/filters/ubol-filters.txt) |
| uBlock filters - Badware risks | Domains flagged for harmful software | [uBlock Origin uAssets](https://github.com/uBlockOrigin/uAssets) | [Badware risks](https://ublockorigin.github.io/uAssets/filters/badware.min.txt) |
| Malicious URL Blocklist (URLhaus) | Hosts associated with malware distribution | [URLhaus](https://urlhaus.abuse.ch/) via [Malware Filter](https://gitlab.com/malware-filter) | [Hosts file](https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-hosts.txt) |
| AdGuard French (FR, BE, CA) | Advertising domains on French-language sites | [AdGuard FiltersRegistry](https://github.com/AdguardTeam/FiltersRegistry) | [French filter](https://raw.githubusercontent.com/AdguardTeam/FiltersRegistry/master/filters/filter_16_French/filter.txt) |

**uBlock filters** combines five fixed files into one subscription. **Badware risks** stays separate. NETwarden imports supported domain rules and exceptions from these browser filters. It skips cosmetic rules, scriptlets and unsupported conditions. [Supported formats](docs/user-guide.md#import-a-text-list)

Under **Settings → Imported filter lists**, choose **Add default lists** to add only missing subscriptions, or select a single preset and choose **Import list**. **Remove** stops that subscription's checks. It stays removed when you restart or turn protection back on. Each subscription keeps its own rules and exceptions.

Your browser contacts the providers when you subscribe and about once an hour thereafter, even with filtering off. [What providers receive](PRIVACY.md#when-your-browser-contacts-another-service)

The following five general presets and all 18 [category switches](#category-subscriptions) remain optional. Each category switch starts a separate HTTPS subscription when you turn it on.

### General presets

| List | What it covers | Maintainer or origin | Download or local rules |
| --- | --- | --- | --- |
| HaGeZi Multi PRO | Ads, trackers, telemetry and known malicious domains | [hagezi/dns-blocklists](https://github.com/hagezi/dns-blocklists) | [PRO domain list](https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/pro-onlydomains.txt) |
| HaGeZi Threat Intelligence mini | Domains reported for phishing, malware and other threats | [hagezi/dns-blocklists](https://github.com/hagezi/dns-blocklists) | [Threat Intelligence mini domain list](https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/tif.mini-onlydomains.txt) |
| AdGuard DNS filter | Advertising and tracking domains, with source-specific exceptions | [AdguardTeam/AdGuardSDNSFilter](https://github.com/AdguardTeam/AdGuardSDNSFilter) | [DNS filter file](https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt) |
| oisd big | Advertising, tracking, phishing and malware domains | [sjhgvr/oisd](https://github.com/sjhgvr/oisd) · [oisd list descriptions](https://oisd.nl/setup) | [Adblock-format list](https://big.oisd.nl/) |
| StevenBlack Unified Hosts | The base adware and malware list, without optional content categories | [StevenBlack/hosts](https://github.com/StevenBlack/hosts) | [Unified hosts file](https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts) |

### Category subscriptions

| Category | What it covers | Publisher or mirror | Direct list |
| --- | --- | --- | --- |
| Gambling | Gambling and betting domains | [StevenBlack/hosts](https://github.com/StevenBlack/hosts/tree/master/alternates/gambling-only) | [Standalone hosts file](https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/gambling-only/hosts) |
| Adult content | Adult content domains | [StevenBlack/hosts](https://github.com/StevenBlack/hosts/tree/master/alternates/porn-only) | [Standalone hosts file](https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/porn-only/hosts) |
| Social media | Social networks and related services, including some sign-in services | [StevenBlack/hosts](https://github.com/StevenBlack/hosts/tree/master/alternates/social-only) | [Standalone hosts file](https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/social-only/hosts) |
| Online games | Online games and game distribution platforms | [UT1 via olbat](https://github.com/olbat/ut1-blacklists) | [games](https://raw.githubusercontent.com/olbat/ut1-blacklists/master/blacklists/games/domains) |
| Audio and video streaming | Audio, video and streaming services | [UT1 via olbat](https://github.com/olbat/ut1-blacklists) | [audio-video](https://raw.githubusercontent.com/olbat/ut1-blacklists/master/blacklists/audio-video/domains) |
| Dating | Dating and matchmaking services | [UT1 via olbat](https://github.com/olbat/ut1-blacklists) | [dating](https://raw.githubusercontent.com/olbat/ut1-blacklists/master/blacklists/dating/domains) |
| Phishing | Sites reported for phishing and other online fraud, with a focus on Poland | [CERT Polska](https://cert.pl/lista-ostrzezen/) | [domains](https://hole.cert.pl/domains/v2/domains.txt) |
| Malware and unwanted software | Malware, unwanted programs, hijackers and some remote support services | [ShadowWhisperer](https://github.com/ShadowWhisperer/BlockLists) | [Malware](https://raw.githubusercontent.com/ShadowWhisperer/BlockLists/master/Lists/Malware) |
| Scams and fake shops | Reported scams, fake shops and deceptive sites | [HaGeZi](https://github.com/hagezi/dns-blocklists) | [fake](https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/fake-onlydomains.txt) |
| Cryptojacking | Domains associated with mining that uses visitors’ resources | [UT1 via olbat](https://github.com/olbat/ut1-blacklists) | [cryptojacking](https://raw.githubusercontent.com/olbat/ut1-blacklists/master/blacklists/cryptojacking/domains) |
| Stalkerware vendors | Sites offering monitoring or spying software | [UT1 via olbat](https://github.com/olbat/ut1-blacklists) | [stalkerware](https://raw.githubusercontent.com/olbat/ut1-blacklists/master/blacklists/stalkerware/domains) |
| Pop-up ads | Advertising domains associated with pop-ups and pop-unders | [HaGeZi](https://github.com/hagezi/dns-blocklists) | [popupads](https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/popupads-onlydomains.txt) |
| VPN and proxy sites | Web domains of VPN and proxy providers | [ShadowWhisperer](https://github.com/ShadowWhisperer/BlockLists) | [Tunnels](https://raw.githubusercontent.com/ShadowWhisperer/BlockLists/master/Lists/Tunnels) |
| Remote access | Remote desktop and support services | [UT1 via olbat](https://github.com/olbat/ut1-blacklists) | [remote-control](https://raw.githubusercontent.com/olbat/ut1-blacklists/master/blacklists/remote-control/domains) |
| File hosting | File and media hosting sites, including legitimate sharing services | [UT1 via olbat](https://github.com/olbat/ut1-blacklists) | [filehosting](https://raw.githubusercontent.com/olbat/ut1-blacklists/master/blacklists/filehosting/domains) |
| AI services | Language models and generative media services | [ShadowWhisperer](https://github.com/ShadowWhisperer/BlockLists) | [AI](https://raw.githubusercontent.com/ShadowWhisperer/BlockLists/master/Lists/AI) |
| URL shorteners | Short links, including legitimate shared links | [HaGeZi](https://github.com/hagezi/dns-blocklists) | [urlshortener](https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/urlshortener-onlydomains.txt) |
| Piracy sites | Sites classified by the publisher for unauthorized distribution of copyrighted content | [HaGeZi](https://github.com/hagezi/dns-blocklists) | [anti.piracy](https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/anti.piracy-onlydomains.txt) |

The table follows the order of the three groups in settings. The lists match domains and subdomains. A match reflects a publisher’s classification. A shared host can affect sign-in, embedded content or support tools. Lists overlap, so removing one may leave a block in place. Blocking provider websites cannot disable a VPN application or inspect its tunnel. A successful download establishes when the browser checked a source. The publisher or mirror may still serve old or inaccurate entries.

**Sources and licensing.** The browser downloads the data separately from the extension. Review the terms of [StevenBlack and its upstream sources](https://github.com/StevenBlack/hosts#sources-of-hosts-data-unified-in-this-variant), [CERT Polska](https://cert.pl/lista-ostrzezen/), [ShadowWhisperer (Unlicense)](https://github.com/ShadowWhisperer/BlockLists/blob/master/LICENSE) and [HaGeZi (GPL-3.0)](https://github.com/hagezi/dns-blocklists/blob/main/LICENSE). [Université Toulouse Capitole](https://dsi.ut-capitole.fr/blacklists/) provides the UT1 classification, maintained by Fabrice Prigent and distributed through [olbat’s mirror](https://github.com/olbat/ut1-blacklists) under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Category maintenance varies. Listing these sources implies no endorsement.

### Built-in and user-defined rules

| Source | What it covers | Maintainer or origin | Rules or instructions |
| --- | --- | --- | --- |
| Built-in ad and tracker rules | Known ad delivery, conversion and tracking endpoints, including video player analytics | NETwarden, packaged with the extension | [Network rules](extension/protection-rules.js) |
| Built-in misleading-host rules | Embedded brand domains and selected lookalikes | NETwarden, packaged with the extension | [Hostname checks](extension/threats.js) |
| Built-in cosmetic and player rules | Recognized display slots, player ad controls and explicitly labeled sponsor chapters on supported video sites | NETwarden, packaged with the extension | [Cosmetic filters and sponsor labels](extension/cosmetic.js) · [YouTube player filters](extension/youtube-player-data.js) |
| Allowed domains and blocked domains | Your exceptions and blocks for hostnames and their subdomains | You, in Firewall settings | [Manual rule priority](docs/user-guide.md#choose-what-to-block) |
| Automatic blocklist | Hostnames recorded after eligible Chromium network blocks, with a 24-hour expiry | NETwarden, in your browser profile | [Automatic blocklist](docs/user-guide.md#automatic-blocklist) |
| Custom lists | One-time text files and direct HTTPS subscriptions on both browsers, plus linked local files on Chromium | The file or publisher you select | [Supported formats and import options](docs/user-guide.md#import-a-text-list) |

## Interface languages

Version 0.1.10 added Polish, German, Dutch and Portuguese, bringing the interface to eight languages. The toolbar popup, settings, block notices and webmail reminder use the same language.

| Language | Name in settings | Example browser locales | Available since |
| --- | --- | --- | --- |
| English | English | `en-US`, `en-GB` | 0.1.9 |
| French | Français | `fr-FR`, `fr-BE`, `fr-CA` | 0.1.9 |
| Italian | Italiano | `it-IT`, `it-CH` | 0.1.9 |
| Spanish | Español | `es-ES`, `es-MX` | 0.1.9 |
| Polish | Polski | `pl-PL` | 0.1.10 |
| German | Deutsch | `de-DE`, `de-AT`, `de-CH` | 0.1.10 |
| Dutch | Nederlands | `nl-NL`, `nl-BE` | 0.1.10 |
| Portuguese | Português | `pt-PT`, `pt-BR` | 0.1.10 |

Choose **Browser language** to follow the browser automatically, or select a language under **Settings → Preferences → Interface language**. Regional variants share the same interface translation. Portuguese uses European Portuguese wording in the extension.

## Install from the Chrome Web Store

Open the official listing in desktop Chrome, select **Add to Chrome**, and confirm **Add extension**. Open the browser's Extensions menu and pin NETwarden to use WatchCat from the toolbar. Chrome manages updates after Google publishes each version. Check **Details → Version** on the listing to see which version the Store offers. [NETwarden on the Chrome Web Store](https://chromewebstore.google.com/detail/netwarden/epdidllhepjmfdcknneibamkhafmigjm)

## Desktop Firefox

Check Firefox Add-ons for the latest Mozilla-signed version for desktop Firefox 153 or later. The GitHub ZIP is for temporary testing through `about:debugging`. [Firefox Add-ons listing](https://addons.mozilla.org/firefox/addon/netwarden/) · [Published Firefox packages](https://github.com/duggytuxy/netwarden/releases/latest)

The Firefox edition uses the same link rules, offline filter lists and eight interface languages. It starts with protection off and **Blocklist only** selected. To test `dist/netwarden-0.2.7-firefox.zip` locally, follow the [Firefox build instructions](docs/development.md). For differences in blocked-request reporting, file imports and subscription permissions, see the [Firefox user guide](docs/user-guide.md#desktop-firefox).

## Firefox for Android

Use Firefox for Android 153 or later. Check [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/netwarden/) for the latest Mozilla-signed version available on Android. Desktop and Android share the same Firefox ZIP, add-on ID and permissions. The GitHub ZIP is for development and temporary testing.

On Firefox 162.0 in an Android 14 emulator, I tested NETwarden 0.2.4 with 100,001 domain entries and 1,000 exceptions. I checked ordinary and trailing-dot names, manual blocks, removal and restoration. Across two 0.2.4 builds, all 208 test previews returned the expected decision without contacting the destination. [Repeat the Android checks](docs/development.md#test-firefox-for-android) · [Mobile controls](docs/user-guide.md#firefox-for-android)

In the 0.1.20 test on an Android 14 emulator with Firefox 158.0.2, a site pause let a test request through on one site while it remained blocked in another tab. The same test also confirmed local list import and backup restoration.

## Install the Chromium ZIP on Windows, Linux or macOS

1. Use Chrome or Chromium 119 or later. Use the Chromium ZIP from [the latest release](https://github.com/duggytuxy/netwarden/releases/latest) or [build](docs/development.md#test-and-package) `dist/netwarden-0.2.7.zip` for local testing.
2. Extract its contents to a folder you can leave in place, such as `NETwarden` in your Documents folder. Open that folder and check that it contains `manifest.json`.
3. Open `chrome://extensions`, turn on **Developer mode**, select **Load unpacked**, then choose the folder containing `manifest.json`. If you downloaded GitHub's source archive or cloned this repository, that folder is named `extension`.
4. Pin NETwarden from the browser's Extensions menu so you can open WatchCat from the toolbar. [Chrome installation guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)

## Install the signed CRX on Linux

These steps use Chromium on Fedora. If you already use an unpacked copy, [export its configuration](docs/user-guide.md#updates-and-configuration-transfer) before switching.

1. Download the signed Linux CRX from [the latest release](https://github.com/duggytuxy/netwarden/releases/latest). Move it to a permanent folder and note its absolute path.
2. Open `chrome://version` and find **Profile Path**. The parent of that profile folder is the user data directory, normally `~/.config/chromium` on Fedora. Other Linux builds may use a system-wide folder for [external extensions](https://developer.chrome.com/docs/extensions/how-to/distribute/install-extensions). Inside the user data directory, create a folder named `External Extensions` if needed.
3. Save the JSON below as `<extension-id>.json` in that folder. For the official signed CRX, use `cabfdgebfbmllpfkbnjebfggmgidngkp.json` and set both the file path and version to match your download. For a disposable test key, use the ID printed by the signer. The example below uses the official 0.2.7 package.

   ```json
   {
     "external_crx": "/absolute/path/to/netwarden-0.2.7.crx",
     "external_version": "0.2.7"
   }
   ```

4. Quit Chromium completely and reopen it. Open `chrome://extensions` and confirm that NETwarden shows the version you installed. Pin WatchCat from the Extensions menu.

## Usage

On a fresh installation, WatchCat starts with protection off and **Blocklist only** selected. Open WatchCat on a web page and review the [default list choice](#default-lists) before selecting **Turn on globally**. Ordinary links open while your blocklists and enabled protections apply. Updates retain your current mode and protection state, including **External links** if you kept the previous default.

To block links from your inbox to other websites, open the gear and choose **External links**. To pause only the displayed site and its subdomains, select **Pause**. Select **Balanced** on that site to remove the pause. **Turn off everywhere** suspends protection across all sites. Your preferences and imported lists are kept. [Filter modes and examples](docs/user-guide.md#choose-what-to-block)

## Support NETwarden

[Donate via PayPal](https://www.paypal.com/donate/?hosted_button_id=MHZQVBNAVDEDE)
