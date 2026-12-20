"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const scripts = ["policy.js", "protection-rules.js", "auto-blocks.js"].map(file =>
  readFileSync(path.join(__dirname, "../extension", file), "utf8"));
const ttl = 24 * 60 * 60 * 1000;

function start(data = {}) {
  const calls = {reads: 0, writes: 0, rules: 0};
  let now = 1800000000000;
  let fail = false;
  const writes = [];
  const chrome = {
    extension: { inIncognitoContext: false },
    storage: { local: {
      async get(keys) {
        calls.reads++;
        if (keys === null) return structuredClone(data);
        return Object.fromEntries(keys.map(key => [key, structuredClone(data[key])]));
      },
      async set(update) {
        if (fail) { fail = false; throw new Error("Write failed"); }
        calls.writes++;
        writes.push(Object.keys(update));
        Object.assign(data, structuredClone(update));
      }
    }},
    declarativeNetRequest: {
      async getDynamicRules({ruleIds: [id]}) {
        calls.rules++;
        const condition = conditions.get(id);
        return condition ? [{id, action: {type: "block"}, condition}] : [];
      }
    }
  };
  const conditions = new Map([
    [100, {resourceTypes:["main_frame", "image"], requestDomains:["feed.test"], excludedRequestDomains:["safe.feed.test"]}],
    [101, {resourceTypes:["main_frame"], urlFilter:"|https://url.test/Exact?token=value|", isUrlFilterCaseSensitive:true}],
    [102, {resourceTypes:["image"], requestDomains:["images.test"]}],
    [103, {resourceTypes:["main_frame"], requestMethods:["get"], requestDomains:["get-only.test"]}]
  ]);
  const context = vm.createContext({chrome, URL, Date: class extends Date { static now() { return now; } }});
  for (const script of scripts) vm.runInContext(script, context);
  const api = context.NetwardenAutoBlocks;
  const record = (ruleId, url, type = "main_frame", extra = {}) => api.record({
    ruleId, url, type, incognito: false, version: 1, ...extra
  });
  return {api, record, data, chrome, calls, writes, conditions, setTime(t) { now = t; }, failWrite() { fail = true; }};
}

test("automatic history keeps only confirmed hosts and drops credentials, paths, query strings and fragments", async () => {
  const {record, api, data} = start();
  await record(50, "https://ads.example/banner", "image");
  await record(50, "https://pixel.google-analytics.com/event", "image");
  await record(51, "https://facebook.com/tr?id=secret", "image");
  await record(60, "https://ct.pinterest.com/v3/?id=secret", "ping");
  await record(61, "https://www.youtube.com/ytcs/adview?video=secret", "image");
  await record(52, "https://login:password@deceptive.test/private?q=secret#frag");
  await record(52, "https://sample@another.test/");
  assert.equal(await record(52, "missing-scheme"), false);
  assert.deepEqual(Array.from(await api.list(1), row => row.kind), ["ad", "tracker", "tracker", "tracker", "tracker", "deceptive", "deceptive"]);
  assert.deepEqual(structuredClone((await api.projection(1)).hosts), []);
  assert.doesNotMatch(JSON.stringify(data), /secret|password|login|banner|private|frag|https:/);
});

test("the Meta loader records tracker evidence without saving a URL or blocking the shared host", async () => {
  const {record, api, data} = start();
  const pixel = "https://connect.facebook.net/fr_FR/fbevents.js?token=private";
  assert.equal(await record(60, pixel, "script", {incognito: true}), false);
  assert.deepEqual(Array.from(await api.list(1)), []);
  await record(60, pixel, "script");
  assert.deepEqual(Array.from(await api.list(1), row => [row.host, row.kind]), [["connect.facebook.net", "tracker"]]);
  assert.deepEqual(structuredClone((await api.projection(1)).hosts), []);
  assert.doesNotMatch(JSON.stringify(data), /fr_FR|fbevents|token|private/);
});

test("video host telemetry and ad delivery keep separate categories without creating navigation blocks", async () => {
  const {api, record, data} = start();
  await record(50, "https://fresnel-events.vimeocdn.com/add/vimeo.play_video?session=private", "ping");
  await record(50, "https://pebed.dm-event.net/?session=private", "xmlhttprequest");
  await record(50, "https://edge.ads.twitch.tv/ads?session=private", "xmlhttprequest");
  await record(55, "https://arclight.vimeo.com/add/player-stats?session=private", "ping");
  await record(55, "https://lensflare.vimeo.com/add/vimeo.play_video?session=private", "ping");
  assert.deepEqual(Array.from(await api.list(1), row => row.kind), ["tracker", "tracker", "ad", "tracker", "tracker"]);
  assert.deepEqual(structuredClone((await api.projection(1)).hosts), []);
  assert.doesNotMatch(JSON.stringify(data), /session|private|play_video/);
});

