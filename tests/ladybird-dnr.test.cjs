"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(path.join(__dirname, "../ladybird/ladybird-dnr.js"), "utf8");
const staticRules = JSON.parse(readFileSync(path.join(__dirname, "../extension/legacy-ad-rules.json"), "utf8"));

function event() {
  const listeners = [];
  return {listeners, addListener(fn, filter, extra) { listeners.push({fn, filter, extra}); }};
}

function setup({native = false, session = new Map()} = {}) {
  const webRequest = {onBeforeRequest: event(), onHeadersReceived: event()};
  const chrome = {
    webRequest,
    tabs: {onRemoved: event()},
    runtime: {
      getManifest: () => ({declarative_net_request: {rule_resources: [{id: "legacy_ad_routes", enabled: false, path: "legacy-ad-rules.json"}]}}),
      getURL: name => "moz-extension://id/" + name
    },
    storage: {session: {
      async get(key) { return session.has(key) ? {[key]: structuredClone(session.get(key))} : {}; },
      async set(values) { for (const [key, value] of Object.entries(values)) session.set(key, structuredClone(value)); }
    }}
  };
  if (native) chrome.declarativeNetRequest = {native: true};
  const ctx = vm.createContext({chrome, URL, Promise, structuredClone, Proxy, Reflect,
    fetch: async url => ({ok: url.endsWith("legacy-ad-rules.json"), json: async () => structuredClone(staticRules)})});
  vm.runInContext(source, ctx, {filename: "ladybird-dnr.js"});
  const requests = ctx.NetwardenLadybirdRequests;
  const block = async details => {
    await requests?.ready();
    return requests.beforeRequest({method: "GET", tabId: 4, frameId: 0, parentFrameId: -1, ...details}).cancel === true;
  };
  return {chrome, dnr: chrome.declarativeNetRequest, requests, block, session, webRequest};
}

const rule = (id, priority, type, condition, extra = {}) => ({id, priority, action: {type, ...extra}, condition});

test("the emulation stays out of browsers with a native API", () => {
  const {dnr, requests, webRequest} = setup({native: true});
  assert.equal(dnr.native, true);
  assert.equal(requests, undefined);
  assert.equal(webRequest.onBeforeRequest.listeners.length, 0);
});

test("blocking listeners are registered for HTTP and WebSocket requests", () => {
  const {webRequest} = setup();
  const [before] = webRequest.onBeforeRequest.listeners;
  assert.deepEqual([...before.extra], ["blocking"]);
  assert.ok(before.filter.urls.includes("wss://*/*"));
  assert.deepEqual([...webRequest.onHeadersReceived.listeners[0].extra], ["blocking", "responseHeaders"]);
});

test("dynamic and session rules round-trip with ID filters, uniqueness and validation", async () => {
  const {dnr} = setup();
  const a = rule(3, 7, "block", {requestDomains: ["ads.test"], resourceTypes: ["script"]});
  const b = rule(4, 1, "allow", {regexFilter: "^https?://", resourceTypes: ["main_frame"]});
  await dnr.updateDynamicRules({addRules: [a, b]});
  assert.deepEqual(JSON.parse(JSON.stringify(await dnr.getDynamicRules({ruleIds: [3]}))), [a]);
  assert.equal((await dnr.getDynamicRules()).length, 2);
  await assert.rejects(dnr.updateDynamicRules({addRules: [a]}), /unique ID/);
  await dnr.updateDynamicRules({removeRuleIds: [3], addRules: [a]});
  await assert.rejects(dnr.updateDynamicRules({addRules: [rule(9, 1, "redirect", {})]}), /unsupported action/);
  await assert.rejects(dnr.updateDynamicRules({addRules: [rule(9, 1, "allow", {topDomains: ["a.test"]})]}), /unsupported condition/);
  await assert.rejects(dnr.updateDynamicRules({addRules: [rule(9, 1, "block", {regexFilter: "("})]}), /regular expression/);
  // A refused batch leaves the earlier rules untouched.
  assert.deepEqual((await dnr.getDynamicRules()).map(item => item.id).sort(), [3, 4]);
  await dnr.updateSessionRules({addRules: [rule(1, 1, "block", {resourceTypes: ["main_frame"]})]});
  assert.deepEqual((await dnr.getSessionRules({ruleIds: [1, 2]})).map(item => item.id), [1]);
  assert.equal((await dnr.isRegexSupported({regex: "^a(?!b)"})).isSupported, true);
  assert.equal((await dnr.isRegexSupported({regex: "("})).isSupported, false);
});

