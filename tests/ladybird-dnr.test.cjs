"use strict";

const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const {webcrypto} = require("node:crypto");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const read = file => readFileSync(path.join(__dirname, "..", file), "utf8");
const origin = "moz-extension://netwarden";

// Use the package converter's actual script order, DNR bindings and Gecko
// resource types. A small input inventory also works outside a Git checkout.
const files = JSON.parse(execFileSync("python3", ["-I", "-B", "-c", `
import json, runpy
from pathlib import Path
builder = runpy.run_path("scripts/package.py")
entries = {p.as_posix(): None for folder in ("extension", "firefox", "ladybird")
           for p in Path(folder).glob("*") if p.suffix in (".js", ".json", ".html")}
extension, _ = builder["archives"](entries)
read = lambda path: builder["source_bytes"](path, None)
manifest = json.loads(read("extension/manifest.json"))
files = builder["ladybird_archive"](extension, entries, manifest)
outputs = ["manifest.json", "legacy-ad-rules.json", *manifest["background"]["scripts"]]
print(json.dumps({name: (source if isinstance(source, bytes) else read(source)).decode("utf-8")
                  for name in outputs for source in [files[name]]}))
`], {cwd: path.resolve(__dirname, ".."), encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout: 10000}));

function event() {
  const listeners = [];
  return {
    listeners,
    addListener(run, filter, extra) { listeners.push({run, filter, extra}); },
    removeListener(run) {
      const index = listeners.findIndex(item => item.run === run);
      if (index >= 0) listeners.splice(index, 1);
    },
    emit(...args) { for (const {run} of [...listeners]) run(...args); }
  };
}

function area(values = {}) {
  return {
    async get(keys) {
      if (keys === null) return structuredClone(values);
      const names = Array.isArray(keys) ? keys : [keys];
      return structuredClone(Object.fromEntries(names.filter(name => Object.hasOwn(values, name)).map(name => [name, values[name]])));
    },
    async set(updates) { Object.assign(values, structuredClone(updates)); },
    async remove(keys) { for (const name of [keys].flat()) delete values[name]; }
  };
}

// Exercise the real policy and listeners. Only the browser, storage backends
// and request events are simulated. No URLs in these tests are contacted.
function setup({settings = {}, prepare, local = area({settings}), session = area()} = {}) {
  const manifest = JSON.parse(files["manifest.json"]);
  const webRequest = {onBeforeRequest: event(), onHeadersReceived: event(), onErrorOccurred: event()};
  const chrome = {
    runtime: {id: "netwarden@example.test", getManifest: () => structuredClone(manifest),
      getURL: name => origin + "/" + name, onMessage: event(), onInstalled: event(), onStartup: event()},
    storage: {session, onChanged: event()},
    webRequest,
    tabs: {TAB_ID_NONE: -1, onCreated: event(), onUpdated: event(), onRemoved: event(), query: async () => []},
    alarms: {onAlarm: event(), get: async () => undefined, create: async () => {}},
    action: {setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {}},
    scripting: {getRegisteredContentScripts: async () => [], registerContentScripts: async () => {},
      unregisterContentScripts: async () => {}, updateContentScripts: async () => {}}
  };
  const context = vm.createContext({chrome, browser: chrome, URL, AbortController, crypto: webcrypto, TextEncoder,
    TextDecoder, Blob, setTimeout, clearTimeout, performance, structuredClone, NetwardenPrivateStorage: local,
    NetwardenImportStore: {snapshot: async () => ({version: 0, entries: []})}});
  prepare?.(chrome, manifest, context);
  const run = name => vm.runInContext(files[name], context, {filename: name});
  const scripts = manifest.background.scripts;
  assert.equal(scripts.at(-1), "background.js");
  for (const file of scripts.slice(0, -1)) {
    if (file !== "import-store.js" && file !== "firefox-storage.js") run(file);
  }
  const {runtime} = chrome;
  const options = {id: runtime.id, origin, url: origin + "/options.html", frameId: 0, tab: {id: 6, incognito: false}};
  const send = (message = {type: "getSettings"}, sender = options) => new Promise(resolve => {
    runtime.onMessage.emit(message, sender, result => resolve(structuredClone(result)));
  });
  function listener(event, url) {
    const scheme = new URL(url).protocol + "//*/*";
    const blocking = event.listeners.filter(item => item.extra?.includes("blocking") && item.filter.urls.includes(scheme));
    assert.equal(blocking.length, 1);
    return blocking[0];
  }
  const request = (url, details) => ({
    url, method: "GET", type: "image", tabId: 8, frameId: 0, parentFrameId: -1, incognito: false, ...details
  });
  async function blocked(url, details) {
    return (await listener(webRequest.onBeforeRequest, url).run(request(url, details)))?.cancel === true;
  }
  async function headers(url, details) {
    return structuredClone(await listener(webRequest.onHeadersReceived, url).run(request(url, details)));
  }
  return {chrome, context, local, session, webRequest, blocked, headers,
    ...context.NetwardenLadybird, start() { run("background.js"); return send; }};
}

function nativeSetup(chrome, manifest) {
  manifest.permissions.push("declarativeNetRequest");
  manifest.declarative_net_request = JSON.parse(read("extension/manifest.json")).declarative_net_request;
  chrome.declarativeNetRequest = {
    async getDynamicRules() { return []; }, async updateDynamicRules() {},
    async getSessionRules() { return []; }, async updateSessionRules() {},
    async getEnabledRulesets() { return []; }, async updateEnabledRulesets() {}
  };
}

function noBlockingListeners(webRequest) {
  for (const event of [webRequest.onBeforeRequest, webRequest.onHeadersReceived]) {
    assert.equal(event?.listeners.length ?? 0, 0);
  }
}

test("a complete native backend keeps exclusive control of its own rules", () => {
  const {chrome, dnr, mode, webRequest} = setup({prepare: nativeSetup});
  assert.equal(mode, "native");
  assert.equal(dnr, chrome.declarativeNetRequest);
  noBlockingListeners(webRequest);
});

test("the isolated package leaves any unprivileged partial native namespace untouched", async () => {
  let calls = 0;
  const native = Object.freeze({async getDynamicRules() { calls++; return []; }});
  const {chrome, dnr, mode, start, blocked} = setup({settings: {enabled: true, mode: "listed"},
    prepare(chrome) { chrome.declarativeNetRequest = native; }});
  assert.equal(mode, "adapter");
  assert.notEqual(dnr, native);
  const result = await start()();
  assert.equal(result.ok, true, result.error);
  assert.equal(await blocked("https://ad.doubleclick.net/icon"), true);
  assert.equal(chrome.declarativeNetRequest, native);
  assert.equal(calls, 0);
});

test("a partial native backend with its own rules cannot silently compete with the adapter", async () => {
  const {dnr, mode, webRequest} = setup({prepare(chrome, manifest) {
    nativeSetup(chrome, manifest);
    delete chrome.declarativeNetRequest.getEnabledRulesets;
    delete chrome.declarativeNetRequest.updateEnabledRulesets;
  }});
  assert.equal(mode, "unsupported");
  noBlockingListeners(webRequest);
  await assert.rejects(dnr.getEnabledRulesets());
  await assert.rejects(dnr.updateDynamicRules({removeRuleIds: [3]}));
});

