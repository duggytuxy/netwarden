"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { webcrypto } = require("node:crypto");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const files = Object.fromEntries(["background.js", "browser-api.js", "navigation-initiators.js", "threats.js", "protection-rules.js", "policy.js", "locale-data.js", "i18n.js", "list-parser.js", "import-rules.js", "block-count.js", "auto-blocks.js", "request-matcher.js", "warning-broker.js", "settings-backup.js", "list-sources.js", "feed-refresh.js", "youtube-player-data.js"].map(
  name => [name, readFileSync(path.join(__dirname, "../extension", name), "utf8")]
));

const firefoxAdapter = readFileSync(path.join(__dirname, "../firefox/browser-api.js"), "utf8");

const id = "abcdefghijklmnopabcdefghijklmnop";
const extensionOrigin = "chrome-extension://" + id;
const popup = { id, url: extensionOrigin + "/popup.html", origin: extensionOrigin };
const options = { id, url: extensionOrigin + "/options.html", origin: extensionOrigin, frameId: 0, tab: {id: 6, incognito: false} };
const website = { id, url: "https://sender.test/inbox", origin: "https://sender.test", tab: { id: 2, incognito: false }, frameId: 0 };
const webmail = { ...website, url: "https://mail.google.com/mail/u/0", origin: "https://mail.google.com" };
function localPage(host) {
  const origin = "http://" + host;
  return {...website, url: origin + "/", origin};
}
const get = { type: "getSettings" };
const enable = { type: "openProtectionControls" };
const patch = settings => ({ type: "updateSettings", patch: settings });

function event() {
  const listeners = [];
  return {
    addListener(listener) { listeners.push(listener); },
    removeListener(listener) {
      const index = listeners.indexOf(listener);
      if (index >= 0) listeners.splice(index, 1);
    },
    emit(...args) { for (const listener of [...listeners]) listener(...args); }
  };
}

function worker(data = { local: {}, session: {}, rules: [] }, realBuiltins = false, firefoxOrigin) {
  const onChanged = event();
  const failures = { rules: false, local: false };
  const counts = { rules: 0, builds: 0, session: 0, payloadReads: 0 };
  data.feeds ||= new Map();
  const listStore = {
    async snapshot() {
      return { version: data.version || 0, entries: [...data.feeds.values()].map(feed => ({...feed.entry})), rollback: data.rollback };
    },
    async updateEntry(entry) { data.feeds.get(entry.summary.name).entry = entry; },
    async updateEntries(entries) {
      if (failures.store) { failures.store = false; throw new Error("Write failed"); }
      for (const entry of entries) {
        const name = entry.summary.name;
        data.feeds.set(name, {entry, rules: data.feeds.get(name)?.rules || []});
      }
    },
    async read(name) {
      counts.payloadReads++;
      return name === undefined ? [...data.feeds.values()].flatMap(feed => feed.rules) : data.feeds.get(name)?.rules || [];
    },
    async clearTransfer() { delete data.transfer; },
    async stageTransfer(token, blob) { data.transfer = {token, blob}; },
    async takeTransfer(token) {
      if (token !== data.transfer?.token) return;
      const {blob} = data.transfer;
      delete data.transfer;
      return blob;
    },
    async prepareRestore(settings) { data.rollback = structuredClone(settings); },
    async finishRollback() { delete data.rollback; },
    async replaceAll(sources, version) {
      if (failures.store) { failures.store = false; throw new Error("Write failed"); }
      data.feeds = new Map(sources.map(source => [source.entry.summary.name, source]));
      data.version = version;
      delete data.rollback;
    },
    async write(name, entry, rules, version) {
      if (failures.store) {
        failures.store = false;
        throw new Error("Write failed");
      }
      if (entry) data.feeds.set(name, { entry, rules });
      else data.feeds.delete(name);
      data.version = version;
    }
  };
  function area(name) {
    return {
      async setAccessLevel() {},
      async remove(key) { delete data[name][key]; },
      async get(keys) {
        if (keys === null) return structuredClone(data[name]);
        const fields = Array.isArray(keys) ? keys : [keys];
        return Object.fromEntries(fields.map(key => [key, structuredClone(data[name][key])]));
      },
      async set(value) {
        if (failures[name]) {
          failures[name] = false;
          throw new Error("Write failed");
        }
        Object.assign(data[name], structuredClone(value));
        if (name === "session") counts.session++;
        const [key, newValue] = Object.entries(value)[0];
        onChanged.emit({ [key]: { newValue } }, name);
      }
    };
  }
  data.sessionRules ||= [];
  async function getRules(key, filter) {
    return structuredClone(filter ? data[key].filter(rule => filter.ruleIds.includes(rule.id)) : data[key]);
  }
  async function writeRules(key, {removeRuleIds = [], addRules = []}) {
    if (failures.rules) {
      failures.rules = false;
      throw new Error("Rule update failed");
    }
    counts.rules++;
    const next = [...data[key].filter(rule => !removeRuleIds.includes(rule.id)), ...structuredClone(addRules)];
    assert.equal(new Set(next.map(rule => rule.id)).size, next.length);
    const cap = chrome.declarativeNetRequest.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES;
    if (cap && next.length + data[key === "rules" ? "sessionRules" : "rules"].length > cap) throw new Error("quota");
    data[key] = next;
  }
  const chrome = {
    runtime: { id: firefoxOrigin ? "netwarden@example.test" : id, getURL: path => (firefoxOrigin || extensionOrigin) + "/" + path,
      onMessage: event(), onInstalled: event(), onStartup: event() },
    tabs: { create: async props => { data.openedTab = props.url; }, sendMessage: async () => {}, onCreated: event(), onRemoved: event(), onUpdated: event(), query: async () => [] },
    scripting: {
      async getRegisteredContentScripts() { return structuredClone(data.playerScripts || []); },
      async registerContentScripts(scripts) { data.playerScripts = structuredClone(scripts); },
      async updateContentScripts([script]) { Object.assign(data.playerScripts[0], structuredClone(script)); },
      async unregisterContentScripts() { data.playerScripts = []; }
    },
    webRequest: { onErrorOccurred: event(), onBeforeRequest: event() },
    alarms: { onAlarm: event(), get: async () => undefined, create: async () => {} },
    action: { setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {} },
    storage: { local: area("local"), session: area("session"), onChanged },
    declarativeNetRequest: {
      MAX_NUMBER_OF_DYNAMIC_RULES: 30000,
      async setExtensionActionOptions() {},
      async getEnabledRulesets() { return data.staticAds ? ["legacy_ad_routes"] : []; },
      async updateEnabledRulesets(change) { data.staticAds = !!change.enableRulesetIds?.includes("legacy_ad_routes"); },
      getSessionRules: filter => getRules("sessionRules", filter),
      getDynamicRules: filter => getRules("rules", filter),
      updateSessionRules: change => writeRules("sessionRules", change),
      updateDynamicRules: change => writeRules("rules", change)
    }
  };
  const context = vm.createContext({ chrome, URL, AbortController, crypto: webcrypto, TextEncoder, TextDecoder, Blob, setTimeout, clearTimeout,
    NetwardenImportStore: listStore, NetwardenProtectionRules: {
      build() { counts.builds++; return []; }, resourceTypes: ["image", "script", "xmlhttprequest"]
    } });
  if (firefoxOrigin) {
    context.NetwardenFirefox = true;
    context.NetwardenPrivateStorage = area("local");
    delete chrome.storage.local.setAccessLevel;
    delete chrome.declarativeNetRequest.setExtensionActionOptions;
  }
  context.importScripts = (...names) => {
    for (const name of names) {
      if (name !== "import-store.js" && (name !== "protection-rules.js" || realBuiltins)) {
        const script = firefoxOrigin && name === "browser-api.js" ? firefoxAdapter : files[name];
        vm.runInContext(script, context, { filename: name });
      }
    }
  };
  vm.runInContext(files["background.js"], context, { filename: "background.js" });
  function send(sender, message) {
    return new Promise(resolve => {
      chrome.runtime.onMessage.emit(message, sender, result => resolve(structuredClone(result)));
    });
  }
  return { chrome, data, counts, failures, send,
    refresh: () => vm.runInContext("feedRefresh.run()", context),
    waitForParser(started, resume) {
      const parser = context.NetwardenListParser;
      context.NetwardenListParser = {...parser, async parseAsync(...args) {
        started.resolve();
        await resume.promise;
        return parser.parseAsync(...args);
      }};
    },
    useTransport(fetchUpdate) { context.NetwardenListSources = {...context.NetwardenListSources, fetchUpdate}; }
  };
}

test("sources are authenticated and mail can only open the packaged controls for a user decision", async () => {
  const { send, data } = worker();
  for (const source of [
    { ...popup, id: "another-extension" }, { id, url: "chrome://settings" },
    { id, url: "https://sender.test" }, { ...website, origin: "null" }
  ]) assert.equal((await send(source, get)).error, "notAllowed");
  assert.equal((await send(website, patch({ enabled: true }))).error, "notAllowed");
  assert.equal((await send({...popup, url: "chrome-extension://" + id + "/icons/warden.svg"},
    patch({enabled: true}))).error, "notAllowed");
  assert.equal((await send(webmail, patch({ enabled: false }))).error, "notAllowed");
  for (const source of [website, popup, { ...webmail, frameId: 1 }, { ...webmail, origin: website.origin }]) {
    assert.equal((await send(source, enable)).error, "notAllowed");
  }
  await send(popup, patch({ webmailPrompt: false }));
  assert.equal((await send(webmail, enable)).error, "notAllowed");
  await send(popup, patch({ webmailPrompt: true }));
  assert.equal((await send(webmail, enable)).ok, true);
  assert.equal(data.openedTab, extensionOrigin + "/popup.html");
  assert.equal((await send(popup, get)).settings.enabled, false);
  assert.equal((await send(webmail, {type: "enableProtection"})).error, "notAllowed");
});

test("privileged messages require a packaged interface with the extension origin", async () => {
  const {send, data} = worker();
  for (const sender of [
    {...options, origin: "null"}, {...options, origin: website.origin}, {...options, origin: undefined},
    {...options, url: extensionOrigin + "/icons/warden.svg"}, {...options, frameId: 1},
    {...popup, url: "chrome-extension://other/popup.html"}
  ]) {
    for (const message of [get, patch({enabled: true}), {type: "getLists"}]) {
      assert.deepEqual(await send(sender, message), {ok: false, error: "notAllowed"});
    }
  }
  assert.equal(data.local.settings, undefined);
  assert.equal((await send(popup, patch({enabled: true}))).ok, true);
  assert.equal((await send(options, {type: "getLists"})).ok, true);
});

test("web registration uses the browser origin for ordinary and inherited documents", async () => {
  const {send, data} = worker();
  await send(popup, patch({enabled: true}));
  for (const sender of [
    {...website, origin: undefined}, {...website, origin: "null"}, {...website, origin: webmail.origin},
    {...website, url: "chrome://settings/"}
  ]) {
    assert.deepEqual(await send(sender, get), {ok: false, error: "notAllowed"});
  }
  assert.equal(data.session.navigationInitiators?.regular, undefined);
  const inherited = {...localPage("office-intranet"), url: "about:blank", frameId: 1};
  assert.equal((await send(inherited, get)).ok, true);
  assert.deepEqual(data.session.navigationInitiators?.regular, ["office-intranet"]);
  assert.equal((await send({...inherited, origin: webmail.origin}, enable)).error, "notAllowed");
});

test("blocked-host history is kept out of all document registrations", async () => {
  const { send } = worker();
  const regular = { ...website, tab: { id: 2, incognito: false } };
  assert.equal((await send(regular, get)).autoNavigation, undefined);
  await send(popup, patch({ enabled: true }));
  assert.equal((await send(regular, get)).autoNavigation, undefined);
  const registration = { ...get, includeSettings: false };
  assert.deepEqual(await send(regular, registration), { ok: true });
  assert.deepEqual(await send({ ...regular, frameId: 1 }, registration), { ok: true });
  for (const source of [popup, { ...regular, frameId: 1 }, { ...regular, origin: "https://other.test" },
    { ...regular, url: "about:blank" }, { ...regular, tab: { id: 3, incognito: true } }]) {
    assert.equal((await send(source, get)).autoNavigation, undefined);
  }
});

test("standby retains no hosts and activating an existing document installs ordered main-frame rules", async () => {
  const { send, data, counts } = worker();
  assert.equal((await send(website, get)).settings.enabled, false);
  await send({ ...website, url: "about:blank" }, get);
  assert.equal(counts.session, 0);
  assert.deepEqual(data.rules, []);
  await send(popup, patch({ enabled: true, allowlist: ["trusted.test"], blocklist: ["deny.trusted.test"] }));
  // The already-open content script registers in response to the activation event.
  await send(website, get);
  const [mode, allow, deny] = [1, 2, 3].map(id => [...data.rules, ...data.sessionRules].find(rule => rule.id === id));
  assert.equal(mode.condition.domainType, "thirdParty");
  assert.equal(mode.action.type, "block");
  assert.ok(["com", "test", "arpa", "xn--p1ai", "1"].every(name => mode.condition.initiatorDomains.includes(name)));
  assert.deepEqual(mode.condition.resourceTypes, ["main_frame"]);
  assert.equal(data.rules.find(rule => rule.id === 4).condition.regexFilter, "^https?://$");
  assert.ok(allow.condition.resourceTypes.includes("script"));
  assert.ok(deny.condition.resourceTypes.includes("image"));
  assert.equal(allow.action.type, "allow");
  assert.deepEqual(allow.condition.requestDomains, ["trusted.test"]);
  assert.deepEqual(deny.condition.requestDomains, ["deny.trusted.test"]);
  assert.ok(deny.priority > allow.priority && allow.priority > mode.priority);
  const before = counts.rules;
  await send(popup, patch({ language: "it" }));
  assert.equal(counts.rules, before);
  await send(popup, patch({ mode: "all" }));
  assert.equal(data.sessionRules.find(rule => rule.id === 1).condition.domainType, undefined);
  await send(popup, patch({ mode: "listed" }));
  assert.deepEqual(data.rules.map(rule => rule.id).sort(), [3, 4]);
  await send(popup, patch({ enabled: false }));
  assert.deepEqual(data.rules, []);
  await send(webmail, get);
  assert.deepEqual(data.session.navigationInitiators?.regular ?? [], []);
});

test("standard roots cover new documents without a native rule or session storage write", async () => {
  const { send, data, counts } = worker();
  await send(popup, patch({enabled: true}));
  const writes = {...counts};
  const fixed = data.sessionRules[0].condition.initiatorDomains;
  assert.ok(fixed.includes("com") && fixed.includes("test"));
  await send(website, get);
  await send(webmail, get);
  await send(localPage("127.0.0.1"), get);
  assert.deepEqual(counts, writes);
  assert.equal(data.session.navigationInitiators, undefined);
  const local = localPage("office-intranet");
  await send(local, get);
  await send(local, get);
  assert.equal(counts.session, writes.session + 1);
  assert.equal(counts.rules, writes.rules + 1);
  assert.deepEqual(data.session.navigationInitiators, {regular: ["office-intranet"], privateTabs: {}});
  const next = worker(data);
  assert.equal((await next.send(popup, get)).settings.enabled, true);
  assert.equal(next.counts.rules, 0);
  assert.deepEqual(data.sessionRules[0].condition.initiatorDomains, [...fixed, "office-intranet"]);
  await next.send(popup, patch({mode: "listed", blocklist: ["deny.test"]}));
  assert.equal(data.rules.find(rule => rule.id === 3).action.type, "block");
  assert.equal(data.rules.find(rule => rule.id === 4).condition.regexFilter, "^https?://$");
  assert.equal(data.sessionRules.some(rule => rule.id === 1), false);
});

test("preferences skip rule builds and cannot bypass validation or commit a failed storage write", async () => {
  const w = worker();
  await w.send(options, patch({enabled: true, blocklist: ["blocked.example"]}));
  const {builds, rules, payloadReads} = w.counts;
  for (const edit of [{theme: "dark"}, {language: "fr"}, {language: "en", theme: "light"}]) {
    const reply = await w.send(options, patch(edit));
    for (const [key, value] of Object.entries(edit)) {
      assert.equal(reply.settings[key], value);
      assert.equal(w.data.local.settings[key], value);
    }
  }
  assert.equal((await w.send(options, patch({theme: "unsafe"}))).error, "invalidSettings");
  w.failures.local = true;
  assert.equal((await w.send(options, patch({theme: "dark"}))).error, "storageError");
  assert.equal((await w.send(options, get)).settings.theme, "light");
  assert.equal(w.counts.builds, builds);
  assert.equal(w.counts.rules, rules);
  assert.equal(w.counts.payloadReads, payloadReads);
  assert.equal((await w.send(options, patch({theme: "dark", blocklist: []}))).ok, true);
  assert.ok(w.counts.builds > builds);
});

test("stale single-field autosaves cannot overwrite another window's list", async () => {
  const w = worker();
  for (const field of ["blocklist", "allowlist", "protectedDomains", "scriptProfiles"]) {
    const update = patch({[field]: ["one.example"]});
    assert.equal((await w.send(options, {...update, previousList: []})).ok, true);
    assert.equal((await w.send(options, {...patch({[field]: []}), previousList: []})).error, "listChanged");
    assert.deepEqual((await w.send(options, get)).settings[field], ["one.example"]);
    assert.equal((await w.send(options, {...patch({[field]: []}), previousList: ["one.example"]})).ok, true);
  }
  assert.equal((await w.send(options, {...patch({mode: "all"}), previousList: []})).error, "listChanged");
});

test("registering a new initiator replaces only the native navigation rule", async () => {
  const { send, data, chrome, counts } = worker();
  await send(popup, patch({ enabled: true, allowlist: ["trusted.test"], blocklist: ["blocked.test"] }));
  const builds = counts.builds;
  await send(website, get);
  const fixed = data.sessionRules[0].condition.initiatorDomains;
  const updates = [];
  const dnr = chrome.declarativeNetRequest;
  const update = dnr.updateSessionRules;
  dnr.updateSessionRules = change => {
    updates.push(structuredClone(change));
    return update(change);
  };
  await send(localPage("office-intranet"), get);
  await send(localPage("office-intranet"), get);
  assert.equal(updates.length, 1);
  assert.equal(counts.builds, builds);
  assert.deepEqual(updates[0].removeRuleIds, [1]);
  assert.deepEqual(updates[0].addRules.map(rule => rule.id), [1]);
  assert.deepEqual(updates[0].addRules[0].condition.initiatorDomains, [...fixed, "office-intranet"]);

  // Chromium can return lists and rules in a different order on worker wake.
  data.rules.reverse();
  for (const rule of data.rules) rule.condition.resourceTypes.reverse();
  const next = worker(data);
  await next.send(popup, get);
  assert.equal(next.counts.rules, 0);
});

test("blocklist-only mode retains no initiators and link modes accept fresh registration", async () => {
  const {send, data, counts} = worker();
  await send(popup, patch({enabled: true, mode: "listed", blocklist: ["blocked.test"]}));
  const {rules, builds} = counts;
  await send(website, get);
  await send(webmail, get);
  assert.equal(data.session.navigationInitiators, undefined);
  assert.equal(counts.builds, builds);
  assert.equal(counts.rules, rules);
  await send(popup, patch({mode: "external"}));
  await send(website, get);
  await send(webmail, get);
  assert.ok(data.sessionRules.find(rule => rule.id === 1).condition.initiatorDomains.includes("com"));
  assert.equal(data.session.navigationInitiators, undefined);
});

test("local network initiators register without recording ports or paths and extension IDs stay excluded", async () => {
  const { send, data } = worker();
  await send(popup, patch({ enabled: true }));
  const fixed = data.sessionRules[0].condition.initiatorDomains;
  for (const host of ["127.0.0.1", "[::1]", "intranet", id]) {
    const origin = "http://" + host + ":8080";
    await send({ ...website, url: origin + "/inbox/123", origin }, get);
  }
  assert.deepEqual(data.sessionRules[0].condition.initiatorDomains, [...fixed, "[::1]", "intranet"]);
  assert.deepEqual(data.session, { navigationInitiators: {regular: ["[::1]", "intranet"], privateTabs: {}} });
});