test("session rules and frame grants survive a restarted background page", async () => {
  const first = setup();
  await first.dnr.updateSessionRules({addRules: [rule(9, 5, "allowAllRequests",
    {requestDomains: ["paused.test"], resourceTypes: ["main_frame"]})]});
  await first.block({url: "https://paused.test/", type: "main_frame"});
  await new Promise(resolve => setTimeout(resolve, 0));
  const second = setup({session: first.session});
  await second.dnr.updateDynamicRules({addRules: [rule(50, 2, "block", {requestDomains: ["ads.test"]})]});
  assert.equal(await second.block({url: "https://ads.test/x.js", type: "script"}), false);
  assert.equal(await second.block({url: "https://ads.test/x.js", type: "script", tabId: 5}), true);
});

test("domain, initiator, method, tab and type conditions follow DNR semantics", async () => {
  const {dnr, block} = setup();
  await dnr.updateDynamicRules({addRules: [
    rule(10, 2, "block", {requestDomains: ["ads.test"], excludedRequestDomains: ["ok.ads.test"]}),
    rule(11, 2, "block", {initiatorDomains: ["video.test"], excludedInitiatorDomains: ["music.video.test"],
      requestDomains: ["cdn.test"], requestMethods: ["post"], resourceTypes: ["xmlhttprequest"]}),
    rule(12, 2, "block", {tabIds: [8], resourceTypes: ["image"]})
  ]});
  assert.equal(await block({url: "https://x.ads.test/a.js", type: "script"}), true);
  assert.equal(await block({url: "https://ok.ads.test/a.js", type: "script"}), false);
  // Rules without resourceTypes never apply to top-level navigations.
  assert.equal(await block({url: "https://ads.test/", type: "main_frame"}), false);
  const xhr = {url: "https://cdn.test/load", type: "xmlhttprequest", method: "POST", initiator: "https://www.video.test"};
  assert.equal(await block(xhr), true);
  assert.equal(await block({...xhr, method: "GET"}), false);
  assert.equal(await block({...xhr, initiator: "https://music.video.test"}), false);
  // Gecko-style details report the initiating document as originUrl.
  assert.equal(await block({...xhr, initiator: undefined, originUrl: "https://video.test/watch"}), true);
  // Engines may name fetch requests separately from XMLHttpRequest.
  assert.equal(await block({...xhr, type: "fetch"}), true);
  assert.equal(await block({url: "https://img.test/a.png", type: "image", tabId: 8}), true);
  assert.equal(await block({url: "https://img.test/a.png", type: "image"}), false);
});

