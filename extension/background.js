"use strict";

if (typeof importScripts === "function") {
  importScripts("browser-api.js", "threats.js", "policy.js", "locale-data.js", "i18n.js", "list-parser.js", "import-store.js", "import-rules.js", "protection-rules.js",
    "block-count.js", "auto-blocks.js", "request-matcher.js", "settings-backup.js", "list-sources.js", "feed-refresh.js", "youtube-player-data.js", "warning-broker.js", "navigation-initiators.js");
}

const policy = globalThis.NetwardenPolicy;
const navigation = globalThis.NetwardenNavigationInitiators;
const dnr = chrome.declarativeNetRequest;
const store = globalThis.NetwardenImportStore;
const badges = globalThis.NetwardenBlockCount;
const automaticBlocks = globalThis.NetwardenAutoBlocks;
const warnings = globalThis.NetwardenWarnings;
const extensionBase = new URL(chrome.runtime.getURL(""));
const extensionOrigin = extensionBase.protocol + "//" + extensionBase.host;
const localStore = globalThis.NetwardenPrivateStorage || chrome.storage.local;
const storageChanges = globalThis.NetwardenStorageChanges || chrome.storage.onChanged;
// Only initiator rules depend on the browsing session. The warning broker owns its permits.
const sessionCoreIds = [1, 7];
const scriptRuleIds = Array.from({length: policy.maxScriptProfiles}, (_, i) => 10 + i);
const durableCoreIds = [2, 3, 4, 5, 6, 8, ...scriptRuleIds, ...Array.from({ length: 30 }, (_, i) => 50 + i)];
const subresources = NetwardenProtectionRules.resourceTypes;
const allResources = ["main_frame", ...subresources];
const navigationOnly = ["main_frame"];
let queue = Promise.resolve();
let state;
let freshInstallPending = false;
let playerMatches;
const playerHosts = ["m.youtube.com", "www.youtube.com", "youtube.com"];
const pendingPlayerTabs = new Map();
const warningCandidates = new Map();
let latestSettingsNotification;

async function updatePlayerTab(request) {
  const {tabId} = request;
  const running = pendingPlayerTabs.has(tabId);
  pendingPlayerTabs.set(tabId, request);
  if (running) return;
  do {
    request = pendingPlayerTabs.get(tabId);
    try {
      let {documentId, host} = request;
      if (!documentId) {
        const [frame] = await chrome.scripting.executeScript({target: {tabId}, world: "ISOLATED",
          injectImmediately: true, func: () => location.protocol === "https:" && !location.port && location.hostname});
        if (frame?.frameId !== 0 || !frame.documentId) continue;
        documentId = frame.documentId;
        host = frame.result;
      }
      if (!playerHosts.includes(host) || pendingPlayerTabs.get(tabId) !== request) continue;
      const enabled = playerMatches.includes("https://" + host + "/*");
      await chrome.scripting.executeScript({target: {tabId, documentIds: [documentId]}, func: NetwardenConfigureYouTubePlayer,
        args: [enabled], world: "MAIN", injectImmediately: true});
    } catch { /* The document may have closed, navigated or lost site access. */ }
  } while (pendingPlayerTabs.get(tabId) !== request);
  pendingPlayerTabs.delete(tabId);
}

async function syncYouTubePlayer(settings) {
  const id = "youtube-player-data";
  const hostRules = policy.compileHostRules(settings);
  const hosts = settings.enabled && settings.blockResources ? playerHosts.filter(host => {
    const url = new URL("https://" + host + "/");
    return !policy.pausedSite(settings, host) && policy.filterLevel(settings, host) !== "essential" &&
      policy.evaluate(settings, url, url, hostRules).reason !== "allowlist";
  }) : [];
  const matches = hosts.map(host => "https://" + host + "/*");
  if (!playerMatches) {
    const [registered] = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
    playerMatches = registered?.matches.sort() || [];
  }
  const changed = [...playerMatches.filter(match => !matches.includes(match)), ...matches.filter(match => !playerMatches.includes(match))];
  if (!changed.length) return;
  if (!matches.length) await chrome.scripting.unregisterContentScripts({ ids: [id] });
  else if (playerMatches.length) await chrome.scripting.updateContentScripts([{ id, matches }]);
  else await chrome.scripting.registerContentScripts([{
    id, matches, js: ["youtube-player-data.js"], runAt: "document_start", world: "MAIN"
  }]);
  playerMatches = matches;
  // Recheck the hostname inside the target document in case the tab navigates.
  const tabs = await chrome.tabs.query({ url: changed, discarded: false });
  for (const tab of tabs) {
    if (!tab.frozen && Number.isInteger(tab.id) && tab.id >= 0) void updatePlayerTab({tabId: tab.id});
  }
}

