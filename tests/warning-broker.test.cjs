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
  const tab = {id: 7, incognito: false, url: start, status: "complete"};
  const saved = {}, rules = new Map(), timers = new Map(), events = [];
  let seq = 0, now = 10000;
  const event = () => {
    const listeners = new Map();
    events.push(listeners);
    return {
      addListener: (listener, filter) => listeners.set(listener, filter),
      removeListener: listener => listeners.delete(listener)
    };
  };
  const chrome = {
    runtime: {id: firefox ? "netwarden@example.test" : new URL(origin).hostname, getURL: path => origin + "/" + path},
    alarms: {create: async () => {}, clear: async () => {}},
    tabs: {get: async () => ({...tab}), update: async (_id, {url}) => { tab.url = url; }},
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
    webRequest: {onHeadersReceived: event(), onCompleted: event(), onErrorOccurred: event()}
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
  return {origin, start, dest, source, tab, saved, rules, timers, events, broker, current, enqueue, list, page,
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

test("native warnings wait for the committed tab, preserve fragments and skip the failed entry", async () => {
  const w = setup();
  const request = {tabId: 7, type: "main_frame", frameId: 0, method: "GET", url: w.dest.split("#")[0]};
  await w.broker.native({...request, method: "POST"}, w.current);
  assert.equal(w.timers.size, 0);
  await w.broker.native(request, w.current);
  assert.equal(w.tab.url, w.start);
  w.tab.url = w.dest;
  w.broker.changed(7, {status: "complete"}, w.enqueue);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(w.tab.url.includes("/warning.html#"));
  assert.equal(w.saved.navigationWarnings[7].target, w.dest);
  assert.equal((await w.page("leaveWarning")).backSteps, -2);
  assert.equal(w.saved.navigationWarnings, undefined);
});

test("leaving one warning for another blocked visit retains the new native error", async () => {
  const w = setup();
  assert.equal((await w.open()).ok, true);
  const next = w.dest + "-another";
  await w.broker.native({tabId: 7, type: "main_frame", frameId: 0, method: "GET", url: next}, w.current);
  w.tab.url = next;
  w.tab.status = "loading";
  w.broker.changed(7, {url: next}, w.enqueue);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.saved.navigationWarnings, undefined);
  w.tab.status = "complete";
  w.broker.changed(7, {status: "complete"}, w.enqueue);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.saved.navigationWarnings[7].target, next);
  assert.equal((await w.page("getWarning")).canContinue, true);
});

test("category evidence requires an exact publisher URL and excludes restored claims", async () => {
  for (const variant of ["Gambling", "Porn", "Social"]) {
    const w = setup();
    const url = "https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/" +
      variant.toLowerCase() + "-only/hosts";
    const condition = {requestDomains: ["login.test"]};
    w.list(101, "display", condition, url);
    w.list(102, "custom", condition, url + "?access=fixture");
    w.list(103, "restored-label", condition, url);
    w.current.catalog.entries.at(-1).source.restored = true;
    assert.equal((await w.open()).ok, true);
    const result = await w.page("getWarning");
    const labels = result.evidence.filter(item => item.kind === "list").map(item => item.source);
    assert.equal(labels[0], "StevenBlack " + variant);
    assert.equal(labels[1], "raw.githubusercontent.com");
    assert.equal(labels[2], undefined);
    assert.equal(result.evidence.find(item => item.ruleId === 103).restored, true);
    assert.doesNotMatch(JSON.stringify(result), /fixture|restored-label/);
  }
});
