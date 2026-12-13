"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {webcrypto} = require("node:crypto");

function setup(firefox = false) {
  const origin = firefox ? "moz-extension://a18a027a-6892-4de0-ac2e-6cc3260bc90a" :
    "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
  const start = "https://reader.test/mail?source=private";
  const dest = "https://paypal.com.login.test/account?code=private#section";
  const source = {topLevelWebDocument: true, incognito: false, tabId: 7, documentId: "first", webUrl: start};
  const tab = {id: 7, windowId: 3, incognito: false, url: start, status: "complete"};
  const saved = {}, rules = new Map(), timers = new Map(), events = [];
  let seq = 0, now = 10000;
  const pending = new Map();
  const event = (listeners = new Map()) => {
    if (listeners !== pending) events.push(listeners);
    return {
      addListener: (listener, filter) => listeners.set(listener, filter),
      removeListener: listener => listeners.delete(listener)
    };
  };
  const chrome = {
    runtime: {id: firefox ? "netwarden@example.test" : new URL(origin).hostname, getURL: path => origin + "/" + path},
    alarms: {create: async () => {}, clear: async () => {}},
    tabs: {get: async () => ({...tab}), query: async query => {
      assert.deepEqual(structuredClone(query), {active: true, lastFocusedWindow: true, windowId: 3});
      return [{...tab}];
    }, update: async (_id, {url}) => { tab.url = url; }},
    scripting: {executeScript: async () => [{frameId: 0, documentId: "first", result: tab.url}]},
    storage: {session: {get: async key => ({[key]: structuredClone(saved[key])}),
      set: async value => Object.assign(saved, structuredClone(value)), remove: async key => { delete saved[key]; }}},
    declarativeNetRequest: {
      getSessionRules: async ({ruleIds}) => [...rules.values()].filter(rule => ruleIds.includes(rule.id)),
      updateSessionRules: async ({addRules, removeRuleIds}) => {
        for (const id of removeRuleIds) rules.delete(id);
        for (const rule of addRules) rules.set(rule.id, structuredClone(rule));
      }
    },
    webRequest: {onHeadersReceived: event(), onCompleted: event(), onErrorOccurred: event(), onBeforeRequest: event(pending)}
  };
  const feeds = [], context = vm.createContext({chrome, URL, NetwardenFirefox: firefox, crypto: webcrypto, Date: {now: () => now},
    setTimeout: (fn, delay) => { const id = ++seq; timers.set(id, {fn, delay}); return id; },
    clearTimeout: id => timers.delete(id), NetwardenImportStore: {read: async () => feeds}});
  for (const file of ["policy", "threats", "list-sources", "request-matcher", "warning-broker"]) {
    vm.runInContext(readFileSync(path.join(__dirname, "../extension", file + ".js"), "utf8"), context);
  }
  const broker = context.NetwardenWarnings;
  const current = {settings: {...context.NetwardenPolicy.defaults(), enabled: true, mode: "listed"}, catalog: {version: 1, entries: []}};
  const enqueue = fn => Promise.resolve().then(fn);
  const page = (type, token = new URL(tab.url).hash.slice(1), extra = {}) =>
    broker.page({type, historyLength: 3, ...extra}, {tabId: 7, warning: token}, current, enqueue);
  const list = (id, name, condition, url) => {
    current.catalog.entries.push({ids: [id], summary: {name}, source: url && {type: "https", url}});
    feeds.push({id, priority: 2, action: {type: "block"}, condition: {resourceTypes: ["main_frame"], ...condition}});
    current.catalog.version++;
  };
  const native = request => broker.native(broker.trackNative(request), current, () => current, enqueue);
  const settle = async () => {
    await new Promise(resolve => setImmediate(resolve));
    for (const [id, timer] of timers) {
      if (timer.delay !== broker.settleMs) continue;
      timers.delete(id);
      timer.fn();
    }
    await new Promise(resolve => setImmediate(resolve));
  };
  const review = token => broker.review({tabId: 7, windowId: 3, token}, current);
  return {catalog: context.NetwardenListSources.catalog, origin, start, dest, source, tab, saved, rules, timers, events, review,
    broker, current, enqueue, list, page, chrome, pending, native, settle,
    advance: ms => { now += ms; }, open: (target = dest) => broker.link(source, target, current)};
}