test("YouTube ad metadata and CDN initialization store the hostname without blocking navigation", async () => {
  const {record, api, data} = start();
  await record(62, "https://www.youtube.com/get_video_info?el=adunit&video_id=private", "xmlhttprequest");
  await record(63, "https://video.googlevideo.com/initplayback?source=youtube&c=TVHTML5&oad=private", "xmlhttprequest");
  const entries = Array.from(await api.list(1), ({host, kind}) => [host, kind]);
  assert.deepEqual(entries, [["www.youtube.com", "ad"], ["video.googlevideo.com", "ad"]]);
  assert.deepEqual(structuredClone((await api.projection(1)).hosts), []);
  assert.doesNotMatch(JSON.stringify(data), /private|adunit|initplayback/);
});

test("scoped TV guide script diagnostics never turn into stored site blocks", async () => {
  const {record, api, calls} = start();
  for (const [id, kind] of [[64, "ad"], [65, "tracker"], [66, "tracker"]]) {
    assert.equal(api.kindFor(id, "www.programme-tv.net"), kind);
    assert.equal(await record(id, "https://www.programme-tv.net/fixture.js", "script"), false);
  }
  assert.deepEqual(calls, {reads: 0, writes: 0, rules: 0});
});

test("the compact legacy ad rule only records the LinkedIn tracking route", async () => {
  const {record, api} = start();
  assert.equal(await record(53, "https://video.test/_xa/ads_batch", "image"), false);
  assert.equal(await record(53, "https://linkedin.com/li/tscp/sct", "image"), true);
  assert.deepEqual(Array.from(await api.list(1), row => row.host), ["linkedin.com"]);
});

test("unknown, manual, generic and private matches do not create or prune stored history", async () => {
  const {api, record, chrome, calls} = start();
  for (const id of [-1, 1, 2, 3, 4, 5, 49, 58, 99]) await record(id, "https://unknown.test/");
  await record(100, "https://feed.test/", "main_frame", {incognito:true});
  await record(52, "https://sample@incognito.test/", "main_frame", {incognito: true});
  await record(50, "chrome://settings/");
  chrome.extension.inIncognitoContext = true;
  await record(50, "https://private.test/", "image");
  await api.clear(1);
  assert.deepEqual(structuredClone(await api.list(1)), []);
  assert.deepEqual(calls, {reads:0, writes:0, rules:0});
});

test("imported domain reuse requires the actual observed hostname, current native conditions and main-frame scope", async () => {
  const {api, record, data, calls} = start();
  const inputs = [
    [100, "https://a.feed.test/path", "image", true],
    [100, "https://safe.feed.test/", "image", false],
    [100, "https://x.safe.feed.test/", "image", false],
    [100, "https://notfeed.test/", "image", false],
    [101, "https://url.test/Exact?token=value", "main_frame", true],
    [101, "https://url.test/not-exact", "main_frame", false],
    [102, "https://images.test/image", "image", true],
    [103, "https://get-only.test/path", "main_frame", true]
  ];
  for (const [id, url, type, expected] of inputs) assert.equal(await record(id, url, type), expected);
  assert.deepEqual(Array.from((await api.projection(1)).hosts, e => e.host), ["a.feed.test"]);
  assert.deepEqual(data.autoNavigation.hosts.map(e => e.host), ["a.feed.test"]);
  assert.equal(calls.rules, 4);
  assert.doesNotMatch(JSON.stringify(data), /Exact|token|safe\.feed|notfeed/);
});

test("native exact URL evidence with an unrecognized restriction is excluded from history", async () => {
  const {record, api, conditions} = start();
  conditions.set(104, {resourceTypes: ["main_frame"], urlFilter: "|https://example.test/article|",
    isUrlFilterCaseSensitive: true, initiatorDomains: ["publisher.test"]});
  assert.equal(await record(104, "https://example.test/article"), false);
  assert.deepEqual(structuredClone(await api.list(1)), []);
});

