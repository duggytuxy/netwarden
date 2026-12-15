"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const path = require("node:path");

function sources(fetch, platform = {}) {
  const script = readFileSync(path.join(__dirname, "../extension/list-sources.js"), "utf8");
  const ctx = vm.createContext({ URL, fetch, TextDecoder, TextEncoder, AbortSignal, ...platform });
  vm.runInContext(script, ctx);
  return ctx.NetwardenListSources;
}

test("Firefox checks current consent before every custom feed request", async () => {
  const calls = [];
  let allowed = false;
  const permissions = {
    async request(request) {
      assert.deepEqual(Array.from(request.data_collection), ["authenticationInfo"]);
      return allowed;
    },
    async getAll() { return {data_collection: allowed ? ["authenticationInfo"] : []}; }
  };
  const lists = sources(async address => {
    calls.push(address);
    return new Response("blocked.test\n");
  }, {NetwardenFirefox: true, browser: {permissions}});
  const address = lists.presets.hagezi + "?access=fixture";
  assert.equal(lists.needsDataConsent(address), true);
  assert.equal(lists.needsDataConsent(lists.presets.hagezi), false);
  assert.equal(await lists.requestDataConsent(), false);
  await assert.rejects(lists.fetchUpdate(address), /customSubscriptionConsent/);
  allowed = true;
  assert.equal(await lists.requestDataConsent(), true);
  await lists.fetchUpdate(address);
  allowed = false;
  await assert.rejects(lists.fetchUpdate(address, {etag: '"cached"'}), /customSubscriptionConsent/);
  await lists.fetchUpdate(lists.presets.hagezi);
  assert.deepEqual(calls, [address, lists.presets.hagezi]);
});

const assets = "https://ublockorigin.github.io/uAssets/filters/";
const parts = ["quick-fixes.min.txt", "unbreak.min.txt", "filters.min.txt", "privacy.min.txt", "ubol-filters.txt"]
  .map(name => assets + name);
const defaults = {
  easylist: "https://easylist.to/easylist/easylist.txt",
  easyprivacy: "https://easylist.to/easylist/easyprivacy.txt",
  peterlowe: "https://pgl.yoyo.org/adservers/serverlist.php?hostformat=hosts&showintro=0&mimetype=plaintext",
  ublockads: assets + "filters.min.txt",
  ublockbadware: assets + "badware.min.txt",
  urlhaus: "https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-hosts.txt",
  adguardfr: "https://raw.githubusercontent.com/AdguardTeam/FiltersRegistry/master/filters/filter_16_French/filter.txt"
};

test("the seven packaged subscriptions require their exact identity and preserve Firefox consent for manual URLs", async () => {
  const calls = [];
  let allowed = false;
  const permissions = {async getAll() { return {data_collection: allowed ? ["authenticationInfo"] : []}; }};
  const lists = sources(async address => {
    calls.push(address);
    return new Response("||blocked.test^\n");
  }, {NetwardenFirefox: true, browser: {permissions}});
  assert.deepEqual({...lists.defaults}, defaults);
  assert.deepEqual([...lists.ublockParts], parts);
  assert.ok(Object.isFrozen(lists.defaults) && Object.isFrozen(lists.ublockParts));
  for (const [id, url] of Object.entries(defaults)) {
    assert.equal(lists.presets[id], url);
    assert.ok(lists.isDefault(url, id));
    assert.equal(lists.needsDataConsent(url, undefined, id), false);
    assert.equal(lists.needsDataConsent(url), true);
    await assert.rejects(lists.fetchUpdate(url), /customSubscriptionConsent/);
    const changed = url + (url.includes("?") ? "&" : "?") + "key=fixture";
    for (const [address, preset] of [[changed, id], [url, "unknown"], [url, "toString"], [url, null]]) {
      assert.equal(lists.isDefault(address, preset), false);
      assert.equal(lists.needsDataConsent(address, undefined, preset), true);
      await assert.rejects(lists.fetchUpdate(address, {}, undefined, preset), /invalidList/);
    }
    await assert.rejects(lists.fetchUpdate(url, {}, "malware", id), /invalidList/);
    assert.deepEqual(calls, []);
    await lists.fetchUpdate(url, {}, undefined, id);
    assert.deepEqual(calls.splice(0), id === "ublockads" ? parts : [url]);
  }
  allowed = true;
  await lists.fetchUpdate(defaults.ublockads);
  allowed = false;
  await assert.rejects(lists.fetchUpdate(defaults.ublockads), /customSubscriptionConsent/);
  assert.deepEqual(calls, [defaults.ublockads]);
});

