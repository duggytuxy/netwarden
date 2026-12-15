"use strict";

const assert = require("node:assert/strict");
const {webcrypto} = require("node:crypto");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const hour = 3600000;

test("the refresh catalog retains only bounded per-file validators for the packaged group", () => {
  const {feeds, sources} = fixture();
  sources.ublockParts = Array(5).fill("https://lists.example.test/file.txt");
  const parts = [{etag: '"a"', other: "discard"}, {etag: "\n"}, null, {etag: "x".repeat(1025)},
    {lastModified: "Mon, 14 Dec 2026 10:00:00 GMT", parts: []}];
  assert.deepEqual(structuredClone(feeds.validators({parts, etag: '"shared"'})),
    {parts: [{etag: '"a"'}, {}, {}, {}, {lastModified: "Mon, 14 Dec 2026 10:00:00 GMT"}]});
  assert.deepEqual(structuredClone(feeds.validators({parts: parts.slice(1)})), {});
});

function fixture() {
  let now = 3 * hour;
  const entries = [], alarms = new Map(), writes = [], results = [], calls = [];
  const sources = {
    presets: {hagezi: "https://lists.example.test/verified.txt", oisd: "https://big.oisd.nl/",
      stevenblack: "https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts"},
    categoryFor() { return undefined; },
    normalizeUrl(url) { return new URL(url).href; },
    async fetchUpdate(url, headers) { calls.push([url, headers]); return {notModified: true}; },
    async readFile(file) { return file.text(); }
  };
  const context = vm.createContext({URL, AbortController, setTimeout, clearTimeout, crypto: webcrypto, NetwardenListSources: sources,
    NetwardenSettingsBackup: {validFileName: name => name.endsWith(".txt")},
    Date: class extends Date { static now() { return now; } },
    chrome: {storage: {local: {set: async value => writes.push(value)}}, alarms: {
      get: async name => alarms.get(name), create: async (name, value) => alarms.set(name, value),
      clear: async name => alarms.delete(name)
    }}
  });
  vm.runInContext(readFileSync(path.join(__dirname, "../extension/feed-refresh.js"), "utf8"), context);
  const feeds = context.NetwardenFeedRefresh;
  const timer = feeds.create(async () => entries, async (entry, result, time) => {
    results.push([entry, result]); entry.source.lastChecked = time;
    return true;
  });
  return {entries, calls, results, writes, alarms, sources, feeds, timer, tick(n) { now += n; }};
}

test("the earliest source retains its one-hour deadline independent of the import time of other lists", async () => {
  const f = fixture();
  const add = async url => {
    const source = await f.feeds.forImport({type: "https", url, validators: {etag: '"v1"'}});
    f.entries.push({summary: {name: "source" + f.entries.length}, source});
  };
  await add("https://a.test/feed?secret=token");
  f.tick(hour / 2);
  await add("https://b.test/feed");
  await f.timer.schedule();
  assert.equal(f.alarms.get(f.feeds.alarmName).when, 4 * hour);
  await f.timer.run();
  assert.equal(f.calls.length, 0);
  f.tick(hour / 2);
  await Promise.all([f.timer.run(), f.timer.run()]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][1].etag, '"v1"');
  assert.equal(f.alarms.get(f.feeds.alarmName).when, 4.5 * hour);
  assert.equal(f.writes.length, 1);
  const info = f.feeds.info(f.entries);
  assert.equal(info.source0.origin, "https://a.test");
  assert.doesNotMatch(JSON.stringify(info), /token|secret|\/feed/);
});

test("public preset labels require an exact network source, independent of the stored name", () => {
  const {feeds, sources} = fixture();
  const url = sources.presets.hagezi;
  const items = feeds.info([
    {summary: {name: "renamed"}, source: {type: "https", url}},
    {summary: {name: "copy"}, source: {type: "snapshot"}},
    {summary: {name: "hagezi"}, source: {type: "https", url: url + "?access=fixture"}}
  ]);
  assert.equal(items.renamed.preset, "hagezi");
  assert.equal(items.copy.preset, undefined);
  assert.equal(items.hagezi.preset, undefined);
  assert.doesNotMatch(JSON.stringify(items), /verified\.txt|access=fixture/);
});

test("only exact preset labels are reconnected during migration and each source retains its generation", () => {
  const {feeds, sources} = fixture();
  for (const [name, expected] of [["lists.example.test/verified.txt","https"],
    [sources.presets.oisd.slice(8),"snapshot"], [sources.presets.stevenblack.slice(8),"snapshot"],
    ["https://lists.example.test/verified.txt","snapshot"], ["lists.example.test/custom.txt","snapshot"]]) {
    const entry = {summary: {name}};
    assert.equal(feeds.migrate(entry), true);
    assert.equal(entry.source.type, expected);
    if (expected === "snapshot") assert.equal(entry.source.status, "needsReconnect");
    const id = entry.source.id;
    assert.equal(feeds.migrate(entry), false);
    assert.equal(entry.source.id, id);
  }
});