test("URL filters support anchors, wildcards, separators and case sensitivity", async () => {
  const {dnr, block} = setup();
  await dnr.updateDynamicRules({addRules: [
    rule(20, 2, "block", {urlFilter: "||facebook.com/tr^", resourceTypes: ["image"]}),
    rule(21, 2, "block", {urlFilter: "|https://url.test/Exact?x=Yes|", isUrlFilterCaseSensitive: true, resourceTypes: ["main_frame"]}),
    rule(22, 2, "block", {urlFilter: "/banner*.gif", resourceTypes: ["image"]}),
    rule(23, 2, "block", {regexFilter: "^https?://[^/]+/Track$", isUrlFilterCaseSensitive: true, resourceTypes: ["image"]})
  ]});
  const image = {type: "image"};
  assert.equal(await block({...image, url: "https://www.facebook.com/tr?id=1"}), true);
  assert.equal(await block({...image, url: "https://facebook.com/tr"}), true);
  assert.equal(await block({...image, url: "https://facebook.com/track"}), false);
  assert.equal(await block({...image, url: "https://notfacebook.com/tr"}), false);
  assert.equal(await block({type: "main_frame", url: "https://url.test/Exact?x=Yes"}), true);
  assert.equal(await block({type: "main_frame", url: "https://url.test/exact?x=Yes"}), false);
  assert.equal(await block({...image, url: "https://a.test/BANNER-1.GIF"}), true);
  assert.equal(await block({...image, url: "https://a.test/Track"}), true);
  assert.equal(await block({...image, url: "https://a.test/track"}), false);
});

test("priorities resolve blocks, allows and allowAllRequests grants like DNR", async () => {
  const {dnr, block, chrome} = setup();
  await dnr.updateDynamicRules({addRules: [
    rule(1, 1, "block", {resourceTypes: ["main_frame"], regexFilter: "^https?://", domainType: "thirdParty", initiatorDomains: ["source.test"]}),
    rule(2, 3, "allow", {requestDomains: ["safe.test"], resourceTypes: ["main_frame", "script"]}),
    rule(3, 7, "block", {requestDomains: ["deny.safe.test"], resourceTypes: ["main_frame", "script"]}),
    rule(5, 5, "allowAllRequests", {requestDomains: ["paused.test"], resourceTypes: ["main_frame"]}),
    rule(50, 2, "block", {requestDomains: ["ads.test"]})
  ]});
  // Ties between an allow and a block at the same priority favor the allow.
  assert.equal(await block({url: "https://safe.test/a.js", type: "script"}), false);
  assert.equal(await block({url: "https://deny.safe.test/a.js", type: "script"}), true);
  // First-party navigations stay open, third-party ones from the source are blocked.
  assert.equal(await block({url: "https://www.source.test/", type: "main_frame", initiator: "https://source.test"}), false);
  assert.equal(await block({url: "https://other.test/", type: "main_frame", initiator: "https://source.test"}), true);
  assert.equal(await block({url: "https://a.example.co.uk/", type: "main_frame", initiator: "https://b.example.co.uk"}), false);
  // The paused page and its frames load every subresource below its grant.
  assert.equal(await block({url: "https://paused.test/", type: "main_frame"}), false);
  assert.equal(await block({url: "https://ads.test/a.js", type: "script"}), false);
  assert.equal(await block({url: "https://frame.test/", type: "sub_frame", frameId: 3, parentFrameId: 0}), false);
  assert.equal(await block({url: "https://ads.test/b.js", type: "script", frameId: 3}), false);
  // A stronger block still wins over the grant.
  assert.equal(await block({url: "https://deny.safe.test/a.js", type: "script"}), true);
  // Navigating the tab elsewhere revokes the grant for every frame.
  assert.equal(await block({url: "https://news.test/", type: "main_frame"}), false);
  assert.equal(await block({url: "https://ads.test/a.js", type: "script"}), true);
  assert.equal(await block({url: "https://ads.test/b.js", type: "script", frameId: 3}), true);
  // Closing the tab forgets a grant.
  await block({url: "https://paused.test/", type: "main_frame"});
  chrome.tabs.onRemoved.listeners[0].fn(4);
  assert.equal(await block({url: "https://ads.test/a.js", type: "script"}), true);
});