const modified = "Tue, 01 Dec 2026 10:00:00 GMT";
const cached = parts.map((_, i) => ({etag: '"old-' + i + '"', lastModified: modified}));

test("the uAssets group reads exactly five independent files with one deadline and no shared validators", async () => {
  const calls = [];
  const texts = parts.map((_, i) => "!#include https://ignored.test/extra\n||part" + i + ".test^");
  const headers = [{etag: '"first"'}, {"last-modified": modified}, {}, {etag: 'W/"weak"'}, {etag: "invalid"}];
  const lists = sources(async (url, options) => {
    calls.push({url, options});
    const index = parts.indexOf(url);
    return new Response(texts[index], {headers: headers[index]});
  });
  const result = await lists.fetchUpdate(defaults.ublockads, {etag: '"old"'}, undefined, "ublockads");
  assert.deepEqual(structuredClone(result), {notModified: false, text: texts.join("\n"),
    validators: {parts: [{etag: '"first"'}, {lastModified: modified}, {}, {etag: 'W/"weak"'}, {}]}});
  assert.deepEqual(calls.map(call => call.url), parts);
  assert.ok(calls[0].options.signal instanceof AbortSignal);
  for (const {options} of calls) {
    assert.equal(options.signal, calls[0].options.signal);
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.equal(options.referrerPolicy, "no-referrer");
    assert.deepEqual(Object.keys(options.headers), []);
  }
});

test("five validated uAssets responses keep the existing snapshot and refresh only the matching metadata", async () => {
  const calls = [];
  const lists = sources(async (url, {headers}) => {
    calls.push({url, headers: {...headers}});
    return new Response(null, {status: 304, headers: url === parts[2] ? {etag: '"updated"'} : {}});
  });
  const result = await lists.fetchUpdate(defaults.ublockads, {parts: cached}, undefined, "ublockads");
  assert.deepEqual(calls, parts.map((url, i) => ({url, headers: {
    "If-None-Match": cached[i].etag, "If-Modified-Since": modified
  }})));
  assert.equal(result.notModified, true);
  assert.equal(result.text, undefined);
  assert.deepEqual(structuredClone(result.validators), {parts: cached.map((part, i) =>
    i === 2 ? {...part, etag: '"updated"'} : part)});
});

test("mixed uAssets responses fetch only unchanged parts again and reconstruct the original order", async () => {
  const calls = [];
  const texts = parts.map((_, i) => "||part" + i + ".test^");
  const validators = cached.map((part, i) => i === 1 ? {} : part);
  const lists = sources(async (url, {headers, signal}) => {
    const i = parts.indexOf(url);
    calls.push({url, headers: {...headers}, signal});
    if (i !== 3 && headers["If-None-Match"]) return new Response(null, {status: 304});
    return new Response(texts[i], {headers: {etag: '"new-' + i + '"'}});
  });
  const result = await lists.fetchUpdate(defaults.ublockads, {parts: validators}, undefined, "ublockads");
  assert.deepEqual(structuredClone(result), {notModified: false, text: texts.join("\n"),
    validators: {parts: parts.map((_, i) => ({etag: '"new-' + i + '"'}))}});
  assert.deepEqual(calls.slice(0, 5).map(call => call.url), parts);
  assert.deepEqual(calls[1].headers, {});
  assert.deepEqual(calls.slice(5).map(call => call.url).sort(), [parts[0], parts[2], parts[4]].sort());
  for (const call of calls) assert.equal(call.signal, calls[0].signal);
  for (const call of calls.slice(5)) assert.deepEqual(call.headers, {});
});

test("uAssets refuses a stray 304, a failed retry or a retry exceeding the remaining byte budget", async () => {
  const empty = sources(async () => new Response("||valid.test^"));
  const result = await empty.fetchUpdate(defaults.ublockads, {parts: cached}, undefined, "ublockads");
  assert.deepEqual(structuredClone(result.validators), {});
  const stray = sources(async () => new Response(null, {status: 304}));
  const invalid = cached.map((part, i) => i === 2 ? {etag: "invalid"} : part);
  await assert.rejects(stray.fetchUpdate(defaults.ublockads, {parts: invalid}, undefined, "ublockads"), /downloadFailed/);
  for (const [retry, reason] of [
    [() => new Response(null, {status: 304}), /downloadFailed/],
    [() => new Response("offline", {status: 503}), /downloadFailed/],
    [() => new Response(" \n"), /downloadFailed/],
    [() => new Response("too long", {headers: {"content-length": String(32 * 1024 * 1024 - 7)}}), /tooLarge/]
  ]) {
    const lists = sources(async (url, {headers}) => {
      if (url !== parts[0]) return new Response("a");
      return headers["If-None-Match"] ? new Response(null, {status: 304}) : retry();
    });
    await assert.rejects(lists.fetchUpdate(defaults.ublockads, {parts: cached}, undefined, "ublockads"), reason);
  }
});