test("private initiators follow live private tabs through worker suspension and never enter the regular list", async () => {
  const first = worker();
  const live = new Map([[2, {id: 2, incognito: false}], [8, {id: 8, incognito: true}], [9, {id: 9, incognito: true}]]);
  function attachTabs(w) {
    w.chrome.tabs.query = async () => [...live.values()];
    w.chrome.tabs.get = async tabId => live.get(tabId);
  }
  attachTabs(first);
  const {data} = first;
  const privateDoc = (tabId, name) => ({...website, tab: {id: tabId, incognito: true}, origin: "http://" + name, url: "http://" + name + "/"});
  const rule = id => data.sessionRules.find(item => item.id === id);
  await first.send(popup, patch({enabled: true, mode: "external"}));
  await first.send(localPage("workplace-intranet"), get);
  await first.send(privateDoc(8, "internal"), get);
  await first.send(privateDoc(8, "[::1]"), get);
  await first.send(privateDoc(9, "internal"), get);
  assert.ok(rule(1).condition.initiatorDomains.includes("workplace-intranet"));
  assert.ok(!rule(1).condition.initiatorDomains.includes("internal"));
  assert.deepEqual(rule(7).condition.tabIds, [8, 9]);
  assert.deepEqual(rule(7).condition.initiatorDomains, ["internal", "[::1]"]);
  assert.deepEqual(data.session.navigationInitiators.regular, ["workplace-intranet"]);
  live.delete(8);
  const next = worker(data);
  attachTabs(next);
  await next.send(popup, get);
  assert.deepEqual(rule(7).condition.initiatorDomains, ["internal"]);
  assert.deepEqual(rule(7).condition.tabIds, [9]);
  assert.deepEqual(data.session.navigationInitiators.privateTabs, {9: ["internal"]});
  const child = {id: 10, incognito: true};
  live.set(10, child);
  next.chrome.tabs.onCreated.emit(child);
  await next.send(popup, get);
  assert.deepEqual(rule(7).condition.tabIds, [9, 10]);
  live.delete(9);
  next.failures.session = true;
  next.chrome.tabs.onRemoved.emit(9);
  await next.send(popup, get);
  assert.equal(rule(7), undefined);
  assert.deepEqual(data.session.navigationInitiators, {regular: ["workplace-intranet"], privateTabs: {}});
  await next.send(popup, patch({mode: "listed"}));
  await next.send(privateDoc(10, "internal"), get);
  assert.deepEqual(data.session.navigationInitiators, {regular: [], privateTabs: {}});
});

test("legacy initiators without private provenance are discarded on upgrade", async () => {
  const w = worker({local: {settings: {enabled: true, mode: "external"}}, session: {initiators: ["internal"]},
    rules: [], sessionRules: [{id: 1, priority: 1, action: {type: "block"}, condition: {initiatorDomains: ["internal"]}}]});
  await w.send(popup, get);
  assert.equal(w.data.session.initiators, undefined);
  assert.ok(!w.data.sessionRules[0].condition.initiatorDomains.includes("internal"));
  await w.send(website, get);
  assert.equal(w.data.session.navigationInitiators, undefined);
});

test("invalid patches leave saved state intact and concurrent changes merge", async () => {
  const { send, data } = worker();
  for (const invalid of [{ mode: "bad" }, { enabled: "yes" }, { allowlist: ["bad:443"] }]) {
    assert.deepEqual(await send(popup, patch(invalid)), { ok: false, error: "invalidSettings" });
  }
  await Promise.all([send(popup, patch({ enabled: true })), send(popup, patch({ language: "fr" }))]);
  assert.equal(data.local.settings.enabled, true);
  assert.equal(data.local.settings.language, "fr");
});

test("a failed document registration preserves existing rules and can be retried", async () => {
  const { send, data, failures } = worker();
  await send(popup, patch({ enabled: true }));
  const fixed = data.sessionRules[0].condition.initiatorDomains;
  await send(localPage("localone"), get);
  for (const failure of ["rules", "session"]) {
    failures[failure] = true;
    assert.equal((await send(localPage("localtwo"), get)).error, "storageError");
    assert.deepEqual(data.sessionRules[0].condition.initiatorDomains, [...fixed, "localone"]);
    assert.deepEqual(data.session.navigationInitiators?.regular, ["localone"]);
  }
  assert.equal((await send(localPage("localtwo"), get)).settings.enabled, true);
  assert.deepEqual(data.session.navigationInitiators?.regular, ["localone", "localtwo"]);
});

test("failed DNR or preference writes preserve the previous setting and its network rules", async () => {
  const { send, data, failures } = worker();
  await send(popup, patch({ enabled: true }));
  await send(website, get);
  const oldRules = structuredClone(data.rules);
  for (const failure of ["rules", "local"]) {
    failures[failure] = true;
    assert.equal((await send(popup, patch({ enabled: false }))).error, "storageError");
    assert.equal(data.local.settings.enabled, true);
    assert.deepEqual(data.rules, oldRules);
    assert.equal((await send(popup, get)).settings.enabled, true);
  }
  assert.equal((await send(popup, patch({ enabled: false }))).settings.enabled, false);
});

function popupReloadFixture(firefoxOrigin, builtins = false) {
  const instance = worker(undefined, builtins, firefoxOrigin);
  const { chrome, data } = instance;
  const target = { tabId: 8, windowId: 2, url: "https://mail.test/inbox" };
  const tab = { id: target.tabId, windowId: target.windowId, url: target.url, active: true };
  const document = { id: "current-document", visible: true, accessible: true };
  const reloads = [];
  chrome.tabs.query = async query => {
    if (!query.active || !query.lastFocusedWindow) return [];
    return tab.active && query.windowId === tab.windowId ? [tab] : [];
  };
  chrome.scripting.executeScript = async ({target: frames, func, args}) => {
    if (!document.accessible || frames.tabId !== tab.id || (frames.documentIds && !frames.documentIds.includes(document.id))) {
      throw new Error("Document unavailable");
    }
    const window = {};
    window.top = window;
    const result = vm.runInNewContext("(" + func.toString() + ")(...args)", {
      args: args || [], window, NetwardenCosmetic: {summary: () => document.sample},
      NetwardenInteractionSummary: () => document.interactions,
      document: { visibilityState: document.visible ? "visible" : "hidden" }, location: { href: tab.url }
    });
    return [{ documentId: document.id, frameId: 0, result }];
  };
  chrome.tabs.reload = async id => { reloads.push({ id, enabled: data.local.settings.enabled }); };
  const toggle = enabled => ({ type: "setPopupProtection", enabled, target });
  return { ...instance, document, tab, reloads, toggle };
}

test("a site pause survives worker restart, covers child frames and leaves other sites protected", async () => {
  const w = popupReloadFixture();
  const target = w.toggle(true).target;
  const message = {type: "setSiteProtection", enabled: false, expectedPause: null, target};
  w.tab.incognito = false;
  await w.send(options, patch({enabled: true, mode: "all", restrictBaseUri: true, allowlist: ["trusted.test"],
    blocklist: ["manual.test"], blockUnsafePasswords: true}));
  const reads = w.counts.payloadReads;
  const result = await w.send(popup, message);
  assert.equal(result.ok, true);
  assert.equal(result.settings.enabled, true);
  assert.deepEqual(result.settings.pausedSites, ["mail.test"]);
  assert.deepEqual(result.settings.allowlist, ["trusted.test"]);
  assert.equal(w.counts.payloadReads, reads);
  const allow = w.data.rules.find(rule => rule.id === 5);
  assert.equal(allow.action.type, "allowAllRequests");
  assert.deepEqual(allow.condition.requestDomains, ["mail.test"]);
  assert.deepEqual(allow.condition.resourceTypes, ["main_frame"]);
  const mode = w.data.sessionRules.find(rule => rule.id === 1);
  assert.ok(w.data.rules.find(rule => rule.id === 3).priority > mode.priority);
  assert.ok(mode.priority > allow.priority && allow.priority > w.data.rules.find(rule => rule.id === 2).priority);
  assert.deepEqual(mode.condition.excludedRequestDomains, ["trusted.test"]);
  assert.deepEqual(w.data.sessionRules.find(rule => rule.id === 1).condition.excludedInitiatorDomains, ["mail.test"]);
  const next = worker(w.data);
  const page = {...website, url: target.url, origin: "https://mail.test", tab: w.tab};
  const frame = {...website, frameId: 1, tab: w.tab};
  const embedded = {...page, frameId: 1, tab: {...website.tab, url: website.url}};
  for (const sender of [page, frame, {...frame, origin: "null", url: "about:srcdoc"}]) {
    const settings = (await next.send(sender, sender.origin === "null" ? {type: "getOpaqueSettings"} : get)).settings;
    assert.equal(settings.enabled, false);
    assert.equal(settings.webmailPrompt, false);
    for (const key of ["pausedSites", "allowlist", "blocklist"]) assert.deepEqual(settings[key], []);
  }
  for (const sender of [website, embedded, {...website, tab: {id: 4, incognito: true}}]) {
    const {settings} = await next.send(sender, get);
    assert.deepEqual(settings.pausedSites, []);
    assert.deepEqual(settings.blocklist, ["manual.test"]);
    assert.deepEqual(settings.allowlist, ["trusted.test"]);
  }
  for (const sender of [website, embedded, options]) assert.equal((await next.send(sender, get)).settings.enabled, true);
  assert.deepEqual((await next.send(options, get)).settings.pausedSites, ["mail.test"]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(w.reloads, [{id: 8, enabled: true}]);
  assert.equal((await w.send(popup, {...message, enabled: true, expectedPause: "mail.test"})).ok, true);
  assert.deepEqual(w.data.local.settings.pausedSites, []);
  assert.ok(!w.data.rules.some(rule => rule.id === 5));
  assert.equal((await w.send(page, get)).settings.enabled, true);

  const nested = "shop.mail.test";
  await w.send(options, patch({pausedSites: ["mail.test", nested, "other.mail.test"]}));
  w.tab.url = "https://" + nested + "/";
  const resume = {...message, enabled: true, target: {...target, url: w.tab.url}};
  assert.equal((await w.send(popup, {...resume, expectedPause: nested})).error, "siteChanged");
  assert.deepEqual((await w.send(popup, {...resume, expectedPause: "mail.test"})).settings.pausedSites, ["other.mail.test"]);
});

test("site controls reject private, stale and untrusted requests and roll back failed writes", async () => {
  const w = popupReloadFixture();
  const target = w.toggle(true).target;
  const message = {type: "setSiteProtection", enabled: false, expectedPause: null, target};
  for (const sender of [website, options, {...popup, tab: w.tab}]) {
    assert.equal((await w.send(sender, message)).error, "notAllowed");
  }
  assert.equal((await w.send(popup, message)).error, "siteChanged");
  await w.send(options, patch({enabled: true}));
  w.tab.incognito = true;
  assert.equal((await w.send(popup, message)).error, "sitePrivate");
  w.tab.incognito = false;
  w.tab.pendingUrl = "https://another.test/";
  assert.equal((await w.send(popup, message)).error, "siteChanged");
  delete w.tab.pendingUrl;
  assert.equal((await w.send(popup, {...message, expectedPause: "mail.test"})).error, "siteChanged");
  w.failures.local = true;
  assert.equal((await w.send(popup, message)).error, "updateError");
  assert.ok(!w.data.rules.some(rule => rule.id === 5));
  assert.deepEqual((await w.send(popup, get)).settings.pausedSites, []);
  await w.send(options, patch({blocklist: ["mail.test"]}));
  assert.equal((await w.send(popup, message)).error, "siteBlocked");
  await w.send(options, patch({blocklist: [], pausedSites: Array.from({length: 256}, (_, i) => i + ".example")}));
  assert.equal((await w.send(popup, message)).error, "siteFull");
  assert.equal((await w.send(options, {...patch({pausedSites: []}), previousSites: []})).error, "siteChanged");
  assert.equal(w.data.local.settings.pausedSites.length, 256);
  assert.equal(w.data.local.settings.enabled, true);
  assert.deepEqual(w.reloads, []);
});

test("only Firefox Android can manage the active document hidden by its own panel", async () => {
  const origin = "moz-extension://0d7b1375-1732-4c93-a217-c59ea17e2252";
  const w = popupReloadFixture(origin);
  const sender = {id: w.chrome.runtime.id, url: origin + "/popup.html", origin, frameId: 0};
  const target = w.toggle(true).target;
  const message = {type: "setSiteProtection", enabled: false, expectedPause: null, target};
  w.tab.incognito = false;
  w.tab.status = "complete";
  w.document.visible = false;
  await w.send(sender, patch({enabled: true}));
  w.chrome.runtime.getPlatformInfo = async () => ({os: "linux"});
  assert.equal((await w.send(sender, message)).error, "siteChanged");
  w.chrome.runtime.getPlatformInfo = async () => ({os: "android"});
  for (const change of [{active: false}, {status: "loading"}, {windowId: 3}, {url: "https://mail.test/other"}]) {
    const original = {...w.tab};
    Object.assign(w.tab, change);
    assert.equal((await w.send(sender, message)).error, "siteChanged");
    Object.assign(w.tab, original);
  }
  w.tab.incognito = true;
  assert.equal((await w.send(sender, message)).error, "sitePrivate");
  w.tab.incognito = false;
  assert.deepEqual((await w.send(sender, message)).settings.pausedSites, ["mail.test"]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(w.reloads, [{id: target.tabId, enabled: true}]);
  const chromium = popupReloadFixture();
  chromium.document.visible = false;
  chromium.tab.incognito = false;
  chromium.chrome.runtime.getPlatformInfo = async () => ({os: "android"});
  await chromium.send(options, patch({enabled: true}));
  assert.equal((await chromium.send(popup, message)).error, "siteChanged");
});

test("only a committed toolbar switch reloads the clicked document", async () => {
  const { send, failures, toggle, reloads } = popupReloadFixture();
  assert.equal((await send(options, toggle(true))).error, "notAllowed");
  assert.equal((await send(website, toggle(true))).error, "notAllowed");
  assert.equal((await send(popup, toggle(true))).settings.enabled, true);
  assert.equal((await send(popup, toggle(true))).settings.enabled, true);
  failures.local = true;
  assert.equal((await send(popup, toggle(false))).error, "storageError");
  assert.equal((await send(popup, toggle(false))).settings.enabled, false);
  await send(options, patch({ enabled: true }));
  await send(popup, patch({ enabled: false }));
  await send({ ...popup, tab: { id: 11 } }, toggle(true));
  await send({ ...popup, tab: { id: 11 } }, toggle(false));
  await send(webmail, enable);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reloads, [{ id: 8, enabled: true }, { id: 8, enabled: false }]);
});

test("a toolbar switch survives a closed, replaced, restricted or background page", async () => {
  for (const afterCommit of [
    ({ tab }) => { tab.id++; },
    ({ tab }) => { tab.active = false; },
    ({ tab }) => { tab.windowId++; },
    ({ tab }) => { tab.url += "#draft"; },
    ({ tab }) => { tab.pendingUrl = "https://another.test/"; },
    ({ tab }) => { tab.url = "chrome://settings/"; },
    ({ document }) => { document.id = "same-url-replacement"; },
    ({ document }) => { document.visible = false; },
    ({ document }) => { document.accessible = false; }
  ]) {
    const fixture = popupReloadFixture();
    const save = fixture.chrome.storage.local.set;
    fixture.chrome.storage.local.set = async value => { await save(value); afterCommit(fixture); };
    assert.equal((await fixture.send(popup, fixture.toggle(true))).settings.enabled, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fixture.reloads, []);
  }
  const fixture = popupReloadFixture();
  fixture.chrome.tabs.reload = async () => { throw new Error("Tab closed"); };
  assert.equal((await fixture.send(popup, fixture.toggle(true))).settings.enabled, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await fixture.send(popup, get)).settings.enabled, true);
});

test("worker startup repairs stale rules and external preference changes reconcile", async () => {
  const first = worker();
  await first.send(popup, patch({ enabled: true }));
  await first.send(website, get);
  first.data.sessionRules = [];
  const { chrome, send, data } = worker(first.data);
  chrome.runtime.onStartup.emit();
  await send(popup, get);
  assert.equal(data.sessionRules.length, 1);
  await chrome.storage.local.set({ settings: { ...data.local.settings, enabled: false } });
  assert.equal((await send(popup, get)).settings.enabled, false);
  assert.deepEqual(data.rules, []);
  assert.deepEqual(data.session.navigationInitiators?.regular ?? [], []);
});

test("YouTube early filtering reconciles settings, registration and restored top-level documents", async () => {
  const {chrome, send, data, failures} = worker();
  const injections = [];
  chrome.scripting.executeScript = async ({target, args}) => injections.push({target: structuredClone(target), args: structuredClone(args)});
  const restore = {type: "restoreYouTubePlayer"};
  const youtube = {...website, url: "https://www.youtube.com/watch", origin: "https://www.youtube.com", documentId: "test-document"};
  assert.equal((await send({...youtube, frameId: 1}, restore)).error, "notAllowed");
  assert.equal((await send(website, restore)).error, "notAllowed");
  assert.equal((await send(popup, restore)).error, "notAllowed");
  assert.equal((await send(youtube, restore)).ok, true);
  assert.deepEqual(injections.pop(), {target: {tabId: 2, documentIds: ["test-document"]}, args: [false]});
  await send(popup, patch({enabled: true, blockResources: true, allowlist: ["private.test", "m.youtube.com"]}));
  assert.deepEqual(data.playerScripts, [{id: "youtube-player-data", matches: ["https://www.youtube.com/*", "https://youtube.com/*"],
    js: ["youtube-player-data.js"], runAt: "document_start", world: "MAIN"}]);
  failures.local = true;
  assert.equal((await send(popup, patch({blockResources: false}))).error, "storageError");
  assert.equal((await send(youtube, restore)).ok, true);
  assert.deepEqual(injections.pop().args, [true]);
  await send(popup, patch({allowlist: ["youtube.com"]}));
  assert.deepEqual(data.playerScripts, []);
});

test("a frozen YouTube tab does not delay preference writes and receives the latest setting on resume", async () => {
  const {chrome, send, data} = worker();
  const calls = [];
  let thaw;
  const suspended = new Promise(resolve => { thaw = resolve; });
  chrome.tabs.query = async query => query.url ? [{id: 2}, {id: 3}, {id: 4, frozen: true}] : [];
  chrome.scripting.executeScript = async ({target, args, world}) => {
    if (world === "ISOLATED") return [{frameId: 0, documentId: "document-" + target.tabId, result: "www.youtube.com"}];
    assert.equal(typeof args[0], "boolean");
    assert.equal(target.documentIds.length, 1);
    calls.push({target: structuredClone(target), enabled: args[0]});
    if (target.tabId === 2) await suspended;
  };
  await send(popup, patch({enabled: true, blockResources: true}));
  for (const enabled of [false, true, false]) {
    assert.equal((await send(popup, patch({enabled}))).settings.enabled, enabled);
    assert.equal(data.local.settings.enabled, enabled);
  }
  const states = tabId => calls.filter(call => call.target.tabId === tabId).map(call => call.enabled);
  assert.deepEqual(states(2), [true], "only one injection can wait for a suspended tab");
  assert.deepEqual(states(3), [true, false, true, false], "a responsive tab receives every change");
  assert.deepEqual(states(4), [], "a known frozen tab waits for its own resume event");
  thaw();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(states(2), [true, false], "the delayed injection is followed by the current setting");
  const resumed = {...website, url: "https://www.youtube.com/watch", origin: "https://www.youtube.com",
    tab: {id: 4}, documentId: "resumed-document"};
  assert.equal((await send(resumed, {type: "restoreYouTubePlayer"})).ok, true);
  assert.deepEqual(calls.at(-1), {target: {tabId: 4, documentIds: ["resumed-document"]}, enabled: false});
});

test("fresh installation retries a failed settings write and keeps a saved choice on repeated installation", async () => {
  const { chrome, data, failures, send } = worker();
  failures.local = true;
  chrome.runtime.onInstalled.emit({ reason: "install" });
  assert.equal((await send(popup, get)).settings.mode, "listed");
  assert.equal(data.local.settings.enabled, false);
  await send(options, patch({ mode: "all" }));
  chrome.runtime.onInstalled.emit({ reason: "install" });
  assert.equal((await send(popup, get)).settings.mode, "all");
});