test("missing permissions, storage or blocking hooks never report an active policy", async () => {
  for (const prepare of [
    (_, manifest) => { manifest.permissions = manifest.permissions.filter(name => name !== "webRequestBlocking"); },
    (_, manifest) => { manifest.host_permissions = ["https://*/*"]; },
    chrome => { delete chrome.storage.session; },
    (_, manifest, context) => { delete context.NetwardenPrivateStorage; },
    chrome => { delete chrome.webRequest.onBeforeRequest; },
    chrome => { chrome.webRequest.onBeforeRequest.addListener = () => { throw new Error("Permission denied"); }; }
  ]) {
    const {dnr, mode, webRequest} = setup({prepare});
    assert.equal(mode, "unsupported", String(prepare));
    noBlockingListeners(webRequest);
    await assert.rejects(dnr.updateDynamicRules({addRules: []}));
  }
});

test("the adapter uses only blocking request and response decisions", () => {
  const {chrome, webRequest, mode} = setup();
  assert.equal(mode, "adapter");
  assert.equal(chrome.declarativeNetRequest, undefined);
  const {onBeforeRequest, onHeadersReceived} = webRequest;
  assert.equal(onBeforeRequest.listeners.length, 2);
  assert.equal(onHeadersReceived.listeners.length, 1);
  for (const {extra} of onBeforeRequest.listeners) assert.deepEqual([...extra], ["blocking"]);
  assert.deepEqual([...onHeadersReceived.listeners[0].extra].sort(), ["blocking", "responseHeaders"]);
  assert.deepEqual([...onHeadersReceived.listeners[0].filter.types].sort(), ["main_frame", "sub_frame"]);
  const urls = onBeforeRequest.listeners.flatMap(item => item.filter.urls).sort();
  assert.deepEqual(urls, ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"]);
});

const deny = {id: 3, priority: 7, action: {type: "block"},
  condition: {requestDomains: ["deny.test"], regexFilter: "^https?://", resourceTypes: ["image"]}};
const csp = {id: 6, priority: 11,
  action: {type: "modifyHeaders", responseHeaders: [
    {header: "content-security-policy", operation: "append", value: "base-uri 'self'"}
  ]}, condition: {regexFilter: "^https?://", resourceTypes: ["main_frame", "sub_frame"]}};

test("a missing response listener or WebSocket scope cannot silently weaken a rule", async () => {
  const withSocket = {...deny, condition: {...deny.condition,
    resourceTypes: ["image", "websocket"], regexFilter: "^(https?|wss?)://"}};
  for (const [prepare, unsupported] of [
    [chrome => { delete chrome.webRequest.onHeadersReceived; }, csp],
    [chrome => { chrome.webRequest.onHeadersReceived.addListener = () => { throw new Error("Denied"); }; }, csp],
    [(_, manifest) => { manifest.host_permissions = ["http://*/*", "https://*/*"]; }, withSocket]
  ]) {
    const {dnr, blocked, mode} = setup({prepare});
    assert.equal(mode, "adapter");
    await dnr.updateDynamicRules({addRules: [deny]});
    await assert.rejects(dnr.updateDynamicRules({removeRuleIds: [3], addRules: [unsupported]}));
    assert.equal(await blocked("https://deny.test/icon.png"), true);
  }
});

test("the worker starts without native DNR and applies the saved policy to registered listeners", async () => {
  const {start, blocked} = setup({settings: {enabled: true, blockWebSockets: true,
    blocklist: ["deny.test"], allowlist: ["safe.doubleclick.net"]}});
  const send = start();
  const result = await send();
  assert.equal(result.ok, true, result.error);
  assert.equal(result.settings.enabled, true);
  assert.ok(!result.recovery);
  for (const [url, type, expected] of [
    ["https://www.google-analytics.com/g/collect", "beacon", true],
    ["https://www.youtube.com/pagead/ad", "image", true],
    ["https://www.youtube.com/watch?v=example", "main_frame", false],
    ["https://www.linkedin.com/li/tscp/sct/", "sub_frame", true],
    ["https://www.linkedin.com/in/example", "main_frame", false],
    ["https://connect.facebook.net/en_US/fbevents.js", "script", true],
    ["https://connect.facebook.net/en_US/sdk.js", "script", false],
    ["https://safe.doubleclick.net/pixel", "imageset", false],
    ["https://unsafe.doubleclick.net/pixel", "imageset", true],
    ["https://cdn.deny.test/path", "main_frame", true],
    ["wss://deny.test/live", "websocket", true],
    ["wss://notdeny.test/live", "websocket", false]
  ]) assert.equal(await blocked(url, {type}), expected, url);
  const disable = {type: "updateSettings", patch: {enabled: false}};
  const page = {id: "netwarden@example.test", url: "https://doc.test/", origin: "https://doc.test",
    frameId: 0, tab: {id: 8, incognito: false}};
  assert.equal((await send(disable, page)).error, "notAllowed");
  assert.equal(await blocked("https://deny.test/icon"), true);
  assert.equal((await send(disable)).ok, true);
  assert.equal(await blocked("https://deny.test/icon"), false);
});

test("outbound and script profiles apply only to the intended initiators and request types", async () => {
  const {start, blocked} = setup({settings: {enabled: true, restrictOutbound: true,
    outboundProfiles: ["work.test api.test"], restrictScriptSources: true, scriptProfiles: ["work.test cdn.test"]}});
  const send = start();
  const result = await send();
  assert.equal(result.ok, true, result.error);
  const page = {originUrl: "https://app.work.test/form", documentUrl: "https://app.work.test/form"};
  for (const type of ["beacon", "ping", "xmlhttprequest"]) {
    const details = {...page, type};
    assert.equal(await blocked("https://third.test/send", details), true);
    assert.equal(await blocked("https://work.test/send", details), false);
    assert.equal(await blocked("https://v1.api.test/send", details), false);
    assert.equal(await blocked("https://notapi.test/send", {...details, method: "POST"}), true);
    assert.equal(await blocked("https://third.test/send", {type, originUrl: "https://notwork.test/"}), false);
  }
  assert.equal(await blocked("https://third.test/photo", {...page, type: "image"}), false);
  assert.equal(await blocked("https://api.test/app.js", {...page, type: "script"}), true);
  assert.equal(await blocked("https://cdn.test/app.js", {...page, type: "script"}), false);
});

test("a failed navigation cannot grant a pause to an existing document, another tab or a manual deny", async () => {
  const {start, blocked, webRequest} = setup({settings: {enabled: true, pausedSites: ["pause.test"],
    blocklist: ["deny.test"], restrictOutbound: true, outboundProfiles: ["work.test"]}});
  const send = start();
  assert.equal((await send()).ok, true);
  const target = "https://pause.test/";
  const ad = "https://ad.doubleclick.net/icon";
  const active = {documentUrl: "https://work.test/", originUrl: "https://work.test/"};
  assert.equal(await blocked(target, {type: "main_frame", requestId: "n1"}), false);
  webRequest.onErrorOccurred.emit({url: target, type: "main_frame", tabId: 8, frameId: 0, requestId: "n1"});
  assert.equal(await blocked(ad, active), true);
  assert.equal(await blocked("https://third.test/send", {...active, type: "beacon"}), true);
  const paused = {documentUrl: target, originUrl: target};
  assert.equal(await blocked(ad, paused), false);
  assert.equal(await blocked("https://deny.test/icon", paused), true);
  assert.equal(await blocked(ad, {...active, tabId: 9, incognito: true}), true);
  assert.equal(await blocked(ad, {frameId: 3, parentFrameId: 2, documentUrl: target}), true);
  assert.equal(await blocked(ad, active), true);
});

test("CSP hardening appends a separate policy and keeps existing response headers", async () => {
  const {start, headers} = setup({settings: {enabled: true, restrictBaseUri: true, allowlist: ["safe.test"]}});
  const send = start();
  assert.equal((await send()).ok, true);
  const original = [
    {name: "Content-Security-Policy", value: "script-src 'self'"},
    {name: "Content-Type", value: "text/html"}
  ];
  for (const type of ["main_frame", "sub_frame"]) {
    const {responseHeaders} = await headers("https://work.test/", {type, responseHeaders: structuredClone(original)});
    assert.equal(responseHeaders.length, 3);
    assert.deepEqual(responseHeaders.slice(0, 2), original);
    assert.equal(responseHeaders[2].name.toLowerCase(), "content-security-policy");
    assert.equal(responseHeaders[2].value, "base-uri 'self'");
  }
  for (const [url, type] of [["https://safe.test/", "main_frame"], ["https://work.test/", "script"]]) {
    const result = await headers(url, {type, responseHeaders: structuredClone(original)});
    assert.deepEqual(result?.responseHeaders ?? original, original);
  }
});

test("the built-in routes match the converted Gecko file and can be toggled as a group", async () => {
  const {dnr, blocked, context} = setup();
  const expected = JSON.parse(files["legacy-ad-rules.json"]);
  assert.deepEqual(structuredClone(context.NetwardenProtectionRules.build({enabled: true, blockResources: true})), expected);
  const rulesetId = "legacy_ad_routes", ad = "https://ad.doubleclick.net/image";
  assert.equal(await blocked(ad), false);
  await dnr.updateEnabledRulesets({enableRulesetIds: [rulesetId]});
  assert.equal(await blocked(ad), true);
  await assert.rejects(dnr.updateEnabledRulesets({enableRulesetIds: ["unknown"]}));
  assert.deepEqual([...await dnr.getEnabledRulesets()], [rulesetId]);
  assert.equal(await blocked(ad), true);
  await dnr.updateEnabledRulesets({disableRulesetIds: [rulesetId]});
  assert.equal(await blocked(ad), false);
});

test("filtered rule reads stay isolated and a rejected batch preserves both scopes", async () => {
  const {dnr, local, session} = setup();
  const second = {...deny, id: 8, condition: {...deny.condition, requestDomains: ["second.test"]}};
  const temporary = {...deny, id: 8, condition: {...deny.condition, requestDomains: ["session.test"], tabIds: [8]}};
  await dnr.updateDynamicRules({addRules: [deny, second]});
  await dnr.updateSessionRules({addRules: [temporary]});

  const filter = {ruleIds: [8, 99]};
  const selected = await dnr.getDynamicRules(filter);
  assert.deepEqual(structuredClone(selected), [second]);
  assert.deepEqual(structuredClone(await dnr.getSessionRules(filter)), [temporary]);
  assert.equal((await dnr.getDynamicRules({ruleIds: []})).length, 0);
  assert.equal((await dnr.getSessionRules({ruleIds: [3]})).length, 0);
  selected[0].condition.requestDomains[0] = "changed.test";

  await assert.rejects(dnr.updateDynamicRules({removeRuleIds: [3], addRules: [second]}));
  await assert.rejects(dnr.updateSessionRules({addRules: [temporary]}));
  assert.deepEqual(structuredClone(await dnr.getDynamicRules()), [deny, second]);
  const restarted = setup({local, session});
  assert.equal(await restarted.blocked("https://deny.test/icon"), true);
  assert.equal(await restarted.blocked("https://second.test/icon"), true);
  assert.equal(await restarted.blocked("https://changed.test/icon"), false);
  assert.equal(await restarted.blocked("https://session.test/icon"), true);
  assert.equal(await restarted.blocked("https://session.test/icon", {tabId: 9}), false);
  assert.equal(await setup({local}).blocked("https://session.test/icon"), false);
});

test("manual denies persist through worker restarts and session exceptions remain narrowly scoped", async () => {
  const {dnr, local, session} = setup();
  const url = "https://deny.test/feed";
  const request = {type: "xmlhttprequest", originUrl: origin + "/background.html", tabId: -1};
  const permission = {id: 40, priority: 10, action: {type: "allow"},
    condition: {tabIds: [-1], initiatorDomains: ["netwarden"], requestDomains: ["deny.test"],
      urlFilter: "|https://", resourceTypes: ["xmlhttprequest"], requestMethods: ["get"]}};
  const block = {...deny, condition: {...deny.condition, resourceTypes: ["xmlhttprequest"]}};
  await dnr.updateDynamicRules({addRules: [block]});
  await dnr.updateSessionRules({addRules: [permission]});
  const resumed = setup({local, session});
  assert.equal(await resumed.blocked(url, {...request, tabId: 3}), true);
  assert.equal(await resumed.blocked(url, request), false);
  assert.equal(await resumed.blocked(url, {...request, method: "POST"}), true);
  for (const originUrl of ["https://netwarden/", "moz-extension://sub.netwarden/", "moz-extension://other/", undefined]) {
    assert.equal(await resumed.blocked(url, {...request, originUrl}), true);
  }
  assert.equal(await setup({local}).blocked(url, request), true);
  const before = await resumed.dnr.getDynamicRules({ruleIds: [3]});
  assert.deepEqual(structuredClone(before), [block]);
  await assert.rejects(resumed.dnr.updateDynamicRules({removeRuleIds: [3], addRules: [block, block]}));
  assert.deepEqual(structuredClone(await resumed.dnr.getDynamicRules({ruleIds: [3]})), [block]);
  const updated = setup({local, session, prepare: (_, manifest) => { manifest.version = "999.1.0"; }});
  assert.equal((await updated.dnr.getSessionRules()).length, 0);
});

test("imported domain exceptions and exact case-sensitive URLs stay local to their own rules", async () => {
  const {context, dnr, blocked} = setup();
  const exact = "https://download.test/Blocked?test=Yes";
  const rules = context.NetwardenImportRules.compile({
    domains: ["ad.test"], exceptions: ["safe.ad.test"], urls: [exact]
  }, new Set(), 20);
  await dnr.updateDynamicRules({addRules: rules});
  const nav = {type: "main_frame"};
  assert.equal(await blocked("https://cdn.ad.test/", nav), true);
  assert.equal(await blocked("https://cdn.safe.ad.test/", nav), false);
  assert.equal(await blocked("https://notad.test/", nav), false);
  assert.equal(await blocked(exact, nav), true);
  assert.equal(await blocked(exact.toLowerCase(), nav), false);
  assert.equal(await blocked(exact + "x", nav), false);
  assert.equal(await blocked(exact, {type: "script"}), false);
});

test("session permits match only one escaped address, method, tab and extension origin", async () => {
  const {dnr, blocked} = setup();
  const destination = "https://list.test/a*b?x=1";
  const nav = {tabId: 7, type: "main_frame", originUrl: origin + "/warning.html"};
  await dnr.updateDynamicRules({addRules: [{id: 100, priority: 2, action: {type: "block"},
    condition: {resourceTypes: ["main_frame"], requestDomains: ["list.test"]}}]});
  const regexFilter = String.raw`^https://list\.test/a\*b\?x=1(#part\.2)?$`;
  const allow = {id: 80, priority: 3, action: {type: "allow"},
    condition: {regexFilter, isUrlFilterCaseSensitive: true, requestMethods: ["get"], resourceTypes: ["main_frame"],
      initiatorDomains: ["netwarden"], tabIds: [7]}};
  await dnr.updateSessionRules({addRules: [allow]});
  assert.equal(await blocked(destination, nav), false);
  assert.equal(await blocked(destination + "#part.2", nav), false);
  assert.equal(await blocked(destination + "#part.3", nav), true);
  assert.equal(await blocked(destination.replace("*", "X"), nav), true);
  assert.equal(await blocked(destination, {...nav, method: "POST"}), true);
  assert.equal(await blocked(destination, {...nav, tabId: 6}), true);
  for (const originUrl of ["https://netwarden/", "moz-extension://sub.netwarden/", "moz-extension://other/", undefined]) {
    assert.equal(await blocked(destination, {...nav, originUrl}), true);
  }
  await dnr.updateSessionRules({removeRuleIds: [80]});
  assert.equal(await blocked(destination, nav), true);
});

test("rejected and concurrent edits keep the previous generation until persistence succeeds", async () => {
  const {dnr, local, blocked} = setup();
  const url = "https://deny.test/icon";
  await dnr.updateDynamicRules({addRules: [deny]});
  for (const change of [{unknown: true}, {regexFilter: "untrusted"}, {resourceTypes: ["unsupported"]}]) {
    const rule = {...deny, condition: {...deny.condition, ...change}};
    await assert.rejects(dnr.updateDynamicRules({removeRuleIds: [3], addRules: [rule]}));
    assert.equal(await blocked(url), true);
  }
  const pending = Promise.withResolvers(), began = Promise.withResolvers();
  const save = local.set;
  local.set = () => { began.resolve(); return pending.promise; };
  const failed = assert.rejects(dnr.updateDynamicRules({removeRuleIds: [3]}), /Quota/);
  await began.promise;
  local.set = save;
  const second = {...deny, id: 8, condition: {...deny.condition, requestDomains: ["next.test"]}};
  const next = dnr.updateDynamicRules({addRules: [second]});
  assert.equal(await blocked(url), true);
  pending.reject(new Error("Quota"));
  await Promise.all([failed, next]);
  assert.equal(await blocked(url), true);
  assert.equal(await blocked("https://next.test/icon"), true);
  assert.equal(await setup({local}).blocked(url), true);
});

test("a fresh profile remains off until enabled and external links use the click guard's origin boundary", async () => {
  const {start, blocked} = setup({local: area()});
  const send = start();
  const result = await send();
  assert.equal(result.ok, true, result.error);
  assert.equal(result.settings.enabled, false);
  assert.equal(result.settings.mode, "listed");
  assert.equal(await blocked("https://ad.doubleclick.net/icon"), false);
  const updated = await send({type: "updateSettings", patch: {enabled: true, mode: "external"}});
  assert.equal(updated.ok, true, updated.error);
  const navigation = {type: "main_frame", originUrl: "https://team.example.org/"};
  assert.equal(await blocked("https://team.example.org/page", navigation), false);
  assert.equal(await blocked("https://other.example.org/page", navigation), true);
  assert.equal(await blocked("https://team.example.org:8443/page", navigation), true);
  assert.equal(await blocked("https://other.example.org/page", {type: "main_frame"}), false);
});

test("a version change rebuilds manual and bundled protections from saved settings", async () => {
  const first = setup({settings: {enabled: true, mode: "listed", blocklist: ["deny.test"]}});
  const initial = await first.start()();
  assert.equal(initial.ok, true, initial.error);
  const {ladybirdNetworkRules} = await first.local.get("ladybirdNetworkRules");
  ladybirdNetworkRules.rules.find(rule => rule.id === 3).condition.regexFilter = "obsolete";
  await first.local.set({ladybirdNetworkRules});
  const second = setup({local: first.local, session: first.session, prepare(_, manifest) {
    manifest.version = "999.1.0";
  }});
  const refreshed = await second.start()();
  assert.equal(refreshed.ok, true, refreshed.error);
  assert.equal(refreshed.settings.enabled, true);
  assert.deepEqual(refreshed.settings.blocklist, ["deny.test"]);
  assert.equal(await second.blocked("https://deny.test/image"), true);
  assert.equal(await second.blocked("https://ad.doubleclick.net/image"), true);
  assert.equal(await second.blocked("https://safe.test/image"), false);
});

test("an options import crosses the domain chunk boundary and can be removed without touching manual blocks", async () => {
  const {context, start, blocked} = setup({settings: {enabled: true, mode: "listed", blocklist: ["deny.test"]}});
  const size = context.NetwardenImportRules.chunkSize;
  const list = Array.from({length: size + 1}, (_, i) => "host-" + i + ".test");
  const name = "offline";
  const exception = "safe." + list.at(-1);
  const text = [...list, "@@||" + exception + "^"].join("\n");
  const commits = [];
  context.NetwardenImportStore.write = async (name, entry) => { commits.push({name, ids: entry?.ids}); };
  const send = start();
  const added = await send({type: "importList", name, text});
  assert.equal(added.ok, true, added.error);
  assert.equal(commits[0].ids.length, 2);
  assert.equal(await blocked("https://" + list[0] + "/"), true);
  assert.equal(await blocked("https://" + list.at(-1) + "/"), true);
  assert.equal(await blocked("https://" + exception + "/"), false);
  const removed = await send({type: "removeList", name});
  assert.equal(removed.ok, true, removed.error);
  assert.equal(commits[1].ids, undefined);
  assert.equal(await blocked("https://" + list.at(-1) + "/"), false);
  assert.equal(await blocked("https://deny.test/icon"), true);
});

async function importedPolicy(settings) {
  const first = setup({settings});
  let catalog, source;
  first.context.NetwardenImportStore.write = async (name, entry, rules, version) => {
    catalog = structuredClone({entries: [entry], version});
    source = structuredClone(rules);
  };
  const send = first.start();
  const added = await send({type: "importList", name: "offline", text: "ads.test\n@@||safe.ads.test^"});
  assert.equal(added.ok, true, added.error);
  return {catalog, source, saved: await first.local.get(null)};
}

test("a damaged same-version cache rebuilds from preferences and the catalog without editing either", async () => {
  const settings = {enabled: true, mode: "listed", blocklist: ["deny.test"]};
  const {catalog, source, saved} = await importedPolicy(settings);
  const key = "ladybirdNetworkRules";
  for (const corrupt of [
    snapshot => { snapshot.rules.find(rule => rule.id === 3).condition.regexFilter = "obsolete"; },
    snapshot => { snapshot.rules.push(snapshot.rules[0]); },
    snapshot => { delete snapshot.rules; },
    snapshot => { snapshot.legacy = "false"; }
  ]) {
    const values = structuredClone(saved);
    corrupt(values[key]);
    const local = area(values);
    const writes = [];
    const persist = local.set;
    local.set = patch => { writes.push(...Object.keys(patch)); return persist(patch); };
    let reads = 0;
    for (let wake = 0; wake < 2; wake++) {
      const current = setup({local, prepare(_, manifest, context) {
        context.NetwardenImportStore = {
          snapshot: async () => structuredClone(catalog),
          read: async () => { reads++; return structuredClone(source); },
          write: async () => { writes.push("catalog"); }
        };
      }});
      const readSettings = current.start();
      const firstRequests = await Promise.all(["deny.test", "cdn.ads.test", "safe.ads.test", "ad.doubleclick.net"]
        .map(host => current.blocked("https://" + host + "/first")));
      assert.deepEqual(firstRequests, [true, true, false, true]);
      const result = await readSettings();
      assert.equal(result.ok, true, result.error);
      assert.ok(!result.recovery);
      assert.equal(await current.blocked("https://cdn.ads.test/icon"), true);
      assert.equal(await current.blocked("https://safe.ads.test/icon"), false);
      assert.equal(await current.blocked("https://safe.test/icon"), false);
    }
    assert.equal(reads, 1);
    assert.deepEqual(writes, [key]);
    assert.deepEqual((await local.get("settings")).settings, settings);
  }
});

test("a malformed session snapshot cannot preserve grants or suppress durable filtering", async () => {
  const {local, session, dnr} = setup({settings: {enabled: true, mode: "listed", blocklist: ["deny.test"]}});
  await dnr.updateDynamicRules({addRules: [deny]});
  const permit = {id: 40, priority: 10, action: {type: "allow"},
    condition: {requestDomains: ["deny.test"], tabIds: [-1], initiatorDomains: ["netwarden"],
      requestMethods: ["get"], urlFilter: "|https://", resourceTypes: ["xmlhttprequest"]}};
  await dnr.updateSessionRules({addRules: [permit]});
  const {ladybirdNetworkRules} = await session.get("ladybirdNetworkRules");
  ladybirdNetworkRules.rules.push(permit);
  await session.set({ladybirdNetworkRules});
  const restarted = setup({local, session});
  restarted.start();
  assert.equal((await restarted.dnr.getSessionRules()).length, 0);
  assert.equal(await restarted.blocked("https://deny.test/icon"), true);
  assert.equal(await restarted.blocked("https://safe.test/icon"), false);
  assert.deepEqual((await session.get("ladybirdNetworkRules")).ladybirdNetworkRules.rules, []);
});

test("storage read errors reject operations without treating the cache as empty", async () => {
  for (const store of ["local", "session"]) {
    const first = setup();
    await first.dnr.updateDynamicRules({addRules: [deny]});
    const saved = first[store];
    const read = saved.get;
    const writes = [];
    for (const target of [first.local, first.session]) {
      const persist = target.set;
      target.set = patch => { writes.push(...Object.keys(patch)); return persist(patch); };
    }
    saved.get = async () => { throw new Error("Read failed"); };
    const resumed = setup({local: first.local, session: first.session});
    await assert.rejects(resumed.dnr.getDynamicRules(), /Read failed/);
    await assert.rejects(resumed.dnr.updateDynamicRules({removeRuleIds: [3]}), /Read failed/);
    assert.deepEqual(writes, []);
    saved.get = read;
    assert.equal(await resumed.blocked("https://deny.test/icon"), true);
    assert.deepEqual(structuredClone(await resumed.dnr.getDynamicRules()), [deny]);
  }
});

test("a rejected repair blocks the pending request and retries from unchanged settings", async () => {
  const local = area({
    settings: {enabled: true, mode: "listed", blocklist: ["deny.test"]},
    ladybirdNetworkRules: {version: JSON.parse(files["manifest.json"]).version, legacy: false, rules: [deny, deny]}
  });
  const save = local.set;
  let attempts = 0;
  local.set = patch => {
    assert.deepEqual(Object.keys(patch), ["ladybirdNetworkRules"]);
    if (++attempts === 1) throw new Error("Quota");
    return save(patch);
  };
  const resumed = setup({local});
  resumed.start();
  assert.equal(await resumed.blocked("https://deny.test/image"), true);
  assert.equal(attempts, 1);
  assert.equal(await resumed.blocked("https://safe.test/image"), false);
  assert.equal(await resumed.blocked("https://deny.test/image"), true);
  assert.equal(await resumed.blocked("https://ad.doubleclick.net/image"), true);
  assert.equal(attempts, 2);
});

const cacheKey = "ladybirdNetworkRules";

async function storedPolicy(overrides = {}) {
  const first = setup({settings: {enabled: true, mode: "listed", blockWebSockets: true,
    restrictBaseUri: true, blockResources: true, blocklist: ["deny.test"], pausedSites: ["pause.test"],
    allowlist: ["allow.test"], ...overrides}});
  const result = await first.start()();
  assert.equal(result.ok, true, result.error);
  return {local: first.local, session: first.session};
}

function interceptCache(area, intercept) {
  const get = area.get;
  let calls = 0;
  area.get = keys => keys === cacheKey ? intercept(++calls, () => get(keys)) : get(keys);
  return () => calls;
}

test("a cold burst shares one retry of the failed cache and never replays storage writes", async () => {
  for (const failed of ["local", "session"]) {
    for (const synchronous of [true, false]) {
      const stores = await storedPolicy();
      const calls = {};
      const writes = [];
      for (const [name, area] of Object.entries(stores)) {
        calls[name] = interceptCache(area, (n, read) => {
          if (failed !== name || n > 1) return read();
          if (synchronous) throw new Error("Read interrupted");
          return Promise.reject(new Error("Read interrupted"));
        });
        area.set = async patch => { writes.push(Object.keys(patch)); };
      }
      const {blocked} = setup(stores);
      const decisions = await Promise.all(Array.from({length: 32}, (_, i) =>
        blocked(i % 2 ? "wss://deny.test/live" : "https://good.test/icon")));
      assert.deepEqual(decisions, decisions.map((_, i) => !!(i % 2)));
      assert.equal(calls[failed](), 2);
      assert.equal(calls[failed === "local" ? "session" : "local"](), 1);
      assert.deepEqual(writes, []);
      assert.equal(await blocked("https://deny.test/icon"), true);
      assert.equal(calls[failed](), 2);
    }
  }
});

test("session read loss retains durable filtering, document pauses and header protection", async () => {
  const stores = await storedPolicy();
  let unreadable = true;
  interceptCache(stores.session, (_, read) => unreadable ? Promise.reject(new Error("Session unavailable")) : read());
  const {blocked, headers, dnr, start} = setup(stores);
  start();
  const pause = {documentUrl: "https://pause.test/"};
  const page = {documentUrl: "https://work.test/"};
  const requests = [
    ["wss://deny.test/socket", pause], ["wss://allow.test/socket", page],
    ["https://ad.doubleclick.net/icon", page], ["https://ad.doubleclick.net/icon", pause],
    ["https://allow.test/icon", pause], ["https://deny.test/icon", pause],
    ["https://ad.doubleclick.net/icon", {...page, tabId: 7, incognito: true}]
  ];
  const batch = () => Promise.all(requests.map(([url, info]) => blocked(url, info)));
  assert.deepEqual(await batch(), [true, false, true, false, false, true, true]);
  const result = await headers("https://work.test/", {type: "main_frame", responseHeaders: []});
  assert.equal(result.responseHeaders[0].value, "base-uri 'self'");
  await assert.rejects(dnr.updateSessionRules({removeRuleIds: [1]}), /Session unavailable/);
  unreadable = false;
  assert.deepEqual(await batch(), [true, false, true, false, false, true, true]);
  assert.ok((await dnr.getDynamicRules()).some(rule => rule.id === 3));
});

test("unreadable session grants cannot weaken navigation or leak a pause across tabs", async () => {
  for (const mode of ["external", "all"]) {
    const stores = await storedPolicy({mode});
    interceptCache(stores.session, () => Promise.reject(new Error("Unavailable")));
    const {blocked, start} = setup(stores);
    start();
    const link = {type: "main_frame", originUrl: "https://work.example.org/"};
    assert.equal(await blocked("https://external.example.com/", link), true);
    assert.equal(await blocked("https://work.example.org/page", link), mode === "all");
    assert.equal(await blocked("https://external.example.com/", {type: "main_frame"}), false);
    assert.equal(await blocked("https://external.example.com/", {...link, originUrl: "https://pause.test/"}), false);
    assert.equal(await blocked("https://allow.test/", link), false);
    assert.equal(await blocked("https://deny.test/", {...link, originUrl: "https://pause.test/"}), true);
  }
});

test("a durable outage respects explicit standby only outside an interrupted restore", async () => {
  for (const phase of ["enabled", "disabled", "pending", "rollback", "unknown"]) {
    const stores = await storedPolicy({enabled: phase === "enabled"});
    if (phase === "pending") await stores.local.set({restorePending: true});
    if (phase === "unknown") await stores.local.remove("settings");
    const writes = [];
    let failed = true;
    interceptCache(stores.local, (_, read) => failed ? Promise.reject(new Error("Offline")) : read());
    for (const area of Object.values(stores)) area.set = async patch => { writes.push(Object.keys(patch)); };
    const {blocked, dnr} = setup({...stores, prepare(_, manifest, context) {
      if (phase === "rollback") context.NetwardenImportStore.snapshot = async () =>
        ({version: 0, entries: [], rollback: {enabled: true}});
    }});
    assert.equal(await blocked("wss://deny.test/live"), phase !== "disabled", phase);
    await assert.rejects(dnr.getDynamicRules(), /Offline/);
    await assert.rejects(dnr.updateDynamicRules({removeRuleIds: [3]}), /Offline/);
    assert.deepEqual(writes, []);
    failed = false;
    assert.equal(await blocked("https://good.test/icon"), false);
    assert.equal(await blocked("wss://deny.test/live"), phase === "enabled");
    assert.deepEqual(writes, []);
  }
});

test("secure sockets follow the socket switch without widening an HTTP allow", async () => {
  const first = setup({settings: {enabled: true, mode: "listed", blocklist: ["deny.test"], blockWebSockets: false}});
  const send = first.start();
  assert.ok((await send()).ok);
  for (const enabled of [false, true, false]) {
    const reply = await send({type: "updateSettings", patch: {blockWebSockets: enabled}});
    assert.equal(reply.ok, true, reply.error);
    assert.equal(await first.blocked("https://deny.test/page"), true);
    for (const protocol of ["wss", "ws"]) {
      assert.equal(await first.blocked(protocol + "://child.deny.test:9443/chat", {type: "other"}), enabled);
      assert.equal(await first.blocked(protocol + "://notdeny.test:9443/chat", {type: "websocket"}), false);
    }
  }
});

test("an unreadable durable rule cache uses only a complete read-only policy and never publishes it", async () => {
  const {catalog, source, saved} = await importedPolicy({enabled: true, mode: "listed", blockWebSockets: true,
    blocklist: ["deny.test"], pausedSites: ["pause.test"], restrictOutbound: true,
    outboundProfiles: ["work.test good.test"]});
  for (const damage of [
    null, rules => rules.pop(), rules => rules[0].id++, rules => rules.push(rules[0]),
    rules => { rules[0].action.type = "allow"; }
  ]) {
    const local = area(structuredClone(saved));
    const session = area();
    const writes = [];
    for (const store of [local, session]) store.set = async patch => { writes.push(Object.keys(patch)); };
    let failed = true;
    interceptCache(local, (_, read) => failed ? Promise.reject(new Error("Cache offline")) : read());
    const current = setup({local, session, prepare(_, manifest, context) {
      context.NetwardenImportStore = {
        snapshot: async () => structuredClone(catalog),
        read: async () => {
          const rules = structuredClone(source);
          damage?.(rules);
          return rules;
        },
        write: async () => { writes.push("catalog"); }
      };
    }});
    current.start();
    const pause = {documentUrl: "https://pause.test/"};
    const outbound = {originUrl: "https://work.test/", type: "xmlhttprequest"};
    const batch = () => Promise.all([
      current.blocked("wss://deny.test/live", pause), current.blocked("wss://ads.test/live"),
      current.blocked("wss://safe.ads.test/live"), current.blocked("https://ad.doubleclick.net/icon"),
      current.blocked("https://ad.doubleclick.net/icon", pause), current.blocked("https://other.test/x", outbound),
      current.blocked("https://good.test/x", outbound)
    ]);
    const expected = [true, true, false, true, false, true, false];
    assert.deepEqual(await batch(), damage ? expected.map(() => true) : expected);
    await assert.rejects(current.dnr.updateDynamicRules({removeRuleIds: [3]}), /Cache offline/);
    failed = false;
    assert.deepEqual(await batch(), expected);
    assert.deepEqual(writes, []);
    assert.deepEqual(await local.get(null), saved);
  }
});

test("persistent session loss does not rebuild the large durable index for every sequential event", async () => {
  const stores = await storedPolicy();
  let failed = true;
  const reads = interceptCache(stores.local, (_, read) => read());
  interceptCache(stores.session, (_, read) => failed ? Promise.reject(new Error("Interrupted")) : read());
  const current = setup(stores);
  current.start();
  for (let i = 0; i < 16; i++) {
    assert.equal(await current.blocked(i % 2 ? "wss://deny.test/live" : "https://normal.test/"), !!(i % 2));
  }
  assert.ok(reads() <= 2, "repeated durable cache reads during the same outage");
  failed = false;
  const before = reads();
  await current.dnr.getDynamicRules();
  assert.ok(reads() > before, "after session recovery, refresh durable data before allowing edits");
});

test("two rejected rule caches share a validated policy without inheriting session permissions", async () => {
  const {saved, source, catalog} = await importedPolicy({enabled: true, mode: "listed", blockWebSockets: true,
    blocklist: ["deny.test"], pausedSites: ["pause.test"], restrictBaseUri: true});
  const permit = {id: 40, priority: 10, action: {type: "allow"},
    condition: {tabIds: [-1], initiatorDomains: ["netwarden"], requestDomains: ["deny.test"],
      urlFilter: "|https://", resourceTypes: ["xmlhttprequest"], requestMethods: ["get"]}};
  for (const restored of ["local", "session"]) {
    const local = area(structuredClone(saved));
    const session = area({[cacheKey]: {version: saved[cacheKey].version, rules: [permit]}});
    const failed = new Set(["local", "session"]);
    const writes = [];
    for (const store of [local, session]) {
      const set = store.set;
      store.set = patch => { if (failed.size) writes.push(...Object.keys(patch)); return set(patch); };
    }
    const durableReads = interceptCache(local, (_, read) => {
      if (failed.has("local")) throw new Error("Durable cache unavailable");
      return read();
    });
    const sessionReads = interceptCache(session, (_, read) =>
      failed.has("session") ? Promise.reject(new Error("Session cache unavailable")) : read());
    let feedReads = 0;
    const current = setup({local, session, prepare(_, manifest, context) {
      context.NetwardenImportStore = {
        snapshot: async () => structuredClone(catalog),
        read: async () => { feedReads++; return structuredClone(source); },
        write: async () => { writes.push("catalog"); }
      };
    }});
    const send = current.start();
    const paused = {documentUrl: "https://pause.test/"};
    const batch = () => Promise.all([
      current.blocked("wss://deny.test/live", paused), current.blocked("wss://ads.test/live"),
      current.blocked("wss://safe.ads.test/live"), current.blocked("https://ad.doubleclick.net/img"),
      current.blocked("https://ad.doubleclick.net/img", paused), current.blocked("https://ordinary.test/img")
    ]);
    const expected = [true, true, false, true, false, false];
    // Let the worker complete its independent startup checks before counting
    // the cache reads caused by this wave of blocking listeners.
    await new Promise(resolve => setImmediate(resolve));
    const before = [durableReads(), sessionReads(), feedReads];
    assert.equal(before[0], 2, "one durable read and one retry at startup");
    assert.ok(before[1] >= 2, "the session cache also failed at startup");
    const burst = Array.from({length: 8}, batch);
    assert.deepEqual(await Promise.all(burst), burst.map(() => expected));
    // While the session probe fails, reading the durable cache again cannot
    // restore both halves. Only the authoritative settings and feeds matter.
    assert.deepEqual([durableReads() - before[0], sessionReads() - before[1], feedReads - before[2]], [0, 2, 1]);
    const page = {id: current.chrome.runtime.id, url: "https://work.test/", origin: "https://work.test",
      frameId: 0, tab: {id: 8, incognito: false}};
    const reply = await send({type: "getSettings", hadPasswordGuard: false}, page);
    assert.equal(reply.settings?.cosmeticFiltering, true);
    assert.deepEqual(reply.settings.pausedSites, []);
    assert.equal((await send()).ok, false);
    assert.equal((await send({type: "updateSettings", patch: {enabled: false}})).ok, false);
    const headers = await current.headers(page.url, {type: "main_frame", responseHeaders: []});
    assert.equal(headers.responseHeaders[0].value, "base-uri 'self'");
    const download = {type: "xmlhttprequest", originUrl: origin + "/background.html", tabId: -1};
    assert.equal(await current.blocked("https://deny.test/feed", download), true);
    await assert.rejects(current.dnr.updateDynamicRules({removeRuleIds: [3]}));
    await assert.rejects(current.dnr.updateSessionRules({removeRuleIds: [40]}));
    failed.delete(restored);
    assert.deepEqual(await batch(), expected);
    assert.equal(durableReads() - before[0], restored === "local" ? 0 : 2);
    assert.equal(await current.blocked("https://deny.test/feed", download), true);
    assert.deepEqual(writes, []);
    assert.deepEqual(await local.get(null), saved);
    const previousReads = durableReads();
    failed.clear();
    assert.deepEqual(await batch(), expected);
    assert.equal(durableReads(), previousReads + 1, "read the recovered durable snapshot before use");
    assert.equal(await current.blocked("https://deny.test/feed", download), true);
    assert.equal((await current.dnr.getSessionRules({ruleIds: [40]})).length, 0);
    assert.equal((await send()).ok, true);
  }
});

test("recovery retires orphaned permits before publication and preserves restrictive rules", async () => {
  const {local, session} = await storedPolicy();
  const block = {id: 1, priority: 2, action: {type: "block"},
    condition: {resourceTypes: ["main_frame"], requestDomains: ["warn.test"]}};
  const permit = {id: 80, priority: 3, action: {type: "allow"},
    condition: {regexFilter: String.raw`^https://warn\.test/page$`, isUrlFilterCaseSensitive: true,
      resourceTypes: ["main_frame"], requestMethods: ["get"], initiatorDomains: ["netwarden"], tabIds: [7]}};
  const {version} = (await local.get(cacheKey))[cacheKey];
  await session.set({[cacheKey]: {version, rules: [block, permit]}});
  let fault = true;
  interceptCache(session, (_, read) => fault ? Promise.reject(new Error("Session interrupted")) : read());
  const save = session.set;
  let writes = 0;
  session.set = patch => {
    if (++writes === 1) throw new Error("Cannot retire old permit");
    return save(patch);
  };
  const current = setup({local, session});
  const visit = () => current.blocked("https://warn.test/page",
    {tabId: 7, type: "main_frame", originUrl: origin + "/warning.html"});
  await assert.rejects(current.dnr.getSessionRules(), /Session interrupted/);
  fault = false;
  await assert.rejects(current.dnr.getSessionRules(), /Cannot retire old permit/);
  assert.equal(writes, 1);
  assert.deepEqual((await session.get(cacheKey))[cacheKey].rules, [block, permit]);
  assert.equal(await visit(), true);
  assert.deepEqual((await session.get(cacheKey))[cacheKey].rules, [block]);
  assert.equal(writes, 2);
  await current.dnr.updateSessionRules({addRules: [permit]});
  assert.equal(await visit(), false);
  await current.dnr.updateSessionRules({removeRuleIds: [80]});
  assert.equal(await visit(), true);
});

test("degraded decisions refuse incomplete rules or a policy change during list loading", async () => {
  const {saved, source, catalog} = await importedPolicy({enabled: true, mode: "listed", blocklist: ["deny.test"]});
  for (const fault of ["session", "generation", "settings", "ids", "pending", "rollback", "missing", "grant", "unreadable"]) {
    const values = structuredClone(saved);
    const metadata = structuredClone(catalog);
    const local = area(values), session = area();
    const writes = [];
    for (const store of [local, session]) {
      if (fault !== "session" || store === session) {
        interceptCache(store, () => Promise.reject(new Error("Unreadable rules")));
      }
      store.set = async patch => { writes.push(...Object.keys(patch)); };
    }
    let reads = 0;
    const current = setup({local, session, prepare(_, manifest, context) {
      context.NetwardenImportStore = {
        snapshot: async () => structuredClone(metadata),
        read: async () => {
          reads++;
          const rules = structuredClone(source);
          if (fault === "generation") metadata.version++;
          if (fault === "session" || fault === "settings") values.settings.blocklist = ["ordinary.test"];
          if (fault === "ids") metadata.entries[0].ids[0]++;
          if (fault === "pending") values.restorePending = true;
          if (fault === "rollback") metadata.rollback = {enabled: true};
          if (fault === "missing") return [];
          if (fault === "grant") rules[0].action.type = "allow";
          if (fault === "unreadable") throw new Error("Lists unavailable");
          return rules;
        }
      };
    }});
    current.start();
    assert.equal(await current.blocked("https://ordinary.test/"), true, fault);
    assert.equal(reads, 1, fault);
    assert.deepEqual(writes, [], fault);
  }
});

test("only explicit standby outside a restore can bypass a double outage without usable rules", async () => {
  const values = {settings: {enabled: false}};
  const local = area(values), session = area();
  for (const store of [local, session]) interceptCache(store, () => Promise.reject(new Error("Cache offline")));
  const metadata = {version: 0, entries: []};
  const current = setup({local, session, prepare(_, manifest, context) {
    context.NetwardenImportStore.snapshot = async () => structuredClone(metadata);
  }});
  current.start();
  const probe = () => current.blocked("wss://ordinary.test/");
  assert.equal(await probe(), false);
  values.restorePending = true;
  assert.equal(await probe(), true);
  delete values.restorePending;
  metadata.rollback = {enabled: true};
  assert.equal(await probe(), true);
  delete metadata.rollback;
  assert.equal(await probe(), false);
  for (const invalid of [undefined, {}, {enabled: 0}, {enabled: true, mode: "unknown"}]) {
    values.settings = invalid;
    assert.equal(await probe(), true);
  }
  values.settings = {enabled: false};
  current.context.NetwardenImportStore.snapshot = async () => { throw new Error("Unknown restore state"); };
  assert.equal(await probe(), true);
});

test("a suspended cache read has a deadline and a late stale result cannot replace the recovered policy",
  {timeout: 10000}, async () => {
    const stores = await storedPolicy();
    let release;
    const stalled = new Promise(resolve => { release = resolve; });
    const calls = interceptCache(stores.local, (n, read) => n === 1 ? stalled : read());
    const current = setup(stores);
    const wave = Array.from({length: 24}, () => current.blocked("wss://deny.test/chat"));
    assert.deepEqual(await Promise.all(wave), wave.map(() => true));
    assert.equal(await current.blocked("https://good.test/icon"), false);
    assert.equal(calls(), 2);
    const snapshot = (await stores.local.get(null))[cacheKey];
    release({[cacheKey]: {...snapshot, rules: []}});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await current.blocked("wss://deny.test/chat"), true);
    assert.equal(await current.blocked("https://good.test/icon"), false);
    assert.equal(calls(), 2);
  });