test("a missing or invalid uAssets part aborts the whole group without falling back to a partial list", async () => {
  for (const badPart of [
    () => { throw new Error("offline"); }, () => new Response(null, {status: 304}),
    () => new Response("partial", {status: 206}), () => new Response(" \n"),
    () => new Response("<html>error</html>"), () => new Response(Uint8Array.of(0xff))
  ]) {
    const calls = [];
    const lists = sources(async url => {
      calls.push(url);
      return calls.length === 3 ? badPart() : new Response("||valid.test^");
    });
    await assert.rejects(lists.fetchUpdate(defaults.ublockads, {etag: '"old"'}, undefined, "ublockads"), /downloadFailed/);
    assert.deepEqual(calls, parts.slice(0, 3));
  }
  // Two UTF-8 bytes and four newlines have already consumed six bytes of the group budget.
  const calls = [];
  const lists = sources(async url => {
    calls.push(url);
    return url === parts[0] ? new Response("\u00e9") :
      new Response("small", {headers: {"content-length": String(32 * 1024 * 1024 - 5)}});
  });
  await assert.rejects(lists.fetchUpdate(defaults.ublockads, {}, undefined, "ublockads"), /tooLarge/);
  assert.deepEqual(calls, parts.slice(0, 2));
});

test("remote imports accept only explicit HTTPS sources and send no credentials", async () => {
  const calls = [];
  const lists = sources(async (url, options) => {
    calls.push({ url, options });
    return new Response("example.test\n", { headers: { "content-type": "text/plain" } });
  });
  for (const invalid of ["file:///tmp/list", "http://example.test/a", "https://u:p@example.test/", "/list",
    "https:example.test/a", "https:////example.test/a", "https://@example.test/", "https://example.test/a#",
    "https://example.test/a\\b", "https://exam\nple.test/a", "https://example.test/?q=two words"]) {
    await assert.rejects(lists.readUrl(invalid), /invalidUrl/);
  }
  assert.equal(calls.length, 0);
  assert.equal(await lists.readUrl(lists.presets.hagezi), "example.test\n");
  assert.equal(calls[0].options.credentials, "omit");
  assert.equal(calls[0].options.redirect, "error");
  assert.equal(calls[0].options.referrerPolicy, "no-referrer");
  assert.equal(calls[0].options.mode, "cors");
});

test("remote and file imports reject error pages and non-text input", async () => {
  const lists = sources(async () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } }));
  await assert.rejects(lists.readUrl(lists.presets.adguard), /downloadFailed/);
  await assert.rejects(lists.readFile(new Blob(["<html>Not a list</html>"])), /downloadFailed/);
  await assert.rejects(lists.readFile(new Blob([Uint8Array.of(0xff, 0xfe)])), /downloadFailed/);
  await assert.rejects(lists.readFile(new Blob(["example.test\0"])), /downloadFailed/);
  assert.equal(await lists.readFile(new Blob(["\uFEFFallowed.test\n"])), "allowed.test\n");
});

test("an absent or misleading Content-Length cannot bypass the 32 MiB limit", async () => {
  let cancelled = false;
  const chunk = new Uint8Array(1024 * 1024).fill(97);
  const lists = sources(async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(chunk); },
    cancel() { cancelled = true; }
  }), { headers: { "content-length": "32" } }));
  await assert.rejects(lists.readUrl(lists.presets.hagezi), /tooLarge/);
  assert.ok(cancelled);
  const tooLarge = { size: 33 * 1024 * 1024, stream: () => new Blob([]).stream() };
  await assert.rejects(lists.readFile(tooLarge), /tooLarge/);
});

test("hourly downloads preserve private query parameters and revalidate a complete snapshot", async () => {
  const date = "Tue, 01 Dec 2026 10:00:00 GMT";
  const url = "https://lists.example/feed.txt?edition=synthetic";
  const calls = [];
  const lists = sources(async (address, options) => {
    calls.push({ address, options });
    if (calls.length > 1) return new Response(null, { status: 304, headers: { etag: '"2"' } });
    return new Response("ad.example\n", { headers: { etag: 'W/"1"', "last-modified": date } });
  });
  const first = await lists.fetchUpdate(url);
  assert.equal(first.text, "ad.example\n");
  const second = await lists.fetchUpdate(url, first.validators);
  assert.equal(second.notModified, true);
  assert.equal(second.text, undefined);
  assert.equal(second.validators.etag, '"2"');
  assert.equal(second.validators.lastModified, date);
  assert.equal(calls[1].address, url);
  assert.equal(calls[1].options.headers["If-None-Match"], 'W/"1"');
  assert.equal(calls[1].options.headers["If-Modified-Since"], date);
  assert.equal(calls[1].options.credentials, "omit");
});