test("warnings explain only matching rules and hide the address and private source paths", async () => {
  const w = setup();
  const url = new URL(w.dest);
  w.list(101, "display", {requestDomains: ["login.test"]}, "https://feeds.test/private-path?token=private");
  w.list(102, "local.txt", {requestDomains: ["paypal.com.login.test"]});
  w.list(103, "excluded.txt", {requestDomains: ["login.test"], excludedRequestDomains: [url.hostname]});
  w.list(104, "exact.txt", {urlFilter: "|" + w.dest.split("#")[0] + "|", isUrlFilterCaseSensitive: true});
  assert.equal((await w.open()).ok, true);
  assert.equal(w.tab.url.startsWith(w.origin + "/warning.html#"), true);
  const result = await w.page("getWarning");
  assert.equal(result.canContinue, true);
  assert.deepEqual(structuredClone(result.evidence), [
    {kind: "embeddedBrand", ruleId: 56, domain: "paypal.com"},
    {kind: "list", source: "feeds.test", ruleId: 101, domain: "login.test"},
    {kind: "list", source: "local.txt", ruleId: 102, domain: url.hostname}
  ]);
  assert.doesNotMatch(JSON.stringify(result), /private|section|excluded|exact/);
  w.list(105, "another.txt", {requestDomains: ["login.test"]});
  assert.equal((await w.page("getWarning")).canContinue, false);
  assert.equal((await w.page("continueWarning")).ok, false);
  assert.equal(w.rules.size, 0);
});

test("renderer reports have no feed-membership verdict", async () => {
  const w = setup();
  w.list(108, "fixture", {requestDomains: ["listed.test"]});
  for (const host of ["listed.test", "ordinary.test"]) {
    assert.deepEqual(structuredClone(await w.open("https://" + host + "/")), {ok: false, error: "notAllowed"});
    assert.equal(w.tab.url, w.start);
    assert.equal(w.saved.navigationWarnings, undefined);
  }
});

test("a permit is exact, user-initiated from the warning, tab-bound and single-use", async () => {
  const w = setup();
  const target = new URL(w.dest.replace("account?", "a*^|b?")).href;
  assert.equal((await w.open(target)).ok, true);
  assert.equal((await w.page("continueWarning", "another-token")).ok, false);
  assert.equal((await w.page("continueWarning")).target, target);
  const [rule] = w.rules.values();
  assert.equal(rule.priority, 3);
  assert.deepEqual(rule.condition.tabIds, [7]);
  assert.deepEqual(rule.condition.initiatorDomains, [w.origin.slice(19)]);
  assert.deepEqual(rule.condition.resourceTypes, ["main_frame"]);
  assert.deepEqual(rule.condition.requestMethods, ["get"]);
  const literal = new RegExp(rule.condition.regexFilter);
  assert.ok(literal.test(target));
  assert.ok(literal.test(target.split("#")[0]));
  assert.equal(literal.test(target.replace("section", "different")), false);
  assert.equal(literal.test(target.replace("a*", "other")), false);
  assert.equal((await w.page("continueWarning")).ok, false);
  assert.equal(w.saved.navigationWarnings, undefined);
  assert.equal(w.broker.retryFailed({tabId: 7, url: target, initiator: w.origin, type: "main_frame", method: "GET"}), true);
  for (const listeners of w.events) assert.deepEqual(Array.from([...listeners.values()][0].types), ["main_frame"]);
  [...w.events[0].keys()][0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.rules.size, 0);
  assert.ok(w.events.every(listeners => listeners.size === 0));
});

test("unused and orphaned visit permits are removed without touching ordinary rules", async () => {
  const w = setup();
  assert.equal((await w.open()).ok, true);
  assert.equal((await w.page("continueWarning")).ok, true);
  const deadline = [...w.timers.values()].find(timer => timer.delay === 5000);
  assert.ok(deadline);
  deadline.fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.rules.size, 0);
  w.rules.set(80, {id: 80});
  w.rules.set(100, {id: 100});
  await w.broker.clearOrphans();
  assert.deepEqual([...w.rules.keys()], [100]);
});

