"use strict";

// Ladybird accepts the declarativeNetRequest permission but does not expose the
// API. Emulate the subset NETwarden uses on top of blocking webRequest listeners.
// The background page loads this file first, so the worker sees a native-looking
// namespace. The emulation stays inert in browsers that provide their own API.
(() => {
  const root = globalThis.chrome;
  if (!root || root.declarativeNetRequest || !root.webRequest?.onBeforeRequest) return;

  const MAX_NUMBER_OF_DYNAMIC_RULES = 30000;
  const MAX_NUMBER_OF_SESSION_RULES = 5000;
  const sessionKey = "ladybirdDeclarativeNetRequest";
  const ruleKeys = new Set(["id", "priority", "action", "condition"]);
  const conditionKeys = new Set(["urlFilter", "regexFilter", "isUrlFilterCaseSensitive", "requestDomains", "excludedRequestDomains",
    "initiatorDomains", "excludedInitiatorDomains", "domainType", "resourceTypes", "excludedResourceTypes", "requestMethods",
    "excludedRequestMethods", "tabIds", "excludedTabIds"]);
  // Allow decisions win ties, then blocks. Header changes never decide a request.
  const actionRanks = {allow: 3, allowAllRequests: 3, block: 2};
  const headerOperations = new Set(["append", "set", "remove"]);
  const typeAliases = {fetch: "xmlhttprequest", object_subrequest: "object", sub_document: "sub_frame", main_document: "main_frame"};
  const knownTypes = new Set(["main_frame", "sub_frame", "stylesheet", "script", "image", "imageset", "font", "object",
    "xmlhttprequest", "ping", "beacon", "csp_report", "media", "websocket", "webtransport", "webbundle", "other", "xslt",
    "xml_dtd", "web_manifest", "speculative", "json"]);
  const frameTypes = new Set(["main_frame", "sub_frame"]);

  // Pools hold validated rules and their compiled index. Static rulesets load lazily.
  const pools = {dynamic: emptyPool(), session: emptyPool()};
  const staticPools = new Map();
  let enabledRulesets = [];
  let disabledStatic = {};
  // Frames covered by an allowAllRequests grant, keyed by "tabId:frameId".
  let grants = {};
  let queue = Promise.resolve();
  let ready;
  let database;

  function emptyPool() {
    return {rules: [], index: buildIndex([])};
  }

  function fail(message) {
    throw new Error(message);
  }

  function clone(value) {
    return structuredClone(value);
  }

  // Domain conditions

  function hostSuffixes(host) {
    const suffixes = [];
    host = host.toLowerCase().replace(/\.+$/, "");
    while (host) {
      suffixes.push(host);
      const dot = host.indexOf(".");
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

  // Without a public suffix list, treat a short second-level label under a
  // country code (co.uk, com.au) as part of the suffix. IP literals are sites.
  function site(host) {
    if (!host || host.startsWith("[") || /^[0-9.]+$/.test(host)) return host;
    const labels = host.split(".");
    if (labels.length <= 2) return host;
    const count = labels.at(-1).length === 2 && labels.at(-2).length <= 3 ? 3 : 2;
    return labels.slice(-count).join(".");
  }

  // URL filters

  function escapeRegex(text) {
    return text.replace(/[.+?${}()|[\]\\/]/g, "\\$&");
  }

  // Compile the documented subset: ||, | anchors, * wildcards and ^ separators.
  function urlFilterSource(filter) {
    let body = filter;
    let prefix = "";
    let suffix = "";
    if (body.startsWith("||")) {
      body = body.slice(2);
      prefix = "^[a-z][a-z0-9+.-]*:(?://)?(?:[^/?#@]*@)?(?:[^/?#:]*\\.)?";
    } else if (body.startsWith("|")) {
      body = body.slice(1);
      prefix = "^";
    }
    if (body.endsWith("|") && !body.endsWith("\\|")) {
      body = body.slice(0, -1);
      suffix = "$";
    }
    let source = "";
    for (const char of body) {
      if (char === "*") source += ".*";
      else if (char === "^") source += "(?:[^a-zA-Z0-9_.%-]|$)";
      else source += escapeRegex(char);
    }
    return prefix + source + suffix;
  }

  function literalFilter(filter) {
    if (!filter.startsWith("|") || filter.startsWith("||") || !filter.endsWith("|")) return null;
    const literal = filter.slice(1, -1);
    return /[*^|]/.test(literal) ? null : literal;
  }

  // Validation

  function list(value, name, check) {
    if (value === undefined) return;
    if (!Array.isArray(value) || !value.every(check)) fail(`${name} must be a list of valid values.`);
  }

  const isString = value => typeof value === "string" && value.length > 0;
  const isTabId = value => Number.isInteger(value);

  function validate(rule) {
    if (!rule || typeof rule !== "object") fail("A rule must be an object.");
    const {id, priority = 1, action, condition = {}} = rule;
    if (!Number.isInteger(id) || id < 1) fail("A rule ID must be a positive integer.");
    if (!Number.isInteger(priority) || priority < 1) fail(`Rule with id ${id} has an invalid priority.`);
    for (const key of Object.keys(rule)) {
      if (!ruleKeys.has(key)) fail(`Rule with id ${id} has an unsupported key: ${key}.`);
    }
    if (!action || typeof action !== "object") fail(`Rule with id ${id} does not specify an action.`);
    if (action.type === "modifyHeaders") {
      if (action.requestHeaders?.length) fail(`Rule with id ${id} modifies request headers, which Ladybird cannot do.`);
      if (!Array.isArray(action.responseHeaders) || !action.responseHeaders.length) {
        fail(`Rule with id ${id} does not specify any response header.`);
      }
      for (const header of action.responseHeaders) {
        if (!isString(header?.header) || !headerOperations.has(header.operation) ||
            (header.operation !== "remove" && typeof header.value !== "string")) {
          fail(`Rule with id ${id} has an invalid response header.`);
        }
      }
    } else if (!Object.hasOwn(actionRanks, action.type)) {
      fail(`Rule with id ${id} uses an unsupported action: ${action.type}.`);
    }
    if (!condition || typeof condition !== "object") fail(`Rule with id ${id} has an invalid condition.`);
    for (const key of Object.keys(condition)) {
      if (!conditionKeys.has(key) && condition[key] !== undefined && condition[key] !== null) {
        fail(`Rule with id ${id} uses an unsupported condition: ${key}.`);
      }
    }
    if (condition.urlFilter !== undefined && condition.regexFilter !== undefined) {
      fail(`Rule with id ${id} specifies both urlFilter and regexFilter.`);
    }
    if (condition.urlFilter !== undefined && !isString(condition.urlFilter)) fail(`Rule with id ${id} has an invalid urlFilter.`);
    if (condition.regexFilter !== undefined && !isString(condition.regexFilter)) fail(`Rule with id ${id} has an invalid regexFilter.`);
    if (condition.domainType !== undefined && condition.domainType !== "firstParty" && condition.domainType !== "thirdParty") {
      fail(`Rule with id ${id} has an invalid domainType.`);
    }
    for (const key of ["requestDomains", "excludedRequestDomains", "initiatorDomains", "excludedInitiatorDomains",
      "requestMethods", "excludedRequestMethods"]) list(condition[key], key, isString);
    for (const key of ["resourceTypes", "excludedResourceTypes"]) list(condition[key], key, isString);
    for (const key of ["tabIds", "excludedTabIds"]) list(condition[key], key, isTabId);
    if (condition.resourceTypes?.length === 0) fail(`Rule with id ${id} has an empty resourceTypes list.`);
    if (action.type === "allowAllRequests" &&
        (!condition.resourceTypes || !condition.resourceTypes.every(type => frameTypes.has(type)))) {
      fail(`Rule with id ${id} uses allowAllRequests outside main_frame and sub_frame requests.`);
    }
    return compile(rule);
  }

  // Matching

  function set(values, map = value => value) {
    return values ? new Set(values.map(map)) : null;
  }

  function compile(rule) {
    const c = rule.condition || {};
    const caseSensitive = c.isUrlFilterCaseSensitive === true;
    const lower = value => String(value).toLowerCase();
    let urlTest = null;
    const literal = c.urlFilter !== undefined ? literalFilter(c.urlFilter) : null;
    if (literal !== null) {
      const expected = caseSensitive ? literal : literal.toLowerCase();
      urlTest = href => (caseSensitive ? href : href.toLowerCase()) === expected;
    } else if (c.urlFilter !== undefined || c.regexFilter !== undefined) {
      let regex;
      try {
        regex = new RegExp(c.regexFilter ?? urlFilterSource(c.urlFilter), caseSensitive ? "" : "i");
      } catch {
        fail(`Rule with id ${rule.id} specifies an invalid regular expression.`);
      }
      urlTest = href => regex.test(href);
    }
    const types = set(c.resourceTypes);
    const excludedTypes = set(c.excludedResourceTypes);
    const methods = set(c.requestMethods, lower);
    const excludedMethods = set(c.excludedRequestMethods, lower);
    const tabs = set(c.tabIds);
    const excludedTabs = set(c.excludedTabIds);
    const domains = set(c.requestDomains, lower);
    const excludedDomains = set(c.excludedRequestDomains, lower);
    const initiators = set(c.initiatorDomains, lower);
    const excludedInitiators = set(c.excludedInitiatorDomains, lower);
    const matches = request => {
      // Without a resourceTypes list, DNR rules skip top-level navigations.
      if (types ? !types.has(request.type) : request.type === "main_frame") return false;
      if (excludedTypes?.has(request.type)) return false;
      if (methods && !methods.has(request.method)) return false;
      if (excludedMethods?.has(request.method)) return false;
      if (tabs && !tabs.has(request.tabId)) return false;
      if (excludedTabs?.has(request.tabId)) return false;
      if (domains && !includesDomain(domains, request.hostSuffixes)) return false;
      if (excludedDomains && includesDomain(excludedDomains, request.hostSuffixes)) return false;
      if (initiators && !includesDomain(initiators, request.initiatorSuffixes)) return false;
      if (excludedInitiators && includesDomain(excludedInitiators, request.initiatorSuffixes)) return false;
      if (c.domainType) {
        const thirdParty = !!request.initiatorHost && site(request.initiatorHost) !== site(request.host);
        if (thirdParty !== (c.domainType === "thirdParty")) return false;
      }
      return !urlTest || urlTest(request.href);
    };
    return {rule, id: rule.id, priority: rule.priority ?? 1, action: rule.action, domains,
      literal: literal !== null && !domains ? literal.toLowerCase() : null, matches};
  }

  // Most imported rules name their domains or an exact address. Index both so
  // each request evaluates only the rules that can apply to its host or URL.
  function buildIndex(compiled) {
    const domains = new Map();
    const urls = new Map();
    const generic = [];
    const add = (map, key, entry) => {
      const found = map.get(key);
      if (found) found.push(entry);
      else map.set(key, [entry]);
    };
    for (const entry of compiled) {
      if (entry.domains) for (const domain of entry.domains) add(domains, domain, entry);
      else if (entry.literal !== null) add(urls, entry.literal, entry);
      else generic.push(entry);
    }
    return {domains, urls, generic, compiled};
  }

  function candidates(index, request, visit) {
    for (const suffix of request.hostSuffixes) {
      for (const entry of index.domains.get(suffix) || []) visit(entry);
    }
    for (const entry of index.urls.get(request.href.toLowerCase()) || []) visit(entry);
    for (const entry of index.generic) visit(entry);
  }

  function activeIndexes() {
    const indexes = [pools.dynamic.index, pools.session.index];
    for (const id of enabledRulesets) {
      const pool = staticPools.get(id);
      if (pool) indexes.push(pool.index);
    }
    return indexes;
  }

  // Collect matching rules once. A domain-indexed rule can also appear under
  // several suffixes of the same host, so remember the entries already seen.
  function matching(request) {
    const found = [];
    for (const index of activeIndexes()) {
      const seen = new Set();
      candidates(index, request, entry => {
        if (seen.has(entry)) return;
        seen.add(entry);
        if (entry.matches(request)) found.push(entry);
      });
    }
    return found;
  }

  function normalizeType(type) {
    const name = typeAliases[type] || type;
    return knownTypes.has(name) ? name : "other";
  }

  function initiatorOf(details) {
    // Chromium reports an initiator origin. Gecko-style details use originUrl.
    const value = details.initiator ?? details.originUrl ?? details.documentUrl;
    if (!value || value === "null") return "";
    try { return new URL(value).hostname; } catch { return ""; }
  }

  function describe(details) {
    let url;
    try { url = new URL(details.url); } catch { return null; }
    const initiatorHost = initiatorOf(details).toLowerCase().replace(/\.+$/, "");
    const host = url.hostname.toLowerCase().replace(/\.+$/, "");
    return {href: url.href, host, hostSuffixes: hostSuffixes(host), initiatorHost,
      initiatorSuffixes: initiatorHost ? hostSuffixes(initiatorHost) : [],
      type: normalizeType(details.type), method: String(details.method || "get").toLowerCase(),
      tabId: Number.isInteger(details.tabId) ? details.tabId : -1,
      frameId: Number.isInteger(details.frameId) ? details.frameId : 0,
      parentFrameId: Number.isInteger(details.parentFrameId) ? details.parentFrameId : -1};
  }

  function frameKey(tabId, frameId) {
    return tabId + ":" + frameId;
  }

  // A subresource inherits the grant of its document. A frame navigation
  // inherits the grant of the parent document that contains it.
  function inheritedGrant(request) {
    if (request.tabId < 0) return 0;
    if (request.type === "main_frame") return 0;
    const frame = request.type === "sub_frame" ? request.parentFrameId : request.frameId;
    return frame < 0 ? 0 : grants[frameKey(request.tabId, frame)] || 0;
  }

  function better(a, b) {
    if (!b) return true;
    return a.priority > b.priority || (a.priority === b.priority && actionRanks[a.action.type] > actionRanks[b.action.type]);
  }

  function decide(request) {
    let best = null;
    for (const entry of matching(request)) {
      if (Object.hasOwn(actionRanks, entry.action.type) && better(entry, best)) best = entry;
    }
    const inherited = inheritedGrant(request);
    // An inherited grant acts as an allow rule at the priority of its source.
    const allowed = inherited && (!best || inherited >= best.priority);
    return {best: allowed ? null : best, inherited, allowed};
  }

  let grantsWrite;
  function saveGrants() {
    // Coalesce frame changes of one task into a single session write.
    if (grantsWrite) return;
    grantsWrite = Promise.resolve().then(() => {
      grantsWrite = undefined;
      return saveSession().catch(() => {});
    });
  }

  function recordFrame(request, decision) {
    if (request.tabId < 0 || !frameTypes.has(request.type)) return;
    let changed = false;
    if (request.type === "main_frame") {
      // A new top-level document replaces every frame of the tab.
      for (const key of Object.keys(grants)) {
        if (key.startsWith(request.tabId + ":")) {
          delete grants[key];
          changed = true;
        }
      }
    }
    const own = decision.best?.action.type === "allowAllRequests" ? decision.best.priority : 0;
    const priority = Math.max(own, decision.inherited);
    const key = frameKey(request.tabId, request.type === "main_frame" ? 0 : request.frameId);
    if (priority) {
      changed ||= grants[key] !== priority;
      grants[key] = priority;
    } else if (key in grants) {
      delete grants[key];
      changed = true;
    }
    if (changed) saveGrants();
  }

  function beforeRequest(details) {
    const request = describe(details);
    if (!request) return {};
    const decision = decide(request);
    recordFrame(request, decision);
    return decision.best?.action.type === "block" ? {cancel: true} : {};
  }

  // Header changes apply when they outrank every allow decision for the request.
  function headersReceived(details) {
    const request = describe(details);
    if (!request || !Array.isArray(details.responseHeaders)) return {};
    const found = matching(request);
    let ceiling = inheritedGrant(request);
    // A frame navigation is also covered by the grant recorded for its own document.
    if (frameTypes.has(request.type) && request.tabId >= 0) {
      ceiling = Math.max(ceiling, grants[frameKey(request.tabId, request.type === "main_frame" ? 0 : request.frameId)] || 0);
    }
    for (const entry of found) {
      if (actionRanks[entry.action.type] === actionRanks.allow) ceiling = Math.max(ceiling, entry.priority);
    }
    const changes = found.filter(entry => entry.action.type === "modifyHeaders" && entry.priority > ceiling)
      .sort((a, b) => b.priority - a.priority);
    if (!changes.length) return {};
    let headers = details.responseHeaders.slice();
    const touched = new Set();
    for (const entry of changes) {
      for (const {header, operation, value} of entry.action.responseHeaders) {
        const name = header.toLowerCase();
        // A higher-priority set or remove owns the header for lower rules.
        if (touched.has(name) && operation !== "append") continue;
        if (operation === "append") {
          headers.push({name: header, value});
        } else {
          headers = headers.filter(item => item.name.toLowerCase() !== name);
          if (operation === "set") headers.push({name: header, value});
          touched.add(name);
        }
      }
    }
    return {responseHeaders: headers};
  }

  // Persistence

  function openDatabase() {
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    database ??= new Promise((resolve, reject) => {
      const request = indexedDB.open("netwarden-ladybird-dnr", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("records");
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { database = undefined; db.close(); };
        db.onclose = () => { database = undefined; };
        resolve(db);
      };
      request.onerror = () => {
        database = undefined;
        reject(request.error);
      };
    });
    return database;
  }

  // Without IndexedDB, keep a process-local copy so the API remains coherent.
  const memory = new Map();

  async function readDurable() {
    const db = await openDatabase();
    if (!db) return Object.fromEntries(memory);
    const store = db.transaction("records").objectStore("records");
    const read = key => new Promise((resolve, reject) => {
      const request = store.get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const [dynamic, rulesets, disabled] = await Promise.all(["dynamic", "rulesets", "disabledStatic"].map(read));
    return {dynamic, rulesets, disabledStatic: disabled};
  }

  async function writeDurable(values) {
    const db = await openDatabase();
    if (!db) {
      for (const [key, value] of Object.entries(values)) memory.set(key, clone(value));
      return;
    }
    await new Promise((resolve, reject) => {
      const tx = db.transaction("records", "readwrite", {durability: "strict"});
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error("Rule transaction aborted"));
      try {
        const store = tx.objectStore("records");
        for (const [key, value] of Object.entries(values)) store.put(value, key);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  }

  let sessionMemory;
  async function readSession() {
    const area = root.storage?.session;
    if (!area) return sessionMemory;
    return (await area.get(sessionKey))[sessionKey];
  }

  async function saveSession(rules = pools.session.rules) {
    const value = {rules, grants};
    const area = root.storage?.session;
    if (!area) sessionMemory = clone(value);
    else await area.set({[sessionKey]: value});
  }

  function manifestResources() {
    const resources = root.runtime.getManifest().declarative_net_request?.rule_resources;
    return Array.isArray(resources) ? resources : [];
  }

  async function loadRuleset(id) {
    if (staticPools.has(id)) return staticPools.get(id);
    const resource = manifestResources().find(item => item.id === id);
    if (!resource) fail(`Invalid ruleset id: ${id}.`);
    const response = await fetch(root.runtime.getURL(resource.path));
    if (!response.ok) fail(`Unable to read ruleset ${id}.`);
    const rules = await response.json();
    const disabled = new Set(disabledStatic[id] || []);
    const compiled = rules.map(validate);
    const pool = {rules, compiled, index: buildIndex(compiled.filter(entry => !disabled.has(entry.id)))};
    staticPools.set(id, pool);
    return pool;
  }

  function reindexStatic(id) {
    const pool = staticPools.get(id);
    if (!pool) return;
    const disabled = new Set(disabledStatic[id] || []);
    pool.index = buildIndex(pool.compiled.filter(entry => !disabled.has(entry.id)));
  }

  function install(pool, rules) {
    // Stored rules were validated before their first write.
    pool.rules = rules;
    pool.index = buildIndex(rules.map(compile));
  }

  async function load() {
    const [durable, session] = await Promise.all([readDurable(), readSession()]);
    install(pools.dynamic, Array.isArray(durable.dynamic) ? durable.dynamic : []);
    install(pools.session, Array.isArray(session?.rules) ? session.rules : []);
    grants = session?.grants && typeof session.grants === "object" ? session.grants : {};
    disabledStatic = durable.disabledStatic && typeof durable.disabledStatic === "object" ? durable.disabledStatic : {};
    enabledRulesets = Array.isArray(durable.rulesets) ? durable.rulesets :
      manifestResources().filter(item => item.enabled).map(item => item.id);
    // A ruleset that no longer loads must not block every other rule.
    const loaded = await Promise.allSettled(enabledRulesets.map(loadRuleset));
    enabledRulesets = enabledRulesets.filter((_, index) => loaded[index].status === "fulfilled");
  }

  function whenReady() {
    if (!ready) {
      ready = load();
      ready.catch(() => { ready = undefined; });
    }
    return ready;
  }

  // Serialize every write. A failed write leaves the previous rules active.
  function serialized(task) {
    const result = queue.then(() => whenReady()).then(task);
    queue = result.catch(() => {});
    return result;
  }

  function withCallback(promise, args) {
    const callback = args.find(arg => typeof arg === "function");
    if (!callback) return promise;
    promise.then(value => callback(value), () => callback());
    return undefined;
  }

  function filterRules(rules, filter) {
    const ids = Array.isArray(filter?.ruleIds) ? new Set(filter.ruleIds) : null;
    return clone(ids ? rules.filter(rule => ids.has(rule.id)) : rules);
  }

  function nextRules(pool, options, limit) {
    const removeIds = new Set(options?.removeRuleIds || []);
    const kept = pool.rules.filter(rule => !removeIds.has(rule.id));
    const ids = new Set(kept.map(rule => rule.id));
    const added = [];
    for (const rule of options?.addRules || []) {
      validate(rule);
      if (ids.has(rule.id)) fail(`Rule with id ${rule.id} does not have a unique ID.`);
      ids.add(rule.id);
      added.push(clone(rule));
    }
    const rules = [...kept, ...added];
    if (rules.length > limit) fail("The number of rules exceeds the rule count limit.");
    return rules;
  }

  function updateDynamicRules(options) {
    return serialized(async () => {
      const rules = nextRules(pools.dynamic, options, MAX_NUMBER_OF_DYNAMIC_RULES);
      await writeDurable({dynamic: rules});
      install(pools.dynamic, rules);
    });
  }

  function updateSessionRules(options) {
    return serialized(async () => {
      const rules = nextRules(pools.session, options, MAX_NUMBER_OF_SESSION_RULES);
      await saveSession(rules);
      install(pools.session, rules);
    });
  }

  function updateEnabledRulesets(options) {
    return serialized(async () => {
      const known = new Set(manifestResources().map(item => item.id));
      const enable = options?.enableRulesetIds || [];
      const disable = new Set(options?.disableRulesetIds || []);
      for (const id of [...enable, ...disable]) {
        if (!known.has(id)) fail(`Invalid ruleset id: ${id}.`);
      }
      for (const id of enable) await loadRuleset(id);
      const next = enabledRulesets.filter(id => !disable.has(id));
      for (const id of enable) if (!next.includes(id) && !disable.has(id)) next.push(id);
      await writeDurable({rulesets: next});
      enabledRulesets = next;
    });
  }

  function updateStaticRules(options) {
    return serialized(async () => {
      const id = options?.rulesetId;
      if (!manifestResources().some(item => item.id === id)) fail(`Invalid ruleset id: ${id}.`);
      const disabled = new Set(disabledStatic[id] || []);
      for (const ruleId of options.enableRuleIds || []) disabled.delete(ruleId);
      for (const ruleId of options.disableRuleIds || []) disabled.add(ruleId);
      const next = {...disabledStatic, [id]: [...disabled]};
      await writeDurable({disabledStatic: next});
      disabledStatic = next;
      reindexStatic(id);
    });
  }

  function read(task) {
    return whenReady().then(task);
  }

  function isRegexSupported(options) {
    try {
      new RegExp(options.regex, options.isCaseSensitive === false ? "i" : "");
      return Promise.resolve({isSupported: true});
    } catch {
      return Promise.resolve({isSupported: false, reason: "syntaxError"});
    }
  }

  const api = Object.freeze({
    MAX_NUMBER_OF_DYNAMIC_RULES,
    MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: MAX_NUMBER_OF_DYNAMIC_RULES,
    MAX_NUMBER_OF_SESSION_RULES,
    MAX_NUMBER_OF_UNSAFE_SESSION_RULES: MAX_NUMBER_OF_SESSION_RULES,
    MAX_NUMBER_OF_REGEX_RULES: 1000,
    MAX_NUMBER_OF_STATIC_RULESETS: 100,
    MAX_NUMBER_OF_ENABLED_STATIC_RULESETS: 50,
    GUARANTEED_MINIMUM_STATIC_RULES: 30000,
    getDynamicRules: (filter, ...args) => withCallback(read(() => filterRules(pools.dynamic.rules, filter)), [filter, ...args]),
    getSessionRules: (filter, ...args) => withCallback(read(() => filterRules(pools.session.rules, filter)), [filter, ...args]),
    updateDynamicRules: (options, ...args) => withCallback(updateDynamicRules(options), args),
    updateSessionRules: (options, ...args) => withCallback(updateSessionRules(options), args),
    getEnabledRulesets: (...args) => withCallback(read(() => enabledRulesets.slice()), args),
    updateEnabledRulesets: (options, ...args) => withCallback(updateEnabledRulesets(options), args),
    getDisabledRuleIds: (options, ...args) => withCallback(read(() => (disabledStatic[options?.rulesetId] || []).slice()), args),
    updateStaticRules: (options, ...args) => withCallback(updateStaticRules(options), args),
    isRegexSupported: (options, ...args) => withCallback(isRegexSupported(options), args),
    setExtensionActionOptions: (_options, ...args) => withCallback(Promise.resolve(), args)
  });

  // Request listeners

  const urls = ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"];

  function listen(event, handler, extra) {
    const wrapped = details => {
      // A cold page answers once its rules load. Never block on a load failure.
      if (ready === undefined || !settled) {
        return whenReady().then(() => handler(details), () => ({}));
      }
      try { return handler(details); } catch { return {}; }
    };
    try {
      event.addListener(wrapped, {urls}, extra);
    } catch {
      // Some engines do not yet filter WebSocket handshakes by scheme.
      event.addListener(wrapped, {urls: urls.slice(0, 2)}, extra);
    }
  }

  let settled = false;
  whenReady().then(() => { settled = true; }, () => {});
  listen(root.webRequest.onBeforeRequest, beforeRequest, ["blocking"]);
  try {
    listen(root.webRequest.onHeadersReceived, headersReceived, ["blocking", "responseHeaders"]);
  } catch {
    // Response header rules are optional hardening. Blocking still works without them.
  }
  root.tabs?.onRemoved?.addListener(tabId => {
    let changed = false;
    for (const key of Object.keys(grants)) {
      if (key.startsWith(tabId + ":")) {
        delete grants[key];
        changed = true;
      }
    }
    if (changed) saveGrants();
  });

  function expose(namespace) {
    try {
      Object.defineProperty(namespace, "declarativeNetRequest", {value: api, enumerable: true, configurable: true});
      return namespace.declarativeNetRequest === api;
    } catch {
      return false;
    }
  }

  if (!expose(root)) {
    // A sealed namespace can still be wrapped. Forward everything else unchanged.
    const proxy = new Proxy(root, {
      get: (target, key) => key === "declarativeNetRequest" ? api : Reflect.get(target, key),
      has: (target, key) => key === "declarativeNetRequest" || Reflect.has(target, key)
    });
    try { globalThis.chrome = proxy; } catch { /* Nothing else can be done here. */ }
  }
  if (globalThis.browser && globalThis.browser !== root && !globalThis.browser.declarativeNetRequest) expose(globalThis.browser);

  // Tests read the internal matcher through this hook.
  globalThis.NetwardenLadybirdRequests = Object.freeze({beforeRequest, headersReceived, ready: whenReady});
})();