test("response header rules append policies unless an allow rule outranks them", async () => {
  const {dnr, requests} = setup();
  const csp = {header: "content-security-policy", operation: "append", value: "base-uri 'self'"};
  await dnr.updateDynamicRules({addRules: [
    rule(6, 11, "modifyHeaders", {regexFilter: "^https?://", resourceTypes: ["main_frame", "sub_frame"],
      excludedRequestDomains: ["paused.test"]}, {responseHeaders: [csp]}),
    rule(4, 20, "allow", {requestDomains: ["open.test"], resourceTypes: ["main_frame"]})
  ]});
  await requests.ready();
  const headers = [{name: "Content-Security-Policy", value: "default-src 'self'"}];
  const result = requests.headersReceived({url: "https://site.test/", type: "main_frame", tabId: 1, frameId: 0, responseHeaders: headers});
  assert.deepEqual(JSON.parse(JSON.stringify(result.responseHeaders)), [...headers, {name: csp.header, value: csp.value}]);
  assert.deepEqual(JSON.parse(JSON.stringify(requests.headersReceived({url: "https://paused.test/", type: "main_frame", tabId: 1, frameId: 0, responseHeaders: headers}))), {});
  assert.deepEqual(JSON.parse(JSON.stringify(requests.headersReceived({url: "https://open.test/", type: "main_frame", tabId: 1, frameId: 0, responseHeaders: headers}))), {});
  assert.deepEqual(JSON.parse(JSON.stringify(requests.headersReceived({url: "https://site.test/a.js", type: "script", tabId: 1, frameId: 0, responseHeaders: headers}))), {});
});

test("packaged rulesets can be enabled, partially disabled and turned off", async () => {
  const {dnr, block} = setup();
  assert.deepEqual([...await dnr.getEnabledRulesets()], []);
  const tracker = {url: "https://analytics.google.com/g/collect", type: "ping"};
  assert.equal(await block(tracker), false);
  await dnr.updateEnabledRulesets({enableRulesetIds: ["legacy_ad_routes"]});
  assert.deepEqual([...await dnr.getEnabledRulesets()], ["legacy_ad_routes"]);
  assert.equal(await block(tracker), true);
  await dnr.updateStaticRules({rulesetId: "legacy_ad_routes", disableRuleIds: [50]});
  assert.deepEqual([...await dnr.getDisabledRuleIds({rulesetId: "legacy_ad_routes"})], [50]);
  assert.equal(await block(tracker), false);
  await dnr.updateStaticRules({rulesetId: "legacy_ad_routes", enableRuleIds: [50]});
  assert.equal(await block(tracker), true);
  await dnr.updateEnabledRulesets({disableRulesetIds: ["legacy_ad_routes"]});
  assert.equal(await block(tracker), false);
  await assert.rejects(dnr.updateEnabledRulesets({enableRulesetIds: ["missing"]}), /Invalid ruleset/);
});

test("the background policy for Gecko installs and enforces through the emulation", async () => {
  const {dnr, block} = setup();
  const ctx = vm.createContext({URL, NetwardenFirefox: true});
  for (const file of ["threats.js", "policy.js", "protection-rules.js"]) {
    vm.runInContext(readFileSync(path.join(__dirname, "../extension", file), "utf8"), ctx, {filename: file});
  }
  const settings = {...ctx.NetwardenPolicy.defaults(), enabled: true, blockResources: true, blockDeceptive: true};
  const rules = ctx.NetwardenProtectionRules.build(settings);
  for (const item of rules) {
    if (item.condition.regexFilter) {
      assert.equal((await dnr.isRegexSupported({regex: item.condition.regexFilter,
        isCaseSensitive: item.condition.isUrlFilterCaseSensitive === true})).isSupported, true, String(item.id));
    }
  }
  await dnr.updateDynamicRules({addRules: JSON.parse(JSON.stringify(rules))});
  assert.equal(await block({url: "https://www.google-analytics.com/g/collect", type: "beacon"}), true);
  assert.equal(await block({url: "https://connect.facebook.net/en_US/fbevents.js", type: "script"}), true);
  assert.equal(await block({url: "https://www.youtube.com/pagead/ad", type: "image"}), true);
  assert.equal(await block({url: "https://www.youtube.com/watch?v=1", type: "main_frame"}), false);
  assert.equal(await block({url: "https://user@example.test/", type: "main_frame"}), true);
});