test("Firefox keeps a visit permit bound to the committed tab and the internal extension hostname", async () => {
  const w = setup(true);
  w.tab.status = "loading";
  assert.equal((await w.open()).ok, false);
  w.tab.status = "complete";
  assert.equal((await w.open()).ok, true);
  w.tab.status = "loading";
  assert.equal((await w.page("continueWarning")).ok, false);
  assert.equal(w.rules.size, 0);
  w.tab.status = "complete";
  assert.equal((await w.page("continueWarning")).ok, true);
  const [rule] = w.rules.values();
  assert.deepEqual(rule.condition.initiatorDomains, [new URL(w.origin).hostname]);
  assert.deepEqual(rule.condition.tabIds, [7]);
  assert.equal(w.broker.retryFailed({tabId: 7, type: "main_frame", method: "GET", url: w.dest, initiator: w.origin}), true);
});

test("manual changes, private browsing, stale documents, credentials and expiry fail closed", async () => {
  const w = setup();
  for (const source of [{...w.source, incognito: true}, {...w.source, documentId: "previous"},
    {...w.source, webUrl: "https://different.test/"}, {...w.source, topLevelWebDocument: false}]) {
    const result = await w.broker.verifyDocument(source) && (await w.broker.link(source, w.dest, w.current)).ok;
    assert.equal(result, false);
  }
  assert.equal(w.saved.navigationWarnings, undefined);
  assert.equal((await w.open("https://user:secret@web.test/path")).ok, true);
  assert.equal((await w.page("getWarning")).canContinue, false);
  assert.equal((await w.page("continueWarning")).ok, false);
  assert.doesNotMatch(JSON.stringify(w.saved), /secret|\/path/);
  w.tab.url = w.start;
  assert.equal((await w.open()).ok, true);
  w.current.settings.blocklist = ["login.test"];
  assert.equal((await w.page("continueWarning")).ok, false);
  w.current.settings.blocklist = [];
  w.advance(300001);
  assert.equal((await w.page("getWarning")).error, "warningExpired");
  await w.broker.expire();
  assert.equal(w.saved.navigationWarnings, undefined);
});

function failure(w, extra = {}) {
  return {tabId: 7, type: "main_frame", frameId: 0, method: "GET", url: w.dest.split("#")[0], ...extra};
}

test("a new main-frame request cancels an outstanding warning even before attribution completes", async () => {
  const w = setup();
  w.tab.url = w.dest;
  const error = w.broker.trackNative(failure(w));
  const [[cancel, filter]] = w.pending;
  assert.deepEqual(structuredClone(filter), {urls: ["http://*/*", "https://*/*"], types: ["main_frame"], tabId: 7});
  cancel();
  await w.broker.native(error, w.current, () => w.current, w.enqueue);
  await w.settle();
  assert.equal(w.tab.url, w.dest);
  assert.equal(w.pending.size + w.timers.size, 0);
  assert.equal(w.saved.navigationWarnings, undefined);
});

test("cancellation during evidence, storage or the last tab check cannot replace the new page", async () => {
  for (const phase of ["evidence", "storage", "tab", "loading", "pendingUrl", "policy"]) {
    const w = setup();
    w.tab.url = w.dest;
    await w.native(failure(w));
    const [[cancel]] = w.pending;
    const store = w.chrome.storage.session;
    const write = store.set;
    let writes = 0;
    store.set = async record => {
      writes++;
      await write(record);
      if (phase === "storage") cancel();
    };
    if (phase === "evidence") store.get = async () => { cancel(); return {}; };
    const read = w.chrome.tabs.get;
    w.chrome.tabs.get = async id => {
      const tab = await read(id);
      if (writes) {
        if (phase === "tab") cancel();
        if (phase === "loading") tab.status = "loading";
        if (phase === "pendingUrl") tab.pendingUrl = w.start;
        if (phase === "policy") w.current.settings = {...w.current.settings, enabled: false};
      }
      return tab;
    };
    await w.settle();
    assert.equal(writes, phase === "evidence" ? 0 : 1, phase);
    assert.equal(w.tab.url, w.dest, phase);
    assert.equal(w.saved.navigationWarnings, undefined, phase);
    assert.equal(w.pending.size + w.timers.size + w.rules.size, 0, phase);
  }
});