function serialized(work) {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

// Match the top-level site, never a tracker destination in another tab.
// Keep the manual block rule above this exception, even on a paused site.
function siteDomains(settings, hosts = settings.pausedSites, compact = false) {
  if (!globalThis.NetwardenFirefox) return hosts;
  // Gecko preserves a final DNS dot. Expand only native domain conditions.
  // Never duplicate persisted entries, IP literals or exact URL rules.
  const domains = [];
  // Only compact inside a single condition with one shared set of exceptions.
  // Keep the full canonical chunks for backup, updates and rule evidence.
  let shortest = Infinity;
  if (compact && hosts.length <= NetwardenImportRules.chunkSize) {
    for (const host of hosts) if (host.length < shortest) shortest = host.length;
  }
  let members;
  for (const host of hosts) {
    const dns = !host.includes(":") && !host.endsWith(".") && !/^[0-9.]+$/.test(host);
    if (dns && host.length >= shortest + 2) {
      let dot = host.indexOf(".");
      let covered = false;
      // Compaction is optional. Bound work on deeply nested input and keep
      // both native spellings if a covering ancestor is farther away.
      for (let depth = 0; depth < 4 && dot >= 0 && host.length - dot - 1 >= shortest; depth++) {
        members ??= new Set(hosts);
        if (members.has(host.slice(dot + 1))) {
          covered = true;
          break;
        }
        dot = host.indexOf(".", dot + 1);
      }
      if (covered) continue;
    }
    domains.push(host);
    if (dns) domains.push(host + ".");
  }
  return domains;
}

function documentSettings(settings, address) {
  if (settings.enabled && (settings.pausedSites?.length || settings.siteLevels?.length) && /^https?:\/\//.test(address)) {
    let url;
    try { url = new URL(address); } catch { /* No valid site to pause. */ }
    if (url && policy.pausedSite(settings, url.hostname)) settings = {...settings, enabled: false, webmailPrompt: false};
    if (url && settings.enabled && settings.siteLevels?.length) {
      const filterLevel = policy.filterLevel(settings, url.hostname);
      settings = {...settings, filterLevel, cosmeticFiltering: settings.cosmeticFiltering && filterLevel !== "essential"};
    }
  }
  // Only the effective site choice belongs in a frame. Keep the lists used by
  // synchronous click checks when active and leave native rules in the worker.
  const result = {...settings, pausedSites: [], scriptProfiles: []};
  delete result.siteLevels;
  if (!settings.enabled || !settings.protectDomains) result.protectedDomains = [];
  if (!settings.enabled) {
    result.allowlist = [];
    result.blocklist = [];
  }
  return result;
}

function rulesFor(settings, initiators, catalog) {
  if (!settings.enabled) return [];
  const httpTypes = settings.blockResources ? allResources : navigationOnly;
  const resourceTypes = settings.blockWebSockets ? [...httpTypes, "websocket"] : httpTypes;
  const regexFilter = settings.blockWebSockets ? "^(https?|wss?)://" : "^https?://";
  const rules = NetwardenProtectionRules.build(settings);
  // Stronger than a generic allow, weaker than a site pause or manual block.
  // An approved source never authorizes other requests or cancels an imported block.
  if (settings.restrictScriptSources) {
    for (const [index, profile] of settings.scriptProfiles.entries()) {
      const hosts = profile.split(" ");
      rules.push({id: scriptRuleIds[index], priority: 4, action: {type: "block"},
        condition: {resourceTypes: ["script"], regexFilter: "^https?://",
          initiatorDomains: siteDomains(settings, [hosts[0]]), excludedRequestDomains: siteDomains(settings, hosts)}});
    }
  }
  const automatic = catalog.entries.length > 0 || rules.length > 0;
  if (automatic || settings.blocklist.length || settings.allowlist.length) {
    // Imported domain rules cannot specify HTTP methods when they cover WebSockets.
    // Exempt all other non-HTTP schemes once, keeping the rule budget per source.
    // Older workers compare only priorities. Offset the WebSocket marker beyond
    // both scopes of the current and adjacent versions of an interrupted edit.
    const priority = 10 + 2 * catalog.version + Number(settings.blockResources) + (settings.blockWebSockets ? 4 : 0);
    rules.push({ id: 4, priority, action: { type: "allow" },
      // Firefox treats "other" as a literal HTTP method. Match the scheme to
      // keep custom methods protected and leave other protocols alone.
      // The equivalent grouped pattern migrates existing Gecko domain lists
      // to the compact native representation exactly once.
      condition: globalThis.NetwardenFirefox ? {resourceTypes: httpTypes, regexFilter: "^(?!(?:https?|wss?)://)"} :
        settings.blockWebSockets ? { resourceTypes: httpTypes, excludedRequestMethods: NetwardenImportRules.methods } :
        { resourceTypes: navigationOnly, regexFilter: "^https?://$" } });

  }
  const paused = siteDomains(settings);
  const allowed = siteDomains(settings, settings.allowlist);
  navigation.addRules(rules, settings.mode, initiators, paused, allowed);
  if (paused.length) {
    rules.push({id: 5, priority: 5, action: {type: "allowAllRequests"},
      condition: {requestDomains: paused, regexFilter: "^https?://", resourceTypes: ["main_frame"]}});
  }
  if ((automatic || settings.mode !== "listed") && settings.allowlist.length) {
    rules.push({ id: 2, priority: 3, action: { type: "allow" },
      condition: { requestDomains: allowed, regexFilter, resourceTypes } });
  }
  if (settings.blocklist.length) {
    rules.push({ id: 3, priority: 7, action: { type: "block" },
      condition: { requestDomains: siteDomains(settings, settings.blocklist), regexFilter, resourceTypes } });
  }
  if (settings.restrictBaseUri) {
    const condition = { regexFilter: "^https?://", resourceTypes: ["main_frame", "sub_frame"] };
    const exceptions = [...new Set([...allowed, ...paused])];
    if (exceptions.length) condition.excludedRequestDomains = exceptions;
    // Apply to each document by its own host, including frames loaded by the extension.
    // Appending a separate policy keeps the site's original CSP enforceable.
    rules.push({ id: 6, priority: 11, action: { type: "modifyHeaders", responseHeaders: [
      { header: "content-security-policy", operation: "append", value: "base-uri 'self'" }
    ] }, condition });
    const blockedChildren = settings.blocklist.filter(host => exceptions.some(allowed =>
      host === allowed || host.endsWith("." + allowed)));
    if (blockedChildren.length) rules.push({id: 8, priority: 11, action: rules.at(-1).action,
      condition: {regexFilter: "^https?://", resourceTypes: ["main_frame", "sub_frame"], requestDomains: siteDomains(settings, blockedChildren)}});
  }
  return rules;
}

const legacyAds = "legacy_ad_routes";
const guideAdIds = new Set([64, 65, 66]);
const legacyAdIds = new Set([50, 51, 53, 54, 55, 58, 59, 60, 61, 62, 63, ...guideAdIds]);
let staticAdsEnabled;
function sharedQuota() {
  return !dnr.MAX_NUMBER_OF_DYNAMIC_RULES && !!dnr.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES;
}

// Keep the full pre-upgrade import budget even on a separate 5,000-rule
// pool. Only use additional dynamic slots when the browser offers them.
function preferPackagedAds() {
  return (dnr.MAX_NUMBER_OF_DYNAMIC_RULES || 0) < NetwardenImportRules.maxRules + guideAdIds.size;
}

// Constrained browsers may still have the validated dynamic generation
// after refusing the static copy. Roll back to that same native backend.
function retainedDynamicAds(current) {
  return preferPackagedAds() && !staticAdsEnabled && current?.rules.some(rule => rule.id === 50);
}

function profileSlots(settings) {
  return (settings.pausedSites?.length ? 1 : 0) + (settings.restrictScriptSources ? settings.scriptProfiles.length : 0);
}

function feedCapacity(settings, legacyBackup = false) {
  const builtins = NetwardenProtectionRules.build({...policy.defaults(), enabled: true});
  const {maxRules} = NetwardenImportRules;
  const capacity = Math.min(dnr.MAX_NUMBER_OF_DYNAMIC_RULES || dnr.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES || maxRules, maxRules);
  const reserved = 5 + profileSlots(settings);
  // Public 0.1.17 backups may contain every entry admitted with its original settings.
  if (legacyBackup || !sharedQuota()) {
    return capacity - builtins.filter(rule => !guideAdIds.has(rule.id)).length - reserved;
  }
  const dynamicBuiltins = retainedDynamicAds(state) ? builtins : builtins.filter(rule => !legacyAdIds.has(rule.id));
  return capacity - dynamicBuiltins.length - reserved - sessionCoreIds.length - warnings.permitIds.length - downloadSlots.length;
}

function scopedFeeds(rules, settings) {
  if (!settings.enabled) return [];
  if (!globalThis.NetwardenFirefox && !settings.blockResources && !settings.blockWebSockets) return rules;
  const httpTypes = settings.blockResources ? allResources : navigationOnly;
  const domainTypes = settings.blockWebSockets && [...httpTypes, "websocket"];
  return rules.map(rule => {
    const condition = { ...rule.condition, resourceTypes: httpTypes };
    if ((domainTypes || globalThis.NetwardenFirefox) && NetwardenImportRules.coversDomain(rule.condition)) {
      delete condition.requestMethods;
      if (domainTypes) condition.resourceTypes = domainTypes;
      if (globalThis.NetwardenFirefox) {
        condition.requestDomains = siteDomains(settings, condition.requestDomains, true);
        if (condition.excludedRequestDomains) condition.excludedRequestDomains = siteDomains(settings, condition.excludedRequestDomains, true);
      }
    }
    return { ...rule, condition };
  });
}

function ruleSignature(value) {
  if (Array.isArray(value)) return JSON.stringify(value.map(ruleSignature).sort());
  if (value && typeof value === "object") {
    return JSON.stringify(Object.keys(value).sort().map(key => [key, ruleSignature(value[key])]));
  }
  return JSON.stringify(value);
}

function ruleDelta(current, desired) {
  const previous = new Map(current.map(rule => [rule.id, rule]));
  const addRules = [];
  for (const rule of desired) {
    const installed = previous.get(rule.id);
    if (installed === rule || (installed && ruleSignature(installed) === ruleSignature(rule))) {
      previous.delete(rule.id);
    } else {
      addRules.push(rule);
    }
  }
  return {removeRuleIds: [...previous.keys()], addRules};
}

// Only core rules reach this check. Imports contain domains or literal URL
// filters, and one-visit permits belong to the warning broker. Never memoize
// a URL, a tab or a user-supplied domain here.
const supportedPatterns = new Set();

async function preflightRules(current, desired) {
  // Older derivatives without this probe still validate atomic native updates.
  if (current === desired || !desired.length || typeof dnr.isRegexSupported !== "function") return;
  const pending = new Map();
  for (const {id, condition} of desired) {
    const regex = condition.regexFilter;
    if (regex === undefined) continue;
    // isRegexSupported defaults to sensitive, unlike a DNR rule condition.
    const isCaseSensitive = condition.isUrlFilterCaseSensitive === true;
    const key = (isCaseSensitive ? "s" : "i") + regex;
    if (supportedPatterns.has(key) || pending.has(key)) continue;
    const packaged = legacyAdIds.has(id);
    if (packaged && staticAdsEnabled) continue;
    // A cold migration to the packaged ruleset must validate its patterns
    // before enabling it, even when equivalent dynamic copies still exist.
    if (!(packaged && preferPackagedAds()) && current.some(rule => rule.id === id &&
        rule.condition.regexFilter === regex && (rule.condition.isUrlFilterCaseSensitive === true) === isCaseSensitive)) continue;
    pending.set(key, {regex, isCaseSensitive, requireCapturing: false});
  }
  const checks = [...pending];
  for (let i = 0; i < checks.length; i += 8) {
    const batch = checks.slice(i, i + 8);
    const results = await Promise.all(batch.map(async ([, options]) => {
      try { return (await dnr.isRegexSupported(options))?.isSupported === true; }
      catch { return false; }
    }));
    if (!results.every(Boolean)) throw new Error("unsupportedRule");
    for (const [key] of batch) if (supportedPatterns.size < 32) supportedPatterns.add(key);
  }
}

// Callers check proposed changes before any side effects. Rollbacks must
// always be able to reinstall the previous native rules without a new probe.
async function applyRules(current, desired, removeFeedIds = [], addFeedRules = []) {
  if (current === desired && !removeFeedIds.length && !addFeedRules.length) return;
  const cold = !state;
  const wasEnabled = staticAdsEnabled;
  const useStatic = (preferPackagedAds() || wasEnabled) && desired.some(rule => rule.id === 50);
  if (!useStatic && !wasEnabled) return applyNativeRules(current, desired, removeFeedIds, addFeedRules);
  const withoutAds = rules => rules.filter(rule => !legacyAdIds.has(rule.id));
  let duplicates = [];
  try {
    if (useStatic && !wasEnabled) {
      await dnr.updateEnabledRulesets({enableRulesetIds: [legacyAds]});
      staticAdsEnabled = true;
    }
    // Enable the equivalent static rules before freeing slots held by their
    // old dynamic copies. Reconcile interrupted transitions on a cold worker.
    if (cold || !wasEnabled) {
      duplicates = await dnr.getDynamicRules({ruleIds: [...legacyAdIds]});
      if (duplicates.length) await dnr.updateDynamicRules({removeRuleIds: duplicates.map(rule => rule.id)});
    }
    if (!useStatic) {
      await dnr.updateEnabledRulesets({disableRulesetIds: [legacyAds]});
      staticAdsEnabled = false;
    }
    await applyNativeRules(withoutAds(current), withoutAds(desired), removeFeedIds, addFeedRules);
  } catch (error) {
    try {
      if (!wasEnabled && duplicates.length) {
        await dnr.updateDynamicRules({removeRuleIds: duplicates.map(rule => rule.id), addRules: duplicates});
      }
      if (wasEnabled !== staticAdsEnabled) {
        await dnr.updateEnabledRulesets(wasEnabled ? {enableRulesetIds: [legacyAds]} : {disableRulesetIds: [legacyAds]});
      }
    } finally { staticAdsEnabled = undefined; state = undefined; }
    throw error;
  }
}

async function applyNativeRules(current, desired, removeFeedIds = [], addFeedRules = []) {
  const isTransient = rule => sessionCoreIds.includes(rule.id);
  const oldSession = current.filter(isTransient);
  const newSession = desired.filter(isTransient);
  const session = ruleDelta(oldSession, newSession);
  const durable = ruleDelta(current.filter(rule => !isTransient(rule)), desired.filter(rule => !isTransient(rule)));
  durable.removeRuleIds = durable.removeRuleIds.concat(removeFeedIds);
  durable.addRules = durable.addRules.concat(addFeedRules);
  const sessionChanged = session.removeRuleIds.length || session.addRules.length;
  if (sessionChanged) await dnr.updateSessionRules(session);
  if (!durable.removeRuleIds.length && !durable.addRules.length) return;
  try {
    // The catalog marker changes atomically with the corresponding feed rules.
    await dnr.updateDynamicRules(durable);
  } catch (error) {
    if (sessionChanged) {
      state = undefined;
      await dnr.updateSessionRules(ruleDelta(newSession, oldSession));
    }
    throw error;
  }
}

async function load() {
  await trustedStorage;
  if (state) return state;
  const [local, session, durable, transient, catalog, enabledRulesets] = await Promise.all([
    localStore.get(["settings", "autoBlocks", "defaultListsPending"]),
    chrome.storage.session.get(["navigationInitiators", "initiators"]),
    dnr.getDynamicRules({ruleIds: durableCoreIds}),
    dnr.getSessionRules({ruleIds: [...sessionCoreIds, ...durableCoreIds]}),
    store.snapshot(), dnr.getEnabledRulesets()
  ]);
  staticAdsEnabled = enabledRulesets.includes(legacyAds);
  const stored = catalog.rollback ?? local.settings;
  // Firefox has no earlier release with implicit preferences. Its first
  // popup or content message can arrive before runtime.onInstalled.
  const initializeSettings = (freshInstallPending || globalThis.NetwardenFirefox) && stored === undefined;
  const settings = initializeSettings ? policy.defaults() : policy.normalizeSettings(stored);
  const initiators = await navigation.restore(settings, session.navigationInitiators);
  let rules = rulesFor(settings, initiators, catalog);
  const current = [...durable, ...transient.filter(rule => sessionCoreIds.includes(rule.id))];
  // Recover the previously committed policy first after an interrupted restore.
  if (!catalog.rollback) {
    try {
      await preflightRules(current, rules);
    } catch (error) {
      // A refused move to static rules must not lock users out of a valid
      // dynamic installation. Reuse it only if the entire policy is identical.
      if (error.message !== "unsupportedRule" || !preferPackagedAds() || staticAdsEnabled) throw error;
      const delta = ruleDelta(current, rules);
      if (delta.addRules.length || delta.removeRuleIds.length) throw error;
      rules = current;
    }
  }
  const migrated = NetwardenFeedRefresh.migrateCatalog(catalog.entries);
  if (migrated.length) await store.updateEntries(migrated);
  // Tie the offer to initial preference creation. Firefox can load its
  // first popup before onInstalled, including during the settings write.
  const firstOffer = initializeSettings && local.defaultListsPending === undefined &&
    !catalog.version && !catalog.entries.length;
  if (initializeSettings) {
    await localStore.set({settings, ...(firstOffer && {defaultListsPending: true})});
  }
  freshInstallPending = false;
  automaticBlocks.resetRuleCache();
  // The marker changes atomically with the feed version and both resource scopes.
  // An ordinary worker wake can skip even very large persisted domain lists.
  const install = catalog.rollback?.dynamicAds === true && !staticAdsEnabled ? applyNativeRules : applyRules;
  const previous = durable.find(rule => rule.id === 4);
  const desired = rules.find(rule => rule.id === 4);
  if (ruleSignature(previous) !== ruleSignature(desired)) {
    if (globalThis.NetwardenFirefox) NetwardenRequestMatcher.clear();
    // Gecko ignores unassigned IDs. Clear the complete bounded feed range,
    // including orphaned slots, without reading the old domain arrays over IPC.
    const {firstId, maxRules} = NetwardenImportRules;
    const oldIds = previous === undefined ? [] : globalThis.NetwardenFirefox ?
      Array.from({length: maxRules}, (_, i) => firstId + i) :
      (await dnr.getDynamicRules()).filter(rule => rule.id >= firstId).map(rule => rule.id);
    const feeds = desired === undefined || !catalog.entries.length ? [] : await store.read();
    await install(current, rules, oldIds, scopedFeeds(feeds, settings));
  } else {
    await install(current, rules);
  }
  // Recover native enforcement even when preference storage is still failing.
  if (catalog.rollback) await localStore.set({settings});
  // Chromium clears session rules on extension updates. Also retire legacy rules
  // if a build reload kept them, after the durable replacement is installed.
  if (transient.some(rule => durableCoreIds.includes(rule.id))) {
    const legacy = (await dnr.getSessionRules()).filter(rule => durableCoreIds.includes(rule.id) || rule.id >= 100);
    await dnr.updateSessionRules({removeRuleIds: legacy.map(rule => rule.id), addRules: []});
  }
  // Older releases mixed regular and private hosts without provenance. Open documents
  // register again on update. Drop the old array without guessing which hosts were private.
  if (session.initiators?.length) await chrome.storage.session.remove("initiators");
  if (session.navigationInitiators && JSON.stringify(initiators) !== JSON.stringify(session.navigationInitiators)) {
    await chrome.storage.session.set({navigationInitiators: initiators});
  }
  if (catalog.rollback) {
    await store.finishRollback();
    delete catalog.rollback;
  }
  await syncYouTubePlayer(settings);
  // An interrupted catalog edit leaves the previous observations in their slots.
  // Reconcile the paused projection against the restored native rules and catalog.
  if (local.autoBlocks?.navigationPaused) await automaticBlocks.prune(catalog.version).catch(() => {});
  state = { settings, initiators, rules, catalog, offerDefaults: firstOffer || local.defaultListsPending === true };
  await badges.configure(settings.enabled, settings.language).catch(() => {});
  return state;
}

function sourceOf(sender) {
  if (sender.id !== chrome.runtime.id) return;
  try {
    const url = new URL(sender.url);
    if (url.protocol === extensionBase.protocol) {
      if (url.host !== extensionBase.host || sender.origin !== extensionOrigin) return;
      if (url.pathname === "/warning.html" && sender.frameId === 0 &&
          Number.isInteger(sender.tab?.id) && sender.tab.id >= 0 && !url.search &&
          /^#[a-f0-9-]{36}$/.test(url.hash)) {
        return {extensionPage: true, warning: url.hash.slice(1), tabId: sender.tab.id};
      }
      const options = url.pathname === "/options.html", popup = url.pathname === "/popup.html";
      if ((!options && !popup) || (sender.frameId !== undefined && sender.frameId !== 0)) return;
      // Only a confirmed regular options tab may transfer backups, refresh
      // subscriptions or access activity. Toolbar popups normally have no tab.
      const regularOptions = options && sender.frameId === 0 && Number.isInteger(sender.tab?.id) &&
        sender.tab.id >= 0 && sender.tab.incognito === false;
      return { extensionPage: true, options, popup, documentId: sender.documentId, tabId: sender.tab?.id,
        incognito: (options ? !regularOptions : sender.tab?.incognito === true) || chrome.extension?.inIncognitoContext === true };
    }
    if (!Number.isInteger(sender.tab?.id) || sender.tab.id < 0) return;
    // Sandboxed documents can have a web URL with an opaque origin.
    const origin = new URL(sender.origin);
    if (origin.protocol !== "https:" && origin.protocol !== "http:") return;
    const webDocument = url.protocol === "https:" || url.protocol === "http:";
    if (webDocument && url.origin !== origin.origin) return;
    if (!webDocument && !["about:", "data:", "blob:", "filesystem:"].includes(url.protocol)) return;
    // Keep the final DNS label or IPv4 octet. IPv6 and single-label hosts have no dot.
    // This lets DNR distinguish web initiators from typed URLs with no initiator.
    const host = origin.hostname.replace(/\.+$/, "");
    const suffix = host.split(".").at(-1);
    // A single label shaped like an extension ID must never cover extension pages.
    const extensionHost = /^[a-p]{32}$/.test(suffix) || (globalThis.NetwardenFirefox &&
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(suffix));
    let initiator = extensionHost ? null : suffix;
    if (initiator && globalThis.NetwardenFirefox) {
      // Gecko rejects partial IPv4 addresses in DNR and keeps a terminal
      // DNS dot when matching initiator domains.
      if (/^[0-9.]+$/.test(host)) initiator = host;
      else if (origin.hostname.endsWith(".")) initiator += ".";
    }
    const topLevelWebDocument = sender.frameId === 0 && webDocument;
    const mail = topLevelWebDocument && policy.isWebmail(url);
    const playerDocument = topLevelWebDocument && url.protocol === "https:" && !url.port &&
      playerHosts.includes(url.hostname) && typeof sender.documentId === "string" && sender.documentId;
    return { initiator, mail, topLevelWebDocument, siteUrl: topLevelWebDocument ? url.href : sender.tab.url, webUrl: url.href, frameId: sender.frameId, documentId: sender.documentId,
      playerDocument, tabId: sender.tab.id, incognito: sender.tab.incognito !== false };
  } catch {
    return;
  }
}

// These validated preferences cannot affect the installed rules or the matcher.
async function updateAppearance(current, patch) {
  const languageChanged = patch.language !== undefined && patch.language !== current.settings.language;
  if (!languageChanged && (patch.theme === undefined || patch.theme === current.settings.theme)) return;
  const settings = {...current.settings, ...patch};
  await warnings.revokeAll();
  await localStore.set({settings});
  current.settings = settings;
  if (languageChanged) await badges.configure(settings.enabled, settings.language).catch(() => {});
}

async function update(current, patch, source) {
  const settings = patch ? policy.normalizeSettings({ ...current.settings, ...patch }) : current.settings;
  // Refuse new native slots before changing a full catalog. Previously admitted
  // lists must stay intact even if the remaining quota has since decreased.
  if (profileSlots(settings) > profileSlots(current.settings) &&
      current.catalog.entries.reduce((count, entry) => count + entry.ids.length, 0) > feedCapacity(settings)) {
    throw new Error("ruleLimit");
  }
  const settingsChanged = patch && JSON.stringify(current.settings) !== JSON.stringify(settings);
  const initiators = await navigation.update(current.initiators, settings, source);
  if (!settingsChanged && initiators === current.initiators) return;
  let rules = current.rules;
  if (settingsChanged) {
    rules = rulesFor(settings, initiators, current.catalog);
  } else if (settings.mode !== "listed" && (initiators.regular !== current.initiators.regular ||
      initiators.privateTabs !== current.initiators.privateTabs)) {
    // Only a change to the actual covered suffixes or private tab IDs changes a native rule.
    rules = current.rules.filter(rule => rule.id !== 1 && rule.id !== 7);
    navigation.addRules(rules, settings.mode, initiators, siteDomains(settings), siteDomains(settings, settings.allowlist));
  }
  if (rules !== current.rules) await preflightRules(current.rules, rules);
  const scopeChanged = settings.blockResources !== current.settings.blockResources ||
    settings.blockWebSockets !== current.settings.blockWebSockets;
  const switched = settings.enabled !== current.settings.enabled || (settings.enabled && scopeChanged);
  const affected = switched && current.catalog.entries.length > 0;
  if (affected && globalThis.NetwardenFirefox) NetwardenRequestMatcher.clear();
  const oldIds = affected && current.settings.enabled ? current.catalog.entries.flatMap(entry => entry.ids) : [];
  const feeds = affected && settings.enabled ? await store.read() : null;
  const newIds = feeds?.map(rule => rule.id) || [];
  if (settingsChanged) await warnings.revokeAll();
  const keepDynamic = retainedDynamicAds(current);
  await applyRules(current.rules, rules, oldIds, scopedFeeds(feeds || [], settings));
  let sessionChanged = false;
  try {
    if (initiators !== current.initiators) {
      await chrome.storage.session.set({navigationInitiators: initiators});
      sessionChanged = true;
    }
    if (settingsChanged) {
      await syncYouTubePlayer(settings);
      await localStore.set({settings, ...(settings.enabled && current.offerDefaults && {defaultListsPending: false})});
    }
  } catch (error) {
    state = undefined;
    try {
      if (sessionChanged) await chrome.storage.session.set({navigationInitiators: current.initiators});
    } finally {
      const restore = oldIds.length ? scopedFeeds(feeds || await store.read(), current.settings) : [];
      const rollback = keepDynamic && !staticAdsEnabled ? applyNativeRules : applyRules;
      await rollback(rules, current.rules, newIds, restore);
      if (settingsChanged) await syncYouTubePlayer(current.settings);
    }
    throw error;
  }
  if (scopeChanged) automaticBlocks.resetRuleCache();
  current.settings = settings;
  current.rules = rules;
  current.initiators = initiators;
  if (settings.enabled) current.offerDefaults = false;
  if (!settings.enabled) NetwardenRequestMatcher.clear();
  if (settingsChanged) reports.clear();
  if (settingsChanged) await badges.configure(settings.enabled, settings.language).catch(() => {});
}

function summaries(catalog) {
  return catalog.entries.map(entry => entry.summary).sort((a, b) => a.name.localeCompare(b.name));
}

function listResponse(catalog) {
  return {ok: true, lists: summaries(catalog), refresh: NetwardenFeedRefresh.info(catalog.entries)};
}

async function offerDefaults(current, source) {
  if (!current.offerDefaults || current.settings.enabled || current.catalog.version ||
      current.catalog.entries.length || source.incognito || (!source.options && !source.popup)) return false;
  if (source.options || Number.isInteger(source.tabId)) return true;
  // A toolbar popup normally has no sender tab. Never infer a regular
  // window from an absent or ambiguous tab selection.
  const tabs = await chrome.tabs.query({active: true, lastFocusedWindow: true}).catch(() => []);
  return tabs.length === 1 && tabs[0].incognito === false;
}

async function addDefaultLists(current) {
  const entries = current.catalog.entries;
  const existing = new Set(entries.filter(entry => entry.source?.type === "https").map(entry => entry.source.url));
  const additions = [];
  for (const [preset, url] of Object.entries(NetwardenListSources.defaults)) {
    if (existing.has(url)) continue;
    const address = new URL(url);
    const name = NetwardenFeedRefresh.subscriptionName([...entries, ...additions], address.host + address.pathname, url);
    additions.push({summary: NetwardenImportRules.summary(name, [], 0), ids: [],
      source: {id: crypto.randomUUID(), type: "https", preset, url, status: "pending",
        lastChecked: null, lastUpdated: null, validators: {}}});
  }
  if (!additions.length) return;
  if (entries.length + additions.length > NetwardenSettingsBackup.maxSources) throw new Error("ruleLimit");
  // Persist the queue in one transaction. Each response must still match
  // its source ID before it can replace the last committed native policy.
  await store.updateEntries(additions);
  current.catalog = {...current.catalog, entries: entries.concat(additions)};
  for (const entry of additions) invalidateImports(entry.summary.name, entry.source);
  void localStore.set({listRefreshRevision: crypto.randomUUID()}).catch(() => {});
  void feedRefresh.schedule(current.catalog.entries).catch(() => {});
}

async function updateFromControls(current, patch, source, message) {
  const subscribe = patch.enabled === true && message.useDefaultLists === true && await offerDefaults(current, source);
  const previous = current.settings;
  await update(current, patch);
  if (!subscribe) return;
  try {
    await addDefaultLists(current);
  } catch (error) {
    // The catalog transaction failed before any transfers started. Restore
    // the original choice so the controls can safely offer a retry.
    await update(current, previous);
    await localStore.set({defaultListsPending: true});
    current.offerDefaults = true;
    throw error;
  }
}

async function setSource(entry, source) {
  await store.updateEntry({...entry, source});
  entry.source = source;
}

// A manual transfer can span a file picker, IO and a collision dialog. Keep
// its exact target live only until that source or the entire catalog changes.
const pendingImports = new Map();
let importRevision = 0;

function beginImport(message, owner) {
  if (!NetwardenSettingsBackup.validName(message.name)) return {ok: false, error: "invalidList"};
  let url;
  if (message.url !== undefined) {
    try { url = NetwardenListSources.normalizeUrl(message.url); }
    catch { return {ok: false, error: "invalidUrl"}; }
  }
  const now = Date.now();
  for (const [id, intent] of pendingImports) {
    if (intent.expires <= now || intent.owner === owner) pendingImports.delete(id);
  }
  if (pendingImports.size >= 64) return {ok: false, error: "invalidList"};
  const token = crypto.randomUUID();
  pendingImports.set(token, {name: message.name, url, filename: message.filename,
    owner, expires: now + 15 * 60 * 1000});
  return {ok: true, token};
}

function invalidateImports(name, ...sources) {
  importRevision++;
  for (const [token, intent] of pendingImports) {
    if (intent.name === name || sources.some(source => source &&
        ((source.url && source.url === intent.url) || (source.filename && source.filename === intent.filename)))) {
      pendingImports.delete(token);
    }
  }
}

async function prepareFeed(text, url, old, preset) {
  if (typeof text !== "string") return {error: "invalidList"};
  if (NetwardenListParser.exceedsSizeLimit(text)) return {error: "ruleLimit"};
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  const fingerprint = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  const dnsEndAnchors = url === NetwardenListSources.presets.adguard;
  if (old?.ids.length && old.fingerprint === fingerprint && old.source?.preset === preset &&
      (old.source?.dnsEndAnchors === true) === dnsEndAnchors) {
    return {fingerprint};
  }
  try {
    const adblockOnly = NetwardenListSources.isDefault(url, preset) && !["peterlowe", "urlhaus"].includes(preset);
    const ublockAll = adblockOnly && (preset === "ublockads" || preset === "ublockbadware");
    const parsed = await NetwardenListParser.parseAsync(text, {dnsEndAnchors, adblockOnly, ublockAll});
    return {fingerprint, parsed};
  } catch (error) {
    return {error: error.name === "RangeError" ? "ruleLimit" : "invalidList"};
  }
}

async function changeList(current, message, refreshedSource, prepared) {
  let name = message.name;
  if (!NetwardenSettingsBackup.validName(name)) {
    return { ok: false, error: "invalidList" };
  }
  let source = refreshedSource;
  if (message.type === "importList" && !source) {
    try {
      if (message.source?.type === "https" && /[?#]/.test(name)) throw new Error("invalidList");
      source = await NetwardenFeedRefresh.forImport(message.source, store.takeTransfer);
      if (source.type === "https") name = NetwardenFeedRefresh.subscriptionName(current.catalog.entries, name, source.url);
      else if (source.type === "file" || message.fileImport || NetwardenSettingsBackup.validFileName(name)) {
        const destination = await NetwardenFeedRefresh.fileDestination(current.catalog.entries, name, source, message);
        if (destination.error) return {ok: false, error: destination.error, id: destination.id};
        name = destination.name;
      }
    } catch (error) {
      return {ok: false, error: error.message === "invalidUrl" ? "invalidUrl" : "invalidList"};
    }
  }
  const others = current.catalog.entries.filter(entry => entry.summary.name !== name);
  const old = current.catalog.entries.find(entry => entry.summary.name === name);
  // A stale options page cannot adopt or remove a manually imported subscription.
  if (message.type === "importList" && !refreshedSource && source.category && old) {
    return {ok: false, error: "categoryChanged"};
  }
  if (message.type === "removeList") {
    const installed = old?.source;
    if (message.sourceId !== undefined && message.sourceId !== installed?.id) return {ok: false, error: "categoryChanged"};
    if ((message.category !== undefined || installed?.category) &&
        (!installed?.category || installed.type !== "https" || installed.category !== message.category ||
         installed.id !== message.sourceId || NetwardenListSources.categoryFor(installed.url) !== message.category)) {
      return {ok: false, error: "categoryChanged"};
    }
  }
  let replacement;
  let feedRules = [];
  if (message.type === "importList") {
    if (!old && others.length >= NetwardenSettingsBackup.maxSources) return {ok: false, error: "ruleLimit"};
    if (prepared?.error) return {ok: false, error: prepared.error};
    const {fingerprint, parsed} = prepared;
    if (old?.ids.length && old.fingerprint === fingerprint && old.source?.preset === source.preset &&
        (old.source?.dnsEndAnchors === true) === (source.dnsEndAnchors === true)) {
      if (refreshedSource) source.lastUpdated = old.source.lastUpdated;
      await setSource(old, source);
      if (!refreshedSource) invalidateImports(name, source);
      return refreshedSource ? {ok: true} : listResponse(current.catalog);
    }
    if (!parsed) return {ok: false, error: "invalidList"};
    // Category publishers supply domain blocklists. Never let a format change
    // silently replace the previous rules with exact URLs or exceptions.
    if ((source.category || source.preset === "peterlowe" || source.preset === "urlhaus") &&
        (parsed.urls.length || parsed.exceptions.length)) return {ok: false, error: "invalidList"};
    if (!parsed.domains.length && !parsed.urls.length) return { ok: false, error: "emptyList" };
    const occupied = new Set(others.flatMap(entry => entry.ids));
    let capacity = Math.max(old?.ids.length || 0, feedCapacity(current.settings) - occupied.size);
    if (refreshedSource && old) {
      // Unattended updates share free capacity with the other subscriptions.
      // A manual import can still use the full budget. Existing rules always fit.
      const subscriptions = others.filter(entry => entry.source?.type === "https" ||
        (entry.source?.type === "file" && entry.source.handle)).length + 1;
      capacity = old.ids.length + Math.max(0, Math.floor((capacity - old.ids.length) / subscriptions));
    }
    feedRules = NetwardenImportRules.compile(parsed, occupied, capacity);
    if (!feedRules.length) return {ok: false, error: "emptyList"};
    const summary = NetwardenImportRules.summary(name, feedRules, parsed.skipped);
    // The compiler now owns the canonical chunks. Do not retain the flat
    // arrays across native validation, IPC and the IndexedDB commit.
    prepared.parsed = undefined;
    replacement = { summary, fingerprint, source, ids: feedRules.map(rule => rule.id) };
  } else if (!old) {
    return listResponse(current.catalog);
  }
  const catalog = {
    version: current.catalog.version % 1000000000 + 1,
    entries: replacement ? [...others, replacement] : others
  };
  const active = current.settings.enabled;
  const rules = rulesFor(current.settings, current.initiators, catalog);
  await preflightRules(current.rules, rules);
  const oldIds = old?.ids || [];
  if (globalThis.NetwardenFirefox) NetwardenRequestMatcher.clear();
  await automaticBlocks.pauseNavigation(current.catalog.version);
  let rulesApplied = false;
  try {
    await warnings.revokeAll();
    await applyRules(current.rules, rules, active ? oldIds : [], scopedFeeds(feedRules, current.settings));
    rulesApplied = true;
    await store.write(name, replacement, feedRules, catalog.version);
  } catch (error) {
    if (rulesApplied) {
      state = undefined;
      const previous = active && old ? await store.read(name) : [];
      await applyRules(rules, current.rules, active && replacement ? replacement.ids : [], scopedFeeds(previous, current.settings));
    }
    await automaticBlocks.prune(current.catalog.version).catch(() => {});
    throw error;
  }
  invalidateImports(name, old?.source, source);
  current.catalog = catalog;
  reports.clear();
  current.rules = rules;
  NetwardenRequestMatcher.clear();
  // A failed cache write remains recoverable from the committed catalog version.
  await automaticBlocks.invalidate(catalog.version, oldIds).catch(() => {});
  return refreshedSource ? {ok: true} : listResponse(catalog);
}

// Only catalog reads and commits enter the worker queue. Slow sources never
// hold up popup controls, document registration or native error accounting.
const feedRefresh = NetwardenFeedRefresh.create(
  () => serialized(async () => { await load(); return (await store.snapshot()).entries; }),
  async (snapshot, result, lastChecked) => {
    const prepared = typeof result.text === "string" ?
      await prepareFeed(result.text, snapshot.source.url, snapshot, snapshot.source.preset) : undefined;
    if (prepared) result.text = undefined;
    return serialized(() => finishRefresh(snapshot, result, lastChecked, prepared));
  },
  (...args) => downloadSubscription(...args)
);

async function finishRefresh(snapshot, result, lastChecked, prepared) {
  const current = await load();
  const name = snapshot.summary.name;
  const entry = current.catalog.entries.find(item => item.summary.name === name);
  if (!entry || entry.source?.id !== snapshot.source.id) return false;
  const source = {...entry.source, lastChecked, status: result.status || "current"};
  if (result.validators) source.validators = NetwardenFeedRefresh.validators(result.notModified ?
    {...source.validators, ...result.validators} : result.validators);
  if (prepared) {
    try {
      const verified = {...source, lastUpdated: lastChecked};
      delete verified.restored;
      const applied = await changeList(current, {type: "importList", name}, verified, prepared);
      if (applied.ok) return true;
    } catch {
      if (!state) await load();
    }
    // Discard validators for corrupt or uncommitted content. A subsequent
    // fetch must be able to retrieve a corrected version of the same URL.
    const retained = state.catalog.entries.find(item => item.summary.name === name);
    if (retained?.source?.id === source.id) await setSource(retained, {...retained.source, lastChecked, status: "error"});
    return true;
  }
  await setSource(entry, source);
  return true;
}

async function readBackup(message) {
  const {token, approval, decision} = message;
  let backup, file, preview;
  try {
    const staged = await store.takeTransfer(token);
    if (approval !== undefined || decision !== undefined) {
      if (!staged?.approval || approval !== staged.approval || !["offline", "resume"].includes(decision)) {
        return {ok: false, error: "invalidBackup"};
      }
      preview = staged;
    }
    file = preview ? preview.file : staged;
    backup = await NetwardenSettingsBackup.decode(file, settings => feedCapacity(settings, true));
  } catch (error) {
    return {ok: false, error: ["ruleLimit", "backupTooLarge"].includes(error.message) ? error.message : "invalidBackup"};
  }
  return {file, preview, backup};
}

async function restoreBackup(current, message, prepared) {
  if (!prepared.backup) return prepared;
  const {token, decision} = message;
  const {file, preview, backup} = prepared;
  const {settings, sources} = backup;
  const pending = NetwardenSettingsBackup.newSubscriptions(sources, current.catalog.entries);
  const addresses = [...pending.keys()];
  if (addresses.length) {
    const reviewed = new Set(preview?.addresses);
    // The token binds the decision to one staged backup. Recheck exact URLs in
    // case another options tab removed or changed a subscription during review.
    if (!preview || addresses.some(url => !reviewed.has(url))) {
      const approval = crypto.randomUUID();
      await store.stageTransfer(token, {file, approval, addresses});
      const origins = [...new Set(addresses.map(url => new URL(url).origin))].sort();
      const review = {ok: false, error: "reviewSubscriptions", approval, origins};
      if (globalThis.NetwardenFirefox) review.customSubscription = addresses.some(url =>
        pending.get(url).some(({source}) => NetwardenListSources.needsDataConsent(url, undefined, source.preset)));
      return review;
    }
    if (decision === "offline") {
      for (const entries of pending.values()) for (const entry of entries) NetwardenSettingsBackup.offline(entry);
    }
  }
  const catalog = {version: current.catalog.version % 1000000000 + 1, entries: sources.map(source => source.entry)};
  const initiators = await navigation.update(current.initiators, settings);
  const rules = rulesFor(settings, initiators, catalog);
  await preflightRules(current.rules, rules);
  const oldIds = current.settings.enabled ? current.catalog.entries.flatMap(entry => entry.ids) : [];
  if (globalThis.NetwardenFirefox) NetwardenRequestMatcher.clear();
  // Keep the old catalog until the final IndexedDB commit. A cold worker can use
  // the journal and the native catalog marker to undo an interrupted restore.
  // Only the private recovery journal carries the backend hint. Normalizing
  // its settings drops the hint before preferences are saved or exported.
  await store.prepareRestore(retainedDynamicAds(current) ? {...current.settings, dynamicAds: true} : current.settings);
  try {
    await automaticBlocks.pauseNavigation(current.catalog.version);
    await warnings.revokeAll();
    await applyRules(current.rules, rules, oldIds,
      settings.enabled ? scopedFeeds(sources.flatMap(source => source.rules), settings) : []);
    await syncYouTubePlayer(settings);
    await localStore.set({settings});
    await store.replaceAll(sources, catalog.version);
  } catch (error) {
    state = undefined;
    NetwardenRequestMatcher.clear();
    await load();
    throw error;
  }
  NetwardenRequestMatcher.clear();
  pendingImports.clear();
  reports.clear();
  state = {settings, initiators, rules, catalog};
  await automaticBlocks.invalidate(catalog.version).catch(() => {});
  if (initiators !== current.initiators) {
    await chrome.storage.session.set({navigationInitiators: initiators}).catch(() => { state = undefined; });
  }
  await badges.configure(settings.enabled, settings.language).catch(() => {});
  return {...listResponse(catalog), settings};
}

// A page-world notification is needed for roots attached to an existing host.
// It carries only a DOM node. The isolated guard obtains the real root from Chromium.
function notifyFormRoots(enabled) {
  const marker = Symbol.for("NETwarden.formRoots");
  const proto = Element.prototype;
  const entry = proto[marker];
  if (!enabled) {
    if (entry && proto.attachShadow === entry.wrapped) Object.defineProperty(proto, "attachShadow", entry.descriptor);
    delete proto[marker];
    return;
  }
  if (entry) return;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "attachShadow");
  if (!descriptor?.configurable || typeof descriptor.value !== "function") return;
  function wrapped(init) {
    const root = Reflect.apply(descriptor.value, this, [init]);
    if (this.isConnected) this.dispatchEvent(new Event("netwarden:form-root", {bubbles: true, composed: true}));
    else document.dispatchEvent(new MouseEvent("netwarden:form-root", {relatedTarget: this}));
    return root;
  }
  Object.defineProperty(proto, "attachShadow", {...descriptor, value: wrapped});
  Object.defineProperty(proto, marker, {value: {descriptor, wrapped}, configurable: true});
}

// Executed on demand in the top frame's isolated world. Never return paths,
// query strings, page text or code. A script tag is a hint, not proof of trust.
function sampleScriptHosts(site, limit) {
  if (window !== window.top || !/^https?:$/.test(location.protocol) ||
      location.hostname.replace(/\.$/, "") !== site) return null;
  const scripts = Object.getOwnPropertyDescriptor(Document.prototype, "scripts").get.call(document);
  if (scripts.length > 512) return null;
  const hosts = new Set();
  for (const script of scripts) {
    if (!(script instanceof HTMLScriptElement)) continue;
    const src = script.src;
    if (!src || typeof src !== "string") continue;
    if (src.length > 16384) return null;
    let url;
    try { url = new URL(src); } catch { continue; }
    if (!/^https?:$/.test(url.protocol)) continue;
    const host = url.hostname.replace(/\.$/, "");
    if (host === site || host.endsWith("." + site)) continue;
    hosts.add(host);
    if (hosts.size > limit) return null;
  }
  return [...hosts];
}

async function inspectScriptSources(site) {
  const tabs = await chrome.tabs.query({url: ["http://" + site + "/*", "https://" + site + "/*"]});
  const eligible = tabs.filter(tab => tab.incognito === false && Number.isInteger(tab.id) &&
    tab.id >= 0 && tab.url && new URL(tab.url).hostname === site);
  // A sleeping duplicate still makes the choice ambiguous. Never wake one to inspect it.
  if (eligible.length !== 1 || eligible[0].frozen || eligible[0].discarded) return {ok: false};
  const [frame] = await chrome.scripting.executeScript({target: {tabId: eligible[0].id}, world: "ISOLATED",
    func: sampleScriptHosts, args: [site, policy.maxScriptSources]});
  const sources = frame?.result;
  if (frame?.frameId !== 0 || !Array.isArray(sources) || sources.length > policy.maxScriptSources ||
      !sources.every(host => typeof host === "string" && policy.profileHost(host) === host &&
        host !== site && !host.endsWith("." + site))) return {ok: false};
  return {ok: true, sources};
}

async function handle(message, source, prepared) {
  const current = await load();
  if (source.warning) return warnings.page(message, source, current, serialized);
  switch (message.type) {
    case "openLinkWarning": return {ok: false, error: "notAllowed"};
    case "exportBackup":
    case "restoreBackup":
      if (!source.options || source.incognito || typeof message.token !== "string" ||
          !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(message.token)) {
        return {ok: false, error: "notAllowed"};
      }
      if (message.type === "restoreBackup") return restoreBackup(current, message, prepared);
      try {
        const file = await NetwardenSettingsBackup.create(current.settings, current.catalog.entries, store.read);
        await store.stageTransfer(message.token, file);
        return {ok: true};
      } catch (error) {
        return {ok: false, error: error.message === "backupTooLarge" ? "backupTooLarge" : "storageError"};
      }
    case "getBlockCount":
      if (!source.popup || !Number.isInteger(message.tabId) || message.tabId < 0) return { ok: false, error: "notAllowed" };
      return { ok: true, count: await badges.get(message.tabId) };
    case "getAutoBlocks":
    case "clearAutoBlocks":
      if (!source.options) return { ok: false, error: "notAllowed" };
      if (source.incognito) return { ok: true, entries: [], total: 0, offset: 0, available: true };
      if (message.type === "clearAutoBlocks") await automaticBlocks.clear(current.catalog.version);
      if (message.offset !== undefined) {
        return { ok: true, available: true, ...await automaticBlocks.page(current.catalog.version, message.offset) };
      }
      return { ok: true, entries: await automaticBlocks.list(current.catalog.version), available: true };
    case "blockedInteraction":
      if (source.extensionPage || !current.settings.enabled) return { ok: false, error: "notAllowed" };
      await badges.increment(source.tabId, serialized);
      return { ok: true };
    case "addDefaultLists":
      if (!source.options || source.incognito || Object.keys(message).length !== 1) return {ok: false, error: "notAllowed"};
      await addDefaultLists(current);
      return listResponse(current.catalog);
    case "getLists":
      return source.options ? {...listResponse(current.catalog), subscriptionsAllowed: !source.incognito} :
        { ok: false, error: "notAllowed" };
    case "beginImport":
      if (!source.options || (source.incognito && message.url)) return {ok: false, error: "notAllowed"};
      return beginImport(message, source.documentId || source.tabId);
    case "importList":
    case "removeList":
      if (!source.options) return { ok: false, error: "notAllowed" };
      if (source.incognito && (message.source || message.category !== undefined)) return {ok: false, error: "notAllowed"};
      if (message.importToken !== undefined) {
        const intent = pendingImports.get(message.importToken);
        if (!intent || intent.owner !== (source.documentId || source.tabId) || intent.name !== message.name ||
            intent.expires < Date.now() || intent.url !== message.source?.url ||
            (message.source?.type === "file" && intent.filename !== message.source.filename)) {
          return {ok: false, error: "invalidList"};
        }
      }
      {
        const result = await changeList(current, message, undefined, prepared);
        if (result.ok && message.importToken) pendingImports.delete(message.importToken);
        return result;
      }
    case "restoreYouTubePlayer": {
      if (!source.playerDocument) return { ok: false, error: "notAllowed" };
      void updatePlayerTab({tabId: source.tabId, documentId: source.playerDocument, host: new URL(source.webUrl).hostname});
      return { ok: true };
    }
    case "getSettings": {
      const effective = source.extensionPage ? current.settings : documentSettings(current.settings, source.siteUrl);
      if (!source.extensionPage && source.documentId && (current.settings.blockUnsafePasswords || message.hadPasswordGuard)) {
        void chrome.scripting.executeScript({target: {tabId: source.tabId, documentIds: [source.documentId]}, world: "MAIN",
          func: notifyFormRoots, args: [effective.enabled && effective.blockUnsafePasswords],
          injectImmediately: true}).catch(() => {});
      }
      // Chromium reconciles its badge alongside registration. On Firefox the
      // toolbar has its own queue entry immediately after this settings read.
      const restore = !globalThis.NetwardenFirefox && source.topLevelWebDocument && current.settings.enabled ?
        badges.restore(source.tabId).catch(() => {}) : undefined;
      await Promise.all([update(current, null, source), restore]);
      return message.includeSettings === false ? {ok: true} : {ok: true, settings: effective,
        ...(source.extensionPage && await offerDefaults(current, source) && {offerDefaultLists: true})};
    }
    case "openProtectionControls":
      if (!source.mail || !current.settings.webmailPrompt || current.settings.enabled) return {ok: false, error: "notAllowed"};
      await chrome.tabs.create({url: chrome.runtime.getURL("popup.html")});
      return {ok: true};
    case "setPopupProtection": {
      if (!source.popup || typeof message.enabled !== "boolean") return { ok: false, error: "notAllowed" };
      const enabledChanged = current.settings.enabled !== message.enabled;
      await updateFromControls(current, {enabled: message.enabled}, source, message);
      return { ok: true, settings: current.settings, enabledChanged };
    }
    case "updateSettings":
      if (!source.options && !source.popup) return { ok: false, error: "notAllowed" };
      if (message.patch?.siteLevels !== undefined) return {ok: false, error: "notAllowed"};
      if (message.patch?.pausedSites !== undefined) {
        if (source.incognito) return {ok: false, error: "sitePrivate"};
        if (message.previousSites && JSON.stringify(message.previousSites) !== JSON.stringify(current.settings.pausedSites)) {
          return {ok: false, error: "siteChanged"};
        }
      }
      if (!policy.validPatch(message.patch)) return { ok: false, error: "invalidSettings" };
      if (message.previousList !== undefined) {
        const keys = Object.keys(message.patch);
        const list = current.settings[keys[0]];
        if (keys.length !== 1 || !Array.isArray(list) || !Array.isArray(message.previousList) ||
            message.previousList.length !== list.length || list.some((item, index) => item !== message.previousList[index])) {
          return {ok: false, error: "listChanged"};
        }
      }
      if (Object.keys(message.patch).every(key => key === "theme" || key === "language")) {
        await updateAppearance(current, message.patch);
      } else {
        await updateFromControls(current, message.patch, source, message);
      }
      break;
    default:
      return { ok: false, error: "notAllowed" };
  }
  return { ok: true, settings: current.settings };
}

// On a fresh worker, discard leftover permits before processing any new action.
const downloadSlots = Array.from({length: 4}, (_, i) => 40 + i);
const activeDownloads = new Set();

async function downloadSubscription(address, validators, category, preset) {
  address = NetwardenListSources.normalizeUrl(address);
  if (preset !== undefined && (!NetwardenListSources.isDefault(address, preset) || category !== undefined)) {
    throw new Error("invalidList");
  }
  if (category !== undefined && category !== NetwardenListSources.categoryFor(address)) {
    throw new Error("invalidList");
  }
  const id = downloadSlots.find(slot => !activeDownloads.has(slot));
  if (id === undefined) throw new Error("downloadFailed");
  activeDownloads.add(id);
  try {
    // Limit this short-lived exception to a background GET to the requested HTTPS host.
    // Web pages always have a nonnegative tab ID.
    await dnr.updateSessionRules({removeRuleIds: [id], addRules: [{id, priority: 10, action: {type: "allow"},
      condition: {tabIds: [-1], initiatorDomains: [extensionBase.hostname], requestDomains: [new URL(address).hostname],
        urlFilter: "|https://", resourceTypes: ["xmlhttprequest"], requestMethods: ["get"]}}]});
    return await NetwardenListSources.fetchUpdate(address, validators, category, preset);
  } finally {
    try { await dnr.updateSessionRules({removeRuleIds: [id]}); }
    finally { activeDownloads.delete(id); }
  }
}

const trustedStorage = globalThis.NetwardenPrivateStorage || chrome.storage.local.setAccessLevel({accessLevel: "TRUSTED_CONTEXTS"});
serialized(async () => {
  await trustedStorage;
  // Retry independently while the queue still excludes new permits and downloads.
  const clearDownloads = async () => {
    const obsolete = await dnr.getSessionRules({ruleIds: downloadSlots});
    if (obsolete.length) await dnr.updateSessionRules({removeRuleIds: obsolete.map(rule => rule.id)});
  };
  for (const clear of [warnings.clearOrphans, clearDownloads]) {
    try { await clear(); } catch { await clear().catch(() => {}); }
  }
}).catch(() => {});
// This listener runs after a terminal error. Chromium handles the network decision
// in DNR without waiting for JavaScript, including when the worker is asleep.
// These short-lived counters contain no destinations. Identity ties queued
// observations to one navigation even when an asynchronous lookup finishes late.
const reports = new Map();

function reportFor(tabId) {
  if (!reports.has(tabId)) {
    if (reports.size >= 128) reports.delete(reports.keys().next().value);
    reports.set(tabId, {rows: new Map(), limited: false, version: state?.catalog.version});
  }
  return reports.get(tabId);
}

function countObservation(item, id, catalog, matches) {
  const {request, report, count} = item;
  if (!report || reports.get(request.tabId) !== report) return;
  // A burst can fill the queue while the first lookup is still pending.
  report.version ??= catalog.version;
  if (report.version !== catalog.version) return;
  const kind = id === 3 ? "manual" : id === 1 || id === 7 ? "mode" :
    scriptRuleIds.includes(id) ? "scripts" : automaticBlocks.kindFor(id, new URL(request.url).hostname);
  // Only the browser can supply these opaque document IDs. Never retain the URL.
  const documentId = request.frameId === 0 ? request.documentId :
    request.parentFrameId === 0 ? request.parentDocumentId : undefined;
  if (!documentId) {
    report.limited = true;
    return;
  }
  const key = kind + id + ":" + documentId;
  const row = report.rows.get(key) || {kind, id, documentId, count: 0};
  if (!row.count && report.rows.size >= 32) {
    report.limited = true;
    return;
  }
  if (row.count + count >= 10000) report.limited = true;
  row.count = Math.min(row.count + count, 10000);
  // An additional match can explain an observation but is never a second block.
  for (const match of matches || []) {
    row.related ??= new Set();
    if (row.related.has(match)) continue;
    if (row.related.size >= 8) {
      report.limited = true;
      break;
    }
    row.related.add(match);
  }
  report.rows.set(key, row);
}

const pendingObservations = new Map();
let drainingObservations = false;
let activeObservation;

async function drainObservations() {
  if (drainingObservations) return;
  drainingObservations = true;
  try {
    while (pendingObservations.size) {
      const [key, item] = pendingObservations.entries().next().value;
      pendingObservations.delete(key);
      const {request, count} = item;
      activeObservation = item;
      try {
        const current = state || await serialized(load);
        const {settings, catalog} = current;
        if (!settings.enabled || (item.settings && item.settings !== settings) ||
            (item.catalog && item.catalog !== catalog)) continue;
        // A slow rule index or tab lookup must not occupy the controls queue.
        const matches = item.report && catalog.entries.length ? [] : undefined;
        const id = await NetwardenRequestMatcher.match(request, current, store.read, matches);
        if (!id || item.closed) continue;
        const regular = item.report && !await badges.isPrivate(request.tabId, () => item.closed);
        await serialized(async () => {
          if (item.closed || state !== current || current.settings !== settings || current.catalog !== catalog) return;
          await badges.increment(request.tabId, serialized, count);
          if (!regular) return;
          countObservation(item, id, catalog, matches);
          if (id < 50) return;
          await automaticBlocks.record({ruleId: id, url: request.url, type: request.type,
            incognito: false, version: catalog.version});
          if (request.type === "main_frame" && (id >= 100 || [52, 56, 57].includes(id))) {
            await warnings.native(item.warning, current, () => state, serialized);
            item.warning = undefined;
          }
        });
      } catch {
        if (item.report) item.report.limited = true;
      } finally {
        activeObservation = undefined;
        item.warning?.cancel();
      }
    }
  } finally { drainingObservations = false; }
}

function observeNetworkBlock(request) {
  const {tabId, type, url} = request;
  if (request.error !== "net::ERR_BLOCKED_BY_CLIENT" || !Number.isInteger(tabId) || tabId < 0 ||
      state?.settings.enabled === false || warnings.retryFailed(request) || url.length > 16384) return;
  let route = url;
  if (state?.settings.blockResources && subresources.includes(type)) {
    const host = new URL(url).hostname;
    // Dedicated ad and measurement domains have the same verdict for every path.
    // Keep distinct URLs for all route-specific and imported rules.
    if (NetwardenProtectionRules.dedicatedHost(host)) route = host;
  }
  const key = JSON.stringify([tabId, request.documentId, request.parentDocumentId, type, request.method, request.initiator, route]);
  const report = request.incognito === true ? null : reportFor(tabId);
  const warning = type === "main_frame" ? warnings.trackNative(request) : undefined;
  const existing = pendingObservations.get(key);
  if (existing && existing.report === report && existing.settings === state?.settings && existing.catalog === state?.catalog) {
    existing.count = Math.min(10000, existing.count + 1);
    existing.warning = warning;
    return;
  }
  if (pendingObservations.size >= 128) {
    if (type !== "main_frame") {
      if (report) report.limited = true;
      return;
    }
    const oldest = pendingObservations.keys().next().value;
    const {report: displaced, warning: stale} = pendingObservations.get(oldest);
    stale?.cancel();
    if (displaced) displaced.limited = true;
    pendingObservations.delete(oldest);
  }
  pendingObservations.set(key, {request, report, warning, settings: state?.settings, catalog: state?.catalog, count: 1});
  void drainObservations();
}

// Firefox DNR and ordinary user cancellations both emit NS_ERROR_ABORT.
// Only report the page guard's verified blocks there.
if (!globalThis.NetwardenFirefox) {
  chrome.webRequest.onErrorOccurred.addListener(observeNetworkBlock, {urls: ["http://*/*", "https://*/*"]});
}

async function updatePrivateTab(change) {
  if (!state) {
    // Wake for a tab event only when its registration or private target set needs reconciliation.
    const {navigationInitiators} = await chrome.storage.session.get("navigationInitiators");
    if (!Object.keys(navigationInitiators?.privateTabs || {}).length && !navigationInitiators?.frames?.[change.tabId]) return;
    await load();
  }
  try {
    await update(state, null, change);
  } catch {
    // Reconcile against Chromium's live private tabs after a transient rule or
    // storage failure, including when the last private tab has just closed.
    state = undefined;
    await load();
  }
}

chrome.tabs.onCreated.addListener(tab => {
  if (tab.incognito) serialized(() => updatePrivateTab({tabId: tab.id, incognito: true, created: true})).catch(() => { state = undefined; });
});
chrome.tabs.onRemoved.addListener(id => {
  warnings.cancelNative(id);
  warningCandidates.delete(id);
  reports.delete(id);
  // A deferred tab lookup must not recreate a session counter after closure.
  if (activeObservation?.request.tabId === id) activeObservation.closed = true;
  for (const [key, queued] of pendingObservations) {
    if (queued.request.tabId !== id) continue;
    queued.warning?.cancel();
    pendingObservations.delete(key);
  }
  serialized(() => Promise.allSettled([updatePrivateTab({tabId: id, closed: true}).catch(() => { state = undefined; }),
    badges.forget(id), warnings.closed(id)])).catch(() => {});
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.url || change.status === "loading") {
    warningCandidates.delete(id);
    reports.delete(id);
  }
  warnings.changed(id, change, serialized);
  // Firefox restores the badge after document registration. Keep completion
  // as a fallback for tabs without a content script, including browser pages.
  if (change.status === "complete" || (!globalThis.NetwardenFirefox && change.status === "loading")) serialized(async () => {
    if (!state) {
      if (!await badges.get(id)) return;
      await load();
    }
    await badges.restore(id);
  }).catch(() => {});
});

const cacheAlarm = "purgeExpiredBlocks";
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === warnings.alarmName) serialized(warnings.expire).catch(() => {});
  if (alarm.name === NetwardenFeedRefresh.alarmName) void feedRefresh.run().catch(() => {});
  if (alarm.name === cacheAlarm) serialized(async () => {
    const current = await load();
    await Promise.all([automaticBlocks.prune(current.catalog.version), store.clearTransfer()]);
  }).catch(() => {});
});