test("incomplete downloads and unsolicited not-modified responses cannot replace a snapshot", async () => {
  for (const response of [
    new Response(null, { status: 304 }),
    new Response("some.example", { status: 206 }),
    new Response("some.example", { headers: { "content-range": "bytes 0-11/50" } })
  ]) {
    const lists = sources(async (_url, options) => {
      assert.equal(Object.keys(options.headers).length, 0);
      return response;
    });
    await assert.rejects(lists.fetchUpdate(lists.presets.hagezi, {
      etag: '"abc"\r\nInjected: value', lastModified: "invalid date"
    }), /downloadFailed/);
  }
});

test("category downloads are opt-in and only exact endpoints qualify for the Firefox preset exemption", async () => {
  const calls = [];
  const lists = sources(async (address, options) => {
    calls.push(address);
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.equal(options.referrerPolicy, "no-referrer");
    return new Response("blocked.test\n");
  }, {NetwardenFirefox: true, browser: {permissions: {async getAll() { return {}; }}}});
  const expected = {
    gambling: "https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/gambling-only/hosts",
    adult: "https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/porn-only/hosts",
    social: "https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/social-only/hosts",
    gaming: "https://raw.githubusercontent.com/olbat/ut1-blacklists/master/blacklists/games/domains",
    streaming: "https://raw.githubusercontent.com/olbat/ut1-blacklists/master/blacklists/audio-video/domains",
    dating: "https://raw.githubusercontent.com/olbat/ut1-blacklists/master/blacklists/dating/domains",
    phishing: "https://hole.cert.pl/domains/v2/domains.txt",
    malware: "https://raw.githubusercontent.com/ShadowWhisperer/BlockLists/master/Lists/Malware",
    scams: "https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/fake-onlydomains.txt",
    mining: "https://raw.githubusercontent.com/olbat/ut1-blacklists/master/blacklists/cryptojacking/domains",
    stalkerware: "https://raw.githubusercontent.com/olbat/ut1-blacklists/master/blacklists/stalkerware/domains",
    popups: "https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/popupads-onlydomains.txt",
    vpn: "https://raw.githubusercontent.com/ShadowWhisperer/BlockLists/master/Lists/Tunnels",
    remote: "https://raw.githubusercontent.com/olbat/ut1-blacklists/master/blacklists/remote-control/domains",
    files: "https://raw.githubusercontent.com/olbat/ut1-blacklists/master/blacklists/filehosting/domains",
    ai: "https://raw.githubusercontent.com/ShadowWhisperer/BlockLists/master/Lists/AI",
    shorteners: "https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/urlshortener-onlydomains.txt",
    piracy: "https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/anti.piracy-onlydomains.txt"
  };
  assert.deepEqual({...lists.categories}, expected);
  const all = [...Object.values(lists.presets), ...Object.values(expected)];
  assert.equal(new Set(all).size, all.length);
  for (const [id, url] of Object.entries(expected)) {
    const {group, name} = lists.catalog[id];
    assert.ok(Object.isFrozen(lists.catalog[id]) && Object.isFrozen(lists.catalog));
    assert.ok(["content", "threats", "services"].includes(group));
    assert.ok(name && lists.normalizeUrl(url) === url && !/[?#]/.test(url));
    assert.equal(lists.categoryFor(url), id);
    assert.equal(lists.needsDataConsent(url, id), false);
    const custom = !["gambling", "adult", "social"].includes(id);
    assert.equal(lists.needsDataConsent(url), custom);
    if (custom) {
      await assert.rejects(lists.fetchUpdate(url, {etag: '"cached"'}), /customSubscriptionConsent/);
      await assert.rejects(lists.fetchUpdate(url, {}, "other"), /customSubscriptionConsent/);
    }
    for (const extra of ["?key=fixture", "/", "s"]) {
      assert.equal(lists.categoryFor(url + extra), undefined);
      assert.equal(lists.needsDataConsent(url + extra, id), true);
      await assert.rejects(lists.fetchUpdate(url + extra, {}, id), /customSubscriptionConsent/);
    }
    await assert.rejects(lists.fetchUpdate(url + "#fragment", {}, id), /invalidUrl/);
  }
  assert.deepEqual(calls, []);
  for (const [id, url] of Object.entries(expected)) await lists.fetchUpdate(url, {}, id);
  assert.deepEqual(calls, Object.values(expected));
});