test("only the latest blocked visit can show a warning and canceled timers cannot revive it", async () => {
  const w = setup();
  w.tab.url = w.dest;
  await w.native(failure(w));
  const previous = [...w.timers.values()];
  const next = w.dest.replace("account", "latest");
  w.tab.url = next;
  await w.native(failure(w, {url: next}));
  for (const timer of previous) timer.fn();
  assert.equal(w.pending.size, 1);
  await w.settle();
  assert.equal(w.saved.navigationWarnings[7].target, next);
  assert.equal(w.pending.size + w.timers.size, 0);
});

test("late callbacks cannot revive a warning after a stalled worker or a private tab lookup", async () => {
  for (const reason of ["expired", "private", "loading", "changed"]) {
    const w = setup();
    w.tab.url = w.dest;
    await w.native(failure(w));
    if (reason === "expired") w.advance(w.broker.candidateLifetime);
    if (reason === "private") w.tab.incognito = true;
    if (reason === "loading") w.broker.changed(7, {status: "loading"}, w.enqueue);
    if (reason === "changed") w.broker.changed(7, {url: w.start}, w.enqueue);
    await w.settle();
    assert.equal(w.saved.navigationWarnings, undefined, reason);
    assert.equal(w.pending.size + w.timers.size, 0, reason);
    assert.equal(w.tab.url, w.dest, reason);
  }
});

test("warning listeners are scoped, bounded and removed on expiry, closure and policy changes", async () => {
  const w = setup();
  for (const patch of [{method: "POST"}, {frameId: 1}, {type: "image"}, {incognito: true}]) {
    assert.equal(w.broker.trackNative(failure(w, patch)), undefined);
  }
  assert.equal(setup(true).broker.trackNative(failure(w)), undefined);
  for (let tabId = 0; tabId < 64; tabId++) w.broker.trackNative(failure(w, {tabId}));
  assert.equal(w.pending.size, 64);
  assert.equal(w.broker.trackNative(failure(w, {tabId: 64})), undefined);
  await w.broker.closed(7);
  assert.equal(w.pending.size, 63);
  const [expiry] = w.timers.values();
  expiry.fn();
  assert.equal(w.pending.size, 62);
  await w.broker.revokeAll();
  assert.equal(w.pending.size + w.timers.size, 0);
});

test("native blocks leave Chromium in place until review, preserve fragments and skip the failed entry", async () => {
  const w = setup();
  const request = {tabId: 7, type: "main_frame", frameId: 0, method: "GET", url: w.dest.split("#")[0]};
  await w.native({...request, method: "POST"});
  assert.equal(w.timers.size, 0);
  await w.native(request);
  assert.equal(w.tab.url, w.start);
  w.tab.url = w.dest;
  w.broker.changed(7, {status: "complete"}, w.enqueue);
  await w.settle();
  assert.equal(w.tab.url, w.dest);
  const pending = w.saved.navigationWarnings[7];
  assert.equal(pending.pending, true);
  const info = await w.review();
  assert.deepEqual(structuredClone(info), {ok: true, token: pending.token});
  assert.equal(w.tab.url, w.dest);
  assert.equal(w.rules.size, 0);
  w.advance(10000);
  assert.equal((await w.review(info.token)).ok, true);
  assert.equal(w.rules.size, 0);
  assert.equal(w.saved.navigationWarnings[7].expires, pending.expires);
  assert.notEqual(w.saved.navigationWarnings[7].token, pending.token);
  assert.equal((await w.review(info.token)).ok, false);
  assert.ok(w.tab.url.includes("/warning.html#"));
  assert.equal(w.saved.navigationWarnings[7].target, w.dest);
  assert.equal((await w.page("leaveWarning")).backSteps, -2);
  assert.equal(w.saved.navigationWarnings, undefined);
});