async function popupDocument(target, documentId) {
  if (!Number.isInteger(target?.tabId) || target.tabId < 0 || !Number.isInteger(target.windowId) ||
      target.windowId < 0 || typeof target.url !== "string" || !/^https?:\/\//.test(target.url)) return;
  const frames = { tabId: target.tabId };
  if (documentId) frames.documentIds = [documentId];
  // The browser binds the check to a document and enforces site access.
  const [frame] = await chrome.scripting.executeScript({
    target: frames, injectImmediately: true,
    func: url => window === window.top && location.href === url && document.visibilityState,
    args: [target.url]
  });
  if (frame?.frameId !== 0 || !frame.documentId) return;
  if (frame.result === "visible") return frame.documentId;
  // Firefox for Android hides the selected document while its extension panel
  // covers the screen. Both callers still check the active tab and focused window.
  if (frame.result === "hidden" && globalThis.NetwardenFirefox &&
      (await chrome.runtime.getPlatformInfo()).os === "android") return frame.documentId;
}

async function reloadPopupDocument(target, originalDocument, enabled) {
  const documentId = await originalDocument;
  if (!documentId || await popupDocument(target, documentId) !== documentId) return;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true, windowId: target.windowId });
  if (tab?.id === target.tabId && !tab.pendingUrl && (!globalThis.NetwardenFirefox || tab.status === "complete") &&
      tab.url === target.url && state?.settings.enabled === enabled) {
    await chrome.tabs.reload(target.tabId);
  }
}

