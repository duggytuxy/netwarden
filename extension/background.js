"use strict";

importScripts("threats.js", "policy.js", "locale-data.js", "i18n.js", "list-parser.js", "import-store.js", "import-rules.js", "protection-rules.js",
  "block-count.js", "auto-blocks.js", "request-matcher.js", "settings-backup.js", "list-sources.js", "feed-refresh.js", "youtube-player-data.js", "warning-broker.js", "navigation-initiators.js");

const policy = globalThis.NetwardenPolicy;
const navigation = globalThis.NetwardenNavigationInitiators;
const dnr = chrome.declarativeNetRequest;
const store = globalThis.NetwardenImportStore;
const badges = globalThis.NetwardenBlockCount;
const automaticBlocks = globalThis.NetwardenAutoBlocks;
const warnings = globalThis.NetwardenWarnings;
// Only initiator rules depend on the browsing session. The warning broker owns its permits.
const sessionCoreIds = [1, 7];
const durableCoreIds = [2, 3, 4, 5, 6, ...Array.from({ length: 30 }, (_, i) => 50 + i)];
const subresources = NetwardenProtectionRules.resourceTypes;
const allResources = ["main_frame", ...subresources];
const navigationOnly = ["main_frame"];
let queue = Promise.resolve();
let state;
let freshInstallPending = false;
let playerMatches;
const playerHosts = ["m.youtube.com", "www.youtube.com", "youtube.com"];
const pendingPlayerTabs = new Map();

async function updatePlayerTab(target) {
  const {tabId} = target;
  const running = pendingPlayerTabs.has(tabId);
  pendingPlayerTabs.set(tabId, target);
  if (running) return;
  // A tab can freeze between query and injection. Keep its newest request and
  // let other tabs and settings transactions proceed while Chromium waits.
  do {
    target = pendingPlayerTabs.get(tabId);
    const hosts = playerHosts.filter(host => playerMatches.includes("https://" + host + "/*"));
    try {
      await chrome.scripting.executeScript({target, func: NetwardenConfigureYouTubePlayer,
        args: [hosts], world: "MAIN", injectImmediately: true});
    } catch { /* The document may have closed, navigated or lost site access. */ }
  } while (pendingPlayerTabs.get(tabId) !== target);
  pendingPlayerTabs.delete(tabId);
}