test("installation and extension updates attach the packaged guard to existing web tabs", async () => {
  const { chrome } = worker();
  const manifest = JSON.parse(readFileSync(path.join(__dirname, "../extension/manifest.json"), "utf8"));
  const guard = manifest.content_scripts[0];
  const queries = [];
  const injections = [];
  chrome.runtime.getManifest = () => manifest;
  chrome.tabs.query = async query => {
    // Toolbar initialization also queries the tabs to restore badge state.
    if (!query.url) return [];
    if (query.url) queries.push(structuredClone(query));
    return [{ id: 8 }, { id: -1 }, {}, { id: 10, active: false }];
  };
  chrome.scripting.executeScript = async injection => {
    injections.push(structuredClone(injection));
    if (injection.target.tabId === 8) throw new Error("The tab was closed.");
  };
  for (const reason of ["chrome_update", "shared_module_update"]) {
    chrome.runtime.onInstalled.emit({ reason });
  }
  chrome.runtime.onStartup.emit();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(queries, []);
  for (const reason of ["install", "update"]) {
    chrome.runtime.onInstalled.emit({ reason });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(queries.splice(0), [{ url: ["http://*/*", "https://*/*"], discarded: false }], reason);
    assert.deepEqual(injections.splice(0), [8, 10].map(tabId => ({
      target: { tabId, allFrames: true }, files: guard.js, world: "ISOLATED", injectImmediately: true
    })), reason);
  }
});

const importList = (name, text) => ({ type: "importList", name, text });
const removeList = name => ({ type: "removeList", name });
const catalog = { type: "getLists" };

test("Firefox can apply the document policy while the toolbar is busy and closes in order", async () => {
  const origin = "moz-extension://0d7b1375-1732-4c93-a217-c59ea17e2252";
  const {chrome, send, data} = worker(undefined, true, origin);
  const control = {...options, id: chrome.runtime.id, url: origin + "/options.html", origin};
  const page = {...website, id: chrome.runtime.id};
  const tabId = page.tab.id;
  const key = "badge." + tabId;
  assert.ok((await send(control, patch({enabled: true, mode: "listed", blocklist: ["manual.test"]}))).ok);
  data.session[key] = 3;
  const gate = Promise.withResolvers();
  let reads = 0;
  const writes = [];
  chrome.action.getBadgeText = async () => { reads++; return gate.promise; };
  chrome.action.getTitle = async () => "";
  chrome.action.setBadgeText = async props => writes.push([props.tabId, props.text]);
  chrome.action.setTitle = async () => {};

  chrome.tabs.onUpdated.emit(tabId, {status: "loading"});
  let received;
  const registering = send(page, get).then(result => { received = result; });
  chrome.tabs.onRemoved.emit(tabId);
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(received?.ok, true);
    assert.deepEqual(received.settings.blocklist, ["manual.test"]);
    assert.equal(reads, 1);
    assert.equal(data.session[key], 3);
    assert.deepEqual(writes, []);
  } finally {
    gate.resolve("");
  }
  await registering;
  await send(control, get);
  assert.deepEqual(writes, [[tabId, "3"]]);
  assert.equal(data.session[key], undefined);
});

test("Firefox restores a completed tab without a content script and ignores frame registrations", async () => {
  const origin = "moz-extension://0d7b1375-1732-4c93-a217-c59ea17e2252";
  const {chrome, send, data} = worker(undefined, true, origin);
  const control = {...options, id: chrome.runtime.id, url: origin + "/options.html", origin};
  const page = {...website, id: chrome.runtime.id};
  await send(control, patch({enabled: true, mode: "listed"}));
  data.session["badge." + page.tab.id] = 4;
  const writes = [];
  chrome.action.getBadgeText = async () => "";
  chrome.action.getTitle = async () => "";
  chrome.action.setBadgeText = async props => writes.push([props.tabId, props.text]);
  chrome.action.setTitle = async () => {};
  assert.equal((await send({...page, frameId: 2}, get)).ok, true);
  assert.equal((await send({...page, origin: "null"}, get)).error, "notAllowed");
  await send(control, get);
  assert.deepEqual(writes, []);
  chrome.tabs.onUpdated.emit(page.tab.id, {status: "complete"});
  await send(control, get);
  assert.deepEqual(writes, [[page.tab.id, "4"]]);
});

test("Firefox offers the initial choice even if the first message precedes installation", async () => {
  const origin = "moz-extension://0d7b1375-1732-4c93-a217-c59ea17e2252";
  const first = worker(undefined, true, origin);
  const sender = {...options, id: first.chrome.runtime.id, url: origin + "/options.html", origin};
  assert.equal((await first.send(sender, get)).offerDefaultLists, true);
  assert.equal(first.data.feeds.size, 0);
  first.chrome.runtime.onInstalled.emit({reason: "install"});
  assert.equal((await first.send(sender, get)).offerDefaultLists, true);
  const existing = worker({local: {settings: first.data.local.settings}, session: {}, rules: []}, true, origin);
  existing.chrome.runtime.onInstalled.emit({reason: "update"});
  assert.equal((await existing.send(sender, get)).offerDefaultLists, undefined);
  assert.equal(existing.data.feeds.size, 0);
});

test("the seven subscriptions require first activation on a new regular profile or explicit options action", async () => {
  const select = {type: "addDefaultLists"};
  const enableDefaults = {...patch({enabled: true}), useDefaultLists: true};
  const privateOptions = {...options, tab: {id: 6, incognito: true}};
  const readCount = {type: "countListDomains"};
  const w = worker(undefined, true);
  w.chrome.runtime.onInstalled.emit({reason: "install"});
  assert.equal((await w.send(options, get)).offerDefaultLists, true);
  assert.equal((await w.send(popup, get)).offerDefaultLists, undefined);
  for (const source of [privateOptions, website, popup]) {
    assert.equal((await w.send(source, select)).error, "notAllowed");
    assert.equal((await w.send(source, readCount)).error, "notAllowed");
  }
  assert.equal((await w.send(options, {...select, urls: ["https://example.test/"]})).error, "notAllowed");
  assert.equal(w.data.feeds.size, 0);
  w.failures.store = true;
  assert.equal((await w.send(options, enableDefaults)).error, "storageError");
  assert.equal(w.data.local.settings.enabled, false);
  assert.equal(w.data.feeds.size, 0);
  const next = worker(w.data, true);
  next.chrome.tabs.query = async query => query.active ? [{id: 8, incognito: false}] : [];
  assert.equal((await next.send(popup, get)).offerDefaultLists, true);
  assert.ok((await next.send(popup, {type: "setPopupProtection", enabled: true, useDefaultLists: true})).ok);
  const first = await next.send(options, catalog);
  assert.equal(first.lists.length, 7);
  assert.ok(Object.values(first.refresh).every(entry => entry.status === "pending"));
  assert.equal((await next.send(options, get)).offerDefaultLists, undefined);
  assert.deepEqual((await next.send(options, select)).refresh, first.refresh);
  const name = first.lists[0].name;
  assert.ok((await next.send(options, removeList(name))).ok);
  await next.send(options, patch({enabled: false}));
  await next.send(options, enableDefaults);
  assert.equal(next.data.feeds.size, 6);
  const again = await next.send(options, select);
  assert.equal(again.lists.length, 7);
  assert.notEqual(again.refresh[name].id, first.refresh[name].id);
  for (const action of ["upgrade", "decline", "private"]) {
    const profile = worker();
    profile.chrome.runtime.onInstalled.emit({reason: action === "upgrade" ? "update" : "install"});
    await profile.send(action === "private" ? privateOptions : options,
      action === "decline" ? patch({enabled: true}) : enableDefaults);
    await profile.send(options, patch({enabled: false}));
    await profile.send(options, enableDefaults);
    assert.equal(profile.data.feeds.size, 0, action);
  }
});

test("starter subscriptions refresh independently, survive errors and never reinsert removed downloads", async () => {
  const w = worker(undefined, true);
  const selected = await w.send(options, {type: "addDefaultLists"});
  const row = id => Object.keys(selected.refresh).find(name => selected.refresh[name].preset === id);
  const pending = Promise.withResolvers(), began = Promise.withResolvers();
  const calls = new Map();
  w.useTransport(async (url, validators, category, preset) => {
    assert.equal(category, undefined);
    calls.set(url, 1 + (calls.get(url) || 0));
    if (preset === "easylist") { began.resolve(); return pending.promise; }
    return {text: ["urlhaus", "peterlowe"].includes(preset) ? "0.0.0.0 shared.test" :
      "||shared.test^\n||" + preset + ".test^\n" + (preset === "ublockbadware" ? "||bad.test^$all" : "ignore.test")};
  });
  const running = w.refresh();
  await began.promise;
  await w.send(options, removeList(row("easylist")));
  pending.resolve({text: "||late.test^"});
  await running;
  assert.equal(w.data.feeds.size, 6);
  assert.equal(calls.size, 7);
  assert.equal(w.data.feeds.has(row("easylist")), false);
  const original = w.data.feeds.get(row("ublockbadware"));
  assert.equal(original.entry.summary.blocked, 3);
  assert.equal(w.data.feeds.get(row("easyprivacy")).entry.summary.blocked, 2);
  const count = {type: "countListDomains"};
  assert.deepEqual(await w.send(options, count), {ok: true, unique: 6, duplicates: 5});
  await w.refresh();
  assert.ok([...calls.values()].every(value => value === 1));
  original.entry.source.lastChecked = 0;
  w.useTransport(async () => ({text: "invalid.test\n! unexpected format"}));
  const rules = structuredClone(original.rules);
  await w.refresh();
  assert.equal(original.entry.source.status, "error");
  assert.deepEqual(structuredClone(original.rules), rules);
  await w.send(options, removeList(row("urlhaus")));
  assert.deepEqual(await w.send(options, count), {ok: true, unique: 6, duplicates: 4});
});

test("unique counts preserve each list's exceptions, exact paths, existing URLs and source identity", async () => {
  const w = worker(undefined, true);
  const count = {type: "countListDomains"};
  const url = "https://ublockorigin.github.io/uAssets/filters/filters.min.txt";
  const manual = {...importList("manual", "shared.test\n@@||safe.shared.test^\nhttps://site.test/path"), source: {type:"https", url}};
  const result = await w.send(options, manual);
  assert.equal(result.refresh.manual.preset, undefined);
  const before = structuredClone(w.data.feeds.get("manual"));
  await w.send(options, importList("second", "shared.test\nSHARED.test\nsafe.shared.test"));
  assert.deepEqual(await w.send(options, count), {ok: true, unique: 2, duplicates: 1});
  const added = await w.send(options, {type:"addDefaultLists"});
  assert.equal(added.lists.length, 8);
  assert.deepEqual(structuredClone(w.data.feeds.get("manual")), before);
  assert.equal(added.refresh.manual.preset, undefined);
  await w.send(options, removeList("second"));
  assert.deepEqual(await w.send(options, count), {ok: true, unique: 1, duplicates: 0});
  assert.deepEqual(structuredClone(w.data.feeds.get("manual")), before);
});
const fixture = ["||deny.test^", "@@||except.deny.test^", "||also.except.deny.test^",
  "https://url.test/Path?query=1", "https://except.deny.test/excluded", "||unsupported.test^$script"].join("\n");

test("sensitive settings operations require a confirmed regular top-level options tab", async () => {
  const {send, data} = worker();
  const token = webcrypto.randomUUID();
  for (const sender of [{...options, tab: undefined}, {...options, tab: {id: 5}},
    {...options, tab: {id: -1, incognito: false}}, {...options, frameId: undefined},
    {...options, tab: {id: 5, incognito: true}}]) {
    assert.equal((await send(sender, catalog)).subscriptionsAllowed, false);
    for (const type of ["exportBackup", "restoreBackup", "downloadSubscription"]) {
      assert.deepEqual(await send(sender, {type, token}), {ok: false, error: "notAllowed"});
    }
    assert.deepEqual((await send(sender, {type: "getAutoBlocks"})).entries, []);
  }
  assert.equal(data.transfer, undefined);
  assert.equal((await send(options, catalog)).subscriptionsAllowed, true);
});

test("settings notifications never deliver a site choice based on the tab query snapshot", async () => {
  const {chrome, send} = worker();
  const sent = [];
  chrome.tabs.query = async () => [{id: 2, url: "https://pause.test/"}];
  chrome.tabs.sendMessage = async (id, message) => { sent.push(structuredClone(message)); };
  assert.ok((await send(options, patch({enabled: true, pausedSites: ["pause.test"], blocklist: ["deny.test"]}))).ok);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent.at(-1), {type: "refreshDocumentSettings"});
  const {settings} = await send(website, get);
  assert.equal(settings.enabled, true);
  assert.deepEqual(settings.blocklist, ["deny.test"]);
  assert.deepEqual(settings.pausedSites, []);
  assert.ok((await send(options, patch({enabled: false}))).ok);
  await new Promise(resolve => setImmediate(resolve));
  const disabled = sent.at(-1).settings;
  assert.equal(disabled.enabled, false);
  assert.deepEqual(disabled.pausedSites, []);
  assert.deepEqual(disabled.blocklist, []);
});

test("startup retries temporary rule cleanup independently before serving new requests", async () => {
  for (const failedId of [40, 80]) {
    const w = worker({local: {}, session: {}, rules: [], sessionRules: [{id: 40}, {id: 80}]});
    const dnr = w.chrome.declarativeNetRequest;
    const write = dnr.updateSessionRules;
    let attempts = 0;
    dnr.updateSessionRules = async change => {
      if (change.removeRuleIds?.includes(failedId) && !attempts++) throw new Error("Transient failure");
      await write(change);
    };
    assert.ok((await w.send(options, get)).ok);
    assert.equal(attempts, 2);
    assert.deepEqual(w.data.sessionRules, []);
  }
});

test("Firefox upgrades native DNS conditions once and leaves backup domains canonical", async () => {
  const origin = "moz-extension://0d7b1375-1732-4c93-a217-c59ea17e2252";
  const w = worker(undefined, true, origin);
  const sender = {...options, id: w.chrome.runtime.id, url: origin + "/options.html", origin};
  assert.ok((await w.send(sender, importList("Feed", fixture))).ok);
  assert.ok((await w.send(sender, patch({enabled: true, mode: "all", blockWebSockets: true, restrictBaseUri: true,
    pausedSites: ["pause.test"], blocklist: ["child.ok.test", "192.0.2.1"], allowlist: ["ok.test"]}))).ok);
  const {data} = w;
  const condition = id => data.rules.find(rule => rule.id === id).condition;
  const feed = () => data.rules.find(rule => rule.id >= 100 && rule.condition.requestDomains).condition;
  assert.deepEqual(condition(3).requestDomains, ["child.ok.test", "child.ok.test.", "192.0.2.1"]);
  assert.deepEqual(condition(2).requestDomains, ["ok.test", "ok.test."]);
  assert.deepEqual(condition(8).requestDomains, ["child.ok.test", "child.ok.test."]);
  assert.ok(condition(6).excludedRequestDomains.includes("ok.test."));
  assert.ok(data.sessionRules.find(rule => rule.id === 1).condition.excludedRequestDomains.includes("ok.test."));
  assert.ok(feed().resourceTypes.includes("websocket"));
  const saved = structuredClone(data.feeds);
  condition(4).regexFilter = "^(?!https?://|wss?://)";
  feed().requestDomains = ["deny.test"];
  feed().excludedRequestDomains = ["except.deny.test"];
  data.rules.push({id: 5099, priority: 2, action: {type: "block"}, condition: {requestDomains: ["orphan.test"]}});
  const interrupted = worker(structuredClone(data), true, origin);
  interrupted.failures.rules = true;
  assert.equal((await interrupted.send(sender, get)).error, "storageError");
  assert.deepEqual(interrupted.data.rules, data.rules);
  const migrated = worker(data, true, origin);
  const dnr = migrated.chrome.declarativeNetRequest;
  const read = dnr.getDynamicRules;
  dnr.getDynamicRules = filter => {
    assert.ok(filter?.ruleIds.every(id => id < 100), "migration must not load existing domain payloads");
    return read(filter);
  };
  assert.ok((await migrated.send(sender, get)).ok);
  assert.equal(migrated.counts.payloadReads, 1);
  assert.ok(!data.rules.some(rule => rule.id === 5099));
  assert.deepEqual(feed().requestDomains, ["deny.test", "deny.test."]);
  assert.deepEqual(feed().excludedRequestDomains, ["except.deny.test", "except.deny.test."]);
  assert.deepEqual(structuredClone(data.feeds), saved);
  const restarted = worker(data, true, origin);
  assert.ok((await restarted.send(sender, get)).ok);
  assert.equal(restarted.counts.payloadReads, 0);
});

test("Firefox compacts only redundant native suffixes inside one condition and preserves all canonical evidence", async () => {
  const origin = "moz-extension://0d7b1375-1732-4c93-a217-c59ea17e2252";
  const w = worker(undefined, true, origin);
  const sender = {...options, id: w.chrome.runtime.id, url: origin + "/options.html", origin};
  const {data} = w;
  const deep = "a.b.c.d.e.root.test";
  const names = ["first.root.test", "root.test", "notroot.test", "192.0.2.1", "[2001:db8::1]", deep];
  while (names.length < 4096) names.push("host" + names.length + ".flat.test");
  names.push("second.root.test", "sub.second.root.test");
  const exact = "https://exact.test/Case?key=one";
  const entries = [...names, "@@||safe.second.root.test^", "@@||child.safe.second.root.test^", exact];
  assert.ok((await w.send(sender, patch({enabled: true, mode: "listed", blockWebSockets: true}))).ok);
  assert.ok((await w.send(sender, importList("A", entries.join("\n")))).ok);
  assert.ok((await w.send(sender, importList("B", "safe.second.root.test"))).ok);
  const native = () => data.rules.filter(rule => rule.id >= 100).sort((a, b) => a.id - b.id);
  const [first, second, third, separate] = native().map(rule => rule.condition);
  assert.deepEqual(first.requestDomains.slice(0, 6), ["root.test", "root.test.", "notroot.test", "notroot.test.", "192.0.2.1", "[2001:db8::1]"]);
  assert.deepEqual(first.requestDomains.slice(6, 8), [deep, deep + "."]);
  assert.deepEqual(second.requestDomains, ["second.root.test", "second.root.test."]);
  for (const condition of [first, second]) {
    assert.deepEqual(condition.excludedRequestDomains, ["safe.second.root.test", "safe.second.root.test."]);
    assert.ok(condition.resourceTypes.includes("websocket"));
  }
  assert.equal(third.urlFilter, "|" + exact + "|");
  assert.deepEqual(separate.requestDomains, ["safe.second.root.test", "safe.second.root.test."]);
  const stored = structuredClone(data.feeds.get("A"));
  assert.deepEqual(stored.rules.flatMap(r => r.condition.requestDomains || []), names);
  assert.equal(stored.entry.summary.blocked, names.length);
  assert.equal(stored.entry.summary.exceptions, 2);
  assert.equal(stored.entry.summary.urls, 1);
  const original = structuredClone(native());
  w.failures.local = true;
  assert.ok(!(await w.send(sender, patch({blockWebSockets: false}))).ok);
  assert.deepEqual(native(), original);
  assert.ok((await w.send(sender, patch({enabled: false}))).ok);
  assert.deepEqual(native(), []);
  assert.ok((await w.send(sender, patch({enabled: true}))).ok);
  assert.deepEqual(native(), original);
  assert.deepEqual(structuredClone(data.feeds.get("A")), stored);
  assert.ok((await w.send(sender, removeList("B"))).ok);
  assert.deepEqual(native(), original.slice(0, 3));
});