test("pending receipts never authorize a page message, a stale toolbar or a new document", async () => {
  for (const phase of ["forged", "expired", "different", "window", "private", "pending", "loading", "url",
    "reloaded", "manual", "allow", "disabled", "stale", "in-flight"]) {
    const w = setup();
    w.tab.url = w.dest;
    await w.native(failure(w));
    await w.settle();
    const {token} = await w.review();
    assert.ok(token);
    if (phase === "forged") {
      w.tab.url = w.origin + "/warning.html#" + token;
      for (const type of ["getWarning", "leaveWarning", "continueWarning"]) {
        assert.equal((await w.page(type, token)).ok, false);
      }
    }
    if (phase === "expired") w.advance(300001);
    if (phase === "different") w.tab.id++;
    if (phase === "window") w.tab.windowId++;
    if (phase === "private") w.tab.incognito = true;
    if (phase === "pending") w.tab.pendingUrl = w.start;
    if (phase === "loading") w.tab.status = "loading";
    if (phase === "url") w.tab.url += "-changed";
    if (phase === "reloaded") {
      w.broker.changed(7, {status: "loading"}, w.enqueue);
      await w.settle();
      assert.equal(w.saved.navigationWarnings, undefined);
    }
    if (phase === "manual") w.current.settings.blocklist = ["login.test"];
    if (phase === "allow") w.current.settings.allowlist = ["login.test"];
    if (phase === "disabled") w.current.settings.enabled = false;
    if (phase === "in-flight") {
      const store = w.chrome.storage.session;
      const save = store.set;
      store.set = async data => { await save(data); w.tab.pendingUrl = w.start; };
    }
    const before = w.tab.url;
    assert.equal((await w.review(phase === "stale" ? webcrypto.randomUUID() : token)).ok, false, phase);
    assert.equal(w.tab.url, before, phase);
    assert.equal(w.rules.size, 0, phase);
  }
});

test("review requires current list evidence and cannot turn a redacted target into a permit", async () => {
  const w = setup();
  w.list(112, "rules.txt", {requestDomains: ["login.test"]});
  w.tab.url = w.dest;
  await w.native(failure(w));
  await w.settle();
  const {token} = await w.review();
  w.current.catalog.entries.length = 0;
  assert.equal((await w.review(token)).ok, false);
  assert.equal(w.tab.url, w.dest);
  for (const address of ["https://user:secret@web.test/page", "https://paypal.com.login.test/" + "q".repeat(2050)]) {
    w.tab.url = address;
    await w.native(failure(w, {url: address}));
    await w.settle();
    assert.equal(w.saved.navigationWarnings[7].target, null);
    assert.doesNotMatch(JSON.stringify(w.saved), /secret|q{100}/);
    assert.equal((await w.review((await w.review()).token)).ok, true);
    assert.equal((await w.page("getWarning")).canContinue, false);
    assert.equal((await w.page("continueWarning")).ok, false);
    assert.equal(w.rules.size, 0);
  }
});

test("leaving one warning for another blocked visit retains the new native error", async () => {
  const w = setup();
  assert.equal((await w.open()).ok, true);
  const next = w.dest + "-another";
  await w.native({tabId: 7, type: "main_frame", frameId: 0, method: "GET", url: next});
  w.tab.url = next;
  w.tab.status = "loading";
  w.broker.changed(7, {url: next}, w.enqueue);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.saved.navigationWarnings, undefined);
  w.tab.status = "complete";
  w.broker.changed(7, {status: "complete"}, w.enqueue);
  await w.settle();
  assert.equal(w.saved.navigationWarnings[7].target, next);
  assert.equal(w.tab.url, next);
  assert.equal((await w.review((await w.review()).token)).ok, true);
  assert.equal((await w.page("getWarning")).canContinue, true);
});

test("category evidence requires an exact publisher URL and excludes restored claims", async () => {
  for (const {url, name} of Object.values(setup().catalog)) {
    const w = setup();
    const condition = {requestDomains: ["login.test"]};
    w.list(101, "display", condition, url);
    w.list(102, "custom", condition, url + "?access=fixture");
    w.list(103, "restored-label", condition, url);
    w.current.catalog.entries.at(-1).source.restored = true;
    assert.equal((await w.open()).ok, true);
    const result = await w.page("getWarning");
    const labels = result.evidence.filter(item => item.kind === "list").map(item => item.source);
    assert.equal(labels[0], name);
    assert.equal(labels[1], new URL(url).hostname);
    assert.equal(labels[2], undefined);
    assert.equal(result.evidence.find(item => item.ruleId === 103).restored, true);
    assert.doesNotMatch(JSON.stringify(result), /fixture|restored-label/);
  }
});
