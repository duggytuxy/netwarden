"use strict";

globalThis.NetwardenAutoBlocks = (() => {
  const capacity = 5000;
  const navigationLimit = 256;
  const pageSize = 50;
  const slotPrefix = "autoBlockSlot.";
  const lifetime = 24 * 60 * 60 * 1000;
  const kinds = new Set(["ad", "tracker", "deceptive", "imported"]);
  const trackerRuleIds = new Set([51, 60, 61]);
  const adRuleIds = new Set([50, 53, 54, 55, 62, 63]);
  const deceptiveRuleIds = new Set([52, 56, 57]);
  const trackerHosts = ["analytics.google.com", "bat.bing.com", "clarity.ms", "connect.hotjar.com",
    "google-analytics.com", "script.hotjar.com", "snap.licdn.com", "static.hotjar.com"];
  const methods = ["connect", "delete", "get", "head", "options", "patch", "post", "put", "other"];
  const domainConditions = new Set(["resourceTypes", "requestMethods", "requestDomains", "excludedRequestDomains"]);
  const exactConditions = new Set(["resourceTypes", "urlFilter", "isUrlFilterCaseSensitive"]);
  const ruleCache = new Map();
  let state;
  let queue = Promise.resolve();

  function serial(work) {
    const next = queue.then(work);
    queue = next.catch(() => {});
    return next;
  }

  function privateContext(incognito) {
    return incognito === true || chrome.extension?.inIncognitoContext === true;
  }

  function hostname(value) {
    return NetwardenPolicy.normalizeHost(value);
  }

  function domainMatches(host, domain) {
    return host === domain || host.endsWith("." + domain);
  }

  function projectionOf() {
    return {version: state.revision, catalogVersion: state.catalogVersion,
      hosts: state.navigationPaused ? [] : Array.from(state.navigation, ([host, expiresAt]) => ({host, expiresAt}))};
  }

  function publicEntry({host, kind, expiresAt}) {
    return {host, kind, expiresAt};
  }

  function validRow(row, now) {
    if (!row || !kinds.has(row.kind) || !Number.isSafeInteger(row.expiresAt) ||
        row.expiresAt <= now || row.expiresAt > now + lifetime || !row.host || hostname(row.host) !== row.host) return;
    const entry = publicEntry(row);
    if (row.kind === "imported" && Number.isInteger(row.ruleId) && row.ruleId >= 100) {
      entry.ruleId = row.ruleId;
      if (row.navigation === true) entry.navigation = true;
    }
    return entry;
  }

  // Slot names contain only numbers. Updating a hostname changes one record,
  // even when the cache is full. Null slots discard all hostname data.
  function removeEntry(entry, writes) {
    state.byHost.delete(entry.host);
    state.free.push(entry.slot);
    writes[slotPrefix + entry.slot] = null;
    return state.navigation.delete(entry.host);
  }

  function addEntry(entry, writes) {
    state.byHost.set(entry.host, entry);
    state.nextExpiry = Math.min(state.nextExpiry, entry.expiresAt);
    writes[slotPrefix + entry.slot] = entry;
    if (entry.navigation && !state.navigation.has(entry.host) && state.navigation.size < navigationLimit) {
      state.navigation.set(entry.host, entry.expiresAt);
      return true;
    }
    return false;
  }

  async function commit(writes, publish) {
    if (publish) {
      state.revision++;
      writes.autoNavigation = projectionOf();
    }
    writes.autoBlocks = {format: 2, catalogVersion: state.catalogVersion, revision: state.revision, sequence: state.sequence};
    if (state.navigationPaused) writes.autoBlocks.navigationPaused = true;
    try {
      await chrome.storage.local.set(writes);
    } catch (error) {
      // Read the previous committed state before accepting the next observation.
      state = undefined;
      throw error;
    }
  }

  async function load(version, now) {
    const data = await chrome.storage.local.get(null);
    const meta = data.autoBlocks;
    const saved = data.autoNavigation;
    const revision = Math.max(0, ...[meta?.revision, saved?.version].filter(Number.isSafeInteger));
    state = {revision, catalogVersion: meta?.catalogVersion ?? version, nextExpiry: Infinity, sequence: 0,
      byHost: new Map(), navigation: new Map(), free: []};
    const writes = {};
    let repair = meta?.navigationPaused === true;
    const occupied = new Set();
    if (Array.isArray(meta?.entries)) {
      // The legacy snapshot is authoritative after a downgrade. Remove any
      // older slot records in the same commit, including hosts cleared there.
      for (const [key, value] of Object.entries(data)) {
        if (key.startsWith(slotPrefix) && value !== null) writes[key] = null;
      }
      for (const raw of meta.entries.slice(-256)) {
        const row = validRow(raw, now);
        if (!row || state.byHost.has(row.host)) continue;
        const slot = occupied.size;
        occupied.add(slot);
        addEntry({...row, slot, sequence: ++state.sequence}, writes);
      }
      repair = true;
    } else {
      const rows = [];
      for (const [key, raw] of Object.entries(data)) {
        if (!key.startsWith(slotPrefix) || raw === null) continue;
        const slot = Number(key.slice(slotPrefix.length));
        const row = validRow(raw, now);
        if (!row || !Number.isSafeInteger(slot) || slot < 0 || slot >= capacity || key !== slotPrefix + slot ||
            !Number.isSafeInteger(raw.sequence) || raw.sequence < 1) {
          writes[key] = null;
          repair = true;
          continue;
        }
        const entry = {...row, slot, sequence: raw.sequence};
        if (Object.keys(raw).length !== Object.keys(entry).length || raw.slot !== slot) {
          writes[key] = entry;
          repair = true;
        }
        rows.push(entry);
      }
      rows.sort((a, b) => a.sequence - b.sequence);
      for (const entry of rows) {
        if (state.byHost.has(entry.host)) {
          writes[slotPrefix + entry.slot] = null;
          repair = true;
          continue;
        }
        occupied.add(entry.slot);
        state.byHost.set(entry.host, entry);
        state.sequence = Math.max(state.sequence, entry.sequence);
        state.nextExpiry = Math.min(state.nextExpiry, entry.expiresAt);
        if (entry.navigation && state.navigation.size < navigationLimit) state.navigation.set(entry.host, entry.expiresAt);
      }
    }
    for (let slot = capacity - 1; slot >= 0; slot--) if (!occupied.has(slot)) state.free.push(slot);
    const projected = projectionOf();
    if (saved || state.navigation.size) {
      repair ||= saved?.version !== projected.version || saved?.catalogVersion !== projected.catalogVersion ||
        JSON.stringify(saved?.hosts) !== JSON.stringify(projected.hosts);
    }
    if (state.catalogVersion !== version) {
      state.catalogVersion = version;
      for (const row of state.byHost.values()) if (row.kind === "imported") removeEntry(row, writes);
      ruleCache.clear();
      repair = true;
    }
    if (repair) await commit(writes, true);
  }

  async function ready(version, invalidate = false) {
    if (!Number.isSafeInteger(version) || version < 0) throw new TypeError("Invalid catalog version");
    const now = Date.now();
    if (!state) await load(version, now);
    const changedCatalog = state.catalogVersion !== version;
    const removeFeeds = changedCatalog || invalidate;
    if (!removeFeeds && !state.navigationPaused && now < state.nextExpiry) return;
    if (removeFeeds) ruleCache.clear();
    state.catalogVersion = version;
    state.nextExpiry = Infinity;
    const writes = {};
    let publish = changedCatalog || state.navigationPaused;
    state.navigationPaused = false;
    for (const entry of state.byHost.values()) {
      if (entry.expiresAt <= now || (removeFeeds && entry.kind === "imported")) {
        if (removeEntry(entry, writes)) publish = true;
      } else {
        state.nextExpiry = Math.min(state.nextExpiry, entry.expiresAt);
      }
    }
    if (publish || Object.keys(writes).length) await commit(writes, publish);
  }

  async function activeRule(id) {
    if (ruleCache.has(id)) return ruleCache.get(id);
    const [rule] = await chrome.declarativeNetRequest.getDynamicRules({ruleIds: [id]});
    if (rule?.id !== id || rule.action.type !== "block") return null;
    const condition = rule.condition;
    if (!Array.isArray(condition.resourceTypes)) return null;
    const keys = Object.keys(condition);
    let evidence;
    if (typeof condition.urlFilter === "string" && condition.isUrlFilterCaseSensitive === true &&
        keys.every(key => exactConditions.has(key))) {
      evidence = {resourceTypes: condition.resourceTypes, urlFilter: condition.urlFilter};
    } else if (Array.isArray(condition.requestDomains) && keys.every(key => domainConditions.has(key))) {
      // The native rule can contain thousands of hosts. Index them once per cache residency.
      evidence = {resourceTypes: condition.resourceTypes, domains: new Set(condition.requestDomains),
        excluded: new Set(condition.excludedRequestDomains), navigation: condition.resourceTypes.includes("main_frame") &&
          (!condition.requestMethods || methods.every(method => condition.requestMethods.includes(method)))};
    } else return null;
    if (ruleCache.size >= 8) ruleCache.delete(ruleCache.keys().next().value);
    ruleCache.set(id, evidence);
    return evidence;
  }

  async function importedEvidence(id, url, host, type) {
    const condition = await activeRule(id);
    if (!condition || !condition.resourceTypes.includes(type)) return null;
    if (condition.urlFilter !== undefined) {
      url.hash = "";
      return condition.urlFilter === "|" + url.href + "|" ?
        { kind: "imported", ruleId: id } : null;
    }
    // An exclusion at any label takes precedence over a matching parent domain.
    let matched = false;
    for (let suffix = host; ;) {
      if (condition.excluded.has(suffix)) return null;
      if (condition.domains.has(suffix)) matched = true;
      const dot = suffix.indexOf(".");
      if (dot === -1) break;
      suffix = suffix.slice(dot + 1);
    }
    if (!matched) return null;
    return condition.navigation ? { kind: "imported", ruleId: id, navigation: true } : { kind: "imported", ruleId: id };
  }

  async function remember(host, evidence) {
    const previous = state.byHost.get(host);
    if (previous && (!evidence.navigation || previous.navigation)) return false;
    const writes = {};
    let publish = false;
    if (!previous && !state.free.length) publish = removeEntry(state.byHost.values().next().value, writes);
    const slot = previous?.slot ?? state.free.pop();
    const entry = {host, ...evidence, expiresAt: previous?.expiresAt ?? Date.now() + lifetime,
      slot, sequence: previous?.sequence ?? ++state.sequence};
    if (addEntry(entry, writes)) publish = true;
    await commit(writes, publish);
    return true;
  }

  function record({ruleId, url: input, type, incognito, version}) {
    if (privateContext(incognito) || !Number.isInteger(ruleId) ||
        (ruleId < 100 && !adRuleIds.has(ruleId) && !trackerRuleIds.has(ruleId) && !deceptiveRuleIds.has(ruleId))) return Promise.resolve(false);
    let url;
    try { url = new URL(input); } catch { return Promise.resolve(false); }
    if (!["https:", "http:"].includes(url.protocol)) return Promise.resolve(false);
    // At the legacy shared quota, rule 53 also covers a delivery path that must
    // never add its publisher's hostname to the automatic history.
    if (ruleId === 53 && !NetwardenPolicy.isLinkedInAdUrl(url)) return Promise.resolve(false);
    const host = hostname(url.hostname.replace(/\.+$/, ""));
    if (!host) return Promise.resolve(false);
    return serial(async () => {
      await ready(version);
      const previous = state.byHost.get(host);
      if (previous && (ruleId < 100 || previous.navigation || previous.ruleId === ruleId)) return false;
      if (ruleId >= 100) {
        const evidence = await importedEvidence(ruleId, url, host, type);
        return evidence ? remember(host, evidence) : false;
      }
      let kind = "ad";
      if (deceptiveRuleIds.has(ruleId)) kind = "deceptive";
      else if (trackerRuleIds.has(ruleId) || (ruleId === 50 && trackerHosts.some(domain => domainMatches(host, domain)))) kind = "tracker";
      return remember(host, {kind});
    });
  }

  function recordDeceptive(input, version, incognito = false) {
    const host = hostname(input);
    if (!host || privateContext(incognito)) return Promise.resolve(false);
    return serial(async () => {
      await ready(version);
      return remember(host, {kind: "deceptive"});
    });
  }

  function recordSiteAd(host, version, incognito = false) {
    if (privateContext(incognito) || (host !== "linkedin.com" && host !== "www.linkedin.com")) return Promise.resolve(false);
    return serial(async () => {
      await ready(version);
      return remember(host, {kind: "ad"});
    });
  }

  function list(version) {
    if (privateContext(false)) return Promise.resolve([]);
    return serial(async () => {
      await ready(version);
      return Array.from(state.byHost.values(), publicEntry);
    });
  }

  function page(version, offset = 0) {
    if (privateContext(false)) return Promise.resolve({entries: [], total: 0, offset: 0});
    return serial(async () => {
      await ready(version);
      const total = state.byHost.size;
      const lastPage = Math.max(0, Math.floor((total - 1) / pageSize) * pageSize);
      const start = Number.isSafeInteger(offset) ? Math.min(lastPage, Math.max(0, offset)) : 0;
      const entries = [];
      let index = total;
      for (const entry of state.byHost.values()) {
        index--;
        if (index < start) break;
        if (index < start + pageSize) entries.push(publicEntry(entry));
      }
      return {total, offset: start, entries: entries.reverse()};
    });
  }

  function prune(version) {
    if (privateContext(false)) return Promise.resolve();
    return serial(() => ready(version));
  }

  function clear(version) {
    if (privateContext(false)) return Promise.resolve();
    return serial(async () => {
      await ready(version);
      ruleCache.clear();
      if (!state.byHost.size) return;
      const writes = {};
      for (const entry of state.byHost.values()) removeEntry(entry, writes);
      state.nextExpiry = Infinity;
      await commit(writes, true);
    });
  }

  function invalidate(version) {
    if (privateContext(false)) return Promise.resolve();
    return serial(() => ready(version, true));
  }

  function pauseNavigation(version) {
    if (privateContext(false)) return Promise.resolve();
    return serial(async () => {
      await ready(version);
      if (!state.navigation.size) return;
      // Keep the observed hosts until IndexedDB commits the replacement catalog.
      state.navigationPaused = true;
      await commit({}, true);
    });
  }

  function projection(version) {
    if (privateContext(false)) return Promise.resolve({version: 0, catalogVersion: version, hosts: []});
    return serial(async () => {
      await ready(version);
      return projectionOf();
    });
  }

  function resetRuleCache() {
    ruleCache.clear();
  }

  return Object.freeze({record, recordDeceptive, recordSiteAd, list, page, prune, clear, invalidate, pauseNavigation, projection, resetRuleCache});
})();