test("Firefox authenticates its UUID origin and builds network rules for its resource types and HTTP methods", async () => {
  const origin = "moz-extension://0d7b1375-1732-4c93-a217-c59ea17e2252";
  const {chrome, send, data} = worker(undefined, true, origin);
  const sender = {...options, id: chrome.runtime.id, url: origin + "/options.html", origin};
  assert.equal((await send(sender, get)).settings.mode, "listed");
  assert.equal((await send(sender, importList("Feed", fixture))).ok, true);
  for (const invalid of [{...sender, id}, {...sender, origin: extensionOrigin}, {...sender, url: extensionOrigin + "/options.html"},
    {...sender, frameId: 1}, {...sender, url: origin + "/content.js"}]) {
    assert.equal((await send(invalid, catalog)).error, "notAllowed");
  }
  assert.equal((await send(sender, patch({enabled: true, mode: "listed", blockResources: true, blockWebSockets: true}))).ok, true);
  const domainRule = data.rules.find(rule => rule.id >= 100 && rule.condition.requestDomains);
  assert.equal(domainRule.condition.requestMethods, undefined);
  for (const type of ["beacon", "imageset", "websocket", "json"]) assert.ok(domainRule.condition.resourceTypes.includes(type));
  for (const type of ["webtransport", "webbundle"]) assert.ok(!domainRule.condition.resourceTypes.includes(type));
  const marker = new RegExp(data.rules.find(rule => rule.id === 4).condition.regexFilter);
  for (const scheme of ["http", "https", "ws", "wss"]) assert.equal(marker.test(scheme + "://example.test/"), false);
  assert.equal(marker.test("moz-extension://example/"), true);
  assert.equal((await send(sender, patch({mode: "external"}))).ok, true);
  const webpage = {...localPage("192.0.2.2"), id: chrome.runtime.id, documentId: "example-document"};
  assert.equal((await send(webpage, get)).ok, true);
  const domains = data.sessionRules.find(rule => rule.id === 1).condition.initiatorDomains;
  assert.ok(domains.every(host => new URL("http://" + host).hostname === host));
  assert.ok(domains.includes("com.") && domains.includes("192.0.2.2"));
  chrome.webRequest.onErrorOccurred.emit({error: "NS_ERROR_ABORT", tabId: 2, type: "main_frame",
    url: "https://deny.test/", method: "GET", frameId: 0});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual((await send(sender, {type: "getAutoBlocks"})).entries, []);
});

test("list operations are restricted to options and report summaries without exposing feed contents", async () => {
  const { send, data } = worker();
  for (const sender of [website, popup]) {
    for (const message of [catalog, importList("Feed", fixture), removeList("Feed")]) {
      assert.equal((await send(sender, message)).error, "notAllowed");
    }
  }
  const privateOptions = {...options, tab: {incognito: true}};
  for (const source of [{type: "file", filename: "personal.txt"}, {type: "https", url: "https://list.test/feed?private"}]) {
    assert.equal((await send(privateOptions, {...importList("Private", fixture), source})).error, "notAllowed");
  }
  assert.equal((await send(privateOptions, importList("Copy", fixture))).ok, true);
  assert.equal((await send(privateOptions, catalog)).lists.length, 1);
  assert.equal((await send(privateOptions, removeList("Copy"))).ok, true);
  assert.equal((await send(options, importList("   ", fixture))).error, "invalidList");
  assert.equal((await send(options, {...importList("File", fixture),
    source: {type: "file", filename: "../rules.txt"}})).error, "invalidList");
  assert.equal((await send(options, importList("Feed", "! comments only"))).error, "emptyList");
  const imported = await send(options, importList("Feed", fixture));
  assert.deepEqual(imported.lists, [{ name: "Feed", blocked: 1, exceptions: 1, urls: 1, skipped: 1 }]);
  assert.deepEqual((await send(options, catalog)).lists, imported.lists);
  const version = data.version;
  assert.deepEqual((await send(options, importList("Feed", fixture))).lists, imported.lists);
  assert.equal(data.version, version);
  const { settings } = await send(website, get);
  assert.deepEqual(settings.blocklist, []);
  assert.equal(data.rules.length, 0);
});

test("feed rules honor exceptions locally, retain manual precedence and never override the mode", async () => {
  const { send, data } = worker();
  await send(options, importList("One", fixture));
  await send(options, importList("Two", "except.deny.test"));
  await send(popup, patch({ enabled: true, mode: "listed", allowlist: ["deny.test"], blocklist: ["manual.test"] }));
  await send(website, get);
  const byId = id => [...data.rules, ...data.sessionRules].find(rule => rule.id === id);
  const one = data.feeds.get("One").rules;
  assert.equal(one.length, 2);
  assert.deepEqual([...one[0].condition.requestDomains], ["deny.test"]);
  assert.deepEqual([...one[0].condition.excludedRequestDomains], ["except.deny.test"]);
  assert.equal(one[1].condition.urlFilter, "|https://url.test/Path?query=1|");
  assert.equal(one[1].condition.isUrlFilterCaseSensitive, true);
  assert.deepEqual([...data.feeds.get("Two").rules[0].condition.requestDomains], ["except.deny.test"]);
  assert.ok(byId(3).priority > byId(2).priority && byId(2).priority > one[0].priority);
  assert.equal(byId(4).action.type, "allow");
  assert.equal(byId(4).condition.regexFilter, "^https?://$");
  await send(popup, patch({mode: "all"}));
  await send(website, get);
  assert.ok(one[0].priority > byId(1).priority);
  assert.equal(data.rules.filter(rule => rule.action.type === "allow").length, 2);
});

test("a 200,000-host list persists, stays out of settings, and ordinary worker wakes avoid payload reads", async () => {
  const { send, data } = worker();
  const text = Array.from({length: 200000}, (_, i) => "host" + i + ".example.test").join("\n");
  const result = await send(options, importList("Large", text));
  assert.equal(result.lists[0].blocked, 200000);
  assert.equal(data.rules.length, 0);
  await send(popup, patch({enabled: true}));
  await send(website, get);
  const chunks = data.rules.filter(rule => rule.id >= 100);
  assert.equal(chunks.length, 49);
  assert.equal(chunks.reduce((sum, rule) => sum + rule.condition.requestDomains.length, 0), 200000);
  const resumed = worker(data);
  assert.equal((await resumed.send(options, catalog)).lists[0].blocked, 200000);
  await resumed.send(webmail, get);
  assert.equal(resumed.counts.payloadReads, 0);
  await resumed.send(popup, patch({enabled: false}));
  assert.deepEqual(data.rules, []);
  assert.equal(resumed.counts.payloadReads, 0);
  assert.equal((await resumed.send(options, catalog)).lists[0].blocked, 200000);
  data.session = {};
  const restarted = worker(data);
  await restarted.send(popup, patch({enabled: true}));
  assert.equal(data.rules.filter(rule => rule.id >= 100).length, 49);
  await restarted.send(options, removeList("Large"));
  assert.deepEqual(data.rules, []);
});

test("import replacement, removal, quota and storage failures preserve the previous feed and rules", async () => {
  const { send, data, failures, chrome } = worker();
  await send(popup, patch({enabled: true, mode: "all"}));
  await send(website, get);
  await send(options, importList("Feed", "original.test"));
  await send(options, importList("Other", "other.test"));
  const old = structuredClone(data.rules).sort((a, b) => a.id - b.id);
  for (const failure of ["rules", "store"]) {
    for (const change of [importList("Feed", "changed.test"), removeList("Feed")]) {
      failures[failure] = true;
      assert.equal((await send(options, change)).error, "storageError");
      assert.deepEqual(structuredClone(data.rules).sort((a, b) => a.id - b.id), old);
      assert.equal((await send(options, catalog)).lists.length, 2);
    }
  }
  chrome.declarativeNetRequest.MAX_NUMBER_OF_DYNAMIC_RULES = 7;
  assert.equal((await send(options, importList("Feed", "one.test\nhttps://two.test/path"))).error, "ruleLimit");
  assert.deepEqual(structuredClone(data.rules).sort((a, b) => a.id - b.id), old);
  assert.equal((await send(popup, patch({allowlist:["allow.test"], blocklist:["block.test"]}))).ok, true);
  assert.equal(data.rules.length + data.sessionRules.length, 6);
  assert.equal((await send(options, importList("Feed", "changed.test"))).ok, true);
  assert.deepEqual([...data.feeds.get("Feed").rules[0].condition.requestDomains], ["changed.test"]);
});

test("startup repairs an interrupted native feed edit using the persisted catalog version", async () => {
  const { send, data } = worker();
  await send(options, importList("Feed", "restored.test"));
  await send(popup, patch({enabled: true}));
  await send(website, get);
  data.rules.find(rule => rule.id === 4).priority++;
  data.rules.find(rule => rule.id >= 100).condition.requestDomains = ["orphan.test"];
  const next = worker(data);
  await next.send(options, catalog);
  assert.deepEqual(data.rules.find(rule => rule.id >= 100).condition.requestDomains, ["restored.test"]);
});

test("legacy session rules survive failed migration until durable policy takes over", async () => {
  const initial = worker();
  await initial.send(options, importList("Feed", "imported.test"));
  await initial.send(popup, patch({enabled: true, mode: "listed", blocklist: ["manual.test"]}));
  const data = initial.data;
  const expected = structuredClone(data.rules);
  data.sessionRules = data.rules;
  data.rules = [];
  const migrated = worker(data);
  migrated.failures.rules = true;
  assert.equal((await migrated.send(popup, get)).error, "storageError");
  assert.deepEqual(data.sessionRules, expected);
  assert.deepEqual(data.rules, []);
  assert.equal((await migrated.send(popup, get)).ok, true);
  assert.deepEqual(data.rules, expected);
  assert.deepEqual(data.sessionRules, []);
  data.session = {};
  const restarted = worker(data);
  assert.equal((await restarted.send(popup, get)).ok, true);
  assert.equal(restarted.counts.payloadReads, 0);
  assert.equal(restarted.counts.rules, 0);
  await restarted.send(popup, patch({enabled: false}));
  assert.deepEqual(data.rules, []);
});

test("a failed durable update rolls back a simultaneous session policy change", async () => {
  const {chrome, send, data} = worker();
  await send(popup, patch({enabled: true, mode: "external", blocklist: ["original.test"]}));
  await send({...website, tab: {id: 2, incognito: false}}, get);
  const sessionRules = structuredClone(data.sessionRules);
  assert.ok(sessionRules.some(rule => rule.id === 1));
  const dynamicRules = structuredClone(data.rules);
  const dnr = chrome.declarativeNetRequest;
  const update = dnr.updateDynamicRules;
  dnr.updateDynamicRules = async () => { throw new Error("Write failed"); };
  assert.equal((await send(popup, patch({enabled: false}))).error, "storageError");
  assert.deepEqual(data.rules, dynamicRules);
  assert.deepEqual(data.sessionRules, sessionRules);
  assert.equal(data.local.settings.enabled, true);
  dnr.updateDynamicRules = update;
  assert.equal((await send(popup, get)).settings.enabled, true);
});

test("the largest newly admitted shared catalog leaves the base guard, download slots and 16 permits available", async () => {
  const {chrome, send, data} = worker(undefined, true);
  const dnr = chrome.declarativeNetRequest;
  delete dnr.MAX_NUMBER_OF_DYNAMIC_RULES;
  dnr.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES = 31;
  const regular = {id: 2, incognito: false}, privateTab = {id: 3, incognito: true};
  chrome.tabs.query = async () => [regular, privateTab];
  await send(popup, patch({enabled: true, mode: "external", restrictBaseUri: false, blockResources: true,
    blockDeceptive: true, allowlist: ["trusted.test"], blocklist: ["child.trusted.test"]}));
  await send(website, get);
  await send({...localPage("private-intranet"), tab: privateTab}, get);
  assert.equal((await send(options, importList("Last slot", "feed.test"))).ok, true);
  assert.equal((await send(options, importList("Too many", "second.test"))).error, "ruleLimit");
  assert.equal((await send(popup, patch({restrictBaseUri: true}))).ok, true);
  assert.ok(data.rules.some(rule => rule.id === 8));
  const ids = [...Array.from({length: 16}, (_, i) => i + 80), 40, 41, 42, 43];
  for (const id of ids) await dnr.updateSessionRules({addRules: [{id, priority: 3, action: {type: "allow"},
    condition: {tabIds: [17], resourceTypes: ["main_frame"]}}]});
  assert.equal(data.rules.length + data.sessionRules.length, dnr.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES);
  await dnr.updateSessionRules({removeRuleIds: ids});
  assert.ok(data.rules.some(rule => rule.id >= 100));
});

test("Chrome 119 migrates existing ad rules to identical static rules to leave room for permits", async () => {
  const {chrome, send, data} = worker(undefined, true);
  const tab = {id: 44, incognito: true};
  chrome.tabs.query = async () => [tab];
  await send(popup, patch({enabled: true, mode: "external", blocklist: ["deny.test"], allowlist: ["safe.test"],
    blockResources: true, blockWebSockets: true, blockDeceptive: true, restrictBaseUri: true}));
  await send(website, get);
  const dnr = chrome.declarativeNetRequest;
  const staticRules = JSON.parse(readFileSync(path.join(__dirname, "../extension/legacy-ad-rules.json"), "utf8"));
  const ids = new Set(staticRules.map(rule => rule.id));
  const original = data.rules.filter(rule => ids.has(rule.id));
  assert.deepEqual(original, staticRules);
  // Fill the last legacy slot before simulating a browser with a shared pool.
  assert.equal((await send(options, importList("Last slot", "feed.test"))).ok, true);
  delete dnr.MAX_NUMBER_OF_DYNAMIC_RULES;
  dnr.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES = data.rules.length + 2;
  assert.equal((await send({...website, origin: "http://intranet", url: "http://intranet/", tab}, get)).ok, true);
  assert.equal(data.staticAds, true);
  assert.equal(data.rules.some(rule => ids.has(rule.id)), false);
  assert.deepEqual(data.sessionRules.find(rule => rule.id === 7).condition.tabIds, [tab.id]);
  assert.ok(data.rules.some(rule => rule.id >= 100));
  const permit = {id: 80, priority: 3, action: {type: "allow"}, condition: {tabIds: [17], resourceTypes: ["main_frame"]}};
  await dnr.updateSessionRules({addRules: [permit]});
  await dnr.updateSessionRules({removeRuleIds: [80]});
  assert.equal((await send(popup, patch({blockResources: false}))).ok, true);
  assert.equal(data.staticAds, false);
  assert.ok(data.rules.some(rule => rule.id >= 100));

});

test("Firefox keeps a full 0.2.4 catalog through migration, restart, toggling and backup restore", async () => {
  const origin = "moz-extension://0d7b1375-1732-4c93-a217-c59ea17e2252";
  const prior = worker(undefined, true, origin);
  const sender = {...options, id: prior.chrome.runtime.id, url: origin + "/options.html", origin};
  const {data} = prior;
  const urls = Array.from({length: 4980}, (_, i) => "https://feed.test/path/" + i);
  const text = ["||deny.test^", "@@||except.deny.test^", ...urls].join("\n");
  assert.ok((await prior.send(sender, patch({enabled: true, mode: "listed", restrictBaseUri: true,
    allowlist: ["trusted.test"], blocklist: ["child.trusted.test"]}))).ok);
  assert.ok((await prior.send(sender, importList("Full", text))).ok);
  // Recreate the previous generation with 19 durable core rules and no TV guide rules.
  data.rules = data.rules.filter(rule => rule.id < 64 || rule.id > 66);
  assert.equal(data.rules.length, 5000);
  const imported = () => data.rules.filter(rule => rule.id >= 100);
  const expected = imported();
  assert.equal(expected.length, 4981);
  assert.deepEqual(expected[0].condition.excludedRequestDomains, ["except.deny.test", "except.deny.test."]);

  function restart() {
    const w = worker(data, true, origin);
    w.chrome.declarativeNetRequest.MAX_NUMBER_OF_DYNAMIC_RULES = 5000;
    return w;
  }
  function verifyCatalog() {
    assert.equal(data.staticAds, true);
    assert.deepEqual(data.rules.filter(rule => rule.id < 100).map(rule => rule.id).sort((a, b) => a - b),
      [2, 3, 4, 6, 8, 52, 56, 57]);
    assert.deepEqual(imported(), expected);
  }
  const migrated = restart();
  assert.ok((await migrated.send(sender, get)).ok);
  verifyCatalog();
  const resumed = restart();
  const send = message => resumed.send(sender, message);
  assert.ok((await send(get)).ok);
  assert.equal(resumed.counts.payloadReads, 0);
  verifyCatalog();
  assert.equal((await send(importList("Overflow", "extra.test"))).error, "ruleLimit");
  assert.ok((await send(patch({enabled: false}))).ok);
  assert.equal(data.staticAds, false);
  assert.equal(data.rules.length, 0);
  assert.ok((await send(patch({enabled: true}))).ok);
  verifyCatalog();
  const token = webcrypto.randomUUID();
  assert.ok((await send({type: "exportBackup", token})).ok);
  assert.ok((await send(removeList("Full"))).ok);
  assert.equal(imported().length, 0);
  assert.ok((await send({type: "restoreBackup", token})).ok);
  verifyCatalog();
});

test("a browser without quota constants uses the packaged ad rules", async () => {
  const {chrome, send, data} = worker(undefined, true);
  delete chrome.declarativeNetRequest.MAX_NUMBER_OF_DYNAMIC_RULES;
  assert.ok((await send(options, patch({enabled: true}))).ok);
  assert.equal(data.staticAds, true);
  assert.ok(!data.rules.some(rule => rule.id === 50 || rule.id === 64));
});

test("only the real toolbar can query and review a native refusal without supplying a destination", async () => {
  const w = worker();
  const request = {type: "getPendingWarning", tabId: 7, windowId: 3};
  const review = {...request, type: "reviewBlock", token: webcrypto.randomUUID()};
  for (const sender of [website, options, {...popup, tab: {id: 1, incognito: false}},
    {...popup, frameId: 1}, {...popup, url: popup.url + "?other"}]) {
    for (const message of [request, review]) {
      assert.equal((await w.send(sender, message)).error, "notAllowed");
    }
  }
  for (const message of [{...request, windowId: -1}, {...request, tabId: "7"}, {...review, token: undefined},
    {...review, url: "https://other.example/"}, {...request, token: review.token}]) {
    assert.equal((await w.send(popup, message)).error, "notAllowed");
  }
  assert.equal((await w.send(popup, request)).error, "siteChanged");
  assert.equal((await w.send(popup, review)).error, "siteChanged");
});

test("a new document supersedes a pending link warning without occupying the controls queue", async () => {
  const {chrome, send, data} = worker();
  await send(popup, patch({enabled: true, mode: "listed"}));
  const source = {...website, documentId: "original"};
  const target = "https://github.com.fixture.test/login";
  const tab = {...source.tab, url: source.url, status: "complete"};
  let probes = 0;
  chrome.tabs.get = async () => tab;
  chrome.tabs.update = async (id, change) => { tab.url = change.url; };
  chrome.scripting.executeScript = async () => {
    probes++;
    return [{frameId: 0, documentId: source.documentId, result: source.url}];
  };
  const pending = send(source, {type: "openLinkWarning", target});
  chrome.tabs.onUpdated.emit(tab.id, {status: "loading"});
  const settings = send(options, get);
  assert.equal(await Promise.race([pending.then(() => "warning"), settings.then(() => "settings")]), "settings");
  assert.equal((await pending).ok, false);
  assert.equal(probes, 0);
  assert.equal(data.session.navigationWarnings, undefined);
  assert.equal(tab.url, source.url);
  // An unrelated tab must not suppress a new genuine warning.
  source.documentId = "next";
  const next = send(source, {type: "openLinkWarning", target});
  chrome.tabs.onUpdated.emit(tab.id + 1, {status: "loading"});
  assert.equal((await next).ok, true);
  assert.equal(probes, 1);
  assert.ok(tab.url.startsWith(extensionOrigin + "/warning.html#"));
});

