# Web filtering pilot for NETwarden 0.2.15

This pilot covers the Chromium and Firefox targets. Keep the experimental Ladybird package out of managed deployments and compliance evidence.

**Decision to make.** Can a managed browser enforce a named set of web access rules as reliably as the organization's current proxy, with less delay and acceptable operational risk? A successful pilot could move those decisions to the browser. The organization would still need a separate control for any required function outside that scope.

This pilot plan compares NETwarden 0.2.15 against [v0.2.0](https://github.com/duggytuxy/netwarden/tree/v0.2.0). The baseline introduced three category subscriptions, a [local dashboard](user-guide.md#protection-dashboard), a bounded browser rule sample and paired JSON and PDF exports. Version 0.2.1 expanded the set to [18 optional category subscriptions](user-guide.md#block-by-category). [Version 0.2.2](https://github.com/duggytuxy/netwarden/tree/v0.2.2) added [site levels](user-guide.md#choose-a-site-level), [tab diagnostics](user-guide.md#tab-diagnostics) and a [local destination test](user-guide.md#test-a-destination). For 0.2.10, include a [rapid navigation test](development.md#test-and-package). Record the original block and the outcome of the next allowed visit separately. In a separate Chromium run, choose [Review block](user-guide.md#navigation-warnings) from the toolbar and verify that viewing the evidence makes no request to the blocked destination. Record the selected level for each workload. A visual estimate or simulated visit cannot establish that the browser blocked a network request. The proposed managed controls, fleet reporting, proxy comparison and performance targets below remain future work. No proxy equivalence or certification has been established.

## Optional destination restriction trial

Use 0.2.13 as the immediate baseline for this feature. Alternate runs with 0.2.14 off, on without a profile and on with a matching profile. Match the lists, settings and hardware. Reconcile synthetic HTTP(S) server receipts by token and method. Count only channels with a positive control. Report unexpected arrivals over expected refusals and missing arrivals over expected permits separately. Check frames, redirects, site pauses, manual blocks, import limits, older backups and input isolation. Measure frame intervals, request latency and memory under equivalent loads. A configured profile count is not evidence that a transfer was prevented.

## Define the boundary first

Pick a specific business workflow, such as a managed customer support browser that opens webmail and a ticket system. List the required destinations, external script providers, identity provider, file transfers, WebSockets and known third parties. Record the proxy's actual rules and exceptions for that group. Include a normal login, a token refresh, a document upload and a call to a third-party application. Agree which controls are mandatory before selecting a product.

The controlled unit is one browser profile with the extension enabled, the required site access and a known policy. A machine may have several profiles. A fresh NETwarden installation starts with protection off. Installation alone proves nothing about enforcement. An endpoint management system must establish which profiles are in scope and whether users can disable the extension, revoke required access or use another browser.

ANSSI [recommendations R28 to R30](https://messervices.cyber.gouv.fr/documents-guides/anssi-guide-passerelle_internet_securisee-v3.pdf#page=36) distinguish browser management from an explicit proxy and independent controls against direct Internet access. Where the security policy requires an explicit relay, keep it. A browser extension does not relay traffic or enforce the workstation's routes.

## What the starting version can do

| Component | Available in 0.2.0 | Consequence for the pilot |
| --- | --- | --- |
| [Native request rules](../extension/background.js) | Manual blocks and allows, site pauses, imported domains and exact URLs, advertising and tracking filters, optional script profiles, new WebSocket connections and relative link protection | A global pause currently disables filtering. Subresource coverage for manual and imported HTTP rules depends on the ad and tracker switch. Separate mandatory policy from both controls before a managed trial. |
| [Page checks](../extension/content.js) | Link and form checks, deceptive names, unsafe password forms and changes in the recipient after password focus | Use as extra context on accessible pages. These checks do not cover every navigation or arbitrary script submission. A password destination check does not read the field value. |
| [List compiler](../extension/import-rules.js) and [refresh logic](../extension/feed-refresh.js) | Local files and HTTPS lists, grouped domains, source-specific exceptions and retained prior data on update failure | One rule can represent up to 4,096 domain entries. Each exact URL uses a rule. Separate list entries, skipped lines, compiled rules, installed rules and actual traffic. |
| [Warnings](../extension/warning-broker.js) and [counters](../extension/block-count.js) | On-demand review of eligible Chromium network blocks, automatic warnings for deceptive clicks, single-visit exceptions and a capped per-tab counter | Chromium client errors may involve another blocker. Firefox can report an ordinary cancellation identically to a network block. WebSocket activity is outside the Chromium HTTP error counter. The badge cannot serve as an audit log. See [security boundaries](../SECURITY.md). |

### Validate categories separately

Record which categories the policy requires, which subscriptions are active and which had successful checks. The dashboard’s category count includes matching manually added and restored subscriptions. It does not identify the approved set or eliminate overlaps. Check sources individually against the approved inventory. Record the publisher’s revision separately if available. Mark it unknown if the publisher provides no revision.

For each category, divide correctly blocked test destinations by all expected blocks, and unexpected denials by all expected allows. Use synthetic destinations and an isolated test origin. Include a shared sign-in service, overlapping lists, a narrow exception and one unrelated host. Record missing results separately and retain the test plan with the PDF and JSON. A browser block on a VPN provider’s website says nothing about a separate VPN client.

## Delivery priorities

P0 is the minimum for a controlled comparison. P1 extends coverage after the first business workflow passes. P2 requires separate operational decisions, owners and privacy review. Each row describes a proposal, including where existing controls need to change.

### P0. Make a policy enforceable and explainable

| Capability | Proposed behavior | Acceptance evidence |
| --- | --- | --- |
| Managed baseline | Assign a versioned policy to a group of profiles. Lock only required controls. Clearly distinguish personal protection, managed enforcement, missing policy and degraded service. | An ordinary user cannot turn off a mandatory rule through a site pause, global toggle, warning, import, backup restore or alternative UI. |
| Destination policy | Support exact host, explicitly scoped subdomains, scheme, port, exact URL and bounded path prefixes where the target engine can enforce them. Offer an approved-destinations-only mode for dedicated profiles. | Check lookalike names, sibling domains, shared hosting, redirects and direct address-bar visits. Verify business dependencies separately. |
| Category and threat lists | Separate phishing, malware delivery, known command and control destinations, advertising, tracking and locally defined business categories. Track publisher, scope, revision, age, license and exception ownership. | Use labeled test cases. A mixed-purpose list hit alone is insufficient to classify a visit as malicious. Show unknown categories explicitly. |
| Outbound requests | Allow approved receiving services per initiating site. Restrict HTTP write methods, form destinations, script and frame loads, beacons and new WS or WSS connections where supported. | Exercise allowed and denied paths with synthetic data. A blocked request must never reach the test origin. A method restriction cannot identify sensitive content. |
| Exceptions | Block mandatory denials without a continue button. Keep a narrow, reviewed exception tied to one policy clause, owner, purpose and expiry. | Confirm no broader allow rule appears, expired approvals are removed, and manual user blocks still apply. |
| Diagnostics and change control | Show policy revision, matched reason, scope, action, list freshness and any unsupported conditions. Simulate a proposed policy on a local corpus and show its changes before deployment. | Reconcile the expected and installed native rules. A simulated match or a warning is recorded separately from an observed block. |

### P1. Extend coverage by business need

| Capability | Proposed behavior and limits |
| --- | --- |
| Web applications and file transfers | Constrain approved SaaS destinations by application and business role. Restrict identifiable upload and download routes before requests leave the browser. Test signed URLs, federated login, multipart and resumable uploads. A shared host can serve both personal and business accounts. Reliable tenant checks require a supported tenant control. |
| Downloads | Offer destination and path restrictions for known file delivery services. Treat a filename or MIME type as a hint. Keep file detonation, quarantine, archive inspection and malware verdicts with an endpoint or gateway service. |
| Browser hardening | Offer HTTPS upgrades for tested destinations with an explicit legacy exception process. Reuse site script profiles and existing base URI protection. Evaluate per-site referrer restrictions, SafeSearch and restricted video modes only where the provider documents enforcement. Test sign-in, embeds and playback. |
| Privacy and tracking | Separate optional cosmetic suppression, tracker filtering, third-party resource policy and safe removal of known tracking parameters. Exclude signed links and authentication flows from rewriting. Leave cookie isolation and private mode controls to the browser where available. |
| Groups and schedules | Apply role-specific policy selected by the administrator. Use schedules only for noncritical changes unless a separate service can guarantee expiry. Show the effective time zone and how clock changes, sleep and offline startup affect the result. |
| User support | Explain the precise reason for denial and the rule owner. Offer a manual exception request containing a rule reference and justification. Never auto-send a URL, page content or user identity. Test keyboard navigation, small screens and all supported locales. |

### P2. Integrate with operations

- **Fleet management.** Bring group assignment, forced installation, version inventory and device health from existing device management. Use a staged rollout with a test group, a limited production group and an explicit rollback owner.
- **Security operations.** Start with reviewed aggregate exports. Before collecting anything centrally, document the security purpose, inform affected people, involve the data protection officer as applicable and prohibit employee scoring. If central reporting is necessary, specify authentication, transport, access controls, retention, deletion, delivery acknowledgments and reporting gaps before building a collector. Integrate with the organization's security monitoring system only after approval.
- **Hybrid routing.** Retain a gateway for mandatory proxy authentication, fixed egress addresses, caching, network bandwidth quotas, routing, non-browser clients, device-wide DNS controls and independent audit records. Keep content inspection, data loss prevention, malware scanning and browser isolation with dedicated services where required. No proxy configuration permission or local TLS interception is needed for the browser filtering pilot.

## Proposed implementation

### 1. Accept policy data through a trusted channel

Use read-only administrator configuration to select a profile and identify the policy authority. Ship all executable logic inside the extension. Accept a bounded data format with a schema version, policy identifier, revision, validity interval, target profiles, minimum engine capabilities, rules, exception references and content digests. Reject unknown required fields, ambiguous duplicate entries, unsafe schemes, unbounded expressions and unsupported mandatory conditions. For distributed files, verify the signature against a provisioned trust anchor, check freshness and prevent replay. Document key rotation and a separately authorized rollback using a newer revision.

Keep settings from pages, personal backups and subscribed lists outside this trust boundary. A publisher may add entries to its approved category and exceptions to its own entries only. Never let a list grant administrative access or introduce executable code. See [Chrome's remote code guidance](https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code) and [Mozilla's add-on policies](https://extensionworkshop.com/documentation/publish/add-on-policies/).

| Target | Policy distribution and limits |
| --- | --- |
| Chrome and Chromium desktop 119+ | Declare a [managed schema](https://developer.chrome.com/docs/extensions/reference/manifest/storage), restrict [managed storage access](https://developer.chrome.com/docs/extensions/reference/api/storage) to trusted contexts and validate the policy in the background worker. Test actual support on each Chromium distribution. Chrome 119 shares a 5,000-rule budget between dynamic and session rules. |
| Firefox desktop 153+ | Validate policy in the extension and read it again after restarting Firefox. Account for the [managed storage refresh behavior](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/storage/managed). Verify against the packaged Firefox adapter. |
| Firefox for Android 153+ | [Managed storage is unsupported](https://github.com/mdn/browser-compat-data/blob/main/webextensions/api/storage.json#L623-L641). Test local filtering and a manually imported signed profile separately. A signature identifies the publisher. It cannot force installation or prevent removal. If mandatory management is required, record the gap and retain external enforcement. |

### 2. Compile once per policy change

1. Normalize domains to canonical ASCII, handle trailing dots and default ports consistently and compare complete domain labels. Treat a host and its subdomains as distinct scopes. Reject public suffixes as blanket trust grants. Preserve path case and encoded delimiters. Never silently broaden a rule to make it fit.
2. Build an ordered set of typed conditions and produce an explanation for each rule. Scope an approved administrative exception to its own clause before combining clauses. An independent mandatory denial always wins. Then preserve the personal rule semantics, including manual blocks, explicit pauses and list-specific exceptions. A user exception must never cancel an unrelated denial.
3. Translate conditions into supported [native request rules](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest). Give conflicting actions distinct priorities. [Firefox's ordering](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/declarativeNetRequest) can differ for ties. Reject conflicts that cannot be represented. Keep HTTP method constraints separate from [non-HTTP requests](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/declarativeNetRequest/RuleCondition).
4. Reserve capacity for mandatory protection, existing user policy, temporary rules and updates. Compare costs against both actual browser quotas and the application's conservative import budget. Warn at a proposed 80% of usable import capacity. Reject an oversized mandatory update as a unit and keep the last valid policy. Expose any skipped optional entry count.
5. Apply durable changes in a single dynamic rule update when possible. A dynamic update does not atomically update session rules, static rulesets or local storage. Stage a pending revision, preserve the old policy, read back effective rule sets and commit only after verification. Reconcile interrupted transitions on startup. If no valid baseline exists, show a degraded state and require an independent control for mandatory access.

### 3. Keep the browsing path small

Use the browser's native engine for network decisions even when the background worker sleeps. Avoid per-request remote lookups, synchronous storage, full page scans and a second JavaScript pass over every successful request. Limit page checks to the interactions that need document context. Batch aggregate writes, cap queues, disclose dropped observations and render detailed metrics on demand.

Check initiator and destination separately. An embedded frame can initiate a request independently of its parent. A page may be outside the permitted host scope. Chrome's [network rules](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest) cannot filter a response constructed by a service worker or retrieved by it from CacheStorage. A condition on response headers occurs too late to keep an upload from reaching the server. [WebSocket interception](https://developer.chrome.com/docs/extensions/reference/api/webRequest) concerns the handshake. It does not inspect messages or close established connections. Validate each browser independently.

### 4. Protect the evidence

Restrict dashboard messages to the packaged page and validate their shape and origin in the background context. Treat every displayed label and imported value as untrusted text. Exclude private activity, browsing history, URLs, credentials, subscription tokens, form values and personal identifiers from aggregate reporting. Never infer a user's identity from a page. An exported JSON snapshot is a local observation that can be edited. It does not establish fleet coverage or tamper resistance.

| Risk to review | Required check |
| --- | --- |
| [Incorrect authorization, CWE-863](https://cwe.mitre.org/data/definitions/863.html) | Verify administrative precedence across every mutation path, including restore, global pause and one-visit permissions. |
| [Data authenticity, CWE-345](https://cwe.mitre.org/data/definitions/345.html) | Reject a modified, stale or incorrectly scoped package. Distinguish signed policy from an unsigned report. |
| [Sensitive information in logs, CWE-532](https://cwe.mitre.org/data/definitions/532.html) | Insert harmless test markers in synthetic paths and fields and confirm none appear in retained counters or exports. |
| [Resource consumption, CWE-400](https://cwe.mitre.org/data/definitions/400.html) | Bound bytes, rule count, compile time, storage and event queues. Confirm safe recovery after interrupted updates. |

These are design risks. Follow the [OWASP browser extension guidance](https://cheatsheetseries.owasp.org/cheatsheets/Browser_Extension_Vulnerabilities_Cheat_Sheet.html) and [logging guidance](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html) during implementation and independent review.

## Audit mapping

Choose controls from the organization's risk assessment and Statement of Applicability. The mappings below are evidence aids. They do not prescribe a product or convert an observed value into a compliance score. Check the applicable edition of [ISO/IEC 27001:2022](https://www.iso.org/standard/27001), the [ISO committee note on Annex A](https://committee.iso.org/files/live/sites/jtc1sc27/files/resources/ISO-IECJTC1-SC27-WG1_N3297_Auditing%20Practices%20Note%20-%20Annex%20A.pdf) and the [BSI overview of control A.8.23](https://www.bsigroup.com/globalassets/localfiles/en-th/webinars/webinar-iso27001-2022-transition--october-2022-r1.pdf#page=11).

| Evidence | ISO/IEC 27001:2022 | NIS2 and applicable implementing provisions | Independent evidence to retain |
| --- | --- | --- | --- |
| Web access scope, selected protections and category subscriptions | Clauses 6.1.3 and 8.1, Annex A control A.8.23 | Directive Art. 21(1) and 21(2)(a) | Risk decisions, approved policy, expected outcomes and labeled positive and negative tests |
| Rule sample, capacity and exceptions | Clause 8.1, Annex A control A.8.9 | Art. 21(2)(e), implementing regulation Annex § 6.3 | Approved configuration, deviations, exception owners and change records |
| Source freshness and results review | Clause 9.1 | Art. 21(2)(f), implementing regulation Annex §§ 7.1 to 7.3 | Metric definitions, review frequency, accountable owner, measured results, decisions and corrective actions |
| Paired report and digest | Clause 7.5 | No independent NIS2 obligation inferred from the file format | Access controls, provenance, retention and review record |

Check Articles 2 and 3 of [Directive (EU) 2022/2555](https://eur-lex.europa.eu/eli/dir/2022/2555/oj) and applicable national law. Annex I covers sectors of high criticality and Annex II covers other critical sectors. Sector alone does not determine applicability or entity status. The technical annex to [Implementing Regulation (EU) 2024/2690](https://eur-lex.europa.eu/eli/reg_impl/2024/2690/oj) applies only to the entity types in its Article 1. Its § 6.5.2 also provides context for documented security tests. Do not equate the directive's sector annexes with the regulation's technical measures.

The report stages organize evidence for an audit cycle. Internal audits, management reviews and corrective action under ISO clauses 9.2, 9.3 and 10.2 require separate records where applicable. Neither a sample of installed rules nor a file digest substitutes for these activities. For performance and outcome measures, use the test protocol below with controlled data. No KPI requires browsing history.

## Prove the result without intercepting TLS

### Test procedure

1. **Freeze the expected behavior.** The business owner and security team label allowed and denied scenarios independently of the current proxy. Record rule scope, expected action, priority, criticality and required evidence. Freeze browser versions, settings, policy and fixture digests. Keep a separate set of cases outside policy tuning.
2. **Use four isolated configurations.** Compare a clean browser, the 0.2.0 baseline, NETwarden 0.2.15 and the reference proxy alone. Run a fifth combined configuration if both will coexist. Use equivalent policies for the comparable subset. For an ordinary HTTPS [CONNECT tunnel](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.3.6), compare destination host and port. Report browser-only path, page and form checks separately. A proxy simulation can validate the harness. It cannot prove parity with a deployed product.
3. **Use controlled origins.** Run local HTTP and HTTPS services on reserved test names with synthetic data. Terminate TLS only at the intended test origin. Use fresh browser profiles, no unrelated blockers and a per-case opaque identifier. For connection-level tests, isolate connection reuse. Pair every denial with a successful reachability check and a permitted business request.
4. **Capture independent evidence.** Record the attempted browser action, expected and actual decision, reason, policy revision, server receipt and completed business step. A denied case needs positive evidence of cancellation, a healthy control and no receipt at the prohibited origin. An allowed case needs the expected receipt and working UI. Check all redirect hops. Treat timeouts, missing attempts, truncated records, failed controls and ambiguous attribution as indeterminate. Never score them as a success.
5. **Exercise boundaries.** Include direct visits, redirects, frames, new tabs, downloads, uploads, login, media, scripts, live messaging, cache and service worker behavior. Test pauses, manual blocks, exceptions, privacy boundaries, permission changes, cold starts, restored tabs, offline operation, stale lists, failed updates and upgrades. Verify both legitimate and prohibited actions. Test minimum supported and current browsers separately, including a representative Android device.
6. **Measure cost.** Alternate trial order on the same hardware and network. Separate cold and warm runs, idle and active use, dashboard open and closed, and small and near-capacity lists. As a starting point, run at least 100 paired loads per workload in several fresh sessions. Report p50 and p95 navigation time, CPU per completed journey, browser process tree memory at idle and peak, rule update duration and failures. On systems with proportional set size (PSS), report the total across the process tree. Label other memory measures separately. Never compare a single timing sample with an earlier release's published median.

Start with the [existing browser suites](development.md#test-and-package) and [bounded fixture receipts](../tests/helpers/fixture-receipts.mjs). Extend the tests for these cases. Record the exact revision and each untested combination. Keep synthetic evidence separate from production telemetry.

### Decision sheet

The following thresholds are proposals for the pilot owner to accept or revise before testing. They are separate from the live KPI page. Report counts alongside percentages, split by browser, policy and workflow. Mark an empty denominator as unavailable. Provide a reason and an owner for every unsupported or indeterminate case.

| Decision | Measure | Proposed gate |
| --- | --- | --- |
| Critical workflows | Correct critical decisions divided by all required critical cases, including unsupported or indeterminate ones | 100% and no prohibited receipt |
| Coverage | Conclusive cases divided by all planned cases, with unsupported and indeterminate counts shown separately | At least 99% conclusive per decision class per browser and 100% on critical cases. Predefine sample sizes for each class. Below either gate the result is inconclusive. Retain a control for every unsupported requirement. |
| Denial recall | Correct denials divided by conclusive expected denials | At least 99% on the labeled corpus |
| False block rate | Incorrect denials divided by conclusive expected allows | At most 0.1% on the labeled corpus |
| Comparator | Candidate and reference disagreement counts, grouped by the independently expected decision | Review each discrepancy, including shared errors against the labels. Require zero critical regressions. |
| Responsiveness | Candidate p95 minus baseline p95 per paired workload, for both clean and 0.2.0 baselines | Increase at most the greater of 5% of baseline p95 or 10 ms. Agree CPU, memory and update budgets on pilot hardware first. |
| Operational health | Required HTTPS subscriptions whose last check was successful (current) in the last two hours divided by all required HTTPS subscriptions, counting a successful unchanged check and excluding a failed latest attempt from the numerator | Review every stale or unknown source. A successful check alone cannot establish the age or quality of its contents. |
| Managed coverage | Profiles with fresh evidence of the required policy, version, permissions and active protection divided by all in-scope profiles in an independent inventory | At least 98% overall and 100% of critical profiles, with evidence at most 24 hours old. Count missing reports as gaps. |

Report uncertainty alongside the point estimates. For example, zero false blocks in 100 successful independent allowed trials cannot establish a 0.1% population bound. Under independent representative sampling, the one-sided 95% upper bound after zero failures in `n` trials is `1 - 0.05^(1/n)`. Repeating a single fixture 3,000 times does not establish representativeness.

**Decision record.** Document the scope that passed, unsupported requirements, retained controls, evidence location, known residual risks, named owners, expiration and rollback trigger. Keep the existing proxy for any uncovered mandatory function. Stop the rollout on a critical missed denial, loss of a required business flow, privacy leakage or failure to restore the prior policy. Retest after each correction and after material browser or policy changes.