test("concurrent repetitions reuse memory, keep fixed expiry and allow subsequent independent domain evidence", async () => {
  const {api, record, calls, setTime} = start();
  await record(50, "https://a.feed.test/image", "image");
  const expiresAt = (await api.list(1))[0].expiresAt;
  setTime(expiresAt - 1000);
  assert.equal(await record(100, "https://a.feed.test/next", "image"), true);
  const before = {...calls};
  await Promise.all(Array.from({length: 50}, () => record(100, "https://a.feed.test/repeat", "image")));
  assert.deepEqual(calls, before);
  const [cached] = (await api.projection(1)).hosts;
  assert.equal(cached.expiresAt, expiresAt);
  setTime(expiresAt);
  assert.deepEqual(structuredClone((await api.projection(1)).hosts), []);
  assert.equal((await api.list(1)).length, 0);
});

test("expiry and eviction remove early decisions, and the 5000-host limit does not renew recent repeats", async () => {
  const {api, record, data, setTime} = start();
  await record(100, "https://a.feed.test", "main_frame");
  const expire = (await api.list(1))[0].expiresAt;
  setTime(expire - ttl + 1);
  for (let i = 0; i < 5000; i++) await record(102, "https://entry" + i + ".images.test/image", "image");
  assert.equal((await api.list(1)).length, 5000);
  assert.deepEqual(data.autoNavigation.hosts, []);
  setTime(expire + 1);
  assert.deepEqual(structuredClone(await api.list(1)), []);
});

test("catalog changes invalidate imported decision IDs, preserve independent entries and publish an ordered projection", async () => {
  const {api, record, data, conditions} = start();
  await record(52, "https://sample@local.test/");
  await record(100, "https://a.feed.test");
  const first = data.autoNavigation.version;
  await api.invalidate(2);
  assert.deepEqual(data.autoNavigation.hosts, []);
  assert.ok(data.autoNavigation.version > first);
  assert.deepEqual(Array.from(await api.list(2), row => row.host), ["local.test"]);
  conditions.set(100, {resourceTypes:["main_frame"], requestDomains:["new.test"]});
  await record(100, "https://a.feed.test", "main_frame", {version:2});
  await record(100, "https://new.test", "main_frame", {version:2});
  assert.deepEqual(data.autoNavigation.hosts.map(row => row.host), ["new.test"]);
  const reboot = start(data);
  assert.deepEqual(Array.from((await reboot.api.projection(3)).hosts, row => row.host), []);
  const after = data.autoNavigation.version;
  await reboot.api.clear(3);
  assert.ok(data.autoNavigation.version > after);
  assert.equal((await reboot.api.list(3)).length, 0);
});

test("expired or inconsistent persisted projections are scrubbed on restart and write failures can be retried", async () => {
  const {api, record, data, failWrite} = start();
  failWrite();
  await assert.rejects(record(100, "https://feed.test"), /Write failed/);
  assert.equal((await api.list(1)).length, 0);
  await record(100, "https://feed.test");
  const reboot = start(data);
  reboot.setTime((await api.list(1))[0].expiresAt);
  assert.equal((await reboot.api.projection(1)).hosts.length, 0);
  assert.deepEqual(data.autoNavigation.hosts, []);
  data.autoNavigation.hosts = [{host:"unexpected.test", expiresAt:Date.now() + ttl}];
  const repaired = start(data);
  assert.equal((await repaired.api.projection(1)).hosts.length, 0);
  assert.deepEqual(data.autoNavigation.hosts, []);
});

test("site ad observations and threat matches remain local evidence without domain-wide navigation blocks", async () => {
  const {record, api} = start();
  for (const url of ["https://evil.linkedin.com/li/tscp/sct", "https://linkedin.com.example/li/tscp/sct",
    "https://www.linkedin.com/path", "https://example.test/"]) {
    assert.equal(await record(53, url), false);
  }
  const route = "https://www.linkedin.com/li/tscp/sct";
  assert.equal(await record(53, route, "main_frame", {incognito: true}), false);
  assert.equal(await record(53, route), true);
  assert.equal(await record(53, route), false);
  await record(53, "https://linkedin.com/li/tscp/sct");
  for (const id of [54, 55, 56, 57]) await record(id, "https://rule" + id + ".test/path");
  // A first-party ad fetch is counted without caching the site's playback hostname.
  assert.equal(await record(58, "https://video.test/_xa/ads_batch", "xmlhttprequest"), false);
  assert.equal(await record(59, "https://proxy.test/_z/example", "main_frame"), false);
  assert.equal(api.kindFor(58, "video.test"), "tracker");
  assert.equal(api.kindFor(59, "www.googletagmanager.com"), "tracker");
  assert.equal(api.kindFor(59, "flffetre.net"), "ad");
  assert.equal(await record(59, "https://www.googletagmanager.com/gtm.js?id=GTM-TEST", "script"), false);
  assert.deepEqual(Array.from(await api.list(1), row => row.kind), ["ad", "ad", "ad", "ad", "deceptive", "deceptive"]);
  assert.deepEqual(structuredClone((await api.projection(1)).hosts), []);
});