test("catalog edits pause cached navigation until the durable catalog determines which observations survive", async () => {
  const {send, data, chrome, failures} = worker();
  await send(options, importList("Feed", "observed.test"));
  await send(popup, patch({enabled: true, mode: "listed"}));
  chrome.tabs.get = async id => ({id, incognito: false});
  chrome.webRequest.onErrorOccurred.emit({error: "net::ERR_BLOCKED_BY_CLIENT", tabId: 2, type: "main_frame",
    method: "GET", url: "https://observed.test/"});
  // Network diagnostics complete independently of the settings message queue.
  await new Promise(resolve => setImmediate(resolve));
  const history = {type: "getAutoBlocks"};
  const original = (await send(options, history)).entries;
  assert.deepEqual(original.map(row => row.host), ["observed.test"]);
  const hosts = structuredClone(data.local.autoNavigation.hosts);
  const slot = structuredClone(data.local["autoBlockSlot.0"]);
  const token = "b9c9ad66-0df1-48d0-bfe5-fec3a4edf902";
  await send(options, {type: "exportBackup", token});

  const dnr = chrome.declarativeNetRequest;
  const update = dnr.updateDynamicRules;
  const snapshots = [];
  let interrupted;
  dnr.updateDynamicRules = async change => {
    snapshots.push(structuredClone(data.local));
    await update(change);
    interrupted ??= structuredClone(data);
  };
  for (const [failure, message] of [
    ["rules", removeList("Feed")], ["store", removeList("Feed")], ["store", {type: "restoreBackup", token}]
  ]) {
    failures[failure] = true;
    assert.equal((await send(options, message)).error, "storageError");
    assert.deepEqual(data.local.autoNavigation.hosts, hosts);
    assert.deepEqual((await send(options, history)).entries, original);
    assert.ok(snapshots.length > 0);
    for (const before of snapshots.splice(0)) {
      assert.deepEqual(before.autoNavigation.hosts, []);
      assert.equal(before.autoBlocks.navigationPaused, true);
      assert.deepEqual(before["autoBlockSlot.0"], slot);
    }
  }
  // The worker stopped after the rules changed and before the IndexedDB commit.
  const recovered = worker(interrupted);
  await recovered.send(popup, get);
  assert.deepEqual(interrupted.local.autoNavigation.hosts, hosts);
  assert.deepEqual((await recovered.send(options, history)).entries, original);

  // A cache write can fail after IndexedDB has already committed the removal.
  const set = chrome.storage.local.set;
  chrome.storage.local.set = change => change["autoBlockSlot.0"] === null ?
    Promise.reject(new Error("Cache write failed")) : set(change);
  assert.equal((await send(options, removeList("Feed"))).ok, true);
  assert.deepEqual(data.local.autoNavigation.hosts, []);
  assert.deepEqual(data.local["autoBlockSlot.0"], slot);
  const restarted = worker(data);
  await restarted.send(popup, get);
  assert.deepEqual((await restarted.send(options, history)).entries, []);
  assert.deepEqual(data.local.autoNavigation.hosts, []);
  assert.equal(data.local["autoBlockSlot.0"], null);
});

test("first-load resource rules and manual overrides work before source registration and change scope atomically", async () => {
  const { send, data, failures } = worker();
  await send(options, importList("Feed", "resource.test"));
  await send(popup, patch({enabled: true, mode: "listed", allowlist: ["trusted.resource.test"], blocklist: ["deny.test"]}));
  const rule = id => data.rules.find(item => item.id === id);
  assert.deepEqual(rule(4).condition.resourceTypes, ["main_frame"]);
  assert.equal(rule(5), undefined);
  for (const id of [2, 3, 100]) {
    assert.ok(rule(id).condition.resourceTypes.includes("script"));
    assert.ok(rule(id).condition.resourceTypes.includes("image"));
    assert.equal(rule(id).condition.initiatorDomains, undefined);
  }
  failures.local = true;
  assert.equal((await send(popup, patch({blockResources: false}))).error, "storageError");
  assert.ok(rule(100).condition.resourceTypes.includes("image"));
  assert.equal(data.local.settings.blockResources, true);
  assert.equal((await send(popup, patch({blockResources: false}))).ok, true);
  for (const id of [2, 3, 100]) assert.deepEqual(rule(id).condition.resourceTypes, ["main_frame"]);
  assert.equal(rule(5), undefined);
});

test("document base protection follows its own opt-in, destination allowlist and worker recovery", async () => {
  const {send, data, failures, counts} = worker();
  const rule = () => data.rules.find(item => item.id === 6);
  assert.equal((await send(options, patch({restrictBaseUri: true}))).ok, true);
  assert.deepEqual(data.rules, []);
  await send(options, patch({enabled: true, mode: "listed", blockDeceptive: false, blockResources: false}));
  assert.deepEqual(data.rules.map(item => item.id), [6]);
  assert.deepEqual(rule().condition, {regexFilter: "^https?://", resourceTypes: ["main_frame", "sub_frame"]});
  assert.deepEqual(rule().action, {type: "modifyHeaders", responseHeaders: [
    {header: "content-security-policy", operation: "append", value: "base-uri 'self'"}
  ]});

  await send(options, importList("Feed", fixture));
  await send(options, patch({blockResources: true, blockWebSockets: true, allowlist: ["Trusted.Test."]}));
  assert.deepEqual(rule().condition.excludedRequestDomains, ["trusted.test"]);
  assert.ok(rule().priority > data.rules.find(item => item.id === 2).priority);
  const unchanged = structuredClone(data.rules.filter(item => item.id !== 6));
  const reads = counts.payloadReads;
  for (const failure of ["rules", "local"]) {
    failures[failure] = true;
    assert.equal((await send(options, patch({restrictBaseUri: false}))).error, "storageError");
    assert.equal(data.local.settings.restrictBaseUri, true);
    assert.deepEqual(rule().condition.excludedRequestDomains, ["trusted.test"]);
  }
  assert.equal((await send(options, patch({restrictBaseUri: false}))).ok, true);
  assert.deepEqual(data.rules, unchanged);
  assert.equal(counts.payloadReads, reads);
  await send(options, patch({restrictBaseUri: true}));
  data.rules = data.rules.filter(item => item.id !== 6);
  const resumed = worker(data);
  await resumed.send(options, get);
  assert.deepEqual(rule().condition.excludedRequestDomains, ["trusted.test"]);
  assert.equal(resumed.counts.payloadReads, 0);
  delete data.local.settings.restrictBaseUri;
  const olderProfile = worker(data);
  assert.equal((await olderProfile.send(options, get)).settings.restrictBaseUri, false);
  assert.equal(rule(), undefined);
  assert.equal(olderProfile.counts.payloadReads, 0);
});

test("the base URI guard and its blocked-child rule fit a full catalog including restored legacy settings", async () => {
  const {send, data, chrome} = worker();
  const dnr = chrome.declarativeNetRequest;
  const token = "6f6cbafa-09ff-46cd-957d-12b117520265";
  dnr.MAX_NUMBER_OF_DYNAMIC_RULES = 7;
  assert.equal((await send(options, importList("Feed", fixture))).ok, true);
  assert.equal((await send(options, patch({enabled: true, restrictBaseUri: false,
    allowlist: ["trusted.test"], blocklist: ["child.trusted.test"]}))).ok, true);
  assert.equal((await send(options, {type: "exportBackup", token})).ok, true);
  const legacy = data.transfer.blob;
  const before = structuredClone(data.rules);
  assert.equal((await send(options, patch({restrictScriptSources: true, scriptProfiles: ["shop.test"]}))).error, "ruleLimit");
  assert.deepEqual((await send(options, get)).settings.scriptProfiles, []);
  assert.deepEqual(data.rules, before);
  assert.equal((await send(options, patch({pausedSites: ["site.test"]}))).error, "ruleLimit");
  assert.deepEqual((await send(options, get)).settings.pausedSites, []);
  assert.equal((await send(options, patch({restrictBaseUri: true}))).ok, true);
  assert.equal(data.rules.length, dnr.MAX_NUMBER_OF_DYNAMIC_RULES);
  assert.ok(data.rules.some(item => item.id === 6));
  assert.ok(data.rules.some(item => item.id === 8));
  assert.equal((await send(options, {type: "exportBackup", token})).ok, true);
  assert.equal((await send(options, {type: "restoreBackup", token})).ok, true);
  assert.equal(data.feeds.get("Feed").entry.ids.length, 2);
  assert.equal(data.local.settings.restrictBaseUri, true);
  data.transfer = {token, blob: legacy};
  assert.equal((await send(options, {type: "restoreBackup", token})).ok, true);
  assert.equal(data.feeds.get("Feed").entry.ids.length, 2);
  assert.equal(data.local.settings.restrictBaseUri, false);
  assert.equal((await send(options, patch({restrictBaseUri: true}))).ok, true);
  assert.equal((await send(options, importList("Extra", "another.test"))).error, "ruleLimit");

});

test("WebSocket scopes reuse domain rule IDs across toggles, worker wakes and failed settings writes", async () => {
  const {send, data, failures, chrome} = worker();
  await send(options, importList("Feed", fixture));
  const rule = id => data.rules.find(item => item.id === id);
  const ids = data.feeds.get("Feed").entry.ids;
  const [domain, exact] = ids;
  const stored = structuredClone(data.feeds.get("Feed").rules);
  const enabled = {enabled: true, mode: "listed", blockResources: false, blockWebSockets: true,
    blocklist: ["deny.manual.test"], allowlist: ["manual.test"]};
  chrome.declarativeNetRequest.MAX_NUMBER_OF_DYNAMIC_RULES = 7;
  assert.equal((await send(popup, patch(enabled))).ok, true);
  for (const id of [2, 3, domain]) assert.deepEqual(rule(id).condition.resourceTypes, ["main_frame", "websocket"]);
  for (const id of [2, 3]) {
    const filter = new RegExp(rule(id).condition.regexFilter);
    for (const scheme of ["http", "https", "ws", "wss"]) assert.ok(filter.test(scheme + "://deny.manual.test"));
    assert.ok(!filter.test("ftp://deny.manual.test"));
  }
  assert.deepEqual(rule(domain).condition.excludedRequestDomains, ["except.deny.test"]);
  assert.deepEqual(rule(4).condition.excludedRequestMethods, [...stored[0].condition.requestMethods]);
  assert.deepEqual(rule(4).condition.resourceTypes, ["main_frame"]);
  assert.equal(rule(domain).condition.requestMethods, undefined);
  assert.deepEqual(rule(exact).condition.resourceTypes, ["main_frame"]);
  assert.deepEqual(data.rules.filter(item => item.id >= 100).map(item => item.id), [...ids]);
  assert.deepEqual(structuredClone(data.feeds.get("Feed").rules), stored);
  const resumed = worker(data);
  await resumed.send(options, catalog);
  assert.equal(resumed.counts.payloadReads, 0);

  const previous = structuredClone(data.rules).sort((a, b) => a.id - b.id);
  failures.local = true;
  assert.equal((await send(popup, patch({blockWebSockets: false}))).error, "storageError");
  assert.deepEqual(structuredClone(data.rules).sort((a, b) => a.id - b.id), previous);
  assert.equal(data.local.settings.blockWebSockets, true);
  await send(popup, patch({blockResources: true}));
  assert.ok(rule(domain).condition.resourceTypes.includes("websocket"));
  assert.ok(rule(domain).condition.resourceTypes.includes("image"));
  assert.ok(!rule(exact).condition.resourceTypes.includes("websocket"));
  assert.ok(rule(exact).condition.resourceTypes.includes("image"));
  await send(popup, patch({blockWebSockets: false}));
  for (const id of [2, 3, domain, exact]) assert.ok(!rule(id).condition.resourceTypes.includes("websocket"));
  assert.deepEqual(rule(domain).condition.requestMethods, [...stored[0].condition.requestMethods]);
  await send(popup, patch({enabled: false, blockWebSockets: true}));
  assert.deepEqual(data.rules, []);
});

test("legacy catalogs and interrupted WebSocket scope changes reconcile at the maximum catalog version", async () => {
  const {send, data} = worker();
  await send(options, importList("Feed", fixture));
  data.version = 1000000000;
  const legacy = worker(data);
  await legacy.send(popup, patch({enabled: true, blockResources: true}));
  delete data.local.settings.blockWebSockets;
  const marker = () => data.rules.find(item => item.id === 4);
  const domain = () => data.rules.find(item => item.id >= 100 && item.condition.requestDomains);
  const previous = marker().priority;
  const migrated = worker(data);
  await migrated.send(popup, get);
  assert.equal(migrated.counts.payloadReads, 0);
  assert.ok(!domain().condition.resourceTypes.includes("websocket"));
  await migrated.send(popup, patch({blockWebSockets: true}));
  assert.ok(marker().priority > previous && marker().priority < 2 ** 31);

  // The committed settings and native rules can describe different scopes after an interruption.
  delete data.local.settings.blockWebSockets;
  const repaired = worker(data);
  await repaired.send(popup, get);
  assert.equal(repaired.counts.payloadReads, 1);
  assert.equal(marker().priority, previous);
  assert.ok(!domain().condition.resourceTypes.includes("websocket"));
  // A stale marker two versions back can share the desired numeric priority.
  // Its condition still identifies its scope when the new worker reconciles.
  marker().condition = {resourceTypes: ["main_frame"], excludedRequestMethods: [...domain().condition.requestMethods]};
  domain().condition.resourceTypes.push("websocket");
  const collided = worker(data);
  await collided.send(popup, get);
  assert.equal(collided.counts.payloadReads, 1);
  assert.ok(!domain().condition.resourceTypes.includes("websocket"));
  await repaired.send(popup, patch({blockWebSockets: true}));
  await repaired.send(options, importList("Feed", "replacement.test"));
  assert.equal(data.version, 1);
  assert.deepEqual(domain().condition.requestDomains, ["replacement.test"]);
  assert.ok(domain().condition.resourceTypes.includes("websocket"));
});

test("backups restore saved settings and effective rules per source without transferring browsing data", async () => {
  const token = "b9c9ad66-0df1-48d0-bfe5-fec3a4edf902";
  const {send, data} = worker();
  const exportMessage = {type: "exportBackup", token};
  const restore = {type: "restoreBackup", token};
  for (const sender of [website, popup, {...options, tab: {incognito: true}}]) {
    assert.equal((await send(sender, exportMessage)).error, "notAllowed");
    assert.equal((await send(sender, restore)).error, "notAllowed");
  }
  await send(options, importList("First", "filter.test\n@@||safe.filter.test^\nhttps://exact.test/Rule?key=1\nrule.test##div"));
  await send(options, importList("Second", "safe.filter.test"));
  const saved = (await send(popup, patch({enabled: true, mode: "listed", language: "es", theme: "dark",
    allowlist: ["trusted.test"], blocklist: ["manual.test"], webmailPrompt: false, blockDeceptive: false}))).settings;
  data.local.autoBlocks = {entries:[{host:"private-history.example"}]};
  data.session["badge.4"] = 97;
  assert.equal((await send(options, exportMessage)).ok, true);
  const exported = data.transfer.blob;
  const text = await exported.text();
  assert.doesNotMatch(text, /private-history|badge\.4|fingerprint|ruleId/);
  const records = text.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual({...records[0].settings, blockUnsafePasswords: false, blockWebSockets: false, restrictBaseUri: false,
    protectDomains: false, protectedDomains: [], guardPasswordDestination: false,
    restrictScriptSources: false, scriptProfiles: [], pausedSites: []}, saved);
  assert.deepEqual(records[1].exceptions, ["safe.filter.test"]);
  const old = await send(popup, patch({enabled: false, language: "it", theme: "light"}));
  await send(options, removeList("First"));
  const previous = structuredClone(data.rules);
  for (const invalid of [
    new Blob([JSON.stringify(records[0])]), new Blob([text.replace("filter.test", "*.test")]),
    new Blob([text.replace('"version":2', '"version":9')]), new Blob([text.replace('"urls":[', '"unknownFields":true,"urls":[')])
  ]) {
    data.transfer = {token, blob: invalid};
    assert.equal((await send(options, restore)).error, "invalidBackup");
    assert.deepEqual((await send(popup, get)).settings, old.settings);
    assert.deepEqual(data.rules, previous);
    assert.equal(data.feeds.has("First"), false);
  }
  data.transfer = {token, blob: exported};
  assert.equal((await send(options, restore)).ok, true);
  assert.equal(data.rollback, undefined);
  assert.deepEqual((await send(popup, get)).settings, saved);
  assert.deepEqual([...data.feeds.keys()], ["First","Second"]);
  assert.deepEqual([...data.feeds.get("First").rules[0].condition.excludedRequestDomains], ["safe.filter.test"]);
  assert.equal(data.feeds.get("First").rules[1].condition.urlFilter, "|https://exact.test/Rule?key=1|");
  assert.equal(data.feeds.get("First").entry.summary.skipped, 1);
  assert.deepEqual([...data.feeds.get("Second").rules[0].condition.requestDomains], ["safe.filter.test"]);
});

test("restore approval covers the staged file and exact new addresses, including changed query tokens", async () => {
  const {send, data} = worker();
  const shared = "https://mirror.test/subscription.txt?edition=";
  const remote = (name, edition) => send(options, {...importList(name, "working.test"),
    source: {type: "https", url: shared + edition}});
  const token = webcrypto.randomUUID();
  const restore = {type: "restoreBackup", token};
  await remote("First source", "one");
  await remote("Second source", "two");
  await send(options, {type: "exportBackup", token});
  const file = data.transfer.blob;
  await send(options, removeList("Second source"));
  data.transfer = {token, blob: file};
  const preview = await send(options, restore);
  assert.equal(preview.error, "reviewSubscriptions");
  assert.deepEqual([...preview.origins], ["https://mirror.test"]);
  assert.doesNotMatch(JSON.stringify(preview), /edition|subscription\.txt/);
  assert.equal(data.feeds.size, 1);
  // Another options tab removes the previously known first address. Both
  // addresses share the displayed origin, but the prior choice cannot cover it.
  await send(options, removeList("First source"));
  const late = await send(options, {...restore, decision: "resume", approval: preview.approval});
  assert.equal(late.error, "reviewSubscriptions");
  assert.notEqual(late.approval, preview.approval);
  assert.equal(data.feeds.size, 0);
  assert.ok((await send(options, {...restore, decision: "offline", approval: late.approval})).ok);
  for (const {entry, rules} of data.feeds.values()) {
    assert.equal(entry.source.type, "snapshot");
    assert.equal(entry.source.url, undefined);
    assert.equal(rules.length, 1);
  }
  data.transfer = {token, blob: file};
  const retry = await send(options, restore);
  assert.equal(retry.error, "reviewSubscriptions");
  data.transfer = {token, blob: file};
  assert.equal((await send(options, {...restore, decision: "resume", approval: retry.approval})).error, "invalidBackup");
  assert.equal(data.feeds.get("First source").entry.source.type, "snapshot");
});

test("legacy preset backups enter review and empty HTTPS snapshots remain offline", async () => {
  const {send, data} = worker();
  const token = webcrypto.randomUUID();
  const name = "adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt";
  await send(options, importList(name, "working.test"));
  await send(options, {type:"exportBackup", token});
  const [header, list] = (await data.transfer.blob.text()).trim().split("\n").map(line => JSON.parse(line));
  const stage = (head, row) => {
    data.transfer = {token, blob: new Blob([JSON.stringify(head), "\n", JSON.stringify(row)])};
  };
  await send(options, removeList(name));
  const {subscription, ...legacy} = list;
  assert.equal(subscription, null);
  stage({...header, version: 1}, legacy);
  const restore = {type: "restoreBackup", token};
  const preview = await send(options, restore);
  assert.deepEqual([...preview.origins], ["https://adguardteam.github.io"]);
  assert.equal(data.feeds.size, 0);
  assert.ok((await send(options, {...restore, decision: "offline", approval: preview.approval})).ok);
  assert.equal(data.feeds.get(name).entry.source.type, "snapshot");
  stage(header, {...list, domains: [], subscription: {type:"https", url:"https://other.test/source"}});
  assert.ok((await send(options, restore)).ok);
  assert.equal(data.feeds.get(name).entry.source.type, "snapshot");
  assert.equal(data.feeds.get(name).entry.source.url, undefined);
});

test("a manual import with no effective rule leaves the last working contents intact", async () => {
  for (const enabled of [false, true]) {
    const {send, data} = worker();
    await send(popup, patch({enabled}));
    for (const source of [undefined, {type: "https", url: "https://remote.test/list.txt"}]) {
      const name = source ? "HTTPS" : "kept.txt";
      const message = {...importList(name, "kept.example"), source, fileImport: !source};
      assert.ok((await send(options, message)).ok);
      const saved = structuredClone(data.feeds.get(name));
      const previous = structuredClone(data.rules);
      const version = data.version;
      assert.equal((await send(options, {...message, replaceSourceId: saved.entry.source.id,
        text: "invalidated.test\n@@||invalidated.test^"})).error, "emptyList");
      assert.deepEqual(structuredClone(data.feeds.get(name)), saved);
      assert.deepEqual(data.rules, previous);
      assert.equal(data.version, version);
    }
  }
});

test("replacing a local copy is explicit and bound to the list the user selected", async () => {
  const {send, data} = worker();
  const name = "rules.txt";
  const first = await send(options, importList(name, "first.example"));
  const generation = first.refresh[name].id;
  const second = importList(name, "second.example");
  assert.equal((await send(options, second)).error, "fileCollision");
  assert.deepEqual([...data.feeds.get(name).rules[0].condition.requestDomains], ["first.example"]);
  const both = await send(options, {...second, keepBoth: true});
  assert.deepEqual(both.lists.map(row => row.name), [name, name + " (2)"]);
  assert.ok((await send(options, {...second, replaceSourceId: generation})).ok);
  assert.deepEqual([...data.feeds.get(name).rules[0].condition.requestDomains], ["second.example"]);
  const stale = await send(options, {...importList(name, "third.example"), replaceSourceId: generation});
  assert.equal(stale.error, "fileCollision");
  assert.notEqual(stale.id, generation);
  assert.deepEqual([...data.feeds.get(name).rules[0].condition.requestDomains], ["second.example"]);
});