test("two stalled reads do not accumulate more operations and release only a fresh decision",
  {timeout: 10000}, async () => {
    const stores = await storedPolicy();
    const pending = [Promise.withResolvers(), Promise.withResolvers()];
    const count = interceptCache(stores.local, (n, read) => n <= 2 ? pending[n - 1].promise : read());
    const current = setup(stores);
    const wave = () => Promise.all(Array.from({length: 10}, () => current.blocked("wss://deny.test/live")));
    for (let i = 0; i < 4; i++) assert.ok((await wave()).every(Boolean));
    assert.equal(count(), 2);
    pending[1].resolve({});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await current.blocked("https://good.test/icon"), false);
    assert.equal(await current.blocked("wss://deny.test/live"), true);
    assert.equal(count(), 3);
    pending[0].reject(new Error("Late storage failure"));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(count(), 3);
    assert.equal(await current.blocked("wss://deny.test/live"), true);
  });

test("a session outage cannot revive a previous pause or an outdated manual list", async () => {
  const stores = await storedPolicy({mode: "external", blocklist: ["former.test"], pausedSites: ["old.example.org"]});
  const settings = (await stores.local.get("settings")).settings;
  const revised = {...settings, blocklist: ["deny.test"], pausedSites: ["new.example.org"]};
  await stores.local.set({settings: revised});
  interceptCache(stores.session, () => Promise.reject(new Error("Session read rejected")));
  const before = await stores.local.get(null);
  const current = setup(stores);
  current.start();
  async function checkPause(old, active) {
    for (const [site, paused] of [[old, false], [active, true]]) {
      const source = {documentUrl: "https://" + site + "/", originUrl: "https://" + site + "/"};
      assert.equal(await current.blocked("wss://deny.test/live", source), true);
      assert.equal(await current.blocked("wss://former.test/live", source), false);
      assert.equal(await current.blocked("https://ad.doubleclick.net/img", source), !paused);
      assert.equal(await current.blocked("https://other.example.com/", {...source, type: "main_frame"}), !paused);
    }
  }
  await checkPause("old.example.org", "new.example.org");
  assert.deepEqual(await stores.local.get(null), before);
  await stores.local.set({settings: {...revised, pausedSites: ["next.example.org"]}});
  await checkPause("new.example.org", "next.example.org");
  await stores.local.set({restorePending: true});
  assert.equal(await current.blocked("https://ordinary.test/image"), true);
  await stores.local.set({restorePending: false, settings: {...settings, enabled: false}});
  assert.equal(await current.blocked("wss://deny.test/live"), false);
});