test("legacy and restored DNS presets schedule a fresh download while named snapshots retain their provenance", async () => {
  const {feeds, sources} = fixture();
  sources.presets.adguard = "https://lists.example.test/dns.txt";
  const summary = {name: "lists.example.test/dns.txt", blocked: 2};
  const preset = await feeds.forImport({type: "https", url: sources.presets.adguard, validators: {etag: '"dns"'}});
  assert.equal(preset.dnsEndAnchors, true);
  assert.equal(preset.validators.etag, '"dns"');
  for (const source of [undefined, {type: "https", url: sources.presets.adguard, id: "restored",
    status: "current", lastChecked: null, lastUpdated: null}]) {
    const entry = {summary, source, ids: [100], fingerprint: "old"};
    assert.equal(feeds.migrate(entry), true);
    assert.equal(entry.source.dnsEndAnchors, true);
    assert.equal(entry.source.lastChecked, null);
    assert.deepEqual({...entry.source.validators}, {});
    assert.equal(entry.fingerprint, undefined);
    assert.deepEqual(entry.ids, [100]);
    assert.equal(feeds.migrate(entry), false);
  }
  for (const source of [await feeds.forImport(), await feeds.forImport({type: "https", url: sources.presets.adguard + "?copy=1"})]) {
    const entry = {summary, source, fingerprint: "generic"};
    assert.equal(feeds.migrate(entry), false);
    assert.equal(entry.source.dnsEndAnchors, undefined);
    assert.equal(entry.fingerprint, "generic");
  }
});

test("a revoked file requires reconnection without prompting and asynchronous failures leave later sources eligible", async () => {
  const f = fixture();
  const file = (name, permission) => ({kind: "file", name,
    queryPermission: async () => permission, getFile: async () => ({text: async () => "updated.test"})});
  let n = 0;
  for (const permission of ["denied", "granted"]) {
    const handle = file((++n) + ".txt", permission);
    const source = await f.feeds.forImport({type: "file", filename: handle.name, token: webcrypto.randomUUID()}, () => handle);
    f.entries.push({source, summary: {name: handle.name}});
  }
  f.sources.fetchUpdate = async () => { throw new Error("Offline"); };
  f.entries.push({summary: {name: "remote"}, source: await f.feeds.forImport({type: "https", url: "https://feed.test/"})});
  f.tick(hour + 10);
  await f.timer.run();
  const byName = new Map(f.results.map(([e, r]) => [e.summary.name, r]));
  assert.equal(byName.get("1.txt").status, "needsReconnect");
  assert.equal(byName.get("2.txt").text, "updated.test");
  assert.equal(byName.get("remote").status, "error");
  assert.equal(f.writes.length, 1);
});

test("a later HTTPS check can finish while an earlier local file is still opening", async () => {
  const f = fixture();
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const file = {kind: "file", name: "local.txt", queryPermission: async () => "granted",
    async getFile() { started.resolve(); await resume.promise; return new Blob(["one.test"]); }};
  const source = await f.feeds.forImport({type: "file", token: webcrypto.randomUUID(), filename: file.name}, () => file);
  f.entries.push({summary: {name: "local"}, source});
  f.tick(hour + 10);
  const pending = f.timer.run();
  await started.promise;
  const remote = await f.feeds.forImport({type: "https", url: "https://lists.example/second"});
  remote.lastChecked = null;
  f.entries.push({summary: {name: "remote"}, source: remote});
  try {
    await f.timer.run();
    assert.equal(f.calls.length, 1);
    assert.equal(f.results[0][0].source.id, remote.id);
  } finally { resume.resolve(); await pending; }
});

test("retiring a category leaves a removable manual subscription without reassignment", async () => {
  const {feeds, sources} = fixture();
  const url = "https://lists.example.test/topic";
  sources.categoryFor = address => address === url ? "topic" : undefined;
  const source = await feeds.forImport({type: "https", url, category: "topic"});
  const entry = {summary: {name: "topic"}, source};
  assert.equal(feeds.migrate(entry), false);
  assert.equal(feeds.info([entry]).topic.viaCategory, true);
  const oldId = source.id;
  sources.categoryFor = () => undefined;
  assert.equal(feeds.migrate(entry), true);
  assert.equal(feeds.migrate(entry), false);
  assert.equal(feeds.info([entry]).topic.viaCategory, false);
  assert.equal(source.category, undefined);
  assert.equal(source.id, oldId);
  assert.equal(source.url, url);
  assert.equal(source.type, "https");
  sources.categoryFor = address => address === url ? "topic" : undefined;
  assert.equal(feeds.migrate(entry), false);
  assert.equal(feeds.info([entry]).topic.viaCategory, false);
  const local = {summary: {name: url.slice(8)}};
  assert.equal(feeds.migrate(local), true);
  assert.equal(local.source.type, "snapshot");
});