test("an interrupted restore keeps the previous catalog, settings and network rules", async () => {
  const token = "ea6051a3-0942-4171-92c4-ef0579ab253e";
  const {send, data, failures} = worker();
  await send(options, importList("New", "new.test"));
  await send(options, {type:"exportBackup", token});
  const blob = data.transfer.blob;
  await send(options, removeList("New"));
  await send(options, importList("Old", "old.test"));
  const old = (await send(popup, patch({enabled:true, mode:"listed", language:"fr"}))).settings;
  const oldRules = structuredClone(data.rules).sort((a,b) => a.id-b.id);
  for (const failure of ["rules", "local", "store"]) {
    data.transfer = {token, blob};
    failures[failure] = true;
    assert.equal((await send(options, {type:"restoreBackup", token})).error, "storageError");
    assert.deepEqual((await send(popup, get)).settings, old);
    assert.deepEqual([...data.feeds.keys()], ["Old"]);
    assert.deepEqual(structuredClone(data.rules).sort((a,b) => a.id-b.id), oldRules);
    assert.equal(data.rollback, undefined);
  }
  data.rollback = structuredClone(old);
  data.local.settings = {enabled: false};
  data.rules = [];
  const restarted = worker(data);
  assert.deepEqual((await restarted.send(popup, get)).settings, old);
  assert.deepEqual(structuredClone(data.rules).sort((a,b) => a.id-b.id), oldRules);
  assert.equal(data.rollback, undefined);
});

test("remote refresh in standby updates only valid new content and retains its previous snapshot on failure", async () => {
  const w = worker();
  const url = "https://feed.test/remote.txt?token=private";
  const name = "feed.test/remote.txt";
  const entry = () => w.data.feeds.get(name).entry;
  const first = await w.send(options, {...importList(name, "first.test"), source: {type: "https", url, validators: {etag: '"first"'}}});
  assert.equal(first.ok, true);
  assert.doesNotMatch(JSON.stringify(first), /token=private/);
  const oldVersion = w.data.version;
  async function check(response) {
    entry().source.lastChecked = 0;
    w.useTransport(async (address, validators) => {
      assert.equal(address, url);
      assert.equal(validators.etag, '"first"');
      return response;
    });
    await w.refresh();
  }
  await check({notModified: true});
  await check({text: "first.test"});
  assert.equal(w.data.version, oldVersion);
  await check({text: "! ignored\n", validators: {etag: '"bad"'}});
  assert.equal(w.data.version, oldVersion);
  assert.equal(entry().source.status, "error");
  assert.equal(entry().source.validators.etag, '"first"');
  await check({text: "denied.test\n@@||denied.test^", validators: {etag: '"excepted"'}});
  assert.equal(w.data.version, oldVersion);
  assert.equal(entry().source.status, "error");
  assert.equal(entry().source.validators.etag, '"first"');
  await check({text: "changed.test", validators: {etag: '"new"'}});
  assert.equal(entry().source.status, "current");
  assert.equal(entry().source.validators.etag, '"new"');
  assert.equal(w.data.version, oldVersion + 1);
  assert.equal(w.data.rules.length, 0);
  assert.deepEqual([...w.data.feeds.get(name).rules[0].condition.requestDomains], ["changed.test"]);
});

test("in-flight downloads do not hold the worker queue or overwrite a removed or manually reimported list", async () => {
  for (const action of ["remove", "replace"]) {
    const w = worker();
    const name = "feed.test/current.txt";
    const source = {type: "https", url: "https://feed.test/current.txt?access=private"};
    const write = text => w.send(options, {...importList(name, text), source});
    assert.ok((await write("original.test")).ok);
    w.data.feeds.get(name).entry.source.lastChecked = 0;
    const began = Promise.withResolvers(), download = Promise.withResolvers();
    w.useTransport(() => { began.resolve(); return download.promise; });
    const running = w.refresh();
    await began.promise;
    assert.equal((await w.send(popup, get)).ok, true);
    if (action === "replace") await write("original.test");
    else await w.send(options, removeList(name));
    const version = w.data.version;
    download.resolve({text: "stale.test"});
    await running;
    assert.equal(w.data.version, version);
    if (action === "replace") {
      assert.deepEqual([...w.data.feeds.get(name).rules[0].condition.requestDomains], ["original.test"]);
    } else assert.equal(w.data.feeds.has(name), false);
  }
});

test("catalog changes cancel queued refreshes and pending file reads for obsolete source identities", async () => {
  const w = worker();
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const calls = [];
  function record(label) {
    calls.push(label);
    if (calls.length === 3) started.resolve();
  }
  const remote = (name, text = "original.test") => w.send(options, {...importList(name, text),
    source: {type: "https", url: "https://feed.test/" + name}});
  const token = webcrypto.randomUUID();
  w.data.transfer = {token, blob: {kind: "file", name: "local.txt",
    async queryPermission() { record("permission"); await release.promise; return "granted"; },
    async getFile() { record("file"); return new Blob(["updated.test"]); }}};
  assert.ok((await w.send(options, {...importList("local.txt", "original.test"),
    source: {type: "file", filename: "local.txt", token}})).ok);
  for (const name of ["active-a", "active-b", "removed", "replaced", "retained"]) assert.ok((await remote(name)).ok);
  for (const {entry} of w.data.feeds.values()) entry.source.lastChecked = 0;
  w.useTransport(async url => { record(new URL(url).pathname); await release.promise; return {notModified: true}; });
  const running = w.refresh();
  await started.promise;
  for (const name of ["local.txt", "removed"]) assert.ok((await w.send(options, removeList(name))).ok);
  assert.ok((await remote("replaced", "replacement.test")).ok);
  release.resolve();
  await running;
  assert.deepEqual(calls, ["permission", "/active-a", "/active-b", "/retained"]);
  assert.deepEqual([...w.data.feeds.get("replaced").rules[0].condition.requestDomains], ["replacement.test"]);
});

test("the AdGuard DNS preset upgrades identical bytes once and resumes conditional checks", async () => {
  const url = "https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt";
  const name = new URL(url).host + new URL(url).pathname;
  const text = "||ads.test^\n@@||safe.ads.test^|\n@@|exact.ads.test^|";
  const old = worker();
  assert.ok((await old.send(popup, patch({enabled: true}))).ok);
  // A generic import reproduces the previous parser's native rules and raw digest.
  assert.ok((await old.send(options, {...importList(name, text), source: {type: "https", url: "https://mirror.test/filter.txt",
    validators: {etag: '"same"', lastModified: "Mon, 01 Jan 2024 00:00:00 GMT"}}})).ok);
  const entry = () => old.data.feeds.get(name).entry;
  entry().source.url = url;
  const generation = entry().source.id;
  const native = () => old.data.rules.find(r => r.id >= 100).condition;
  assert.equal(entry().summary.exceptions, 0);
  const version = old.data.version;
  const w = worker(old.data);
  await w.send(popup, get);
  assert.equal(entry().source.id, generation);
  assert.equal(entry().source.lastChecked, null);
  assert.equal(entry().fingerprint, undefined);
  let firstRequest;
  w.useTransport(async (address, headers) => {
    firstRequest = {address, headers: {...headers}};
    throw new Error("Offline");
  });
  await w.refresh();
  assert.deepEqual(firstRequest, {address: url, headers: {}});
  assert.equal(entry().source.status, "error");
  assert.equal(old.data.version, version);
  assert.equal(native().excludedRequestDomains, undefined);
  const restarted = worker(old.data);
  await restarted.send(popup, get);
  assert.ok(entry().source.lastChecked > 0);
  entry().source.lastChecked = 0;
  restarted.useTransport(async (address, headers) => {
    assert.deepEqual({...headers}, {});
    return {text, validators: {etag: '"same"'}};
  });
  await restarted.refresh();
  assert.equal(entry().source.status, "current");
  assert.equal(entry().summary.exceptions, 1);
  assert.equal(old.data.version, version + 1);
  assert.deepEqual([...native().excludedRequestDomains], ["safe.ads.test"]);
  entry().source.lastChecked = 0;
  restarted.useTransport(async (address, headers) => {
    assert.equal(headers.etag, '"same"');
    return {notModified: true};
  });
  await restarted.refresh();
  assert.equal(old.data.version, version + 1);
  assert.equal(entry().source.status, "current");
  // Replacing with an ordinary snapshot keeps the generic grammar for the same bytes and name.
  await restarted.send(options, importList(name, text));
  assert.equal(entry().summary.exceptions, 0);
  assert.equal(native().excludedRequestDomains, undefined);
});

test("imports preserve offline copies and stale manual transfers cannot restore a retired list", async () => {
  const {send, data} = worker();
  const url = "https://lists.example/feed", name = "lists.example/feed";
  const first = {...options, documentId: "first-options"};
  const second = {...options, documentId: "second-options"};
  const remote = {type: "https", url};
  await send(first, importList(name, "offline.test"));
  await send(first, {...importList(name, "remote.test"), source: remote});
  const subscribed = name + " (2)";
  assert.equal(data.feeds.get(name).entry.source.type, "snapshot");
  assert.equal(data.feeds.get(subscribed).entry.source.url, url);
  const {token} = await send(first, {type: "beginImport", name, url});
  await send(second, removeList(subscribed));
  const result = await send(first, {...importList(name, "pending.test"), source: remote, importToken: token});
  assert.equal(result.error, "invalidList");
  assert.deepEqual([...data.feeds.keys()], [name]);
  assert.deepEqual([...data.feeds.get(name).rules[0].condition.requestDomains], ["offline.test"]);
});

test("restoring duplicate subscriptions keeps one network source and reports its snapshot provenance until refreshed", async () => {
  const w = worker();
  const url = "https://lists.example/feed";
  const first = {...importList("one", "one.test"), source: {type: "https", url}};
  await w.send(options, first);
  const token = webcrypto.randomUUID();
  await w.send(options, {type: "exportBackup", token});
  const [header, entry] = (await w.data.transfer.blob.text()).trim().split("\n").map(JSON.parse);
  w.data.transfer = {token, blob: new Blob([JSON.stringify({...header, sources: 2}), "\n", JSON.stringify(entry),
    "\n", JSON.stringify({...entry, name: "two", domains: ["two.test"]})])};
  assert.ok((await w.send(options, {type: "restoreBackup", token})).ok);
  assert.equal(w.data.feeds.get("one").entry.source.restored, true);
  assert.equal(w.data.feeds.get("two").entry.source.type, "snapshot");
  assert.equal(w.data.feeds.get("two").rules[0].condition.requestDomains[0], "two.test");
  let reads = 0;
  w.useTransport(async () => { reads++; return {text: "new.test"}; });
  await w.refresh();
  assert.equal(reads, 1);
  assert.equal(w.data.feeds.get("one").entry.source.restored, undefined);
});

test("an unattended refresh leaves rule capacity for another installed subscription", async () => {
  const w = worker();
  w.chrome.declarativeNetRequest.MAX_NUMBER_OF_DYNAMIC_RULES = 12;
  const source = name => ({type: "https", url: "https://lists.example/" + name});
  for (const name of ["one", "two"]) {
    assert.ok((await w.send(options, {...importList(name, name + ".test"), source: source(name)})).ok);
    w.data.feeds.get(name).entry.source.lastChecked = 0;
  }
  w.useTransport(async url => ({text: Array.from({length: url.endsWith("one") ? 5 : 2},
    (_, i) => "https://rules.example/p" + i).join("\n")}));
  await w.refresh();
  assert.equal(w.data.feeds.get("one").entry.source.status, "error");
  assert.deepEqual([...w.data.feeds.get("one").rules[0].condition.requestDomains], ["one.test"]);
  assert.equal(w.data.feeds.get("two").entry.source.status, "current");
  assert.equal(w.data.feeds.get("two").rules.length, 2);
});

test("legacy preset names regain an update address while the restored rules retain backup provenance", async () => {
  const w = worker();
  const url = "https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt";
  const name = new URL(url).host + new URL(url).pathname;
  const token = webcrypto.randomUUID();
  await w.send(options, importList(name, "snapshot.example"));
  await w.send(options, {type: "exportBackup", token});
  const [header, row] = (await w.data.transfer.blob.text()).trim().split("\n").map(JSON.parse);
  delete row.subscription;
  await w.send(options, removeList(name));
  w.data.transfer = {token, blob: new Blob([JSON.stringify({...header, version: 1}), "\n", JSON.stringify(row)])};
  const restore = {type: "restoreBackup", token};
  const preview = await w.send(options, restore);
  assert.equal(preview.error, "reviewSubscriptions");
  assert.ok((await w.send(options, {...restore, decision: "resume", approval: preview.approval})).ok);
  const source = () => w.data.feeds.get(name).entry.source;
  assert.equal(source().url, url);
  assert.equal(source().restored, true);
  w.useTransport(async () => { throw new Error("Offline"); });
  await w.refresh();
  assert.equal(source().restored, true);
  assert.equal(source().status, "error");
});

test("a control edit during a backup read wins and the user can retry the restore", async () => {
  const w = worker();
  const token = webcrypto.randomUUID();
  await w.send(options, {type: "exportBackup", token});
  const ordinary = w.data.transfer.blob;
  const bytes = new Uint8Array(await ordinary.arrayBuffer());
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  class PendingBackup extends Blob {
    stream() {
      return new ReadableStream({async start(controller) {
        started.resolve();
        await resume.promise;
        controller.enqueue(bytes);
        controller.close();
      }});
    }
  }
  w.data.transfer = {token, blob: new PendingBackup([bytes])};
  const restore = {type: "restoreBackup", token};
  const first = w.send(options, restore);
  await started.promise;
  assert.ok((await w.send(popup, patch({theme: "dark"}))).ok);
  resume.resolve();
  assert.equal((await first).error, "backupChanged");
  assert.equal((await w.send(popup, get)).settings.theme, "dark");
  w.data.transfer = {token, blob: ordinary};
  assert.ok((await w.send(options, restore)).ok);
  assert.equal((await w.send(popup, get)).settings.theme, "auto");
});

test("the options page stays responsive while a manual list is being prepared", async () => {
  const w = worker();
  const url = "https://lists.example/feed", name = "lists.example/feed";
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  w.waitForParser(started, resume);
  const {token} = await w.send(options, {type: "beginImport", name, url});
  const imported = w.send(options, {...importList(name, "one.test\ntwo.test"), importToken: token,
    source: {type: "https", url}});
  await started.promise;
  try {
    assert.ok((await w.send(popup, patch({theme: "light"}))).ok);
    assert.deepEqual((await w.send(options, catalog)).lists, []);
  } finally { resume.resolve(); }
  assert.equal((await imported).lists[0].blocked, 2);
  assert.equal((await w.send(popup, get)).settings.theme, "light");
});

test("script profiles survive restarts and respect native precedence without broad allow rules", async () => {
  const w = worker(undefined, true);
  const settings = {enabled: true, mode: "all", protectedDomains: ["bank.test"], scriptProfiles: ["shop.test cdn.test", "other.test"],
    restrictScriptSources: true, pausedSites: ["pause.test"], allowlist: ["trusted.test"], blocklist: ["manual.test"]};
  assert.ok((await w.send(options, patch(settings))).ok);
  const rule = id => w.data.rules.find(item => item.id === id);
  assert.deepEqual(rule(10).condition, {initiatorDomains: ["shop.test"], excludedRequestDomains: ["shop.test", "cdn.test"],
    resourceTypes: ["script"], regexFilter: "^https?://"});
  assert.equal(rule(11).action.type, "block");
  assert.ok(rule(3).priority > rule(5).priority && rule(5).priority > rule(10).priority && rule(10).priority > rule(2).priority);
  const next = worker(w.data, true);
  assert.deepEqual((await next.send(website, get)).settings.scriptProfiles, []);
  assert.deepEqual((await next.send(website, get)).settings.protectedDomains, []);
  assert.ok((await next.send(options, patch({protectDomains: true}))).ok);
  assert.deepEqual((await next.send(website, get)).settings.protectedDomains, ["bank.test"]);
  assert.deepEqual((await next.send(localPage("pause.test"), get)).settings.protectedDomains, []);
  assert.deepEqual((await next.send(options, get)).settings.scriptProfiles, settings.scriptProfiles);
  assert.ok(rule(10) && rule(11));
  next.failures.local = true;
  assert.equal((await next.send(options, patch({restrictScriptSources: false}))).ok, false);
  assert.ok(rule(10) && rule(11));
  assert.ok((await next.send(options, patch({scriptProfiles: ["other.test"]}))).ok);
  assert.ok(!rule(11));
  assert.deepEqual(rule(10).condition.initiatorDomains, ["other.test"]);
  assert.ok((await next.send(options, patch({enabled: false}))).ok);
  assert.ok(!rule(10));
});

test("script source preview requires the settings page and one matching public tab", async () => {
  const {chrome, send, data} = worker();
  const sender = {...options, tab: {id: 1, incognito: false}};
  const request = {type: "inspectScriptSources", site: "shop.test"};
  const tab = {id: 3, url: "https://shop.test/", incognito: false};
  let tabs = [tab], injections = 0;
  chrome.tabs.query = async () => tabs;
  let result = ["cdn.test"], frameId = 0;
  chrome.scripting.executeScript = async ({target, world}) => {
    injections++;
    assert.equal(target.tabId, 3);
    assert.equal(world, "ISOLATED");
    return [{frameId, result}];
  };
  for (const source of [popup, website, {...options, tab: undefined}, {...options, tab: {id: 1, incognito: true}}]) {
    assert.equal((await send(source, request)).ok, false);
  }
  assert.equal((await send(sender, {...request, site: "*.test"})).ok, false);
  for (const items of [[], [tab, {...tab, id: 4}], [{...tab, incognito: true}], [{...tab, url: "https://else.test/"}],
    [{...tab, frozen: true}], [{...tab, discarded: true}], [tab, {...tab, id: 4, discarded: true}],
    [tab, {...tab, id: 4, frozen: true}]]) {
    tabs = items;
    assert.equal((await send(sender, request)).ok, false);
  }
  assert.equal(injections, 0);
  tabs = [tab];
  assert.deepEqual(await send(sender, request), {ok: true, sources: result});
  frameId = 1;
  assert.equal((await send(sender, request)).ok, false);
  frameId = 0;
  result = ["https://cdn.test/?token=hidden"];
  assert.equal((await send(sender, request)).ok, false);
  assert.equal(data.local.settings, undefined);
});

const dashboard = {...options, url: extensionOrigin + "/dashboard.html", tab: {id: 5, incognito: false}};
const requestDashboard = {type: "getDashboard"};

test("only the top-level dashboard in a known regular tab can request a snapshot", async () => {
  const {send, chrome} = worker();
  const denied = {ok: false, error: "notAllowed"};
  for (const sender of [website, popup, options, {...dashboard, frameId: 2},
    {...dashboard, frameId: undefined}, {...dashboard, origin: "null"}, {...dashboard, id: "other"},
    {...dashboard, url: dashboard.url + "?debug"}, {...dashboard, url: dashboard.url + "#details"},
    {...dashboard, tab: undefined}, {...dashboard, tab: {id: 5}},
    {...dashboard, tab: {id: -1, incognito: false}}, {...dashboard, tab: {id: 5, incognito: true}}]) {
    assert.deepEqual(await send(sender, requestDashboard), denied);
  }
  for (const message of [get, patch({enabled: true}), {type: "getLists"}, {type: "getAutoBlocks"}]) {
    assert.deepEqual(await send(dashboard, message), denied);
  }
  assert.deepEqual(await send(dashboard, {...requestDashboard, detail: true}), denied);
  chrome.extension = {inIncognitoContext: true};
  assert.deepEqual(await send(dashboard, requestDashboard), denied);
});

