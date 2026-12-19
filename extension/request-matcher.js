"use strict";

globalThis.NetwardenRequestMatcher = (() => {
  const knownMethods = new Set(["connect", "delete", "get", "head", "options", "patch", "post", "put"]);
  const coreKeys = new Set(["resourceTypes", "requestDomains", "excludedRequestDomains", "initiatorDomains", "excludedInitiatorDomains",
    "regexFilter", "urlFilter", "isUrlFilterCaseSensitive", "domainType", "tabIds", "requestMethods"]);
  const domainKeys = new Set(["resourceTypes", "requestDomains", "excludedRequestDomains", "requestMethods"]);
  const exactKeys = new Set(["resourceTypes", "urlFilter", "isUrlFilterCaseSensitive"]);
  let lastCore;
  let coreMatchers;
  let indexedVersion;
  let feedIndex;
  let readyIndex;
  let releaseTimer;

  function hostSuffixes(host) {
    const suffixes = [];
    while (host) {
      suffixes.push(host);
      // Keep the full host for first-party checks. Imported and manual DNS
      // keys fit in 253 characters, even if a URL contains a much longer host.
      const dot = host.indexOf(".", host.length - 254);
      if (dot === -1) break;
      host = host.slice(dot + 1);
    }
    return suffixes;
  }

  function includesDomain(domains, suffixes) {
    for (const suffix of suffixes) {
      if (domains.has(suffix)) return true;
    }
    return false;
  }

  function lastTwoLabels(host) {
    const lastDot = host.lastIndexOf(".");
    return lastDot < 1 ? host : host.slice(host.lastIndexOf(".", lastDot - 1) + 1);
  }

  function definitelyThirdParty(source, host) {
    if (!source || source === host || source.endsWith("." + host) || host.endsWith("." + source)) return false;
    if (source.startsWith("[") || host.startsWith("[") || /^[0-9.]+$/.test(source) || /^[0-9.]+$/.test(host)) return true;
    // The local observer does not have Chromium's private/public suffix database.
    // Two distinct last-two-label suffixes prove distinct sites. A shared suffix
    // such as co.uk can cover two sites, so defer ambiguous cases to native DNR.
    return lastTwoLabels(source) !== lastTwoLabels(host);
  }

  function compileCore(rule) {
    const c = rule.condition;
    // An unfamiliar allow condition could protect this request. An unfamiliar
    // blocking condition supplies no evidence. Only compile local rule regexes.
    const uncertain = () => rule.action.type === "allow";
    if (!Object.keys(c).every(key => coreKeys.has(key)) ||
        (c.domainType && c.domainType !== "thirdParty")) return uncertain;
    const types = c.resourceTypes && new Set(c.resourceTypes);
    const methods = c.requestMethods && new Set(c.requestMethods);
    const tabs = c.tabIds && new Set(c.tabIds);
    const domains = c.requestDomains && new Set(c.requestDomains);
    const exceptions = c.excludedRequestDomains && new Set(c.excludedRequestDomains);
    const sources = c.initiatorDomains && new Set(c.initiatorDomains);
    const excluded = c.excludedInitiatorDomains && new Set(c.excludedInitiatorDomains);
    const regex = c.regexFilter && new RegExp(c.regexFilter, c.isUrlFilterCaseSensitive ? "" : "i");
    if (c.urlFilter && c.urlFilter !== "||facebook.com/tr^") return uncertain;
    return (details, url, requestSuffixes, initiatorSuffixes) => {
      if (types && !types.has(details.type)) return false;
      if (methods && !methods.has(details.method?.toLowerCase())) return false;
      if (tabs && !tabs.has(details.tabId)) return false;
      if (domains && !includesDomain(domains, requestSuffixes)) return false;
      if (exceptions && includesDomain(exceptions, requestSuffixes)) return false;
      if (sources && !includesDomain(sources, initiatorSuffixes)) return false;
      if (excluded && includesDomain(excluded, initiatorSuffixes)) return false;
      if (c.domainType && !definitelyThirdParty(initiatorSuffixes[0], requestSuffixes[0])) return false;
      if (regex && !regex.test(url.href)) return false;
      if (c.urlFilter) {
        // The fixed domain anchor is immediately followed by /tr. A custom
        // port or a trailing dot in the hostname interrupts that literal.
        return !url.port && (url.hostname === "facebook.com" || url.hostname.endsWith(".facebook.com")) &&
          /^\/tr(?:[^a-z0-9_.%\-]|$)/i.test(url.pathname + url.search);
      }
      return true;
    };
  }

  function coreFor(rules) {
    if (lastCore !== rules) {
      // Only block and allow rules can explain a blocked HTTP(S) request.
      // The catalog marker (4) only exempts non-HTTP requests. The session
      // pause (9) is scoped to the top frame by the browser. A direct URL
      // has no top frame and a blocked request did not receive that grant.
      coreMatchers = rules.filter(rule => rule.id > 0 && rule.id !== 4 && rule.id !== 9 && rule.id < 100 &&
        (rule.action.type === "block" || rule.action.type === "allow"))
        .map(rule => ({rule, matches: compileCore(rule)}))
        .sort((a, b) => b.rule.priority - a.rule.priority ||
          Number(b.rule.action.type === "allow") - Number(a.rule.action.type === "allow"));
      lastCore = rules;
    }
    return coreMatchers;
  }

  // No initiator or tab is implied by an address entered in the settings.
  // The caller handles the higher-priority site pause (allowAllRequests).
  function directNavigation(url, rules) {
    const suffixes = hostSuffixes(url.hostname);
    const details = {type: "main_frame", method: "GET"};
    return coreFor(rules).filter(({matches}) => matches(details, url, suffixes, [])).map(({rule}) => rule.id);
  }

  function addCandidate(index, key, candidate) {
    const previous = index.get(key);
    if (!previous) index.set(key, candidate);
    else if (Array.isArray(previous)) previous.push(candidate);
    else index.set(key, [previous, candidate]);
  }

  function indexFeeds(rules) {
    const domains = new Map();
    const groups = globalThis.NetwardenFirefox ? [] : null;
    const urls = new Map();
    for (const rule of rules) {
      const c = rule.condition;
      if (rule.id < 100 || rule.action.type !== "block" || rule.priority !== 2 ||
          c.resourceTypes?.length !== 1 || c.resourceTypes[0] !== "main_frame") continue;
      if (Array.isArray(c.requestDomains) && Object.keys(c).every(key => domainKeys.has(key))) {
        const candidate = {id: rule.id, excluded: new Set(c.excludedRequestDomains), methods: c.requestMethods && new Set(c.requestMethods)};
        // Gecko uses this index only for interactive lookups. Keep each
        // chunk's own membership set instead of mapping every name to a rule.
        if (groups) groups.push({names: new Set(c.requestDomains), candidate});
        else for (const domain of c.requestDomains) addCandidate(domains, domain, candidate);
      } else if (Object.keys(c).every(key => exactKeys.has(key)) && c.isUrlFilterCaseSensitive === true &&
                 typeof c.urlFilter === "string" && c.urlFilter.startsWith("|") && c.urlFilter.endsWith("|")) {
        addCandidate(urls, c.urlFilter.slice(1, -1), rule.id);
      }
    }
    return {domains, groups, urls};
  }

  function candidateDomains(index, suffixes) {
    if (!index.groups) return index.domains;
    // Keep only matches for this call. Never cache the address being checked.
    const matches = new Map();
    for (const {names, candidate} of index.groups) {
      // The most specific suffix wins. Methods and exclusions apply to
      // the entire rule, so another ancestor cannot add a second decision.
      for (const suffix of suffixes) {
        if (!names.has(suffix)) continue;
        addCandidate(matches, suffix, candidate);
        break;
      }
    }
    return matches;
  }

  function matchingCandidate(candidate, requestSuffixes, method) {
    if (candidate.methods && !candidate.methods.has(method)) return null;
    return candidate.excluded.size && includesDomain(candidate.excluded, requestSuffixes) ? null : candidate.id;
  }

  // The ninth additional rule tells the toolbar to mark its eight-item sample as partial.
  function addMatch(matches, primary, id) {
    if (matches.length < 9 && id !== primary && !matches.includes(id)) matches.push(id);
    return matches.length >= 9;
  }

  function matchFeed(index, url, requestSuffixes, method, matches, primary) {
    // When both scopes match, a verified domain is better cache evidence.
    const domains = candidateDomains(index, requestSuffixes);
    for (const suffix of requestSuffixes) {
      const candidates = domains.get(suffix);
      if (!candidates) continue;
      const multiple = Array.isArray(candidates);
      const count = multiple ? candidates.length : 1;
      for (let i = 0; i < count; i++) {
        const id = matchingCandidate(multiple ? candidates[i] : candidates, requestSuffixes, method);
        if (id === null) continue;
        if (!matches) return id;
        primary ??= id;
        if (addMatch(matches, primary, id)) return primary;
      }
    }
    // The worker groups dedicated ad and tracker requests by host. A path
    // observed on one request cannot explain the rest of that group.
    if (primary === 50) return primary;
    const exact = index.urls.get(url.href);
    if (exact === undefined) return primary;
    primary ??= Array.isArray(exact) ? exact[0] : exact;
    if (matches) {
      for (const id of Array.isArray(exact) ? exact : [exact]) {
        if (addMatch(matches, primary, id)) break;
      }
    }
    return primary;
  }

  async function indexedFeeds(version, readFeeds) {
    if (indexedVersion !== version || !feedIndex) {
      releaseFeeds();
      feedIndex = readFeeds().then(indexFeeds);
      indexedVersion = version;
      readyIndex = undefined;
    }
    const pending = feedIndex;
    try {
      const index = await pending;
      if (feedIndex === pending) {
        readyIndex = index;
        // Gecko needs this index only for interactive previews and warnings.
        // Share nearby reads, then release the maps independently of the DNR rules.
        if (globalThis.NetwardenFirefox) {
          if (releaseTimer !== undefined) clearTimeout(releaseTimer);
          const timer = setTimeout(() => {
            if (releaseTimer === timer) releaseFeeds();
          }, 10000);
          releaseTimer = timer;
        }
      }
      return index;
    } catch (error) {
      if (feedIndex === pending) feedIndex = undefined;
      throw error;
    }
  }

  // Every matching source can explain a warning. Respect each chunk's own
  // exclusions and retain exact URL matches separately from domain evidence.
  async function navigationEvidence(url, catalog, readFeeds) {
    if (!catalog.entries.length) return [];
    const index = await indexedFeeds(catalog.version, readFeeds);
    const suffixes = hostSuffixes(url.hostname);
    const domains = candidateDomains(index, suffixes);
    const result = new Map();
    for (const domain of suffixes) {
      const found = domains.get(domain);
      if (found === undefined) continue;
      for (const candidate of Array.isArray(found) ? found : [found]) {
        if (matchingCandidate(candidate, suffixes, "get") !== null && !result.has(candidate.id)) {
          result.set(candidate.id, {ruleId: candidate.id, domain});
        }
      }
    }
    // Chromium evaluates an anchored main-frame urlFilter against the
    // navigation URL, including any fragment available to the browser.
    const exact = index.urls.get(url.href);
    if (exact !== undefined) {
      for (const ruleId of Array.isArray(exact) ? exact : [exact]) result.set(ruleId, {ruleId, exact: true});
    }
    return [...result.values()];
  }

  function releaseFeeds() {
    if (releaseTimer !== undefined) clearTimeout(releaseTimer);
    releaseTimer = undefined;
    indexedVersion = undefined;
    feedIndex = undefined;
    readyIndex = undefined;
  }

  function clear() {
    lastCore = undefined;
    coreMatchers = undefined;
    releaseFeeds();
  }

  async function match(details, current, readFeeds, matches) {
    if (details.error !== "net::ERR_BLOCKED_BY_CLIENT" || !Number.isInteger(details.tabId) || details.tabId < 0 ||
        !current.settings.enabled) return null;
    let url;
    let initiator = "";
    try {
      url = new URL(details.url);
      if (details.initiator && details.initiator !== "null") initiator = new URL(details.initiator).hostname;
    } catch { return null; }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (details.type !== "main_frame" && url.href.includes("#")) url.hash = "";
    // DNR treats trailing DNS dots differently across URL and domain conditions.
    // Leave those uncommon errors unattributed.
    const host = url.hostname;
    if (host.endsWith(".")) return null;
    // A second extension can cancel an otherwise permitted request.
    // Avoid claiming those errors as automatic blocks on paused sites.
    if (current.settings.pausedSites?.length && details.type !== "main_frame" &&
        NetwardenPolicy.pausedSite(current.settings, initiator)) return null;
    if (initiator.endsWith(".")) {
      const normalized = new URL(details.initiator);
      normalized.hostname = initiator.replace(/\.+$/, "");
      const normalizedId = await matchHost(details, url, normalized.hostname, current, readFeeds);
      // Imported rules do not depend on the initiator. Retain their evidence
      // only when both spellings agree on the primary decision.
      const compatible = matches && [];
      const literalId = await matchHost(details, url, initiator, current, readFeeds, compatible);
      if (normalizedId !== literalId) return null;
      if (compatible) for (const id of compatible) addMatch(matches, literalId, id);
      return literalId;
    }
    return matchHost(details, url, initiator, current, readFeeds, matches);
  }

  async function matchHost(details, url, initiator, current, readFeeds, additional) {
    const host = url.hostname;
    // The core rules and imported sources share the same DNS suffixes for this request.
    const requestSuffixes = hostSuffixes(host);
    const initiatorSuffixes = hostSuffixes(initiator);
    let navigationMode = null, nativeId = null;
    for (const {rule, matches} of coreFor(current.rules)) {
      if (!matches(details, url, requestSuffixes, initiatorSuffixes)) continue;
      if (rule.action.type === "allow") return null;
      if (rule.id === 1 || rule.id === 7) navigationMode = rule.id;
      // Never start or wait for an index to explain a conclusive native rule.
      else if (additional && rule.priority === 2 && rule.id >= 50 && readyIndex &&
          indexedVersion === current.catalog.version) nativeId = rule.id;
      else return rule.id;
      break;
    }
    const {catalog, settings} = current;
    if (details.type === "main_frame" && settings.pausedSites?.length &&
        NetwardenPolicy.pausedSite(settings, host)) return nativeId ?? navigationMode;
    if (!catalog.entries.length || (details.type !== "main_frame" &&
        !(settings.blockResources && NetwardenProtectionRules.resourceTypes.includes(details.type)))) return nativeId ?? navigationMode;
    const index = nativeId ? readyIndex : await indexedFeeds(catalog.version, readFeeds);
    const raw = details.method?.toLowerCase();
    const method = raw && (knownMethods.has(raw) ? raw : "other");
    const compatible = index === readyIndex && current.catalog === catalog ? additional : undefined;
    return matchFeed(index, url, requestSuffixes, method, compatible, nativeId) ?? navigationMode;
  }

  return Object.freeze({match, directNavigation, navigationEvidence, clear});
})();