async function syncYouTubePlayer(settings) {
  const id = "youtube-player-data";
  const hostRules = policy.compileHostRules(settings);
  const hosts = settings.enabled && settings.blockResources ? playerHosts.filter(host => {
    const url = new URL("https://" + host + "/");
    return policy.evaluate(settings, url, url, hostRules).reason !== "allowlist";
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

function rulesFor(settings, initiators, catalog) {
  if (!settings.enabled) return [];
  const httpTypes = settings.blockResources ? allResources : navigationOnly;
  const resourceTypes = settings.blockWebSockets ? [...httpTypes, "websocket"] : httpTypes;
  const regexFilter = settings.blockWebSockets ? "^(https?|wss?)://" : "^https?://";
  const rules = NetwardenProtectionRules.build(settings);
  const automatic = catalog.entries.length > 0 || rules.length > 0;
  if (automatic || settings.blocklist.length || settings.allowlist.length) {
    // Imported domain rules cannot specify HTTP methods when they cover WebSockets.
    // Exempt all other non-HTTP schemes once, keeping the rule budget per source.
    // Older workers compare only priorities. Offset the WebSocket marker beyond
    // both scopes of the current and adjacent versions of an interrupted edit.
    const priority = 10 + 2 * catalog.version + Number(settings.blockResources) + (settings.blockWebSockets ? 4 : 0);
    rules.push({ id: 4, priority, action: { type: "allow" },
      condition: settings.blockWebSockets ? { resourceTypes: httpTypes, excludedRequestMethods: NetwardenImportRules.methods } :
        { resourceTypes: navigationOnly, regexFilter: "^https?://$" } });
    if (settings.blockResources) {
      rules.push({ id: 5, priority: 10, action: { type: "allow" },
        condition: { initiatorDomains: [chrome.runtime.id], resourceTypes: subresources } });
    }
  }
  navigation.addRules(rules, settings.mode, initiators);
  if ((automatic || settings.mode !== "listed") && settings.allowlist.length) {
    rules.push({ id: 2, priority: 3, action: { type: "allow" },
      condition: { requestDomains: settings.allowlist, regexFilter, resourceTypes } });
  }
  if (settings.blocklist.length) {
    rules.push({ id: 3, priority: 4, action: { type: "block" },
      condition: { requestDomains: settings.blocklist, regexFilter, resourceTypes } });
  }
  if (settings.restrictBaseUri) {
    const condition = { regexFilter: "^https?://", resourceTypes: ["main_frame", "sub_frame"] };
    if (settings.allowlist.length) condition.excludedRequestDomains = settings.allowlist;
    // Apply to each document by its own host, including frames loaded by the extension.
    // Appending a separate policy keeps the site's original CSP enforceable.
    rules.push({ id: 6, priority: 11, action: { type: "modifyHeaders", responseHeaders: [
      { header: "content-security-policy", operation: "append", value: "base-uri 'self'" }
    ] }, condition });
  }
  // Chrome 119 shares one budget between stores. A full legacy catalog must
  // keep every filter even when private and regular tabs both need a navigation rule.
  if (!dnr.MAX_NUMBER_OF_DYNAMIC_RULES && dnr.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES && settings.blockResources) {
    const durable = rules.filter(rule => !sessionCoreIds.includes(rule.id)).length;
    const feedCount = catalog.entries.reduce((sum, entry) => sum + entry.ids.length, 0);
    if (feedCount + durable + sessionCoreIds.length > dnr.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES) {
      NetwardenProtectionRules.combineAdRoutes(rules);
    }
  }
  return rules;
}

function feedCapacity(settings) {
  // Leave space for every navigation, manual and built-in rule in standby too.
  // Profiles without the optional document rule retain their full previous capacity.
  const reserved = 5 + Number(settings.restrictBaseUri === true) +
    NetwardenProtectionRules.build({ ...policy.defaults(), enabled: true }).length;
  // Keep the existing import budget on browsers with larger dynamic allowances.
  // Chrome 119 still shares a 5,000 rule budget across both stores.
  const capacity = dnr.MAX_NUMBER_OF_DYNAMIC_RULES || dnr.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES || 5000;
  return Math.min(capacity, 5000) - reserved;
}

function scopedFeeds(rules, settings) {
  if (!settings.enabled) return [];
  if (!settings.blockResources && !settings.blockWebSockets) return rules;
  const httpTypes = settings.blockResources ? allResources : navigationOnly;
  const domainTypes = settings.blockWebSockets && [...httpTypes, "websocket"];
  return rules.map(rule => {
    const condition = { ...rule.condition, resourceTypes: httpTypes };
    if (domainTypes && NetwardenImportRules.coversDomain(rule.condition)) {
      delete condition.requestMethods;
      condition.resourceTypes = domainTypes;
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

async function applyRules(current, desired, removeFeedIds = [], addFeedRules = []) {
  if (current === desired && !removeFeedIds.length && !addFeedRules.length) return;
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
  if (state) return state;
  const [local, session, durable, transient, catalog] = await Promise.all([
    chrome.storage.local.get(["settings", "autoBlocks"]),
    chrome.storage.session.get(["navigationInitiators", "initiators"]),
    dnr.getDynamicRules({ruleIds: durableCoreIds}),
    dnr.getSessionRules({ruleIds: [...sessionCoreIds, ...durableCoreIds]}),
    store.snapshot()
  ]);
  const stored = catalog.rollback ?? local.settings;
  const initializeSettings = freshInstallPending && stored === undefined;
  const settings = initializeSettings ? policy.defaults() : policy.normalizeSettings(stored);
  const migrated = catalog.entries.filter(NetwardenFeedRefresh.migrate);
  if (migrated.length) await store.updateEntries(migrated);
  if (initializeSettings || catalog.rollback) await chrome.storage.local.set({ settings });
  freshInstallPending = false;
  const initiators = await navigation.restore(settings, session.navigationInitiators);
  const rules = rulesFor(settings, initiators, catalog);
  automaticBlocks.resetRuleCache();
  // The marker changes atomically with the feed version and both resource scopes.
  // An ordinary worker wake can skip even very large persisted domain lists.
  const current = [...durable, ...transient.filter(rule => sessionCoreIds.includes(rule.id))];
  const previous = durable.find(rule => rule.id === 4);
  const desired = rules.find(rule => rule.id === 4);
  if (ruleSignature(previous) !== ruleSignature(desired)) {
    const old = previous === undefined ? [] : (await dnr.getDynamicRules()).filter(rule => rule.id >= 100);
    const feeds = desired === undefined || !catalog.entries.length ? [] : await store.read();
    await applyRules(current, rules, old.map(rule => rule.id), scopedFeeds(feeds, settings));
  } else {
    await applyRules(current, rules);
  }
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
  state = { settings, initiators, rules, catalog };
  await badges.configure(settings.enabled, settings.language).catch(() => {});
  return state;
}

function sourceOf(sender) {
  if (sender.id !== chrome.runtime.id) return;
  try {
    const url = new URL(sender.url);
    if (url.protocol === "chrome-extension:") {
      if (url.pathname === "/warning.html" && url.host === chrome.runtime.id &&
          sender.origin === "chrome-extension://" + chrome.runtime.id && sender.frameId === 0 &&
          Number.isInteger(sender.tab?.id) && sender.tab.id >= 0 && !url.search &&
          /^#[a-f0-9-]{36}$/.test(url.hash)) {
        return {extensionPage: true, warning: url.hash.slice(1), tabId: sender.tab.id};
      }
      const options = url.pathname === "/options.html", popup = url.pathname === "/popup.html";
      if ((!options && !popup) || url.host !== chrome.runtime.id || sender.origin !== "chrome-extension://" + chrome.runtime.id ||
          (sender.frameId !== undefined && sender.frameId !== 0)) return;
      return { extensionPage: true, options, popup,
        incognito: sender.tab?.incognito === true || chrome.extension?.inIncognitoContext === true };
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
    const initiator = /^[a-p]{32}$/.test(suffix) ? null : suffix;
    const topLevelWebDocument = sender.frameId === 0 && webDocument;
    const mail = topLevelWebDocument && policy.isWebmail(url);
    const playerDocument = topLevelWebDocument && url.protocol === "https:" && !url.port &&
      playerHosts.includes(url.hostname) && typeof sender.documentId === "string" && sender.documentId;
    return { initiator, mail, topLevelWebDocument, webUrl: url.href, documentId: sender.documentId,
      playerDocument, tabId: sender.tab.id, incognito: sender.tab.incognito !== false };
  } catch {
    return;
  }
}

async function update(current, patch, source) {
  const settings = patch ? policy.normalizeSettings({ ...current.settings, ...patch }) : current.settings;
  const settingsChanged = patch && JSON.stringify(current.settings) !== JSON.stringify(settings);
  const initiators = await navigation.update(current.initiators, settings, source);
  if (!settingsChanged && initiators === current.initiators) return;
  if (settings.restrictBaseUri && !current.settings.restrictBaseUri && current.catalog.entries.length &&
      current.catalog.entries.reduce((count, entry) => count + entry.ids.length, 0) > feedCapacity(settings)) {
    throw new Error("ruleLimit");
  }
  let rules = current.rules;
  if (settingsChanged) {
    rules = rulesFor(settings, initiators, current.catalog);
  } else if (settings.mode !== "listed") {
    // Registering a new initiator can change only the navigation rule.
    rules = current.rules.filter(rule => rule.id !== 1 && rule.id !== 7);
    navigation.addRules(rules, settings.mode, initiators);
  }
  const scopeChanged = settings.blockResources !== current.settings.blockResources ||
    settings.blockWebSockets !== current.settings.blockWebSockets;
  const switched = settings.enabled !== current.settings.enabled || (settings.enabled && scopeChanged);
  const affected = switched && current.catalog.entries.length > 0;
  const oldIds = affected && current.settings.enabled ? current.catalog.entries.flatMap(entry => entry.ids) : [];
  const feeds = affected && settings.enabled ? await store.read() : null;
  const newFeeds = scopedFeeds(feeds || [], settings);
  if (settingsChanged) await warnings.revokeAll();
  await applyRules(current.rules, rules, oldIds, newFeeds);
  let sessionChanged = false;
  try {
    if (initiators !== current.initiators) {
      await chrome.storage.session.set({navigationInitiators: initiators});
      sessionChanged = true;
    }
    if (settingsChanged) {
      await syncYouTubePlayer(settings);
      await chrome.storage.local.set({ settings });
    }
  } catch (error) {
    state = undefined;
    try {
      if (sessionChanged) await chrome.storage.session.set({navigationInitiators: current.initiators});
    } finally {
      const restore = oldIds.length ? scopedFeeds(feeds || await store.read(), current.settings) : [];
      await applyRules(rules, current.rules, newFeeds.map(rule => rule.id), restore);
      if (settingsChanged) await syncYouTubePlayer(current.settings);
    }
    throw error;
  }
  if (scopeChanged) automaticBlocks.resetRuleCache();
  current.settings = settings;
  current.rules = rules;
  current.initiators = initiators;
  if (!settings.enabled) NetwardenRequestMatcher.clear();
  if (settingsChanged) await badges.configure(settings.enabled, settings.language).catch(() => {});
}

function summaries(catalog) {
  return catalog.entries.map(entry => entry.summary).sort((a, b) => a.name.localeCompare(b.name));
}

function listResponse(catalog) {
  return {ok: true, lists: summaries(catalog), refresh: NetwardenFeedRefresh.info(catalog.entries)};
}

async function setSource(entry, source) {
  await store.updateEntry({...entry, source});
  entry.source = source;
}

async function changeList(current, message, refreshedSource) {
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
  let replacement;
  let feedRules = [];
  if (message.type === "importList") {
    if (!old && others.length >= NetwardenSettingsBackup.maxSources) return {ok: false, error: "ruleLimit"};
    if (typeof message.text !== "string") return { ok: false, error: "invalidList" };
    if (NetwardenListParser.exceedsSizeLimit(message.text)) return {ok: false, error: "ruleLimit"};
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(message.text)));
    const fingerprint = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
    const dnsEndAnchors = source.dnsEndAnchors === true;
    if (old?.ids.length && old.fingerprint === fingerprint && (old.source?.dnsEndAnchors === true) === dnsEndAnchors) {
      if (refreshedSource) source.lastUpdated = old.source.lastUpdated;
      await setSource(old, source);
      return refreshedSource ? {ok: true} : listResponse(current.catalog);
    }
    let parsed;
    try {
      parsed = NetwardenListParser.parse(message.text, {dnsEndAnchors});
    } catch (error) {
      return { ok: false, error: error.name === "RangeError" ? "ruleLimit" : "invalidList" };
    }
    if (!parsed.domains.length && !parsed.urls.length) return { ok: false, error: "emptyList" };
    const occupied = new Set(others.flatMap(entry => entry.ids));
    const capacity = feedCapacity(current.settings) - occupied.size;
    feedRules = NetwardenImportRules.compile(parsed, occupied, capacity);
    if (!feedRules.length) return {ok: false, error: "emptyList"};
    const summary = { name, blocked: parsed.domains.length, exceptions: parsed.exceptions.length,
      urls: parsed.urls.length, skipped: parsed.skipped };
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
  const oldIds = old?.ids || [];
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
  current.catalog = catalog;
  current.rules = rules;
  NetwardenRequestMatcher.clear();
  // A failed cache write remains recoverable from the committed catalog version.
  await automaticBlocks.invalidate(catalog.version).catch(() => {});
  return refreshedSource ? {ok: true} : listResponse(catalog);
}

// Only catalog reads and commits enter the worker queue. Slow sources never
// hold up popup controls, document registration or native error accounting.
const feedRefresh = NetwardenFeedRefresh.create(
  () => serialized(async () => { await load(); return (await store.snapshot()).entries; }),
  (snapshot, result, lastChecked) => serialized(async () => {
    const current = await load();
    const name = snapshot.summary.name;
    const entry = current.catalog.entries.find(item => item.summary.name === name);
    if (!entry || entry.source?.id !== snapshot.source.id) return false;
    const source = {...entry.source, lastChecked, status: result.status || "current"};
    if (result.validators) source.validators = NetwardenFeedRefresh.validators(result.notModified ?
      {...source.validators, ...result.validators} : result.validators);
    if (typeof result.text === "string") {
      try {
        const applied = await changeList(current, {type: "importList", name, text: result.text},
          {...source, lastUpdated: lastChecked});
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
  })
);

async function restoreBackup(current, message) {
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
    backup = await NetwardenSettingsBackup.decode(file, feedCapacity);
  } catch (error) {
    return {ok: false, error: ["ruleLimit", "backupTooLarge"].includes(error.message) ? error.message : "invalidBackup"};
  }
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
      return {ok: false, error: "reviewSubscriptions", approval, origins};
    }
    if (decision === "offline") {
      for (const entries of pending.values()) for (const entry of entries) NetwardenSettingsBackup.offline(entry);
    }
  }
  const catalog = {version: current.catalog.version % 1000000000 + 1, entries: sources.map(source => source.entry)};
  const initiators = await navigation.update(current.initiators, settings);
  const rules = rulesFor(settings, initiators, catalog);
  const oldIds = current.settings.enabled ? current.catalog.entries.flatMap(entry => entry.ids) : [];
  const newFeeds = settings.enabled ? scopedFeeds(sources.flatMap(source => source.rules), settings) : [];
  // Keep the old catalog until the final IndexedDB commit. A cold worker can use
  // the journal and the native catalog marker to undo an interrupted restore.
  await store.prepareRestore(current.settings);
  try {
    await automaticBlocks.pauseNavigation(current.catalog.version);
    await warnings.revokeAll();
    await applyRules(current.rules, rules, oldIds, newFeeds);
    await syncYouTubePlayer(settings);
    await chrome.storage.local.set({settings});
    await store.replaceAll(sources, catalog.version);
  } catch (error) {
    state = undefined;
    NetwardenRequestMatcher.clear();
    await load();
    throw error;
  }
  NetwardenRequestMatcher.clear();
  state = {settings, initiators, rules, catalog};
  await automaticBlocks.invalidate(catalog.version).catch(() => {});
  if (initiators !== current.initiators) {
    await chrome.storage.session.set({navigationInitiators: initiators}).catch(() => { state = undefined; });
  }
  await badges.configure(settings.enabled, settings.language).catch(() => {});
  return {...listResponse(catalog), settings};
}

async function handle(message, source) {
  const current = await load();
  if (source.warning) return warnings.page(message, source, current, serialized);
  switch (message.type) {
    case "openLinkWarning": return warnings.link(source, message.target, current);
    case "exportBackup":
    case "restoreBackup":
      if (!source.options || source.incognito || typeof message.token !== "string" ||
          !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(message.token)) {
        return {ok: false, error: "notAllowed"};
      }
      if (message.type === "restoreBackup") return restoreBackup(current, message);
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
      if (current.settings.blockDeceptive && !source.incognito && typeof message.deceptiveHost === "string") {
        await automaticBlocks.recordDeceptive(message.deceptiveHost, current.catalog.version);
      }
      if (current.settings.blockResources && !source.incognito &&
          (message.adHost === "linkedin.com" || message.adHost === "www.linkedin.com")) {
        await automaticBlocks.recordSiteAd(message.adHost, current.catalog.version);
      }
      return { ok: true };
    case "getLists":
      return source.options ? {...listResponse(current.catalog), subscriptionsAllowed: !source.incognito} :
        { ok: false, error: "notAllowed" };
    case "importList":
    case "removeList":
      if (!source.options) return { ok: false, error: "notAllowed" };
      if (message.type === "importList" && message.source && source.incognito) return {ok: false, error: "notAllowed"};
      return changeList(current, message);
    case "restoreYouTubePlayer": {
      if (!source.playerDocument) return { ok: false, error: "notAllowed" };
      void updatePlayerTab({tabId: source.tabId, documentIds: [source.playerDocument]});
      return { ok: true };
    }
    case "getSettings": {
      // Reconcile this tab as its new document starts, including pages that
      // keep loading resources. Rule registration can proceed concurrently.
      const restore = source.topLevelWebDocument && current.settings.enabled ?
        badges.restore(source.tabId).catch(() => {}) : undefined;
      await Promise.all([update(current, null, source), restore]);
      // Most frames have already read settings locally. Avoid serializing both
      // domain lists a second time when they only need registration and cached hosts.
      const result = message.includeSettings === false ? { ok: true } : { ok: true, settings: current.settings };
      if (current.settings.enabled && source.topLevelWebDocument && source.initiator && !source.incognito) {
        result.autoNavigation = await automaticBlocks.projection(current.catalog.version);
      }
      return result;
    }
    case "enableProtection":
      if (!source.mail || !current.settings.webmailPrompt) return { ok: false, error: "notAllowed" };
      await update(current, { enabled: true }, source);
      break;
    case "setPopupProtection": {
      if (!source.popup || typeof message.enabled !== "boolean") return { ok: false, error: "notAllowed" };
      const enabledChanged = current.settings.enabled !== message.enabled;
      await update(current, { enabled: message.enabled });
      return { ok: true, settings: current.settings, enabledChanged };
    }
    case "updateSettings":
      if (!source.options && !source.popup) return { ok: false, error: "notAllowed" };
      if (!policy.validPatch(message.patch)) return { ok: false, error: "invalidSettings" };
      await update(current, message.patch);
      break;
    default:
      return { ok: false, error: "notAllowed" };
  }
  return { ok: true, settings: current.settings };
}

// On a fresh worker, discard leftover permits before processing any new action.
serialized(warnings.clearOrphans).catch(() => {});
// This listener runs after a terminal error. Chromium handles the network decision
// in DNR without waiting for JavaScript, including when the worker is asleep.
chrome.webRequest.onErrorOccurred.addListener(request => {
  const { tabId, type, url } = request;
  if (request.error !== "net::ERR_BLOCKED_BY_CLIENT" || !Number.isInteger(tabId) || tabId < 0 ||
      state?.settings.enabled === false || warnings.retryFailed(request)) return;
  const settings = state?.settings;
  const catalog = state?.catalog;
  serialized(async () => {
    const current = await load();
    if (!current.settings.enabled || (settings && settings !== current.settings) ||
        (catalog && catalog !== current.catalog)) return;
    const id = await NetwardenRequestMatcher.match(request, current, store.read);
    if (!id) return;
    await badges.increment(tabId, serialized);
    if (id >= 50 && !await badges.isPrivate(tabId)) {
      await automaticBlocks.record({ ruleId: id, url, type, incognito: false, version: current.catalog.version });
      if (type === "main_frame" && (id >= 100 || [52, 56, 57].includes(id))) await warnings.native(request, current, () => state);
    }
  }).catch(() => {});
}, { urls: ["http://*/*", "https://*/*"] });

async function updatePrivateTab(change) {
  if (!state) {
    // When the worker woke for a tab event, reconcile only if private rules exist.
    const {navigationInitiators} = await chrome.storage.session.get("navigationInitiators");
    if (!Object.keys(navigationInitiators?.privateTabs || {}).length) return;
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
  serialized(() => Promise.allSettled([updatePrivateTab({tabId: id, closed: true}).catch(() => { state = undefined; }),
    badges.forget(id), warnings.closed(id)])).catch(() => {});
});
chrome.tabs.onUpdated.addListener((id, change) => {
  warnings.changed(id, change, serialized);
  // A new document resets Chromium's toolbar text independently of session storage.
  if (change.status === "loading" || change.status === "complete") serialized(async () => {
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

async function visiblePopupDocument(target, documentId) {
  if (!Number.isInteger(target?.tabId) || target.tabId < 0 || !Number.isInteger(target.windowId) ||
      target.windowId < 0 || typeof target.url !== "string" || !/^https?:\/\//.test(target.url)) return;
  const frames = { tabId: target.tabId };
  if (documentId) frames.documentIds = [documentId];
  // Chromium identifies the document and enforces site access, including protected websites.
  const [frame] = await chrome.scripting.executeScript({
    target: frames, injectImmediately: true,
    func: url => window === window.top && document.visibilityState === "visible" && location.href === url,
    args: [target.url]
  });
  if (frame?.frameId === 0 && frame.result) return frame.documentId;
}

async function reloadPopupDocument(target, originalDocument, enabled) {
  const documentId = await originalDocument;
  if (!documentId || await visiblePopupDocument(target, documentId) !== documentId) return;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true, windowId: target.windowId });
  if (tab?.id === target.tabId && !tab.pendingUrl && tab.url === target.url && state?.settings.enabled === enabled) {
    await chrome.tabs.reload(target.tabId);
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const source = sourceOf(sender);
  if (!source || !message || typeof message !== "object") {
    reply({ ok: false, error: "notAllowed" });
    return false;
  }
  // Start the document check at the click. A suspended renderer must not hold up settings writes.
  const originalDocument = source.popup && !sender.tab && message.type === "setPopupProtection" && typeof message.enabled === "boolean" ?
    visiblePopupDocument(message.target).catch(() => undefined) : undefined;
  serialized(() => handle(message, source)).then(result => {
    if (result.enabledChanged && originalDocument) {
      // The popup may close on commit. Keep the reload independent of the settings queue.
      void reloadPopupDocument(message.target, originalDocument, message.enabled).catch(() => {});
    }
    if (result.ok && ["importList", "removeList", "restoreBackup"].includes(message.type)) {
      void feedRefresh.schedule(state?.catalog.entries).catch(() => {});
    }
    reply(result);
  }, error => {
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
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.settings) return;
  // Includes preferences changed in another extension context, such as split incognito.
  serialized(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    if (state && JSON.stringify(state.settings) === JSON.stringify(policy.normalizeSettings(settings))) return;
    state = undefined;
    await load();
  }).catch(() => { state = undefined; });
});