test("migration retains live hostnames, cleans the old payload and resumes after a failed atomic write", async () => {
  const expiresAt = 1800000000000 + ttl - 500;
  const data = {"autoBlockSlot.15": {host: "previously-cleared.test", expiresAt, kind: "ad", slot: 15, sequence: 99},
    autoBlocks: {revision: 7, catalogVersion: 1, entries: [
    {host: "ad.test", kind: "ad", expiresAt, path: "/private"},
    {host: "feed.test", kind: "imported", navigation: true, ruleId: 100, expiresAt},
    {host: "expired.test", kind: "deceptive", expiresAt: expiresAt - ttl}
  ]}};
  const {api, failWrite} = start(data);
  failWrite();
  await assert.rejects(api.list(1), /Write failed/);
  assert.equal(data.autoBlocks.entries.length, 3);
  assert.equal((await api.list(1)).length, 2);
  assert.equal(data.autoBlocks.format, 2);
  assert.equal(data.autoBlocks.entries, undefined);
  assert.doesNotMatch(JSON.stringify(data), /private|expired\.test|previously-cleared/);
  assert.deepEqual(data.autoNavigation.hosts, [{host: "feed.test", expiresAt}]);
  const restarted = start(data);
  assert.deepEqual(Array.from(await restarted.api.list(1), row => row.host), ["ad.test", "feed.test"]);
  assert.equal(restarted.calls.writes, 0);
  await restarted.api.clear(1);
  assert.doesNotMatch(JSON.stringify(data), /ad\.test|feed\.test/);
});

test("5000 distinct hosts use individual slots, a 256-host early projection and fifty-row pages", async () => {
  const {api, record, data, writes, calls} = start();
  for (let i = 0; i < 5000; i++) await record(100, "https://n" + i + ".feed.test/ad", "image");
  assert.ok(writes.every(keys => keys.length <= 3));
  assert.equal(writes.filter(keys => keys.includes("autoNavigation")).length, 256);
  assert.equal(data.autoNavigation.hosts.length, 256);
  const fields = Object.keys(data).filter(key => key.startsWith("autoBlockSlot."));
  assert.equal(fields.length, 5000);
  const before = {...calls};
  await record(100, "https://n4000.feed.test/again", "image");
  assert.deepEqual(calls, before);
  const newest = await api.page(1);
  assert.equal(newest.entries.length, 50);
  assert.equal(newest.entries[0].host, "n4999.feed.test");
  assert.equal(newest.total, 5000);
  const oldest = await api.page(1, Number.MAX_SAFE_INTEGER);
  assert.equal(oldest.offset, 4950);
  assert.equal(oldest.entries.at(-1).host, "n0.feed.test");
  await record(52, "https://sample@later.test/");
  assert.equal((await api.page(1)).total, 5000);
  assert.equal((await api.page(1)).entries[0].host, "later.test");
  assert.ok(!data.autoNavigation.hosts.some(row => row.host === "n0.feed.test"));
  assert.equal(Object.keys(data).filter(key => key.startsWith("autoBlockSlot.")).length, 5000);
});

test("a failed eviction or source invalidation restores the last persisted data before retrying", async () => {
  const {api, record, failWrite, data} = start();
  await record(100, "https://a.feed.test");
  await record(52, "https://sample@report.test/");
  const original = JSON.stringify(data);
  failWrite();
  await assert.rejects(api.invalidate(2), /Write failed/);
  assert.equal(JSON.stringify(data), original);
  assert.equal((await api.page(1)).total, 2);
  await api.invalidate(2);
  assert.deepEqual(Array.from((await api.page(2)).entries, e => e.host), ["report.test"]);
  failWrite();
  await assert.rejects(api.clear(2), /Write failed/);
  assert.equal((await api.page(2)).total, 1);
});

test("reimporting one feed keeps unexpired observations from a different installed rule", async () => {
  const {record, api} = start();
  await record(100, "https://a.feed.test");
  await record(102, "https://images.test/example.png", "image");
  await api.invalidate(2, [100]);
  assert.deepEqual(Array.from(await api.list(2), row => row.host), ["images.test"]);
});