test("dashboard separates selection from activation and omits hostnames, file names and tokens", async () => {
  const {send, counts} = worker(undefined, true);
  const fresh = await send(dashboard, requestDashboard);
  assert.equal(fresh.snapshot.enabled, false);
  assert.equal(fresh.snapshot.lists.https.total, 0);
  assert.equal(Object.keys(fresh.snapshot.protections).length, 9);
  assert.equal(Object.values(fresh.snapshot.protections).filter(Boolean).length, 3);
  assert.ok((await send(options, patch({blocklist: ["private.test"], allowlist: ["allowed.test"],
    pausedSites: ["pause.test"], protectedDomains: ["bank.test"], scriptProfiles: ["app.test cdn.test"]}))).ok);
  const feed = {...importList("secret.txt", "a.example\nb.example\nhttps://c.example/path"),
    source: {type: "https", url: "https://provider.test/feed?token=hidden-value"}};
  assert.ok((await send(options, feed)).ok);
  const before = {...counts};
  const response = await send(dashboard, requestDashboard);
  const {lists, counts: totals} = response.snapshot;
  assert.equal(lists.https.total, 1);
  assert.equal(lists.https.recent, 1);
  assert.equal(lists.domains, 2);
  assert.equal(lists.urls, 1);
  assert.equal(lists.rules, 2);
  assert.ok(lists.capacity > 0 && lists.capacity <= 5000);
  assert.deepEqual(totals, {blocklist: 1, allowlist: 1, pausedSites: 1, protectedDomains: 1, scriptProfiles: 1});
  assert.equal(counts.payloadReads, before.payloadReads);
  assert.equal(counts.rules, before.rules);
  assert.doesNotMatch(JSON.stringify(response), /\.example|\.test|secret|hidden-value|provider|token|path/);
});

test("dashboard keeps failed, overdue and unknown checks in the denominator", async () => {
  const {send, data} = worker();
  const now = Date.now();
  for (const [index, [status, lastChecked]] of [
    ["current", now], ["current", now - 7200001], ["error", now],
    ["current", null], ["current", now + 600000], ["needsReconnect", now]
  ].entries()) {
    const name = "feed-" + index;
    assert.ok((await send(options, {...importList(name, "host.example"),
      source: {type: "https", url: "https://provider.test/" + index}})).ok);
    Object.assign(data.feeds.get(name).entry.source, {status, lastChecked});
  }
  assert.ok((await send(options, importList("offline", "local.example"))).ok);
  delete data.feeds.get("offline").entry.summary.skipped;
  const restarted = worker(data);
  const {snapshot: {lists}} = await restarted.send(dashboard, requestDashboard);
  assert.deepEqual(lists.https, {rules: 6, recentRules: 1, total: 6, recent: 1, overdue: 1, failed: 1, unknown: 3, windowMs: 7200000});
  assert.equal(lists.snapshots, 1);
  assert.equal(lists.skipped, null);
});

const gamblingUrl = "https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/gambling-only/hosts";
const categorySource = {type: "https", url: gamblingUrl, category: "gambling"};

const phishingSource = {type: "https", url: "https://hole.cert.pl/domains/v2/domains.txt", category: "phishing"};

test("Firefox reviews a switch becoming a manual subscription even on a same-profile restore", async () => {
  const origin = "moz-extension://0d7b1375-1732-4c93-a217-c59ea17e2252";
  for (const decision of ["offline", "resume"]) {
    const w = worker(undefined, true, origin);
    const sender = {...options, id: w.chrome.runtime.id, url: origin + "/options.html", origin};
    const send = payload => w.send(sender, payload);
    const token = webcrypto.randomUUID();
    for (const source of [categorySource, phishingSource]) {
      const added = await send({...importList(source.category, "denied.test"), source});
      assert.equal(added.refresh[source.category].viaCategory, true);
    }
    assert.ok((await send({type: "exportBackup", token})).ok);
    const preview = await send({type: "restoreBackup", token});
    assert.equal(preview.error, "reviewSubscriptions");
    assert.equal(preview.customSubscription, true);
    assert.deepEqual(preview.origins, ["https://hole.cert.pl"]);
    assert.equal((await send(catalog)).refresh.phishing.viaCategory, true);
    const restored = await send({type: "restoreBackup", token, decision, approval: preview.approval});
    assert.ok(restored.ok);
    const {refresh} = await send(catalog);
    assert.equal(refresh.phishing.type, decision === "offline" ? "snapshot" : "https");
    assert.equal(refresh.phishing.viaCategory, false);
    assert.equal(refresh.gambling.type, "https");
    assert.equal(refresh.gambling.viaCategory, false);
    assert.equal(w.data.feeds.get("phishing").rules[0].condition.requestDomains[0], "denied.test");
  }
});

test("category refresh preserves the last domain policy on incompatible data and reuses the exact source", async () => {
  const w = worker();
  const send = payload => w.send(options, payload);
  const add = {...importList("topic", "blocked.test"), source: phishingSource};
  assert.equal((await send({...add, text: "https://path.test/test"})).error, "invalidList");
  assert.equal((await send({type: "downloadSubscription", url: phishingSource.url, category: "adult"})).error, "invalidList");
  assert.equal((await send(add)).ok, true);
  const read = () => w.data.feeds.get("topic");
  for (const text of ["https://only.test/", "other.test\n@@||safe.other.test^", "other.test\nhttps://only.test/"]) {
    read().entry.source.lastChecked = 0;
    let requested;
    w.useTransport(async (url, validators, category) => {
      requested = {url, category};
      return {text, validators: {etag: '"invalid"'}};
    });
    await w.refresh();
    assert.deepEqual(requested, {url: phishingSource.url, category: "phishing"});
    assert.equal(read().entry.source.status, "error");
    assert.equal(read().entry.source.validators.etag, undefined);
    assert.equal(read().rules[0].condition.requestDomains[0], "blocked.test");
  }
  assert.equal((await send(importList("custom", "https://path.test/test"))).ok, true);
});

test("category actions require a regular options page, a known endpoint and the current generation", async () => {
  const w = worker();
  const add = {...importList("topic", "shared.test"), source: categorySource};
  const privateOptions = {...options, tab: {incognito: true}};
  for (const sender of [privateOptions, popup, website]) assert.equal((await w.send(sender, add)).error, "notAllowed");
  for (const change of [{category: "social"}, {url: gamblingUrl + "?token=private"}, {category: "constructor"}]) {
    assert.equal((await w.send(options, {...add, source: {...categorySource, ...change}})).error, "invalidList");
  }
  assert.equal(w.data.feeds.size, 0);
  assert.ok((await w.send(options, importList("local", "shared.test"))).ok);
  const added = await w.send(options, add);
  const {id: sourceId, category, viaCategory} = added.refresh.topic;
  assert.equal(category, "gambling");
  assert.equal(viaCategory, true);
  const drop = {...removeList("topic"), sourceId, category};
  for (const sender of [privateOptions, popup, website]) assert.equal((await w.send(sender, drop)).error, "notAllowed");
  for (const change of [{sourceId: undefined}, {sourceId: "old"}, {category: "adult"}, {category: undefined}]) {
    assert.equal((await w.send(options, {...drop, ...change})).error, "categoryChanged");
  }
  assert.equal(w.data.feeds.size, 2);
  assert.ok((await w.send(options, drop)).ok);
  assert.deepEqual([...w.data.feeds.keys()], ["local"]);
  assert.equal(w.data.feeds.get("local").rules[0].condition.requestDomains[0], "shared.test");
  assert.ok((await w.send(options, add)).ok);
  assert.equal((await w.send(options, drop)).error, "categoryChanged");
  assert.equal(w.data.feeds.size, 2);
});

test("manual subscriptions keep their rules when a concurrent category import uses the same URL", async () => {
  const w = worker();
  const url = gamblingUrl, name = "topic";
  const first = {...options, documentId: "first-options"};
  const second = {...options, documentId: "second-options"};
  const {token} = await w.send(first, {type: "beginImport", name, url});
  const result = await w.send(second, {...importList("manual", "mine.test"), source: {type: "https", url}});
  const added = {...importList(name, "other.test"), source: categorySource};
  assert.equal((await w.send(first, {...added, importToken: token})).error, "invalidList");
  assert.equal((await w.send(first, added)).error, "categoryChanged");
  const {id: sourceId, category, viaCategory} = result.refresh.manual;
  assert.equal(category, "gambling");
  assert.equal(viaCategory, false);
  const drop = {...removeList("manual"), sourceId};
  assert.equal((await w.send(first, {...drop, category})).error, "categoryChanged");
  assert.deepEqual([...w.data.feeds.keys()], ["manual"]);
  assert.equal(w.data.feeds.get("manual").rules[0].condition.requestDomains[0], "mine.test");
  assert.ok((await w.send(second, drop)).ok);
});

test("category refresh preserves ownership and last good rules, while restored URLs need manual removal", async () => {
  const w = worker();
  const add = {...importList("topic", "old.test"), source: categorySource};
  const start = await w.send(options, add);
  const topic = () => w.data.feeds.get("topic");
  const check = async text => {
    topic().entry.source.lastChecked = 0;
    w.useTransport(async () => ({text}));
    await w.refresh();
    assert.equal(topic().entry.source.id, start.refresh.topic.id);
    assert.equal((await w.send(options, catalog)).refresh.topic.viaCategory, true);
  };
  await check("new.test");
  await check("! empty");
  assert.equal(topic().entry.source.status, "error");
  assert.equal(topic().rules[0].condition.requestDomains[0], "new.test");
  const token = webcrypto.randomUUID();
  assert.ok((await w.send(options, {type: "exportBackup", token})).ok);
  assert.ok((await w.send(options, {type: "restoreBackup", token})).ok);
  const {id: sourceId, category, viaCategory} = (await w.send(options, catalog)).refresh.topic;
  assert.equal(category, "gambling");
  assert.equal(viaCategory, false);
  const drop = {...removeList("topic"), sourceId};
  assert.equal((await w.send(options, {...drop, category})).error, "categoryChanged");
  assert.ok((await w.send(options, drop)).ok);
  assert.equal(w.data.feeds.size, 0);
});

test("dashboard samples imported rule IDs and scope without disclosing rule data", async () => {
  const w = worker();
  const api = w.chrome.declarativeNetRequest;
  await w.send(options, patch({enabled: true}));
  const request = async () => (await w.send(dashboard, requestDashboard)).snapshot;
  assert.deepEqual((await request()).sample, {expected: 0, found: null});
  for (let i = 0; i < 5; i++) {
    const source = i === 0 ? {type: "https", url: gamblingUrl} : undefined;
    assert.ok((await w.send(options, {...importList("feed" + i, "private" + i + ".example"), source})).ok);
  }
  const ids = [...w.data.feeds.values()].flatMap(({entry}) => entry.ids).sort((a, b) => a - b);
  const read = api.getDynamicRules;
  let observed;
  api.getDynamicRules = filter => {
    observed = filter.ruleIds;
    return read(filter);
  };
  const full = await request();
  assert.deepEqual(full.sample, {expected: 3, found: 3});
  assert.deepEqual([...observed], [ids[0], ids[2], ids[4]]);
  assert.equal(full.lists.categories, 1);
  assert.doesNotMatch(JSON.stringify(full), /private|example|gambling|requestDomains/);
  api.getDynamicRules = async filter => {
    const [a, b, c] = await read(filter);
    return [{...a, priority: 1}, {...b, action: {type: "allow"}}, {...c, condition: {resourceTypes: ["image"]}}];
  };
  assert.deepEqual((await request()).sample, {expected: 3, found: 0});
  api.getDynamicRules = async filter => (await read(filter)).slice(1);
  assert.deepEqual((await request()).sample, {expected: 3, found: 2});
  api.getDynamicRules = async () => { throw new Error("Unavailable"); };
  assert.deepEqual((await request()).sample, {expected: 3, found: null});
  api.getDynamicRules = read;
  await w.send(options, patch({enabled: false}));
  assert.deepEqual((await request()).sample, {expected: 0, found: null});
});

test("dashboard skips sampled lists with unknown or large exclusions", async () => {
  const w = worker();
  await w.send(options, patch({enabled: true}));
  assert.ok((await w.send(options, importList("large", "a.example"))).ok);
  for (const exceptions of [undefined, 4097]) {
    w.data.feeds.get("large").entry.summary.exceptions = exceptions;
    const run = worker(w.data);
    await run.send(options, {type: "getSettings"});
    let reads = 0;
    run.chrome.declarativeNetRequest.getDynamicRules = async () => { reads++; return []; };
    assert.deepEqual((await run.send(dashboard, requestDashboard)).snapshot.sample, {expected: 1, found: null});
    assert.equal(reads, 0);
  }
});

test("dashboard reads outside the policy queue and discards a sample during a concurrent commit", async () => {
  const w = worker();
  await w.send(options, patch({enabled: true}));
  assert.ok((await w.send(options, importList("one", "a.example"))).ok);
  const started = Promise.withResolvers(), reading = Promise.withResolvers();
  const writing = Promise.withResolvers(), saved = Promise.withResolvers();
  const api = w.chrome.declarativeNetRequest;
  const read = api.getDynamicRules, save = w.chrome.storage.local.set;
  api.getDynamicRules = async filter => {
    started.resolve();
    await reading.promise;
    return read(filter);
  };
  w.chrome.storage.local.set = async value => {
    writing.resolve();
    await saved.promise;
    return save(value);
  };
  const sample = w.send(dashboard, requestDashboard);
  await started.promise;
  const off = w.send(options, patch({enabled: false}));
  await writing.promise;
  reading.resolve();
  await new Promise(resolve => setImmediate(resolve));
  saved.resolve();
  assert.equal((await off).ok, true);
  assert.deepEqual((await sample).snapshot.sample, {expected: 1, found: null});
});

const previewTab = {...options, tab: {id: 8, incognito: false}};
const previewMessage = address => ({type: "previewNavigation", address});

test("navigation previews accept only bounded HTTP addresses from a regular top-level options page", async () => {
  const {send, chrome, counts} = worker(undefined, true);
  const request = previewMessage("example.test");
  const denied = {ok: false, error: "notAllowed"};
  for (const sender of [website, popup, {...options, tab: undefined}, dashboard, {...previewTab, id: "other"}, {...previewTab, origin: "null"},
    {...previewTab, frameId: 1}, {...previewTab, frameId: undefined}, {...previewTab, url: options.url + "#extra"},
    {...previewTab, url: options.url + "?debug"}, {...previewTab, tab: {id: -1, incognito: false}},
    {...previewTab, tab: {id: 7}}, {...previewTab, tab: {id: 9, incognito: true}}]) {
    assert.deepEqual(await send(sender, request), denied);
  }
  assert.deepEqual(await send(previewTab, {...request, detail: true}), denied);
  for (const address of [null, 1, [], {}, "", "a b.test", "file:///test", "//app.test", "https:///app.test",
    "https://@app.test/", "http://name:secret@host.test/", "https://app.test./", "https://bad\\path.test",
    "ht\ttps://example.test", "http://example.test:70000", "https://%61.test", "http://127.1", "127.1",
    "https://app.test/" + "x".repeat(2048), "https://a.test/" + "é".repeat(350)]) {
    assert.deepEqual(await send(previewTab, previewMessage(address)), {ok: false, error: "invalidUrl"});
  }
  chrome.extension = {inIncognitoContext: true};
  assert.deepEqual(await send(previewTab, request), denied);
  assert.equal(counts.payloadReads, 0);
});

test("direct navigation previews respect manual priority and never inherit a link mode or an initiating tab", async () => {
  for (const origin of [undefined, "moz-extension://0d7b1375-1732-4c93-a217-c59ea17e2252"]) {
    const w = worker(undefined, true, origin);
    const sender = origin ? {...previewTab, origin, id: w.chrome.runtime.id, url: origin + "/options.html"} : previewTab;
    const run = address => w.send(sender, previewMessage(address));
    assert.deepEqual(await run("BÜCHER.test"), {ok: true, host: "xn--bcher-kva.test", decision: "off", evidence: []});
    assert.equal((await run("http://[::1]:8000/")).host, "[::1]");
    assert.equal(w.counts.rules, 0);
    assert.ok((await w.send(sender, patch({enabled: true, mode: "all", blocklist: ["deny.list.test"],
      allowlist: ["list.test", "allowed.test"], pausedSites: ["list.test"]}))).ok);
    assert.ok((await w.send(sender, importList("local.txt", "list.test\nallowed.test"))).ok);
    const before = w.counts.payloadReads;
    for (const [host, decision, kind, ruleId, domain] of [
      ["sub.deny.list.test", "blocked", "manual", 3, "deny.list.test"],
      ["ok.list.test", "paused", "paused", 5, "list.test"],
      ["a.allowed.test", "allowed", "allowed", 2, "allowed.test"]]) {
      assert.deepEqual(await run(host), {ok: true, host, decision, evidence: [{kind, ruleId, domain}]});
    }
    assert.equal(w.counts.payloadReads, before);
    for (const host of ["clean.test", "doubleclick.net", "flffetre.net"]) {
      assert.deepEqual(await run("https://" + host + "/_x/"), {ok: true, host, decision: "unmatched", evidence: []});
    }
    assert.deepEqual((await run("https://www.youtube.com/pagead/")).evidence, [{kind: "builtin", ruleId: 54}]);
    assert.deepEqual((await run("github.com.account.test")).evidence, [{kind: "embeddedBrand", ruleId: 56, domain: "github.com"}]);
    assert.deepEqual((await run("g\u043eogle.com")).evidence, [{kind: "lookalike", ruleId: 57, domain: "google.com"}]);
    assert.ok((await w.send(sender, patch({mode: "external", blockDeceptive: false, blockResources: false}))).ok);
    assert.equal((await run("github.com.account.test")).decision, "unmatched");
    assert.equal((await run("https://www.youtube.com/pagead/")).decision, "unmatched");
  }
});

test("navigation previews reuse the list index without revealing personal source names, URL details or identifiers", async () => {
  const w = worker(undefined, true);
  await w.send(options, patch({enabled: true}));
  const listed = "sub.deny.test";
  const publicSource = {type: "https", url: "https://hole.cert.pl/domains/v2/domains.txt"};
  for (const [name, text, source] of [
    ["private-file.txt", fixture],
    ["hidden", "deny.test", {type: "https", url: "https://private.test/feed?token=hidden"}],
    ["category", "deny.test", publicSource],
    ["preset", "deny.test", {type: "https", url: "https://big.oisd.nl/"}]
  ]) assert.ok((await w.send(options, {...importList(name, text), source})).ok);
  w.data.feeds.get("preset").entry.source.restored = true;
  const run = address => w.send(previewTab, previewMessage(address));
  const before = {...w.counts};
  const saved = structuredClone(w.data);
  const response = await run(listed);
  assert.equal(response.decision, "blocked");
  assert.deepEqual(response.evidence, [
    {kind: "list", ruleId: 100, domain: "deny.test"},
    {kind: "list", ruleId: 102, domain: "deny.test"},
    {kind: "list", ruleId: 103, domain: "deny.test", source: "CERT Polska Warning List"},
    {kind: "list", ruleId: 104, domain: "deny.test", restored: true}
  ]);
  assert.equal((await run("except.deny.test")).evidence.length, 3);
  assert.deepEqual((await run("https://url.test/Path?query=1")).evidence, [{kind: "list", ruleId: 101, exact: true}]);
  assert.equal((await run("https://url.test/path?query=1")).decision, "unmatched");
  assert.equal(w.counts.payloadReads, before.payloadReads + 1);
  assert.equal(w.counts.rules, before.rules);
  assert.deepEqual(structuredClone(w.data), saved);
});

test("a navigation preview bounds overlapping evidence and discards results on read failure or a concurrent change", async () => {
  const w = worker(undefined, true);
  const run = () => w.send(previewTab, previewMessage("shared.test"));
  await w.send(options, patch({enabled: true}));
  for (let i = 0; i < 10; i++) assert.ok((await w.send(options, importList("feed" + i, "shared.test"))).ok);
  const first = w.data.feeds.get("feed0"), rules = first.rules;
  const failed = {ok: false, error: "unavailable"};
  Object.defineProperty(first, "rules", {configurable: true, get() { throw new Error("private filename"); }});
  assert.deepEqual(await run(), failed);
  let update;
  Object.defineProperty(first, "rules", {configurable: true, get() {
    update = w.send(options, patch({enabled: false}));
    return rules;
  }});
  assert.deepEqual(await run(), failed);
  assert.ok((await update).ok);
  Object.defineProperty(first, "rules", {value: rules});
  assert.equal((await run()).decision, "off");
  await w.send(options, patch({enabled: true}));
  const many = await run();
  assert.equal(many.decision, "blocked");
  assert.equal(many.evidence.length, 8);
  assert.equal(many.truncated, true);
});

