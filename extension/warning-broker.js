"use strict";

globalThis.NetwardenWarnings = (() => {
  const storageKey = "navigationWarnings";
  const alarmName = "expireNavigationWarnings";
  const extensionBase = new URL(chrome.runtime.getURL(""));
  const extensionOrigin = extensionBase.protocol + "//" + extensionBase.host;
  const lifetime = 5 * 60 * 1000;
  const limit = 64;
  // Imported rules start at 100. Only concurrent, user-approved visits occupy these slots.
  const permitIds = Array.from({length: 16}, (_, index) => 80 + index);
  const permits = new Map();
  const nativeErrors = new Map();
  // Only delay optional UI work, never the network decision or the controls queue.
  const settleMs = 150;
  const candidateLifetime = 2500;
  const presetNames = {easylist: "EasyList", easyprivacy: "EasyPrivacy", peterlowe: "Peter Lowe",
    ublockads: "uBlock filters", ublockbadware: "uBlock filters - Badware risks",
    urlhaus: "Malicious URL Blocklist (URLhaus)", adguardfr: "AdGuard French (FR, BE, CA)",
    hagezi: "HaGeZi Multi PRO", adguard: "AdGuard DNS filter",
    threats: "HaGeZi Threat Intelligence mini", oisd: "oisd big", stevenblack: "StevenBlack Unified Hosts"};
  let records;

  function warningUrl(token) {
    return chrome.runtime.getURL("warning.html") + "#" + token;
  }

  function sourceName(entry, publicOnly) {
    const source = entry.source;
    if (source?.restored) return undefined;
    if (source?.type === "https") {
      for (const [id, address] of Object.entries(NetwardenListSources.presets)) {
        if (address === source.url &&
            (!Object.hasOwn(NetwardenListSources.defaults || {}, id) || source.preset === id)) return presetNames[id];
      }
      const category = NetwardenListSources.categoryFor(source.url);
      if (category) return NetwardenListSources.catalog[category].name;
      if (publicOnly) return undefined;
      // Subscription paths and queries can contain private identifiers.
      try { return new URL(source.url).hostname; } catch { return undefined; }
    }
    if (publicOnly) return undefined;
    const name = source?.filename || entry.summary.name;
    return /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,95}$/u.test(name) ? name : undefined;
  }

  async function evidence(url, current) {
    const {settings, catalog} = current;
    if (!settings.enabled || !["http:", "https:"].includes(url.protocol) || url.hostname.endsWith(".")) return [];
    const local = NetwardenPolicy.evaluate(settings, url, url);
    if (["allowlist", "blocklist"].includes(local.reason)) return [];
    const found = [];
    if (settings.blockDeceptive) {
      if (url.username || url.password) found.push({kind: "credentials", ruleId: 52});
      const brand = NetwardenThreats.misleadingBrand(url.hostname);
      if (brand) found.push(brand);
    }
    return found.concat(await listEvidence(url, catalog));
  }

  async function listEvidence(url, catalog, {publicOnly = false, limit = Infinity} = {}) {
    const found = [];
    const matches = await NetwardenRequestMatcher.navigationEvidence(url, catalog, NetwardenImportStore.read);
    if (matches.length) {
      const byId = new Map(matches.map(match => [match.ruleId, match]));
      for (const entry of catalog.entries) {
        for (const id of entry.ids) {
          const match = byId.get(id);
          if (!match) continue;
          const item = {kind: "list", ...match};
          const name = sourceName(entry, publicOnly);
          if (name || !publicOnly) item.source = name;
          if (!publicOnly) item.sourceId = entry.source?.id;
          if (entry.source?.restored) item.restored = true;
          found.push(item);
          if (found.length === limit) return found;
        }
      }
    }
    return found;
  }

  async function entries() {
    if (!records) records = (await chrome.storage.session.get(storageKey))[storageKey] || {};
    return records;
  }

  async function save() {
    const values = Object.values(records);
    if (values.length) {
      // The alarm survives an idle worker and removes stale destinations.
      await chrome.alarms.create(alarmName, {when: Math.min(...values.map(record => record.expires))});
      await chrome.storage.session.set({[storageKey]: records});
    } else {
      await chrome.storage.session.remove(storageKey);
      await chrome.alarms.clear(alarmName);
    }
  }

  async function expire() {
    const items = await entries();
    for (const [id, item] of Object.entries(items)) {
      if (item.expires <= Date.now()) delete items[id];
    }
    await save();
  }

  function exactFilter(url) {
    const address = url.href.split("#", 1)[0];
    if (url.username || url.password || url.href.length > 2000) return null;
    const fragment = url.href.slice(address.length);
    if (!fragment && !/[*^|]/.test(address)) return {urlFilter: "|" + address + "|"};
    // DNR urlFilter metacharacters are not literals. Anchor an escaped RE2 pattern.
    const literal = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return {regexFilter: "^" + literal(address) + (fragment ? "(" + literal(fragment) + ")?" : "") + "$"};
  }

  async function cleanPermit(tabId) {
    const permit = permits.get(tabId);
    if (!permit) return;
    try {
      await chrome.declarativeNetRequest.updateSessionRules({removeRuleIds: [permit.id], addRules: []});
    } catch (error) {
      clearTimeout(permit.timer);
      permit.timer = setTimeout(permit.ended, 1000);
      throw error;
    }
    clearTimeout(permit.timer);
    for (const event of permit.events) event.removeListener(permit.ended);
    permits.delete(tabId);
  }

  async function forget(tabId) {
    await cleanPermit(tabId);
    const items = await entries();
    if (items[tabId]) {
      delete items[tabId];
      await save();
    }
  }

  async function closed(tabId) {
    cancelNative(tabId);
    await forget(tabId);
  }

  function observedAddress(tab) {
    return tab?.pendingUrl || tab?.url;
  }

  function navigating(tab) {
    return !!tab.pendingUrl || (globalThis.NetwardenFirefox && tab.status !== "complete");
  }

  async function prepare(tabId, url, expected, current, fromLink, valid = () => true) {
    const found = await evidence(url, current);
    if (!found.length) return {ok: false, error: "notAllowed"};
    const items = await entries();
    if (!valid()) return {ok: false, error: "notAllowed"};
    const token = crypto.randomUUID();
    const previous = items[tabId];
    const target = exactFilter(url) ? url.href : null;
    if (!previous && Object.keys(items).length >= limit) return {ok: false, error: "ruleLimit"};
    const record = {token, target, host: url.hostname, evidence: found, fromLink, expires: Date.now() + lifetime};
    if (!fromLink) record.pending = true;
    items[tabId] = record;
    try {
      await save();
      // Only an intercepted link can open the warning automatically. A native
      // rejection must never start a second navigation over a newer request.
      const tab = await chrome.tabs.get(tabId);
      if (!valid() || tab.incognito !== false || navigating(tab) || tab.url !== expected ||
          (!fromLink && tab.status !== "complete")) throw new Error("Obsolete navigation");
      if (fromLink) await chrome.tabs.update(tabId, {url: warningUrl(token)});
    } catch {
      if (previous) items[tabId] = previous;
      else delete items[tabId];
      await save();
      return {ok: false, error: "notAllowed"};
    }
    return {ok: true};
  }

  function cancelNative(tabId) {
    nativeErrors.get(tabId)?.cancel();
  }

  // Arm before asynchronous attribution. A later main-frame request, even to
  // the same URL, supersedes this failure. Never retain the new destination.
  function trackNative(request) {
    const {tabId} = request;
    if (request.type !== "main_frame" || request.frameId !== 0) return;
    cancelNative(tabId);
    if (request.method !== "GET" || request.incognito || globalThis.NetwardenFirefox ||
        chrome.extension?.inIncognitoContext || nativeErrors.size >= limit) return;
    const error = {tabId, url: request.url, deadline: Date.now() + candidateLifetime};
    const cancel = () => {
      if (nativeErrors.get(tabId) !== error) return;
      nativeErrors.delete(tabId);
      clearTimeout(error.timeout);
      clearTimeout(error.settle);
      chrome.webRequest.onBeforeRequest.removeListener(cancel);
    };
    chrome.webRequest.onBeforeRequest.addListener(cancel, {
      urls: ["http://*/*", "https://*/*"], types: ["main_frame"], tabId
    });
    error.cancel = cancel;
    error.timeout = setTimeout(cancel, candidateLifetime);
    nativeErrors.set(tabId, error);
    return error;
  }

  async function committedError(error, enqueue) {
    const {tabId, url, valid, cancel} = error;
    if (!valid() || error.settle) return;
    const tab = await chrome.tabs.get(tabId);
    if (!valid() || tab.incognito !== false || tab.pendingUrl || tab.status !== "complete" || !tab.url) return;
    const actual = tab.url;
    if ((url.includes("#") ? actual : actual.split("#", 1)[0]) !== url) return;
    // Avoid preparing a receipt for a transient error page. The receipt only
    // enables a toolbar action and has no authority to open a page or permit a visit.
    error.settle = setTimeout(() => {
      enqueue(async () => {
        if (!valid()) return;
        const now = await chrome.tabs.get(tabId);
        if (!valid() || now.incognito !== false || now.pendingUrl || now.status !== "complete" || now.url !== actual) return;
        await prepare(tabId, new URL(actual), actual, error.current, false, valid);
      }).finally(cancel).catch(() => {});
    }, settleMs);
  }

  async function native(error, current, latest, enqueue) {
    if (!error || nativeErrors.get(error.tabId) !== error) return;
    const {settings, catalog} = current;
    error.current = current;
    error.valid = () => nativeErrors.get(error.tabId) === error && Date.now() < error.deadline && current === latest() &&
      current.settings === settings && current.catalog === catalog;
    // onErrorOccurred may precede the commit. onUpdated can try again.
    await committedError(error, enqueue);
  }

  async function verifyDocument(source) {
    if (!source.topLevelWebDocument || !source.documentId) return false;
    let timer;
    try {
      const probe = chrome.scripting.executeScript({target: {tabId: source.tabId, documentIds: [source.documentId]},
        func: () => location.href, injectImmediately: true});
      const [frame] = await Promise.race([probe, new Promise(resolve => { timer = setTimeout(() => resolve([]), 1200); })]);
      return frame?.frameId === 0 && frame.documentId === source.documentId && frame.result === source.webUrl;
    } catch { return false; }
    finally { clearTimeout(timer); }
  }

  async function link(source, target, current, valid = () => true) {
    if (!source.topLevelWebDocument || !source.documentId || typeof target !== "string" || target.length > 16384) {
      return {ok: false, error: "notAllowed"};
    }
    let url;
    try { url = new URL(target); } catch { return {ok: false, error: "notAllowed"}; }
    // Only public, built-in deceptive-link criteria can authorize a DOM warning.
    // Imported membership alone must never change the result of a renderer message.
    if (NetwardenPolicy.evaluate(current.settings, source.webUrl, url).reason !== "deceptive") {
      return {ok: false, error: "notAllowed"};
    }
    if (source.incognito) {
      const tab = await chrome.tabs.get(source.tabId);
      if (!valid() || !tab.incognito || navigating(tab) || tab.url !== source.webUrl) return {ok: false, error: "notAllowed"};
      await chrome.tabs.update(source.tabId, {url: warningUrl("private")});
      return {ok: true};
    }
    return prepare(source.tabId, url, source.webUrl, current, true, valid);
  }

  function sameEvidence(fresh, record) {
    return fresh.length > 0 && fresh.length === record.evidence.length &&
      fresh.every((row, i) => ["kind", "ruleId", "domain", "exact", "source", "sourceId", "restored"].every(key =>
        (row[key] ?? null) === (record.evidence[i][key] ?? null)));
  }

  // Called only by the toolbar. Trust the browser's active tab, never an address
  // supplied in a message. The receipt handle cannot be used as a warning token.
  async function review({tabId, windowId, token}, current) {
    const stale = {ok: false, error: "siteChanged"};
    const items = await entries();
    const record = items[tabId];
    if (!record?.pending || !current.settings.enabled || record.expires <= Date.now() ||
        (token !== undefined && record.token !== token)) return stale;
    const active = async () => {
      const [tab] = await chrome.tabs.query({active: true, lastFocusedWindow: true, windowId});
      if (tab?.id !== tabId || tab.windowId !== windowId || tab.incognito !== false ||
          tab.pendingUrl || tab.status !== "complete" || !tab.url || record.expires <= Date.now()) return;
      const url = new URL(tab.url);
      if (url.hostname !== record.host || (record.target ? url.href !== record.target : exactFilter(url))) return;
      return url;
    };
    const url = await active();
    if (!url || !sameEvidence(await evidence(url, current), record)) return stale;
    if (token === undefined) return {ok: true, token: record.token};
    const next = {...record, pending: false, token: crypto.randomUUID()};
    items[tabId] = next;
    try {
      await save();
      if ((await active())?.href !== url.href) throw new Error("Obsolete review");
      await chrome.tabs.update(tabId, {url: warningUrl(next.token)});
      return {ok: true};
    } catch {
      delete items[tabId];
      await save();
      return stale;
    }
  }

  async function issue(tabId, target, enqueue) {
    const condition = exactFilter(target);
    if (!condition || permits.has(tabId)) return false;
    const used = new Set([...permits.values()].map(permit => permit.id));
    const id = permitIds.find(id => !used.has(id));
    if (!id) return false;
    const filter = {urls: ["http://*/*", "https://*/*"], types: ["main_frame"], tabId};
    // Unregister as soon as Chrome reaches response headers or a terminal
    // error, before destination scripts run. Other tabs do not wake the worker.
    const events = [chrome.webRequest.onHeadersReceived, chrome.webRequest.onErrorOccurred, chrome.webRequest.onCompleted];
    const permit = {id, events, networkUrl: target.href.split("#", 1)[0]};
    const ended = () => {
      enqueue(async () => {
        if (permits.get(tabId) === permit) await cleanPermit(tabId);
      }).catch(() => {});
    };
    permit.ended = ended;
    try {
      for (const event of events) event.addListener(ended, filter);
      await chrome.declarativeNetRequest.updateSessionRules({removeRuleIds: [], addRules: [{
        id, priority: 3, action: {type: "allow"}, condition: {...condition, isUrlFilterCaseSensitive: true,
          initiatorDomains: [extensionBase.hostname], tabIds: [tabId], resourceTypes: ["main_frame"], requestMethods: ["get"]}
      }]});
    } catch (error) {
      for (const event of events) event.removeListener(ended);
      throw error;
    }
    permits.set(tabId, permit);
    permit.timer = setTimeout(ended, 5000);
    return true;
  }

  async function page(message, source, current, enqueue) {
    const {type} = message;
    if (!source.warning) return {ok: false, error: "notAllowed"};
    const {tabId, warning} = source;
    const tab = await chrome.tabs.get(tabId);
    if (tab.incognito !== false || observedAddress(tab) !== warningUrl(warning) ||
        (type !== "getWarning" && navigating(tab))) return {ok: false, error: "notAllowed"};
    const items = await entries();
    const record = items[tabId];
    if (record?.pending) return {ok: false, error: "notAllowed"};
    const valid = record?.token === warning && record.expires > Date.now();
    const steps = record?.fromLink ? 1 : 2;
    const canGoBack = record?.token === warning && Number.isInteger(message.historyLength) && message.historyLength > steps;
    if (type === "leaveWarning") {
      if (valid) await forget(tabId);
      if (canGoBack) return {ok: true, backSteps: -steps};
      await chrome.tabs.update(tabId, {url: "about:blank"});
      return {ok: true};
    }
    if (!valid) return {ok: false, error: "warningExpired"};
    const target = record.target && new URL(record.target);
    const fresh = target ? await evidence(target, current) : [];
    const canContinue = Boolean(target && sameEvidence(fresh, record));
    if (type === "getWarning") return {ok: true, host: record.host,
      evidence: record.evidence.map(({sourceId, ...row}) => row),
      canContinue, canGoBack, language: current.settings.language, theme: current.settings.theme};
    if (type !== "continueWarning" || !canContinue) return {ok: false, error: "notAllowed"};
    const activeTab = await chrome.tabs.get(tabId);
    if (navigating(activeTab) || observedAddress(activeTab) !== warningUrl(warning)) return {ok: false, error: "notAllowed"};
    if (record.expires <= Date.now()) return {ok: false, error: "warningExpired"};
    if (!await issue(tabId, target, enqueue)) return {ok: false, error: "notAllowed"};
    try {
      delete items[tabId];
      await save();
    } catch (error) {
      await cleanPermit(tabId);
      throw error;
    }
    return {ok: true, target: target.href};
  }

  function changed(tabId, change, enqueue) {
    const error = nativeErrors.get(tabId);
    if (error?.settle && (change.url || change.status === "loading")) error.cancel();
    else if (error?.valid && change.status === "complete") enqueue(() => committedError(error, enqueue)).catch(error.cancel);
    if (permits.has(tabId) && change.url) enqueue(() => cleanPermit(tabId)).catch(() => {});
    const observed = records?.[tabId];
    if ((!change.url && change.status !== "loading") || (records && !observed)) return;
    enqueue(async () => {
      const item = (await entries())[tabId];
      if (!item || (observed && item !== observed)) return;
      if (item.pending) return forget(tabId);
      if (!change.url || change.url === warningUrl(item.token)) return;
      const tab = await chrome.tabs.get(tabId);
      if (records[tabId] === item && observedAddress(tab) !== warningUrl(item.token)) await forget(tabId);
    }).catch(() => {});
  }

  function retryFailed(request) {
    const permit = permits.get(request.tabId);
    return permit && request.type === "main_frame" && request.method === "GET" &&
      request.initiator === extensionOrigin && request.url.split("#", 1)[0] === permit.networkUrl;
  }

  async function revokeAll() {
    for (const error of nativeErrors.values()) error.cancel();
    for (const tabId of permits.keys()) await cleanPermit(tabId);
  }

  async function clearOrphans() {
    const rules = await chrome.declarativeNetRequest.getSessionRules({ruleIds: permitIds});
    if (rules.length) {
      await chrome.declarativeNetRequest.updateSessionRules({removeRuleIds: rules.map(rule => rule.id), addRules: []});
    }
  }

  return Object.freeze({publicSource: entry => sourceName(entry, true), alarmName, permitIds, listEvidence,
    settleMs, candidateLifetime, trackNative, cancelNative, native, link, verifyDocument, review, page, closed,
    changed, expire, retryFailed, revokeAll, clearOrphans});
})();