function interactionCounts(summary) {
  if (!summary?.counts) return null;
  const counts = {};
  for (const reason of ["siteAd", "deceptive", "unsafePassword", "domainBlocked", "passwordDestination", "blocklist", "mode", "other"]) {
    const count = summary.counts[reason];
    if (!Number.isInteger(count) || count < 0 || count > 10000) return null;
    if (count) counts[reason] = count;
  }
  return {counts, limited: summary.limited === true};
}

async function siteDiagnostics(target) {
  const stale = {ok: false, error: "siteChanged"};
  const documentId = await popupDocument(target);
  if (!documentId) return stale;
  const active = async () => {
    const [tab] = await chrome.tabs.query({active: true, lastFocusedWindow: true, windowId: target.windowId});
    return tab?.id === target.tabId && !tab.pendingUrl && tab.url === target.url && tab.incognito === false;
  };
  if (!await active()) return stale;
  const current = await serialized(load);
  const {settings, catalog} = current;
  if (!settings.enabled) return stale;
  const [frame] = await chrome.scripting.executeScript({
    target: {tabId: target.tabId, documentIds: [documentId]}, world: "ISOLATED", injectImmediately: true,
    func: () => ({cosmetic: globalThis.NetwardenCosmetic?.summary(),
      interactions: globalThis.NetwardenInteractionSummary?.()})
  });
  if (frame?.frameId !== 0 || frame.documentId !== documentId ||
      await popupDocument(target, documentId) !== documentId || !await active() ||
      state?.settings !== settings || state?.catalog !== catalog) return stale;
  const result = frame.result?.cosmetic;
  const interactions = interactionCounts(frame.result?.interactions);
  const valid = Number.isInteger(result?.hidden) && result.hidden >= 0 && result.hidden <= 100 &&
    Number.isInteger(result.enhanced) && result.enhanced >= 0 && result.enhanced <= result.hidden;
  const cosmetic = valid ? {hidden: result.hidden, enhanced: result.enhanced, limited: result.limited === true} : null;
  const report = reports.get(target.tabId);
  const rows = [];
  const related = new Set();
  const usable = report && (report.version === undefined || report.version === catalog.version);
  if (usable) {
    const sources = new Map();
    for (const entry of catalog.entries) {
      const source = warnings.publicSource(entry);
      if (source) for (const id of entry.ids) sources.set(id, source);
    }
    for (const row of report.rows.values()) {
      if (row.documentId !== documentId) continue;
      const {id, kind, count} = row;
      for (const match of row.related || []) {
        const name = sources.get(match);
        if (name && name !== sources.get(id)) related.add(name);
      }
      const source = sources.get(id);
      rows.push(source ? {id, kind, count, source} : {id, kind, count});
    }
  }
  const limited = Boolean(usable && (report.limited || activeObservation?.report === report ||
    [...pendingObservations.values()].some(item => item.report === report)));
  return {ok: true, rows, related: [...related], cosmetic, interactions, network: !globalThis.NetwardenFirefox, limited};
}