test("native pattern checks use the engine's case flags, bounded batches and no browsing data", async () => {
  for (const origin of [undefined, "moz-extension://56789adc-3021-4119-afa6-84eacfe074cf"]) {
    const w = worker(undefined, true, origin);
    const sender = origin ? {...options, id: w.chrome.runtime.id, origin, url: origin + "/options.html"} : options;
    const calls = [];
    let active = 0, peak = 0;
    w.chrome.declarativeNetRequest.isRegexSupported = async query => {
      calls.push(structuredClone(query));
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setImmediate(resolve));
      active--;
      return {isSupported: true};
    };
    const update = settings => w.send(sender, patch(settings));
    assert.ok((await update({mode: "external", blocklist: ["private.test"]})).ok);
    assert.equal(calls.length, 0);
    assert.ok((await update({enabled: true})).ok);
    assert.ok(peak > 1 && peak <= 8);
    const expected = new Set();
    for (const {condition} of [...w.data.rules, ...w.data.sessionRules]) {
      if (condition.regexFilter) expected.add(JSON.stringify({regex: condition.regexFilter,
        isCaseSensitive: !!condition.isUrlFilterCaseSensitive, requireCapturing: false}));
    }
    assert.equal(calls.length, expected.size);
    assert.deepEqual(new Set(calls.map(call => JSON.stringify(call))), expected);
    assert.equal(calls.some(call => call.regex.startsWith("^(?!")), !!origin);
    assert.ok((await update({theme: "dark", language: "fr"})).ok);
    assert.ok((await update({mode: "all", blocklist: ["other.test"]})).ok);
    assert.ok((await w.send(sender, importList("Local", "https://private.test/path?token=private"))).ok);
    assert.ok((await update({enabled: false})).ok);
    assert.ok((await update({enabled: true})).ok);
    assert.equal(calls.length, expected.size);
    assert.ok(!JSON.stringify(calls).includes("private"));
  }
});

test("a failed native check preserves session and durable rules before reading or rescoping a feed", async () => {
  const w = worker(undefined, true);
  await w.send(options, patch({enabled: true, mode: "external", blockResources: false, blockDeceptive: false}));
  assert.ok((await w.send(options, importList("Saved", "retained.test"))).ok);
  const saved = structuredClone(w.data);
  const before = {...w.counts};
  const change = patch({blockResources: true, mode: "listed"});
  const dnr = w.chrome.declarativeNetRequest;
  for (const check of [() => ({isSupported: false, reason: "memoryLimitExceeded"}), () => ({}),
    () => { throw new Error("private diagnostic"); }]) {
    dnr.isRegexSupported = check;
    assert.deepEqual(await w.send(options, change), {ok: false, error: "unsupportedRule"});
    assert.deepEqual(structuredClone(w.data), saved);
    assert.deepEqual(w.counts, before);
  }
  dnr.isRegexSupported = async () => ({isSupported: true});
  assert.ok((await w.send(options, change)).ok);
  assert.ok(w.data.rules.some(rule => rule.id === 50));
});

test("a refused static migration leaves the dynamic generation in place and can be retried", async () => {
  const first = worker(undefined, true);
  assert.ok((await first.send(options, patch({enabled: true, mode: "listed"}))).ok);
  const saved = structuredClone(first.data);
  const w = worker(first.data, true);
  const dnr = w.chrome.declarativeNetRequest;
  delete dnr.MAX_NUMBER_OF_DYNAMIC_RULES;
  dnr.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES = 5000;
  let transitions = 0;
  const enable = dnr.updateEnabledRulesets;
  dnr.updateEnabledRulesets = async change => { transitions++; await enable(change); };
  dnr.isRegexSupported = async query => ({isSupported: !query.regex.includes("initplayback")});
  assert.deepEqual((await w.send(options, get)).settings, saved.local.settings);
  assert.deepEqual(structuredClone(w.data), saved);
  assert.equal(w.counts.rules + transitions, 0);
  assert.equal((await w.send(website, get)).settings.enabled, true);
  const allowStatic = dnr.updateEnabledRulesets;
  dnr.updateEnabledRulesets = async () => { transitions++; throw new Error("Static rules unavailable"); };
  w.failures.local = true;
  assert.equal((await w.send(popup, patch({enabled: false}))).error, "storageError");
  assert.deepEqual(w.data.rules, saved.rules);
  assert.equal(w.data.local.settings.enabled, true);
  const token = "b9c9ad66-0df1-48d0-bfe5-fec3a4edf905";
  const backup = worker(undefined, true);
  await backup.send(options, patch({enabled: false, mode: "listed"}));
  assert.ok((await backup.send(options, {type: "exportBackup", token})).ok);
  w.data.transfer = backup.data.transfer;
  w.failures.store = true;
  assert.equal((await w.send(options, {type: "restoreBackup", token})).error, "storageError");
  assert.deepEqual(w.data.rules, saved.rules);
  assert.deepEqual(w.data.local.settings, saved.local.settings);
  assert.equal(w.data.rollback, undefined);
  assert.equal(transitions, 0);
  dnr.updateEnabledRulesets = allowStatic;
  assert.equal((await w.send(popup, patch({enabled: false}))).ok, true);
  assert.equal(w.data.rules.length, 0);
  assert.equal((await w.send(popup, patch({enabled: true}))).error, "unsupportedRule");
  assert.equal(w.data.local.settings.enabled, false);
  dnr.isRegexSupported = async () => ({isSupported: true});
  assert.ok((await w.send(options, patch({enabled: true}))).ok);
  assert.equal(transitions, 1);
  assert.equal(w.data.staticAds, true);
  assert.ok(!w.data.rules.some(rule => rule.id === 50));
});

test("restore preflight runs before the journal and storage rollback needs no second probe", async () => {
  const token = "b9c9ad66-0df1-48d0-bfe5-fec3a4edf903";
  const backup = worker(undefined, true);
  await backup.send(options, patch({enabled: true, mode: "external", blocklist: ["blocked.test"]}));
  assert.ok((await backup.send(options, {type: "exportBackup", token})).ok);
  const w = worker(undefined, true);
  await w.send(options, patch({enabled: true, mode: "listed", blockResources: false, blockDeceptive: false,
    blockWebSockets: true, blocklist: ["original.test"]}));
  assert.ok((await w.send(options, importList("Previous", "saved.test"))).ok);
  const prior = structuredClone(w.data);
  const writes = w.counts.rules;
  const restore = async () => {
    w.data.transfer = backup.data.transfer;
    return w.send(options, {type: "restoreBackup", token});
  };
  const dnr = w.chrome.declarativeNetRequest;
  dnr.isRegexSupported = async () => ({isSupported: false});
  assert.deepEqual(await restore(), {ok: false, error: "unsupportedRule"});
  assert.deepEqual(structuredClone(w.data), prior);
  assert.equal(w.counts.rules, writes);
  dnr.isRegexSupported = async query => ({isSupported: !query.regex.includes("wss?")});
  w.failures.store = true;
  assert.equal((await restore()).error, "storageError");
  assert.deepEqual(w.data.local.settings, prior.local.settings);
  assert.deepEqual([...w.data.rules].sort((a, b) => a.id - b.id), prior.rules.sort((a, b) => a.id - b.id));
  assert.deepEqual(structuredClone(w.data.feeds), prior.feeds);
  assert.equal(w.data.rollback, undefined);
});

test("site levels keep link modes, frame isolation, security switches and native rules intact", async () => {
  const w = popupReloadFixture();
  const target = w.toggle(true).target;
  const change = {type: "setSiteLevel", target, expectedPause: null, level: "essential", expectedLevel: "balanced"};
  const page = {...website, tab: w.tab, url: target.url, origin: "https://mail.test"};
  w.tab.incognito = false;
  await w.send(options, patch({enabled: true, mode: "external", blockUnsafePasswords: true}));
  const counts = {...w.counts};
  assert.equal((await w.send(popup, change)).ok, true);
  assert.deepEqual(w.data.local.settings.siteLevels, ["mail.test essential"]);
  assert.equal(w.counts.rules, counts.rules);
  assert.equal(w.counts.builds, counts.builds);
  assert.equal(w.counts.payloadReads, counts.payloadReads);
  for (const sender of [page, {...website, frameId: 2, tab: w.tab}]) {
    const {settings} = await w.send(sender, get);
    assert.equal(settings.filterLevel, "essential");
    assert.equal(settings.cosmeticFiltering, false);
    assert.equal(settings.blockResources, true);
    assert.equal(settings.mode, "external");
    assert.equal(settings.blockUnsafePasswords, true);
    assert.equal(Object.hasOwn(settings, "siteLevels"), false);
  }
  for (const sender of [website, localPage("news.mail.test")]) {
    const {settings} = await w.send(sender, get);
    assert.equal(settings.filterLevel, "balanced");
    assert.equal(settings.cosmeticFiltering, true);
    assert.equal(Object.hasOwn(settings, "siteLevels"), false);
  }
  assert.equal((await w.send(popup, change)).error, "siteChanged");
  const upgrade = {...change, expectedLevel: "essential", level: "enhanced"};
  w.failures.local = true;
  assert.equal((await w.send(popup, upgrade)).ok, false);
  assert.equal((await w.send(page, get)).settings.filterLevel, "essential");
  assert.equal((await w.send(popup, upgrade)).ok, true);
  assert.equal((await w.send(page, get)).settings.filterLevel, "enhanced");
  const pause = {...change, expectedLevel: "enhanced", level: "pause"};
  assert.equal((await w.send(popup, pause)).ok, true);
  assert.equal((await w.send(page, get)).settings.enabled, false);
  assert.equal((await w.send(popup, {...pause, expectedPause: "mail.test", level: "balanced"})).ok, true);
  assert.equal(Object.hasOwn(w.data.local.settings, "siteLevels"), false);
  assert.deepEqual(w.data.local.settings.pausedSites, []);
});

test("site controls require the trusted active toolbar, regular current document and known choices", async () => {
  const w = popupReloadFixture();
  w.tab.incognito = false;
  await w.send(options, patch({enabled: true, blocklist: ["mail.test"]}));
  const target = w.toggle(true).target;
  const level = {type: "setSiteLevel", target, expectedPause: null, expectedLevel: "balanced", level: "enhanced"};
  const inspect = {type: "getSiteDiagnostics", target};
  assert.equal((await w.send(options, patch({siteLevels: ["mail.test essential"]}))).error, "notAllowed");
  assert.equal((await w.send(popup, level)).error, "siteBlocked");
  for (const value of ["__proto__", "off", "ENHANCED", null, []]) {
    assert.equal((await w.send(popup, {...level, level: value})).error, "notAllowed");
  }
  for (const request of [level, inspect]) {
    for (const source of [options, website, {...popup, tab: w.tab}, {...popup, id: "another-extension"}]) {
      assert.equal((await w.send(source, request)).error, "notAllowed");
    }
    w.tab.incognito = true;
    assert.equal((await w.send(popup, request)).ok, false);
    w.tab.incognito = false;
    w.tab.active = false;
    assert.equal((await w.send(popup, request)).ok, false);
    w.tab.active = true;
    assert.equal((await w.send(popup, {...request, target: {...target, url: target.url + "?other"}})).ok, false);
  }
  assert.equal(Object.hasOwn(w.data.local.settings, "siteLevels"), false);
  assert.equal(w.reloads.length, 0);
});

test("tab diagnostics omit URLs, file names, private data, stale documents and stale list IDs", async () => {
  const w = popupReloadFixture(undefined, true);
  const target = w.toggle(true).target;
  const read = () => w.send(popup, {type: "getSiteDiagnostics", target});
  w.tab.incognito = false;
  w.chrome.tabs.get = async () => w.tab;
  w.document.sample = {hidden: 2, enhanced: 1, limited: false, text: "private-page"};
  await w.send(options, importList("private-feed", "example.test"));
  await w.send(options, patch({enabled: true, mode: "listed"}));
  function observe(host, extra = {}) {
    w.chrome.webRequest.onErrorOccurred.emit({error: "net::ERR_BLOCKED_BY_CLIENT", tabId: w.tab.id,
      type: "image", method: "GET", frameId: 0, documentId: w.document.id, initiator: "https://mail.test",
      url: "https://" + host + "/pixel?token=private", ...extra});
  }
  observe("script.hotjar.com");
  observe("script.hotjar.com", {incognito: true});
  observe("script.hotjar.com", {documentId: "other"});
  observe("doubleclick.net");
  observe("example.test");
  await new Promise(resolve => setImmediate(resolve));
  const result = await read();
  assert.equal(result.network, true);
  assert.deepEqual(result.cosmetic, {hidden: 2, enhanced: 1, limited: false});
  assert.deepEqual(result.rows.map(row => [row.kind, row.count]), [["tracker", 1], ["ad", 1], ["imported", 1]]);
  assert.ok(result.rows.every(row => Number.isInteger(row.id)));
  assert.doesNotMatch(JSON.stringify(result), /private|example|https|hotjar|doubleclick|documentId/);
  await w.send(options, removeList("private-feed"));
  assert.deepEqual((await read()).rows, []);
  w.document.sample = {hidden: 101, enhanced: -1};
  observe("doubleclick.net");
  w.chrome.tabs.onUpdated.emit(w.tab.id, {status: "loading"});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual((await read()).rows, []);
  assert.equal((await read()).cosmetic, null);
});

test("the diagnostic attributes one observation to a single rule and separates other public matches and gestures", async () => {
  const w = popupReloadFixture(undefined, true);
  const read = () => w.send(popup, {type: "getSiteDiagnostics", target: w.toggle(true).target});
  w.tab.incognito = false;
  w.chrome.tabs.get = async () => w.tab;
  w.document.interactions = {counts: {siteAd: 0, deceptive: 0, unsafePassword: 2, domainBlocked: 0,
    passwordDestination: 1, blocklist: 0, mode: 0, other: 0, privateField: 17}, limited: false};
  for (const source of [categorySource, phishingSource, undefined]) {
    const item = importList(source?.category || "private-name", "shared.test");
    assert.ok((await w.send(options, {...item, source})).ok);
  }
  assert.ok((await w.send(options, patch({enabled: true, mode: "listed", blocklist: ["manual.test"],
    restrictScriptSources: true, scriptProfiles: ["mail.test"]}))).ok);
  function observe(host, extra) {
    w.chrome.webRequest.onErrorOccurred.emit({error: "net::ERR_BLOCKED_BY_CLIENT", tabId: w.tab.id,
      type: "image", method: "GET", frameId: 0, documentId: w.document.id, initiator: "https://mail.test",
      url: "https://" + host + "/pixel", ...extra});
  }
  observe("shared.test");
  observe("manual.test");
  observe("other.test", {type: "script"});
  observe("shared.test", {frameId: 2, parentFrameId: 1, documentId: "nested"});
  await new Promise(resolve => setImmediate(resolve));
  const result = await read();
  assert.equal(result.limited, true);
  assert.deepEqual(result.rows.map(row => [row.kind, row.count]), [["imported", 1], ["manual", 1], ["scripts", 1]]);
  assert.deepEqual([result.rows[0].source, ...result.related].sort(), ["CERT Polska Warning List", "StevenBlack Gambling"]);
  assert.deepEqual(result.interactions, {counts: {unsafePassword: 2, passwordDestination: 1}, limited: false});
  assert.doesNotMatch(JSON.stringify(result), /private|shared\.test|manual\.test|nested|https:/);
  w.document.interactions.counts.deceptive = 10001;
  assert.equal((await read()).interactions, null);
});

test("pending observations mark a report as partial and never recreate a closed tab's badge", async () => {
  const w = popupReloadFixture(undefined, true);
  w.tab.incognito = false;
  await w.send(options, patch({enabled: true, mode: "listed"}));
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  w.chrome.tabs.get = async () => { started.resolve(); return resume.promise; };
  for (const host of ["script.hotjar.com", "doubleclick.net"]) {
    w.chrome.webRequest.onErrorOccurred.emit({error: "net::ERR_BLOCKED_BY_CLIENT", tabId: w.tab.id,
      type: "image", method: "GET", frameId: 0, documentId: w.document.id, initiator: "https://mail.test",
      url: "https://" + host + "/sample"});
  }
  await started.promise;
  const read = () => w.send(popup, {type: "getSiteDiagnostics", target: w.toggle(true).target});
  assert.equal((await read()).limited, true);
  w.chrome.tabs.onRemoved.emit(w.tab.id);
  await w.send(options, get);
  resume.resolve(w.tab);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await w.send(popup, {type: "getBlockCount", tabId: w.tab.id})).count, 0);
  assert.equal(w.data.session["badge." + w.tab.id], undefined);
  assert.deepEqual((await read()).rows, []);
});

test("the first congested observation queue marks both sampled and entirely dropped tabs as partial", async () => {
  const w = popupReloadFixture(undefined, true);
  w.tab.incognito = false;
  w.chrome.tabs.get = async id => ({id, incognito: false});
  await w.send(options, patch({enabled: true, mode: "listed"}));
  const read = () => w.send(popup, {type: "getSiteDiagnostics", target: {...w.toggle(true).target, tabId: w.tab.id}});
  for (let i = 0; i < 141; i++) {
    w.chrome.webRequest.onErrorOccurred.emit({error: "net::ERR_BLOCKED_BY_CLIENT", tabId: i === 140 ? 9 : 8,
      type: "image", method: "GET", frameId: 0, documentId: w.document.id, initiator: "https://mail.test",
      url: "https://www.youtube.com/pagead/pixel?id=" + i});
  }
  await new Promise(resolve => setImmediate(resolve));
  const result = await read();
  assert.ok(result.rows[0].count > 0 && result.rows[0].count < 140);
  assert.equal(result.limited, true);
  w.tab.id = 9;
  assert.equal((await read()).limited, true);
  w.chrome.tabs.onUpdated.emit(9, {status: "loading"});
  assert.equal((await read()).limited, false);
});

test("a sleeping renderer cannot hold up an unrelated settings read during a level change", async () => {
  const w = popupReloadFixture();
  w.tab.incognito = false;
  await w.send(options, patch({enabled: true}));
  const request = {type: "setSiteLevel", target: w.toggle(true).target,
    expectedPause: null, level: "enhanced", expectedLevel: "balanced"};
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const execute = w.chrome.scripting.executeScript;
  w.chrome.scripting.executeScript = async script => {
    if (script.target.documentIds) {
      started.resolve();
      await resume.promise;
    }
    return execute(script);
  };
  const pending = w.send(popup, request);
  await started.promise;
  try {
    const read = w.send(website, get);
    const result = await Promise.race([read, new Promise(resolve => setImmediate(resolve))]);
    assert.ok(result?.ok);
  } finally {
    w.document.id = "replacement";
    resume.resolve();
  }
  assert.equal((await pending).error, "siteChanged");
  assert.equal(w.data.local.settings.siteLevels, undefined);
});

test("cold preflight refuses a previous generation that differs from the requested rules", async () => {
  const first = worker(undefined, true);
  await first.send(options, patch({enabled: true, mode: "listed"}));
  first.data.rules = first.data.rules.filter(rule => rule.id !== 50);
  const saved = structuredClone(first.data);
  const w = worker(first.data, true);
  const dnr = w.chrome.declarativeNetRequest;
  delete dnr.MAX_NUMBER_OF_DYNAMIC_RULES;
  dnr.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES = 5000;
  dnr.isRegexSupported = async () => ({isSupported: false});
  assert.equal((await w.send(popup, get)).error, "unsupportedRule");
  assert.deepEqual(w.data, saved);
});

test("cold recovery restores the old dynamic rules before retrying a failed preference write", async () => {
  const prior = worker(undefined, true);
  await prior.send(options, patch({enabled: true, mode: "listed"}));
  const saved = prior.data.local.settings;
  const journal = {...saved, dynamicAds: true};
  const w = worker({local: {settings: {...saved, enabled: false}}, rules: [], session: {}, rollback: journal}, true);
  const dnr = w.chrome.declarativeNetRequest;
  delete dnr.MAX_NUMBER_OF_DYNAMIC_RULES;
  dnr.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES = 5000;
  dnr.updateEnabledRulesets = async () => { throw new Error("Static rules unavailable"); };
  w.failures.local = true;
  assert.equal((await w.send(options, get)).error, "storageError");
  assert.deepEqual(w.data.rules, prior.data.rules);
  assert.deepEqual(w.data.rollback, journal);
  assert.deepEqual((await w.send(options, get)).settings, saved);
  assert.deepEqual(w.data.local.settings, saved);
  assert.equal(w.data.rollback, undefined);
});