test("only authenticated regular top documents can recover redacted settings after a cache rejection", async () => {
  for (const failed of ["local", "session"]) {
    const stores = await storedPolicy({outboundProfiles: ["work.test good.test"], restrictOutbound: true,
      siteLevels: ["work.test enhanced", "minimal.test essential"]});
    const writes = [];
    let now = 0;
    for (const area of Object.values(stores)) area.set = async patch => { writes.push(Object.keys(patch)); };
    interceptCache(stores[failed], () => Promise.reject(new Error("Unavailable")));
    const current = setup({...stores, prepare(_, manifest, context) {
      context.performance = {now: () => now};
    }});
    const send = current.start();
    const page = (host = "work.test") => ({id: current.chrome.runtime.id, url: "https://" + host + "/",
      origin: "https://" + host, frameId: 0, tab: {id: 8, incognito: false}});
    const input = {type: "getSettings", hadPasswordGuard: false};
    assert.equal((await send(input, page())).ok, false);
    assert.equal(await current.blocked("https://work.test/", {type: "main_frame"}), false);
    const reply = await send(input, page());
    assert.equal(reply.ok, true, reply.error);
    assert.equal(reply.settings.cosmeticFiltering, true);
    assert.equal(reply.settings.filterLevel, "enhanced");
    assert.equal(reply.settings.siteLevels, undefined);
    for (const key of ["pausedSites", "scriptProfiles", "outboundProfiles"]) assert.deepEqual(reply.settings[key], []);
    const paused = await send(input, page("pause.test"));
    assert.equal(paused.settings.enabled, false);
    assert.deepEqual(paused.settings.blocklist, []);
    assert.equal((await send(input, page("minimal.test"))).settings.cosmeticFiltering, false);
    for (const override of [{id: "other"}, {origin: "null"}, {origin: "https://other.test"},
      {frameId: 1}, {tab: {id: 8, incognito: true}}, {tab: {id: 8}}, {url: "about:blank"}]) {
      const result = await send(input, {...page(), ...override});
      assert.equal(result.ok, false);
      assert.equal(result.settings, undefined);
    }
    for (const message of [{...input, includeSettings: false}, {...input, hadPasswordGuard: 1},
      {type: "updateSettings", patch: {enabled: false}}, {type: "getDashboard"}]) {
      assert.equal((await send(message, page())).ok, false);
    }
    assert.equal((await send()).ok, false);
    now = 1001;
    assert.equal((await send(input, page())).ok, false);
    assert.deepEqual(writes, []);
  }
});