// A stale toolbar panel must never turn a failed site edit into a global toggle.
async function changePopupSite(message) {
  const {target, expectedPause, expectedLevel} = message;
  const level = message.type === "setSiteLevel" ? message.level : undefined;
  const enabled = level ? level !== "pause" : message.enabled;
  const stale = {ok: false, error: "siteChanged"};
  const documentId = await popupDocument(target).catch(() => undefined);
  if (!documentId) return stale;
  const host = policy.normalizeHost(new URL(target.url).hostname);
  if (!host) return stale;
  // Do not wait for a renderer while holding the shared settings queue.
  if (level) {
    await serialized(load);
    if (await popupDocument(target, documentId).catch(() => undefined) !== documentId) return stale;
  }
  const result = await serialized(async () => {
    const current = await load();
    const [tab] = await chrome.tabs.query({active: true, lastFocusedWindow: true, windowId: target.windowId});
    if (tab?.id !== target.tabId || tab.pendingUrl || tab.url !== target.url || !current.settings.enabled ||
        (globalThis.NetwardenFirefox && tab.status !== "complete")) return stale;
    if (tab.incognito !== false) return {ok: false, error: "sitePrivate"};
    const settings = current.settings;
    const match = policy.pausedSite(settings, host);
    if ((match || null) !== expectedPause ||
        (level && policy.filterLevel(settings, host) !== expectedLevel) ||
        ((!level || !enabled) && enabled !== Boolean(match))) return stale;
    if (policy.evaluate(settings, tab.url, tab.url).reason === "blocklist") return {ok: false, error: "siteBlocked"};
    if (!enabled && settings.pausedSites.length >= 256) return {ok: false, error: "siteFull"};
    // The popup names the outermost pause. Remove all matching entries so
    // resuming a child actually works, without disturbing explicit siblings.
    const pausedSites = enabled ? settings.pausedSites.filter(site => host !== site && !host.endsWith("." + site)) :
      [...settings.pausedSites, host];
    const patch = {};
    if (match || !enabled) patch.pausedSites = pausedSites;
    if (enabled && level && level !== expectedLevel) {
      const entries = (settings.siteLevels || []).filter(line => !line.startsWith(host + " "));
      if (level !== "balanced") entries.push(host + " " + level);
      if (entries.length > 256) return {ok: false, error: "levelFull"};
      patch.siteLevels = entries;
    }
    if (patch.pausedSites) await update(current, patch);
    else if (patch.siteLevels) {
      // Changing only presentation does not require rebuilding any network rules.
      const next = policy.normalizeSettings({...settings, ...patch});
      try {
        await syncYouTubePlayer(next);
        await localStore.set({settings: next});
      } catch (error) {
        await syncYouTubePlayer(settings);
        throw error;
      }
      current.settings = next;
    } else return stale;
    return {ok: true, settings: current.settings};
  });
  if (result.ok) void reloadPopupDocument(target, documentId, true).catch(() => {});
  return result;
}

