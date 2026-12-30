"use strict";

// Ladybird background page only. Adapted from Ines's proposal in PR 58.
// Never write to a browser namespace or run two network engines together.
globalThis.NetwardenLadybird ??= (() => {
  const api = globalThis.chrome;
  const methods = ["getDynamicRules", "updateDynamicRules", "getSessionRules", "updateSessionRules",
    "getEnabledRulesets", "updateEnabledRulesets"];
  const legacy = "legacy_ad_routes";

  function unsupported(reason) {
    const reject = async () => { throw new Error(reason); };
    const dnr = Object.freeze(Object.fromEntries(methods.map(name => [name, reject])));
    return Object.freeze({mode: "unsupported", reason, dnr});
  }

  let manifest;
  try { manifest = api?.runtime?.getManifest?.(); } catch { /* No trusted manifest. */ }
  if (!manifest) return unsupported("missingManifest");
  const permissions = new Set(manifest.permissions);
  const declarative = ["declarativeNetRequest", "declarativeNetRequestWithHostAccess"];
  if (declarative.some(name => permissions.has(name) || manifest.optional_permissions?.includes(name)) ||
      manifest.declarative_net_request) {
    const native = api.declarativeNetRequest;
    if (declarative.some(name => permissions.has(name)) &&
        manifest.declarative_net_request?.rule_resources?.some(resource => resource.id === legacy) &&
        methods.every(name => typeof native?.[name] === "function")) {
      return Object.freeze({mode: "native", dnr: native});
    }
    return unsupported("incompleteNativeRules");
  }

  const hosts = new Set(manifest.host_permissions);
  const covers = schemes => hosts.has("<all_urls>") || schemes.every(scheme => hosts.has(scheme + "://*/*"));
  const events = api.webRequest;
  if (!permissions.has("webRequest") || !permissions.has("webRequestBlocking") || !covers(["http", "https"])) {
    return unsupported("missingBlockingPermission");
  }
  const durable = globalThis.NetwardenPrivateStorage;
  const session = api.storage?.session;
  const extension = parse(api.runtime.getURL?.(""));
  if (!extension?.hostname || /^https?:$/.test(extension.protocol)) return unsupported("missingExtensionOrigin");
  if (!permissions.has("storage") || ![durable, session].every(store =>
    typeof store?.get === "function" && typeof store?.set === "function")) return unsupported("missingStorage");

  // This is the same set as the packaged legacy JSON after Gecko type expansion.
  // Only vetted, built-in expressions may reach RegExp. Imported URLs are literals.
  const protections = globalThis.NetwardenProtectionRules;
  if (!protections?.build) return unsupported("missingProtectionRules");
  const bundled = protections.build({enabled: true, blockResources: true});
  const patterns = new Set(["^https?://", "^(https?|wss?)://", "^(?!(?:https?|wss?)://)",
    ...bundled.map(rule => rule.condition.regexFilter),
    ...protections.build({enabled: true, blockDeceptive: true, allowlist: []}).map(rule => rule.condition.regexFilter)]);
  const dynamicLimit = 5100;
  const sessionLimit = 5000;
  const storageKey = "ladybirdNetworkRules";
  const allowedTypes = new Set(["main_frame", "websocket", ...protections.resourceTypes]);
  const aliases = new Map([["fetch", "xmlhttprequest"], ["object_subrequest", "object"],
    ["main_document", "main_frame"], ["sub_document", "sub_frame"]]);
  const conditions = new Set(["urlFilter", "regexFilter", "isUrlFilterCaseSensitive", "requestDomains",
    "excludedRequestDomains", "initiatorDomains", "excludedInitiatorDomains", "domainType", "resourceTypes",
    "tabIds", "requestMethods"]);
  const actions = new Set(["block", "allow", "allowAllRequests", "modifyHeaders"]);
  let dynamic, temporary, packaged;
  let loaded = false;
  let interrupted = false, probeSession = false, needsRepair = false;
  let loading, gate, projection, writes = Promise.resolve();

  class InvalidRule extends Error {}

  function check(valid) {
    if (!valid) throw new InvalidRule("Unsupported Ladybird network rule");
  }

  const positive = n => Number.isSafeInteger(n) && n > 0;
  function list(values, test) {
    check(Array.isArray(values));
    for (const value of values) check(test(value));
    return values;
  }

  function members(values, test) {
    if (values === undefined) return null;
    check(values?.length > 0);
    return new Set(list(values, test));
  }

  // The warning broker escapes every metacharacter and may append one optional
  // literal fragment. Decode and verify that grammar instead of running a regex.
  function permitPattern(source) {
    if (typeof source !== "string" || source.length > 4010 || !source.startsWith("^http") || !source.endsWith("$")) return;
    const body = source.slice(1, -1);
    const split = body.indexOf("(#");
    const address = split < 0 ? body : body.slice(0, split);
    const tail = split < 0 ? "" : body.slice(split + 1, -2);
    const literal = part => part.replace(/\\([.*+?^${}()|[\]\\])/g, "$1");
    const quote = part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const url = literal(address);
    const fragment = literal(tail);
    if (!/^https?:\/\//.test(url) || quote(url) + (fragment ? "(" + quote(fragment) + ")?" : "") !== body) return;
    return href => href === url || href === url + fragment;
  }

  function urlTest(rule, transient) {
    const {urlFilter, regexFilter, isUrlFilterCaseSensitive: sensitive} = rule.condition;
    check(sensitive === undefined || typeof sensitive === "boolean");
    if (regexFilter !== undefined) {
      check(urlFilter === undefined && typeof regexFilter === "string");
      if (patterns.has(regexFilter)) {
        const expression = new RegExp(regexFilter, sensitive ? "" : "i");
        return href => expression.test(href);
      }
      const permit = transient && rule.action.type === "allow" && sensitive && permitPattern(regexFilter);
      check(permit);
      return permit;
    }
    if (urlFilter === undefined) return null;
    if (urlFilter === "|https://") return href => href.startsWith("https://");
    check(typeof urlFilter === "string" && /^\|https?:\/\/[^|*^]+\|$/.test(urlFilter));
    return null; // Indexed as a full URL below.
  }

  const domain = value => typeof value === "string" && value.length > 0 && value.length <= 254 &&
    /^[a-z0-9._:\[\]-]+$/.test(value);

  function compile(rule, transient) {
    check(positive(rule?.id) && positive(rule.priority ?? 1) &&
      Object.keys(rule).every(key => ["id", "priority", "action", "condition"].includes(key)));
    const {action, condition: c} = rule;
    check(actions.has(action?.type) && c && !Array.isArray(c) && Object.keys(c).every(key => conditions.has(key)));
    const types = members(c.resourceTypes, value => allowedTypes.has(value));
    check(types && (!types.has("websocket") || capabilities.websocket));
    if (action.type === "modifyHeaders") {
      const header = action.responseHeaders?.[0];
      check(capabilities.responseHeaders && Object.keys(action).length === 2 &&
        Array.isArray(action.responseHeaders) && action.responseHeaders.length === 1 &&
        header?.header === "content-security-policy" && Object.keys(header).length === 3 && header.operation === "append" &&
        header.value === "base-uri 'self'" && [...types].every(type => type === "main_frame" || type === "sub_frame"));
    } else check(Object.keys(action).length === 1);
    if (action.type === "allowAllRequests") {
      check(!transient && rule.id === 5 && types.size === 1 && types.has("main_frame") && c.requestDomains &&
        c.regexFilter === "^https?://" && Object.keys(c).length === 3);
    }
    if (c.requestDomains !== undefined) {
      check(c.requestDomains?.length > 0);
      list(c.requestDomains, domain);
    }
    check(c.domainType === undefined || c.domainType === "thirdParty");
    const tabs = members(c.tabIds, value => transient && Number.isSafeInteger(value) && value >= -1);
    const methods = members(c.requestMethods, value => typeof value === "string" && /^[a-z]+$/.test(value));
    const excluded = members(c.excludedRequestDomains, domain);
    const sources = members(c.initiatorDomains, domain);
    const exceptions = members(c.excludedInitiatorDomains, domain);
    const test = urlTest(rule, transient);
    const permit = transient && action.type === "allow";
    if (permit) check(tabs && sources && methods);
    return {action: action.type, priority: rule.priority ?? 1, matches(request) {
      // Session allows are reserved for the extension's downloads and
      // one-visit warnings. An HTTPS namesake cannot borrow that authority.
      if (permit && (request.source?.protocol !== extension.protocol || request.source.host !== extension.host)) return false;
      if (!types.has(request.type) || (tabs && !tabs.has(request.tabId)) ||
          (methods && !methods.has(request.method)) || (excluded && coversHost(excluded, request.hosts)) ||
          (sources && !coversHost(sources, request.sources)) || (exceptions && coversHost(exceptions, request.sources))) return false;
      // Use the same origin boundary as the click guard. Guessing a registrable
      // domain would incorrectly trust unrelated tenants on a shared suffix.
      if (c.domainType && (!request.source || request.source.origin === request.url.origin)) return false;
      return !test || test(request.url.href);
    }};
  }

  function index(rules, transient = false) {
    check(Array.isArray(rules) && rules.length <= (transient ? sessionLimit : dynamicLimit));
    const domains = new Map(), urls = new Map(), insensitive = new Map(), generic = [];
    const ids = new Set();
    function add(map, key, entry) {
      const current = map.get(key);
      if (!current) map.set(key, entry);
      else if (Array.isArray(current)) current.push(entry);
      else map.set(key, [current, entry]);
    }
    for (const rule of rules) {
      const entry = compile(rule, transient);
      check(!ids.has(rule.id));
      ids.add(rule.id);
      const c = rule.condition;
      if (c.urlFilter?.endsWith("|")) {
        check(!c.requestDomains);
        const value = c.urlFilter.slice(1, -1);
        if (c.isUrlFilterCaseSensitive) add(urls, value, entry);
        else add(insensitive, value.toLowerCase(), entry);
      } else if (c.requestDomains) {
        for (const name of c.requestDomains) add(domains, name, entry);
      } else generic.push(entry);
    }
    const pause = rules.find(rule => rule.action.type === "allowAllRequests");
    return {rules, domains, urls, insensitive, generic, pause,
      pausedSites: pause && new Set(pause.condition.requestDomains), csp: rules.some(rule => rule.action.type === "modifyHeaders")};
  }

  function suffixes(host) {
    const result = [];
    while (host) {
      result.push(host);
      // The settings and feed compilers only emit DNS names up to 254 bytes.
      const dot = host.indexOf(".", host.length - 255);
      if (dot === -1) break;
      host = host.slice(dot + 1);
    }
    return result;
  }

  function coversHost(set, names) {
    return names.some(name => set.has(name));
  }

  function parse(value) {
    if (typeof value !== "string") return;
    try { return new URL(value); } catch { /* Opaque initiator. */ }
  }

  // Never grant access for a pending navigation. Derive a subresource's
  // pause from this event's top document, never from another tab or request.
  function paused(details, request, current) {
    const rule = current.pause;
    if (!rule || request.type === "main_frame" || !Number.isSafeInteger(request.tabId) || request.tabId < 0) return 0;
    const parent = request.type === "sub_frame" ? details.parentFrameId : details.frameId;
    const top = parent === 0 ? parse(details.documentUrl ?? details.initiator ?? details.originUrl) :
      parse(details.frameAncestors?.find(frame => frame.frameId === 0)?.url);
    if (!top || !/^https?:$/.test(top.protocol)) return 0;
    const names = suffixes(top.hostname);
    if (!coversHost(current.pausedSites, names)) return 0;
    return rule.priority ?? 1;
  }

  function decide(details, headers, current = dynamic, pending = temporary, active = packaged) {
    if (headers && !current.csp && !pending.csp) return {};
    const url = parse(details.url);
    if (!url || !["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return {};
    const source = parse(details.initiator ?? details.originUrl ?? details.documentUrl);
    const type = /^wss?:$/.test(url.protocol) ? "websocket" : aliases.get(details.type) || details.type;
    const request = {url, source, hosts: suffixes(url.hostname), sources: source ? suffixes(source.hostname) : [],
      type: allowedTypes.has(type) ? type : "other", method: details.method?.toLowerCase(), tabId: details.tabId};
    let allow = paused(details, request, current), block = 0, csp = 0;
    function evaluate(entry) {
      if (!entry || !entry.matches(request)) return;
      if (entry.action === "block") block = Math.max(block, entry.priority);
      else if (entry.action === "modifyHeaders") csp = Math.max(csp, entry.priority);
      else allow = Math.max(allow, entry.priority);
    }
    function visit(entry) {
      if (Array.isArray(entry)) entry.forEach(evaluate);
      else evaluate(entry);
    }
    for (const pool of [current, pending, active]) {
      if (!pool) continue;
      for (const name of request.hosts) visit(pool.domains.get(name));
      if (pool.urls.size) visit(pool.urls.get(url.href));
      if (pool.insensitive.size) visit(pool.insensitive.get(url.href.toLowerCase()));
      pool.generic.forEach(evaluate);
    }
    if (!headers) return block > allow ? {cancel: true} : {};
    if (csp <= allow || !Array.isArray(details.responseHeaders)) return {};
    return {responseHeaders: [...details.responseHeaders, {name: "content-security-policy", value: "base-uri 'self'"}]};
  }

  // Only reads can expire. Never detach, replay or race a write. Keep at most
  // one suspended read and one rescue read per source. A late result cannot
  // publish anything, even when it arrives after a newer decision.
  const deadline = 1000;
  const cacheFailures = new WeakSet();
  class TimedOut extends Error {}
  function boundedRead(fetch, retry = false) {
    let active = 0;
    return async () => {
      if (active >= 2) throw new TimedOut("Storage unavailable");
      let timer;
      const limit = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new TimedOut("Storage timeout")), deadline);
      });
      async function read() {
        active++;
        try { return await fetch(); }
        catch (error) {
          if (!retry || timer === undefined) throw error;
          return await fetch();
        } finally { active--; }
      }
      try { return await Promise.race([read(), limit]); }
      finally { clearTimeout(timer); timer = undefined; }
    };
  }
  const readDurable = boundedRead(() => durable.get(storageKey), true);
  const readSession = boundedRead(() => session.get(storageKey), true);
  const readSettings = boundedRead(() => durable.get(["settings", "restorePending"]));
  const readCatalog = boundedRead(() => globalThis.NetwardenImportStore.snapshot());
  const readFeeds = boundedRead(() => globalThis.NetwardenImportStore.read());

  function persistent(snapshot) {
    check(typeof snapshot?.version === "string" && typeof snapshot.legacy === "boolean");
    return index(snapshot.rules);
  }

  async function load(attempt) {
    // Avoid repeatedly cloning a large rule set during a session outage.
    // A successful session probe always requires a fresh durable read.
    if (projection && performance.now() >= projection.until) projection = undefined;
    const sessionRead = readSession();
    const durableRead = probeSession ? sessionRead.then(readDurable, () => null) : readDurable();
    const [saved, live] = await Promise.allSettled([durableRead, sessionRead]);
    probeSession = live.status === "rejected";
    if (saved.status === "rejected" || live.status === "rejected") {
      // Both caches are derived. Even if both reads explicitly reject, the
      // committed settings and list store can still supply the entire policy.
      // A suspended read is different. Do not extend its decision deadline.
      const error = saved.status === "rejected" ? saved.reason : live.reason;
      attempt.rebuild = !(saved.reason instanceof TimedOut || live.reason instanceof TimedOut);
      if (!attempt.rebuild) projection = undefined;
      else if (error && typeof error === "object") cacheFailures.add(error);
      throw error;
    }
    projection = undefined;
    const snapshot = saved.value[storageKey];
    const savedSession = live.value[storageKey];
    let current, active, pending;
    try {
      if (snapshot !== undefined) current = persistent(snapshot);
      if (snapshot?.legacy) active = index(bundled);
      if (savedSession !== undefined) {
        check(typeof savedSession?.version === "string");
        if (savedSession.version === manifest.version) pending = index(savedSession.rules, true);
      }
    } catch (error) {
      if (!(error instanceof InvalidRule)) throw error;
      // Discard the whole rejected generation, including its catalog marker.
      // Unrelated preferences and imported rules remain authoritative.
      needsRepair = true;
      if (savedSession !== undefined) {
        await session.set({[storageKey]: {version: manifest.version, rules: []}});
      }
    }
    // Startup cleanup can exhaust its retries while either cache is down.
    // Until this first load completes, no new permit can have been issued.
    // Retire orphaned download and one-visit grants before publishing rules.
    if (interrupted && pending?.rules.some(rule => rule.action.type === "allow")) {
      pending = index(pending.rules.filter(rule => rule.action.type !== "allow"), true);
      await session.set({[storageKey]: {version: manifest.version, rules: pending.rules}});
    }
    dynamic = current ?? index([]);
    packaged = active;
    temporary = pending ?? index([], true);
    // The retrieved snapshot can predate an interrupted edit. Let the worker
    // reconcile it with current preferences before resuming normal decisions.
    if (interrupted && typeof globalThis.serialized === "function") needsRepair = true;
    loaded = true;
  }

  function ready() {
    if (!loading) {
      loading = {};
      loading.promise = load(loading).catch(error => {
        interrupted = true;
        loading = undefined;
        throw error;
      });
    }
    return loading.promise;
  }

  function serialize(operation) {
    const result = writes.then(ready).then(operation);
    writes = result.catch(() => {});
    return result;
  }

  async function update(change, transient) {
    const {addRules = [], removeRuleIds = []} = structuredClone(change);
    check(Array.isArray(addRules));
    const remove = new Set(list(removeRuleIds, positive));
    return serialize(async () => {
      const current = transient ? temporary : dynamic;
      const next = index(current.rules.filter(rule => !remove.has(rule.id)).concat(addRules), transient);
      // Publish only after storage succeeds. Session permits must never
      // migrate to the persistent settings database.
      if (transient) {
        await session.set({[storageKey]: {version: manifest.version, rules: next.rules}});
        temporary = next;
      } else {
        await durable.set({[storageKey]: {version: manifest.version, rules: next.rules, legacy: !!packaged}});
        dynamic = next;
      }
    });
  }

  async function read(filter, transient) {
    const ids = filter?.ruleIds === undefined ? null : new Set(list(filter.ruleIds, positive));
    await ready();
    const pool = transient ? temporary : dynamic;
    return structuredClone(ids ? pool.rules.filter(rule => ids.has(rule.id)) : pool.rules);
  }

  async function toggle({enableRulesetIds = [], disableRulesetIds = []}) {
    const enable = list(enableRulesetIds, id => id === legacy).length > 0;
    const disable = list(disableRulesetIds, id => id === legacy).length > 0;
    check(!(enable && disable));
    return serialize(async () => {
      if (!(enable || disable) || enable === !!packaged) return;
      const next = enable ? index(bundled) : null;
      await durable.set({[storageKey]: {version: manifest.version, rules: dynamic.rules, legacy: enable}});
      packaged = next;
    });
  }

  // Neither cache half is authoritative alone. Compile the saved policy in
  // memory. An incomplete list or any grant in an import rejects this view.
  async function rebuild(settings, catalog, ids) {
    const {firstId, maxRules} = globalThis.NetwardenImportRules;
    const expected = new Set(ids);
    check(ids.length === expected.size && ids.length <= maxRules);
    const feeds = catalog.entries.length ? await readFeeds() : [];
    check(feeds.length === ids.length && feeds.every(rule => positive(rule.id) && rule.id >= firstId &&
      rule.id < firstId + maxRules && expected.delete(rule.id) && globalThis.repairableImport(rule)) && !expected.size);
    const rules = globalThis.rulesFor(settings, globalThis.NetwardenNavigationInitiators.empty, catalog);
    return index([...rules.filter(rule => rule.id !== 1 && rule.id !== 7), ...globalThis.scopedFeeds(feeds, settings)]);
  }

  // Recheck preferences, list generation and restore markers before reuse.
  async function committed() {
    const [local, catalog] = await Promise.all([readSettings(), readCatalog()]);
    if ((local.restorePending !== undefined && local.restorePending !== false) || catalog.rollback !== undefined) return;
    const policy = globalThis.NetwardenPolicy;
    if (!policy.validPatch(local.settings)) return;
    if (local.settings.enabled === false) return {disabled: true};
    if (local.settings.enabled !== true || !Number.isSafeInteger(catalog.version) || catalog.version < 0) return;
    const settings = policy.normalizeSettings(local.settings);
    const ids = catalog.entries.flatMap(entry => list(entry.ids, positive));
    const key = JSON.stringify([settings, catalog.version, ids]);
    return {settings, ids, catalog, key};
  }

  // Only an authenticated top document may reuse the same effective policy.
  // Keep the worker's existing per-site redaction and refuse stale snapshots.
  async function documentPolicy(message, source, error) {
    const view = projection;
    if (!view || loaded || loading || needsRepair || !cacheFailures.has(error) || performance.now() >= view.until ||
        !source.topLevelWebDocument || source.extensionPage || source.incognito || source.siteUrl !== source.webUrl ||
        !Object.hasOwn(message, "type") || message.type !== "getSettings" ||
        !Object.keys(message).every(key => key === "type" ||
          (key === "hadPasswordGuard" && typeof message.hadPasswordGuard === "boolean"))) return;
    const saved = await committed();
    if (view !== projection || loaded || loading || performance.now() >= view.until || saved?.key !== view.key) return;
    return {ok: true, settings: globalThis.documentSettings(saved.settings, source.siteUrl)};
  }

  // Never publish the degraded view to the worker or use it for mutations.
  async function readOnly(attempt) {
    const saved = await committed();
    if (saved?.disabled) return () => ({});
    if (!saved || !attempt.rebuild) return;
    const {settings, ids, catalog, key} = saved;
    if (projection && projection.key === key && performance.now() < projection.until) return projection.run;
    const current = await rebuild(settings, catalog, ids);
    // Imported rules are read in a separate transaction. A restore, new
    // manual block or revoked pause during that read invalidates this batch.
    if (catalog.entries.length && (await committed())?.key !== key) return;
    const pending = index([], true);
    // Session rules 1 and 7 restrict web-initiated navigations. Use the
    // actual event origin without copying private hosts or granting permits.
    const mode = settings.mode;
    if (mode !== "listed") {
      const allowed = new Set(current.rules.find(rule => rule.id === 2)?.condition.requestDomains);
      pending.generic.push({priority: 6, action: "block", matches(request) {
        return request.type === "main_frame" && /^https?:$/.test(request.source?.protocol) &&
          (mode !== "external" || request.source.origin !== request.url.origin) &&
          !(current.pause && coversHost(current.pausedSites, request.sources)) &&
          !coversHost(allowed, request.hosts);
      }});
    }
    const run = (details, headers) => decide(details, headers, current, pending, null);
    if (!loaded) projection = {key, run, until: performance.now() + deadline};
    return run;
  }

  async function choosePolicy() {
    const waiting = ready();
    const attempt = loading;
    try {
      await waiting;
    } catch {
      if (!needsRepair) return readOnly(attempt);
      return;
    }
    if (needsRepair) {
      if (typeof globalThis.serialized !== "function" || typeof globalThis.load !== "function") return;
      await globalThis.serialized(globalThis.load);
      needsRepair = false;
    }
    return decide;
  }

  async function firstDecision(details, headers) {
    if (!gate) {
      // Do not race a write with a second load. A suspended transaction may
      // settle later. Bound the wait and retain one shared promise until then.
      const policy = choosePolicy();
      let timer;
      const limit = new Promise(resolve => { timer = setTimeout(resolve, deadline); });
      gate = Promise.race([policy, limit]).catch(() => undefined);
      const done = () => { clearTimeout(timer); gate = undefined; };
      void policy.then(done, done);
    }
    const run = await gate;
    if (loaded) return needsRepair ? {cancel: true} : decide(details, headers);
    return run ? run(details, headers) : {cancel: true};
  }

  function listen(event, urls, headers = false) {
    if (!event?.addListener || !event.removeListener) return false;
    const listener = details => loaded && !needsRepair ? decide(details, headers) : firstDecision(details, headers);
    try {
      const filter = headers ? {urls, types: ["main_frame", "sub_frame"]} : {urls};
      event.addListener(listener, filter, headers ? ["blocking", "responseHeaders"] : ["blocking"]);
      if (!event.hasListener || event.hasListener(listener)) return true;
    } catch { /* Do not claim a capability after failed registration. */ }
    try { event.removeListener(listener); } catch { /* Registration was rejected. */ }
    return false;
  }

  const http = ["http://*/*", "https://*/*"];
  if (!listen(events?.onBeforeRequest, http)) return unsupported("missingBlockingListener");
  const capabilities = Object.freeze({
    websocket: covers(["ws", "wss"]) && listen(events.onBeforeRequest, ["ws://*/*", "wss://*/*"]),
    responseHeaders: listen(events.onHeadersReceived, http, true)
  });
  const dnr = Object.freeze({
    MAX_NUMBER_OF_DYNAMIC_RULES: dynamicLimit,
    MAX_NUMBER_OF_SESSION_RULES: sessionLimit,
    getDynamicRules: filter => read(filter, false),
    getSessionRules: filter => read(filter, true),
    updateDynamicRules: change => update(change, false),
    updateSessionRules: change => update(change, true),
    getEnabledRulesets: async () => { await ready(); return packaged ? [legacy] : []; },
    updateEnabledRulesets: toggle,
    isRegexSupported: async ({regex}) => ({isSupported: patterns.has(regex) || !!permitPattern(regex)})
  });
  // An event page can receive its first request before asynchronous restore.
  // Reads and listeners share one load. A failed restore can be retried.
  void ready().catch(() => {});
  return Object.freeze({mode: "adapter", dnr, capabilities, documentPolicy});
})();