test("document recovery rejects changed preferences, list generations, pending restores and unrelated errors", async () => {
  const stores = await storedPolicy();
  let catalog = {version: 0, entries: []};
  const current = setup({...stores, prepare(_, manifest, context) {
    context.NetwardenImportStore.snapshot = async () => structuredClone(catalog);
    interceptCache(stores.session, () => Promise.reject(new Error("Unavailable")));
  }});
  const send = current.start();
  const page = {id: current.chrome.runtime.id, url: "https://work.test/", origin: "https://work.test",
    frameId: 0, tab: {id: 8, incognito: false}};
  const input = {type: "getSettings", hadPasswordGuard: true};
  const get = () => send(input, page);
  assert.equal(await current.blocked("https://work.test/", {type: "main_frame"}), false);
  assert.equal((await get()).ok, true);
  assert.equal(await current.documentPolicy(input, current.context.sourceOf(page), new Error("Unrelated")), undefined);
  catalog = {version: 1, entries: []};
  assert.equal((await get()).ok, false);
  catalog = {version: 0, entries: [], rollback: {enabled: false}};
  assert.equal((await get()).ok, false);
  catalog = {version: 0, entries: []};
  await stores.local.set({restorePending: true});
  assert.equal((await get()).ok, false);
  const {settings} = await stores.local.get("settings");
  await stores.local.set({restorePending: false, settings: {...settings, cosmeticFiltering: false}});
  assert.equal((await get()).ok, false);
  await stores.local.remove("settings");
  assert.equal((await get()).ok, false);
});