// Backup parsing can be large. Keep at most one decoder in memory without
// holding the controls queue during file reads. A later manual edit wins.
let restoreReads = Promise.resolve();
async function prepareAndRestore(message, source) {
  const snapshot = await serialized(async () => {
    const current = await load();
    return {catalog: current.catalog, settings: current.settings, revision: importRevision};
  });
  const prepared = await readBackup(message);
  return serialized(async () => {
    const current = await load();
    if (prepared.backup && (snapshot.catalog !== current.catalog || snapshot.settings !== current.settings ||
        snapshot.revision !== importRevision)) return {ok: false, error: "backupChanged"};
    return handle(message, source, prepared);
  });
}

// An explicit options action counts exact domain keys, never page visits.
// Stream one list at a time outside the policy queue. Bound the scratch set
// and discard a stale result rather than reporting a partial total.
let domainCount;
async function countListDomains() {
  const {catalog} = await serialized(load);
  const hosts = new Set();
  let total = 0, bytes = 0;
  for (const {summary} of catalog.entries) {
    if (!summary.blocked) continue;
    if (summary.blocked + total > 1000000) return {ok: false, error: "ruleLimit"};
    const start = total;
    for (const {condition} of await store.read(summary.name)) {
      for (const host of condition.requestDomains || []) {
        bytes += host.length;
        if (bytes > 32 * 1024 * 1024) return {ok: false, error: "ruleLimit"};
        hosts.add(host);
        if (++total % 8192 === 0) await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    if (total - start !== summary.blocked || state?.catalog !== catalog) return {ok: false, error: "unavailable"};
  }
  if (!await serialized(() => state?.catalog === catalog)) return {ok: false, error: "unavailable"};
  return {ok: true, unique: hosts.size, duplicates: total - hosts.size};
}

async function dispatchMessage(message, source) {
  if (message.type === "countListDomains") {
    if (!source.options || source.incognito || Object.keys(message).length !== 1) return {ok: false, error: "notAllowed"};
    domainCount ??= countListDomains().finally(() => { domainCount = undefined; });
    return domainCount;
  }
  let prepared;
  if (source.options && message.type === "importList" && !(source.incognito && message.source)) {
    const old = await serialized(async () => {
      const entries = (await load()).catalog.entries;
      return entries.find(entry => message.source?.type === "https" ?
        entry.source?.url === message.source.url : entry.summary.name === message.name);
    });
    prepared = await prepareFeed(message.text, message.source?.url, old, message.source?.preset);
  } else if (source.options && !source.incognito && message.type === "restoreBackup" &&
      typeof message.token === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(message.token)) {
    const restore = restoreReads.then(() => prepareAndRestore(message, source));
    restoreReads = restore.catch(() => {});
    return restore;
  }
  const response = serialized(() => handle(message, source, prepared));
  if (globalThis.NetwardenFirefox && message.type === "getSettings" && source.topLevelWebDocument) {
    // Reserve both operations in the same turn. The document can apply its
    // policy before slow toolbar calls finish, but a close or pause still
    // runs after the badge update and cannot be undone by a late write.
    serialized(async () => {
      if ((await response).ok && state?.settings.enabled) await badges.restore(source.tabId);
    }).catch(() => {});
  }
  return response;
}

// The dashboard reports saved configuration, never browser activity or site identities.
// Keep it out of sourceOf so it cannot use the options, popup or warning protocols.
function dashboardSnapshot({settings, catalog}) {
  const capturedAt = Date.now();
  const windowMs = 2 * 60 * 60 * 1000;
  const https = {windowMs, total: 0, recent: 0, overdue: 0, failed: 0, unknown: 0,
    rules: 0, recentRules: 0};
  const lists = {total: catalog.entries.length, https, categories: 0, files: 0, snapshots: 0,
    rules: 0, capacity: feedCapacity(settings), domains: 0, urls: 0, exclusions: 0, skipped: 0};
  for (const {source, ids, summary} of catalog.entries) {
    lists.rules += ids.length;
    for (const [field, count] of [["domains", summary.blocked], ["urls", summary.urls],
      ["exclusions", summary.exceptions], ["skipped", summary.skipped]]) {
      // Old catalog formats may lack a counter. Never present missing data as zero.
      if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(lists[field]) ||
          !Number.isSafeInteger(lists[field] + count)) lists[field] = null;
      else lists[field] += count;
    }
    if (source?.type === "https") {
      https.total++;
      https.rules += ids.length;
      if (NetwardenListSources.categoryFor(source.url)) lists.categories++;
      const last = source.lastChecked;
      if (source.status === "error") https.failed++;
      else if (source.status !== "current" || !Number.isSafeInteger(last) || last <= 0 ||
          last > capturedAt) https.unknown++;
      else if (capturedAt - last <= windowMs) {
        https.recent++;
        https.recentRules += ids.length;
      } else https.overdue++;
    } else if (source?.type === "file") lists.files++;
    else lists.snapshots++;
  }
  const switches = ["blockResources", "blockDeceptive", "cosmeticFiltering", "blockUnsafePasswords",
    "blockWebSockets", "restrictBaseUri", "protectDomains", "guardPasswordDestination", "restrictScriptSources"];
  const protections = Object.fromEntries(switches.map(key => [key, settings[key] === true]));
  const counts = {};
  for (const key of ["allowlist", "blocklist", "pausedSites", "protectedDomains", "scriptProfiles"]) {
    counts[key] = settings[key].length;
  }
  return {ok: true, language: settings.language, theme: settings.theme,
    snapshot: {schema: 1, scope: "local-configuration", capturedAt,
      enabled: settings.enabled, mode: settings.mode, protections, counts, lists,
      sample: {expected: settings.enabled ? Math.min(3, lists.rules) : 0, found: null}}};
}

// Only a dashboard request can trigger this read. Never hold the policy queue
// while the browser materializes rules, or send rule conditions to the page.
async function readDashboard() {
  const {settings, catalog} = await serialized(load);
  const response = dashboardSnapshot({settings, catalog});
  const {sample} = response.snapshot;
  if (!sample.expected) return response;
  const ids = catalog.entries.flatMap(entry => entry.ids).sort((a, b) => a - b);
  const ruleIds = [...new Set([ids[0], ids[Math.floor(ids.length / 2)], ids.at(-1)])];
  // Exclusion arrays can exceed the normal 4096-domain rule chunk. Skip
  // expensive or legacy samples rather than loading them on a mobile device.
  if (ruleIds.length !== sample.expected || catalog.entries.some(entry =>
    (!Number.isSafeInteger(entry.summary.exceptions) || entry.summary.exceptions < 0 ||
      entry.summary.exceptions > 4096) && ruleIds.some(id => entry.ids.includes(id)))) return response;
  try {
    const rules = await dnr.getDynamicRules({ruleIds});
    // Wait for any in-flight policy write to finish, including its storage commit.
    if (!await serialized(() => state?.settings === settings && state.catalog === catalog)) return response;
    sample.found = ruleIds.filter(id => rules.some(rule => rule.id === id && rule.priority === 2 &&
      rule.action?.type === "block" && rule.condition?.resourceTypes?.includes("main_frame"))).length;
  } catch {
    // An unavailable or stale observation must never look like zero installed rules.
    sample.found = null;
  }
  return response;
}

// A cold preview must not initialize the worker's rules, migrate the catalog
// or start subscriptions. Read only the saved configuration, outside the queue.
async function coldPreviewSnapshot() {
  await trustedStorage;
  const [local, catalog] = await Promise.all([localStore.get("settings"), store.snapshot()]);
  if (catalog.rollback) throw new Error("unavailable");
  const settings = policy.normalizeSettings(local.settings);
  return {settings, catalog, rules: rulesFor(settings, navigation.empty, catalog)};
}

async function previewDecision(url, {settings, catalog, rules}) {
  const host = url.hostname;
  const result = (decision, evidence = []) => ({ok: true, host, decision, evidence});
  if (!settings.enabled) return result("off");

  // Direct requests have no initiating document, click mode or one-visit permit.
  const ids = NetwardenRequestMatcher.directNavigation(url, rules);
  const domainMatch = domain => domain === host || host.endsWith("." + domain);
  if (ids[0] === 3) {
    return result("blocked", [{kind: "manual", ruleId: 3, domain: settings.blocklist.find(domainMatch)}]);
  }
  const pause = policy.pausedSite(settings, host);
  if (pause) return result("paused", [{kind: "paused", ruleId: 5, domain: pause}]);
  if (ids[0] === 2) {
    return result("allowed", [{kind: "allowed", ruleId: 2, domain: settings.allowlist.find(domainMatch)}]);
  }
  // With no automatic filters or link restrictions there may be no native allow rule.
  if (settings.allowlist.some(domainMatch)) return result("allowed");

  const limit = 8;
  const evidence = ids.map(ruleId => {
    const brand = (ruleId === 56 || ruleId === 57) && NetwardenThreats.misleadingBrand(host);
    return brand?.ruleId === ruleId ? brand : {kind: "builtin", ruleId};
  });
  if (evidence.length <= limit) {
    evidence.push(...await warnings.listEvidence(url, catalog, {publicOnly: true, limit: limit + 1 - evidence.length}));
  }
  if (!evidence.length) return result("unmatched");
  const response = result("blocked", evidence.slice(0, limit));
  if (evidence.length > limit) response.truncated = true;
  return response;
}

async function previewNavigation(url) {
  // Retain identities, since the normal update path mutates the state object.
  const current = await serialized(() => state && {settings: state.settings, catalog: state.catalog, rules: state.rules});
  const result = await previewDecision(url, current || await coldPreviewSnapshot());
  const valid = await serialized(() => state?.settings === current?.settings && state?.catalog === current?.catalog);
  return valid ? result : {ok: false, error: "unavailable"};
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type === "getDashboard") {
    if (!Object.hasOwn(message, "type") || Object.keys(message).length !== 1 ||
        sender.id !== chrome.runtime.id || sender.origin !== extensionOrigin ||
        sender.url !== chrome.runtime.getURL("dashboard.html") || sender.frameId !== 0 ||
        !Number.isInteger(sender.tab?.id) || sender.tab.id < 0 || sender.tab.incognito !== false ||
        chrome.extension?.inIncognitoContext === true) {
      reply({ok: false, error: "notAllowed"});
      return false;
    }
    readDashboard().then(reply,
      () => reply({ok: false, error: "storageError"}));
    return true;
  }
  if (message?.type === "getOpaqueSettings" && sender.id === chrome.runtime.id && sender.origin === "null" &&
      Number.isInteger(sender.tab?.id) && sender.tab.id >= 0 && Number.isInteger(sender.frameId) &&
      /^(?:https?:|about:(?:blank|srcdoc)(?:[#?]|$)|data:|blob:)/.test(sender.url)) {
    serialized(load).then(current => reply({ok: true, settings: documentSettings(current.settings, sender.tab.url)}),
      () => reply({ok: false, error: "storageError"}));
    return true;
  }
  const source = sourceOf(sender);
  if (!source || !message || typeof message !== "object") {
    reply({ ok: false, error: "notAllowed" });
    return false;
  }
  if (message.type === "previewNavigation") {
    if (!source.options || source.incognito || sender.frameId !== 0 || sender.url !== chrome.runtime.getURL("options.html") ||
        !Number.isInteger(sender.tab?.id) || sender.tab.id < 0 || sender.tab.incognito !== false ||
        !Object.hasOwn(message, "type") || !Object.hasOwn(message, "address") || Object.keys(message).length !== 2) {
      reply({ok: false, error: "notAllowed"});
      return false;
    }
    const url = NetwardenListSources.previewAddress(message.address);
    if (!url) {
      reply({ok: false, error: "invalidUrl"});
      return false;
    }
    previewNavigation(url).then(reply, () => reply({ok: false, error: "unavailable"}));
    return true;
  }
  if (message.type === "inspectScriptSources") {
    const site = policy.profileHost(message.site);
    if (!source.options || source.incognito || sender.tab?.incognito !== false || !site || site !== message.site) {
      reply({ok: false, error: "notAllowed"});
      return false;
    }
    // A sleeping tab must never hold up a settings update or a navigation.
    inspectScriptSources(site).then(reply, () => reply({ok: false}));
    return true;
  }
  if (message.type === "getPendingWarning" || message.type === "reviewBlock") {
    const review = message.type === "reviewBlock";
    if (globalThis.NetwardenFirefox || !source.popup || sender.tab || source.incognito ||
        sender.url !== chrome.runtime.getURL("popup.html") ||
        !Number.isInteger(message.tabId) || message.tabId < 0 ||
        !Number.isInteger(message.windowId) || message.windowId < 0 ||
        (review ? typeof message.token !== "string" || message.token.length !== 36 : message.token !== undefined) ||
        Object.keys(message).length !== (review ? 4 : 3)) {
      reply({ok: false, error: "notAllowed"});
      return false;
    }
    serialized(async () => warnings.review(message, await load())).then(reply, () => reply({ok: false, error: "siteChanged"}));
    return true;
  }
  if (message.type === "getSiteDiagnostics") {
    if (!source.popup || sender.tab || source.incognito) {
      reply({ok: false, error: "notAllowed"});
      return false;
    }
    siteDiagnostics(message.target).then(reply, () => reply({ok: false, error: "siteChanged"}));
    return true;
  }
  if (message.type === "setSiteProtection" || message.type === "setSiteLevel") {
    const valid = message.type === "setSiteLevel" ?
      ["pause", "essential", "balanced", "enhanced"].includes(message.level) : typeof message.enabled === "boolean";
    if (!source.popup || sender.tab || source.incognito || !valid) {
      reply({ok: false, error: "notAllowed"});
      return false;
    }
    changePopupSite(message).then(reply, error => reply({ok: false,
      error: ["ruleLimit", "unsupportedRule"].includes(error.message) ? error.message : "updateError"}));
    return true;
  }
  if (message.type === "downloadSubscription") {
    if (!source.options || source.incognito) {
      reply({ok: false, error: "notAllowed"});
      return false;
    }
    // Start the fetch after orphan cleanup, outside the settings transaction.
    serialized(() => {}).then(() => downloadSubscription(message.url, undefined, message.category, message.preset)).then(
      result => reply({ok: true, ...result}), error => reply({ok: false, error: error.message}));
    return true;
  }
  if (message.type === "openLinkWarning") {
    if (!source.topLevelWebDocument || !source.documentId || warningCandidates.has(source.tabId) || warningCandidates.size >= 64) {
      reply({ok: false, error: "notAllowed"});
      return false;
    }
    warningCandidates.set(source.tabId, source);
    // The page guard already canceled the click. Let a new navigation take
    // precedence before checking the original document outside the controls queue.
    const deadline = Date.now() + warnings.candidateLifetime;
    const ownsTab = () => warningCandidates.get(source.tabId) === source;
    const valid = () => ownsTab() && Date.now() < deadline;
    const settled = new Promise(resolve => setTimeout(resolve, warnings.settleMs));
    settled.then(() => valid() && warnings.verifyDocument(source)).then(verified => verified && valid() ?
      serialized(async () => warnings.link(source, message.target, await load(), valid)) : {ok: false, error: "notAllowed"})
      .then(reply, () => reply({ok: false, error: "notAllowed"}))
      .finally(() => { if (ownsTab()) warningCandidates.delete(source.tabId); });
    return true;
  }
  // Start the document check at the click. A suspended renderer must not hold up settings writes.
  const originalDocument = source.popup && !sender.tab && message.type === "setPopupProtection" && typeof message.enabled === "boolean" ?
    popupDocument(message.target).catch(() => undefined) : undefined;
  dispatchMessage(message, source).then(result => {
    if (result.enabledChanged && originalDocument) {
      // The popup may close on commit. Keep the reload independent of the settings queue.
      void reloadPopupDocument(message.target, originalDocument, message.enabled).catch(() => {});
    }
    if (result.ok && ["importList", "removeList", "restoreBackup"].includes(message.type)) {
      // Invalidate destination previews in other open settings tabs as well.
      void localStore.set({listRefreshRevision: crypto.randomUUID()}).catch(() => {});
      void feedRefresh.schedule(state?.catalog.entries).catch(() => {});
    }
    reply(result);
  }, error => {
    if (error?.message === "unsupportedRule") return reply({ok: false, error: "unsupportedRule"});
    const capacity = /ruleLimit|quota|limit exceeded|too many rules|too large/i.test(error?.message);
    reply({ ok: false, error: capacity ? "ruleLimit" : "storageError" });
  });
  return true;
});

function reconcile() {
  void badges.initializeToolbar().catch(() => {});
  serialized(async () => {
    state = undefined;
    await load();
    if (!await chrome.alarms.get(cacheAlarm)) {
      await chrome.alarms.create(cacheAlarm, { periodInMinutes: 60 });
    }
  }).then(() => feedRefresh.run()).catch(() => { /* The next alarm retries reconciliation. */ });
}

async function restoreOpenDocuments() {
  const [guard] = chrome.runtime.getManifest().content_scripts;
  const tabs = await chrome.tabs.query({ url: guard.matches, discarded: false });
  // Frozen documents may resume later. Start each tab independently so a closed,
  // restricted or suspended tab cannot delay the guard in another document.
  await Promise.allSettled(tabs.filter(tab => Number.isInteger(tab.id) && tab.id >= 0).map(tab =>
    chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: guard.all_frames },
      files: guard.js,
      world: "ISOLATED",
      injectImmediately: true
    })
  ));
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") freshInstallPending = true;
  reconcile();
  if (reason === "install" || reason === "update") {
    void restoreOpenDocuments().catch(() => { /* The browser may already be shutting down. */ });
  }
});
// Some Chromium versions discard alarms on restart. A cold worker can restore
// the timer from its catalog without downloading anything on a page event.
void chrome.alarms.get(NetwardenFeedRefresh.alarmName).then(async alarm => {
  if (!alarm && (await store.snapshot()).entries.length) await feedRefresh.schedule();
}).catch(() => {});
chrome.runtime.onStartup.addListener(() => {
  // A transfer can be abandoned when the browser closes with the options page open.
  void store.clearTransfer().catch(() => {});
  reconcile();
});
storageChanges.addListener((changes, area) => {
  if (area !== "local" || !changes.settings) return;
  const settings = policy.normalizeSettings(changes.settings.newValue);
  latestSettingsNotification = settings;
  void chrome.tabs.query({discarded: false}).then(tabs => {
    if (latestSettingsNotification !== settings) return;
    // A tab can navigate between query and delivery. Resolve overrides using
    // the receiving document's sender, never a URL from a stale tab snapshot.
    const notification = {type: "refreshDocumentSettings"};
    if (!settings.enabled || (!settings.pausedSites.length && !settings.siteLevels?.length)) {
      notification.settings = documentSettings(settings);
    }
    for (const tab of tabs) {
      if (Number.isInteger(tab.id)) chrome.tabs.sendMessage(tab.id, notification).catch(() => {});
    }
  }).catch(() => {});
  // Includes preferences changed in another extension context, such as split incognito.
  serialized(async () => {
    const { settings } = await localStore.get("settings");
    if (state && JSON.stringify(state.settings) === JSON.stringify(policy.normalizeSettings(settings))) return;
    state = undefined;
    await load();
  }).catch(() => { state = undefined; });
});
