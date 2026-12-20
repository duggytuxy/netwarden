"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function setup(preferences = {}, firefox = false, mapType) {
  const timers = new Map();
  const ctx = vm.createContext({URL, NetwardenFirefox: firefox,
    ...(mapType && {Map: mapType}),
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
    clearTimeout(fn) { timers.delete(fn); }});
  for (const file of ["threats.js", "policy.js", "protection-rules.js", "import-rules.js", "request-matcher.js"]) {
    vm.runInContext(readFileSync(path.join(__dirname, "../extension", file), "utf8"), ctx, {filename: file});
  }
  const settings = { ...ctx.NetwardenPolicy.defaults(), enabled: true, ...preferences };
  const make = (id, priority, action, condition) => ({id, priority, action: {type: action}, condition});
  const main = ["main_frame"];
  const rules = [
    make(1, 1, "block", {resourceTypes: main, regexFilter: "^https?://", domainType: "thirdParty", initiatorDomains: ["test", "uk"]}),
    make(2, 3, "allow", {requestDomains: ["safe.example", "safe.doubleclick.net"], resourceTypes: ["main_frame", "image"]}),
    make(3, 4, "block", {requestDomains: ["deny.safe.example"], resourceTypes: ["main_frame", "image"]}),
    make(4, 12, "allow", {resourceTypes: main, regexFilter: "^https?://$"}),
    make(5, 10, "allow", {initiatorDomains: ["example-extension-id"], resourceTypes: ["image"]}),
    ...ctx.NetwardenProtectionRules.build(settings),
    make(71, 2, "block", {resourceTypes: ["image"], requestDomains: ["ads.example"], regexFilter: "^https://ads\\.example/(Ad)([/?]|$)", isUrlFilterCaseSensitive: true})
  ];
  const compile = (data, occupied) => ctx.NetwardenImportRules.compile({domains: [], exceptions: [], urls: [], ...data}, occupied, 100);
  const a = compile({domains: ["feed.test"], exceptions: ["safe.feed.test"], urls: ["https://url.test/Exact?x=Yes"]}, new Set());
  const b = compile({domains: ["feed.test", "some.safe.feed.test"], exceptions: ["other.feed.test", "safe.feed.test"]}, new Set(a.map(rule => rule.id)));
  const c = compile({domains: ["some.safe.feed.test"]}, new Set([...a, ...b].map(rule => rule.id)));
  const state = {settings, rules, catalog: {entries: [1, 2, 3], version: 1}};
  let reads = 0;
  let feedRules = [...a, ...b, ...c];
  const read = async () => { reads++; return feedRules; };
  const request = (url, patch = {}) => ({url, error: "net::ERR_BLOCKED_BY_CLIENT", tabId: 7, type: "image", method: "GET",
    initiator: "https://source.test", ...patch});
  const match = (url, patch, reader = read, matches) => ctx.NetwardenRequestMatcher.match(request(url, patch), state, reader, matches);
  return {state, match, timers, matcher: ctx.NetwardenRequestMatcher, read, protection: ctx.NetwardenProtectionRules,
    reads: () => reads, replace: rules => { state.catalog = {entries: [1], version: state.catalog.version + 1}; feedRules = rules; },
    first: a, second: b, third: c};
}

test("TV guide script evidence is tied to the publisher, exact endpoints and active settings", async () => {
  const initiator = "https://www.programme-tv.net";
  const loader = initiator + ":8443/scds/advertising-core/5.240.0/core-ads.js";
  const script = {type: "script", initiator};
  for (const firefox of [false, true]) {
    const {match, state, matcher} = setup({}, firefox);
    for (const [url, id] of [
      [loader, 64], [loader + "?v=1", 64],
      ["https://www.wysistat.com/ws.jsa", 65],
      ["https://www.googletagmanager.com/gtm.js?id=GTM-TEST", 65],
      ["https://www.googletagmanager.com/gtag/js?id=TEST", 65],
      ["https://www.datadoghq-browser-agent.com/eu1/v6/datadog-rum.js", 66]
    ]) {
      assert.equal(await match(url, script), id, url);
      assert.equal(await match(url, {...script, initiator: initiator + ".example"}), null);
      assert.equal(await match(url, {...script, type: "xmlhttprequest"}), null);
      assert.equal(await match(url, {type: "main_frame", initiator}), null);
      assert.equal(await match(url.split("?")[0] + "/extra", script), null);
      assert.deepEqual(Array.from(matcher.directNavigation(new URL(url), state.rules)), []);
    }
    for (const url of [initiator + "/scds/sourcepoint/6.44.0/sourcepoint.esm.min.js",
      initiator + "/telfront/site/scripts/home.js", "https://consent.programme-tv.net/notice.js",
      "https://geo.dailymotion.com/libs/player/xt5e2.js", "https://cdn.cloudfront.net/cdn.js",
      "https://www.googletagmanager.com/ws.jsa", "https://html-load.com/widget.js",
      loader.replace("core-ads", "Core-Ads"), loader + ".map"]) assert.equal(await match(url, script), null, url);
    for (const prefs of [{blockResources: false}, {enabled: false}, {pausedSites: ["www.programme-tv.net"]}]) {
      assert.equal(await setup(prefs, firefox).match(loader, script), null);
    }
  }
});

test("Firefox shares short bursts of previews and releases only the idle index", async () => {
  for (const firefox of [true, false]) {
    const {matcher, timers, read, reads, state} = setup({}, firefox);
    const lookup = () => matcher.navigationEvidence(new URL("https://cdn.feed.test/"), state.catalog, read);
    const first = await lookup();
    assert.equal(first.length, 2);
    const expired = [...timers.keys()][0];
    assert.deepEqual(await lookup(), first);
    assert.equal(reads(), 1);
    assert.equal(timers.size, firefox ? 1 : 0);
    if (!firefox) continue;
    assert.equal([...timers.values()][0], 10000);
    expired();
    assert.deepEqual(await lookup(), first);
    assert.equal(reads(), 1);
    const release = [...timers.keys()][0];
    release();
    assert.equal(timers.size, 0);
    assert.deepEqual(await lookup(), first);
    assert.equal(reads(), 2);
    const stale = [...timers.keys()][0];
    state.catalog.version++;
    await lookup();
    stale();
    await lookup();
    assert.equal(reads(), 3);
    matcher.clear();
    assert.equal(timers.size, 0);
    await lookup();
    assert.equal(reads(), 4);
  }
});

test("Firefox indexes chunks without mapping every name and keeps the most specific evidence per rule", async () => {
  const keys = [];
  class ObservedMap extends Map {
    set(key, value) {
      if (typeof key === "string") keys.push(key);
      return super.set(key, value);
    }
  }
  const {first, matcher, replace, timers, read, reads, state, match} = setup({}, true, ObservedMap);
  const [base, exact] = first;
  const rule = (id, names, excluded = [], methods = ["get"]) => ({...base, id, condition: {
    ...base.condition, requestDomains: names, excludedRequestDomains: excluded, requestMethods: methods
  }});
  const names = Array.from({length: 4094}, (_, i) => "unused-" + i + ".test");
  names.push("feed.test", "cdn.feed.test");
  const url = new URL("https://" + "nested.".repeat(15) + "cdn.feed.test/Exact?x=Yes");
  replace([
    rule(120, names, ["safe.cdn.feed.test"]), rule(121, ["feed.test"]),
    rule(122, ["cdn.feed.test"], [], ["post"]), rule(123, ["feed.test"], ["cdn.feed.test"]),
    {...exact, id: 124, condition: {...exact.condition, urlFilter: "|" + url.href + "|"}}
  ]);
  keys.length = 0;
  const lookup = async target => structuredClone(await matcher.navigationEvidence(target, state.catalog, read));
  const expected = [{ruleId: 120, domain: "cdn.feed.test"}, {ruleId: 121, domain: "feed.test"}, {ruleId: 124, exact: true}];
  assert.deepEqual(await lookup(url), expected);
  // Two sources can upgrade a single candidate to an array under the same key.
  assert.deepEqual(new Set(keys), new Set(["cdn.feed.test", "feed.test", url.href]));
  assert.ok(keys.length <= 5);
  assert.deepEqual(await lookup(new URL("https://safe.cdn.feed.test/")), [expected[1]]);
  assert.deepEqual(await lookup(new URL(url.href.replace("Exact", "exact"))), expected.slice(0, 2));
  assert.equal(await match(url.href, {method: "POST"}), 122);
  assert.equal(reads(), 1);
  const [expire] = timers.keys();
  expire();
  assert.deepEqual(await lookup(url), expected);
  assert.equal(reads(), 2);
  replace([rule(125, ["other.test"])]);
  assert.deepEqual(await lookup(url), []);
  assert.equal(reads(), 3);
});

test("error matching honors native core allow priority and does not load feeds for conclusive decisions", async () => {
  const {match, reads, state} = setup();
  assert.equal(await match("https://ads.doubleclick.net/pixel"), 50);
  assert.equal(await match("https://safe.doubleclick.net/pixel"), null);
  assert.equal(await match("https://deny.safe.example/"), 3);
  assert.equal(await match("https://ads.doubleclick.net/", {initiator: "chrome-extension://example-extension-id"}), null);
  assert.equal(await match("https://www.facebook.com/TR?ref=123"), 51);
  assert.equal(await match("https://ads.example/Ad/"), 71);
  for (const error of ["net::ERR_ABORTED", "net::ERR_CONNECTION_REFUSED", "net::ERR_FAILED"]) {
    assert.equal(await match("https://ads.doubleclick.net/pixel", {error}), null);
  }
  assert.equal(await match("https://ads.doubleclick.net/pixel", {tabId: -1}), null);
  state.settings.enabled = false;
  assert.equal(await match("https://ads.doubleclick.net/pixel"), null);
  assert.equal(reads(), 0);
});

test("path, port, resource type and source checks retain native scope", async () => {
  const {match} = setup();
  for (const path of ["/tracking", "/tr_suffix", "/tr.value", "/tr%20", "/tr-here"]) {
    assert.equal(await match("https://facebook.com" + path), null);
  }
  assert.equal(await match("https://facebook.com:8443/tr"), null);
  assert.equal(await match("https://facebook.com/tr", {type: "script"}), null);
  assert.equal(await match("https://unrelated.test/tr"), null);
  assert.equal(await match("https://ads.example/ad/"), null);
  assert.equal(await match("https://ads.example/Ad/", {type: "script"}), null);
  assert.equal(await match("https://fake.ads.example/Ad/"), null);
  assert.equal(await match("https://account@destination.test/path", {type: "main_frame"}), 52);
  assert.equal(await match("https://destination.test/?email=user@example.test", {type: "main_frame"}), 1);
});

test("conversion pixels and their loader match only the published tracking paths and resource types", async () => {
  const {match} = setup();
  for (const [url, type] of [
    ["https://pub.dv.tech/dvtag/sample/pub.js", "script"], ["https://px.ads.linkedin.com:8443/collect", "ping"],
    ["https://ct.pinterest.com:123/v3/", "image"], ["https://s.pinimg.com:443/ct/core.js", "script"],
    ["https://px.ads.linkedin.com/collect/?pid=test", "image"], ["https://dc.ads.linkedin.com/collect", "ping"],
    ["https://ct.pinterest.com/v3/?event=pagevisit", "xmlhttprequest"], ["https://s.pinimg.com/ct/core.js", "script"]
  ]) {
    assert.equal(await match(url, {type}), 60);
    assert.equal(await match(url, {type: "main_frame", initiator: undefined}), null);
    assert.equal(await setup({blockResources: false}).match(url, {type}), null);
  }
  for (const url of ["https://pub.dv.tech/dvtag-preview/", "https://pub.dv.tech/editor", "https://pub.dv.tech/collect",
    "https://news.pub.dv.tech/dvtag/fixture", "https://pub.dv.tech.example/dvtag/fixture", "https://px.ads.linkedin.com/collection", "https://ct.pinterest.com/v30/",
    "https://s.pinimg.com/ct/core.js.map", "https://cdn.pinimg.com/ct/core.js", "https://s.pinimg.com/media/photo.jpg"]) {
    assert.equal(await match(url), null);
  }
});

test("the shared conversion rule keeps each path on its exact host in both engines", async () => {
  const meta = "connect.facebook.net";
  const routes = new Map([
    ["px.ads.linkedin.com", "/collect/"], ["dc.ads.linkedin.com", "/collect/"],
    ["ct.pinterest.com", "/v3/"], ["s.pinimg.com", "/ct/core.js"],
    ["pub.dv.tech", "/dvtag/sample.js"], [meta, "/en_US/fbevents.js"]
  ]);
  for (const firefox of [false, true]) {
    const {match, state, matcher, reads} = setup({}, firefox);
    const rule = state.rules.find(rule => rule.id === 60);
    assert.deepEqual(new Set(rule.condition.requestDomains), new Set(routes.keys()));
    const script = {type: "script"};
    const url = "https://" + meta + routes.get(meta);
    assert.equal(await match(url, script), 60);
    assert.equal(reads(), 0, "a native tracker match does not require the feed index");
    for (const [host, own] of routes) {
      for (const path of new Set(routes.values())) {
        const url = "https://" + host + path + "?sample=1";
        assert.equal(await match(url, script), path === own ? 60 : null, url);
        assert.equal(await match("https://cdn." + host + path, script), null, url);
      }
    }
    for (const path of ["/fr_FR/fbevents.js?sample=1", "/pt_BR/fbevents.js#view", "/fbevents.js"]) {
      const url = "http://" + meta + ":8443" + path;
      assert.equal(await match(url, script), 60);
      assert.equal(await match(url, {type: "xmlhttprequest"}), 60);
      assert.deepEqual([...matcher.directNavigation(new URL(url), state.rules)], []);
    }
    for (const prefs of [{blockResources: false}, {enabled: false}, {pausedSites: ["source.test"]}]) {
      assert.equal(await setup(prefs, firefox).match(url, script), null);
    }
    for (const path of ["/en_US/sdk.js", "/en_US/sdk/xfbml.customerchat.js", "/en_US/fbevents.js.map",
      "/en_US/fbevents.js/next", "/login?next=/en_US/fbevents.js", "/assets/fbevents.js",
      "/en_US/fbeventsXjs", "/en_US/FBevents.js", "/en_US/sdk.js?name=fbevents.js"]) {
      assert.equal(await match("https://" + meta + path, script), null, path);
    }
    assert.equal(await match("https://connect.facebook.net.example/en_US/fbevents.js", script), null);
    assert.equal(await match(url, {type: "main_frame", initiator: undefined}), null);
  }
});

test("reader telemetry is distinct from documents, identity, consent and billing", async () => {
  const {match} = setup();
  const off = setup({blockResources: false});
  for (const [type, path] of [["ping", "/log/dd"], ["xmlhttprequest", "/api/v1/events"]]) {
    const url = "https://wa.scribd.com" + path;
    assert.equal(await match(url, {type}), 50);
    assert.equal(await match(url, {type: "main_frame", initiator: undefined}), null);
    assert.equal(await off.match(url, {type}), null);
  }
  for (const host of ["fr.scribd.com", "html.scribdassets.com", "wa.scribd.com.example", "accounts.google.com",
    "cmp.osano.com", "consent.api.osano.com", "js.stripe.com"]) {
    assert.equal(await match("https://" + host + "/log/dd", {type: "xmlhttprequest"}), null);
  }
});

test("dedicated measurements, advertising ID syncs and auctions retain native rule precedence", async () => {
  const measurements = ["analytics.tiktok.com", "tr.snapchat.com", "pixel.wp.com", "pixel.quantserve.com",
    "logx.optimizely.com", "collector.github.com", "sb.scorecardresearch.com", "static.cloudflareinsights.com"];
  const syncs = ["idsync.rlcdn.com", "ssp-sync.criteo.com", "ssbsync-global.smartadserver.com",
    "ssum.casalemedia.com", "ssum-sec.casalemedia.com", "prebid-match.dotomi.com", "match.sharethrough.com", "sync.1rx.io"];
  const auctions = ["fastlane.rubiconproject.com", "prebid-server.rubiconproject.com", "hbopenbid.pubmatic.com",
    "grid-bidder.criteo.com", "rtb.openx.net", "htlb.casalemedia.com", "tlx.3lift.com"];
  const hosts = [...measurements, ...syncs, ...auctions];
  for (const firefox of [false, true]) {
    const allowed = setup({}, firefox), disabled = setup({blockResources: false}, firefox);
    const paused = setup({pausedSites: ["source.test"]}, firefox);
    allowed.state.rules.find(rule => rule.id === 2).condition.requestDomains = hosts;
    const {match, protection, reads} = setup({}, firefox);
    for (const host of hosts) {
      const url = "https://" + host + "/fixture";
      const types = measurements.includes(host) ? ["script", firefox ? "beacon" : "ping"] :
        syncs.includes(host) ? ["sub_frame", firefox ? "imageset" : "image"] : ["xmlhttprequest"];
      assert.ok(protection.dedicatedHost(host), host);
      assert.equal(protection.trackerHosts.includes(host), !auctions.includes(host), host);
      for (const type of types) assert.equal(await match(url, {type}), 50, host);
      assert.equal(await allowed.match(url), null, host);
      assert.equal(await disabled.match(url), null, host);
      assert.equal(await paused.match(url), null, host);
    }
    assert.equal(reads(), 0);
    for (const host of hosts) {
      assert.equal(await match("https://" + host, {type: "main_frame", initiator: undefined}), null, host);
      assert.equal(await match("https://" + host + ".example/fixture"), null, host);
    }
  }
});

test("advertising filters preserve neighboring privacy, identity, media and publisher services", async () => {
  const {match, protection, first} = setup();
  for (const host of ["privacy.criteo.com", "privacymanager.io", "cmp.osano.com", "api.rlcdn.com",
    "www.quantcast.com", "challenges.cloudflare.com", "github.com", "github.githubassets.com", "i0.wp.com",
    "www.tiktok.com", "accounts.snapchat.com", "licensing.bitmovin.com", "analytics-ingress-global.bitmovin.com",
    "cdn.optimizely.com", "www.pubmatic.com", "www.openx.net", "www.rubiconproject.com"]) {
    assert.equal(protection.dedicatedHost(host), false, host);
    assert.equal(await match("https://" + host + "/fixture", {type: "xmlhttprequest"}), null, host);
  }
  assert.equal(await match("https://feed.test/fixture"), first[0].id);
});

test("direct navigation enforces explicit blocks while link modes require a registered initiator", async () => {
  const {match, reads, first} = setup();
  const url = "https://feed.test/whatever";
  for (const initiator of [undefined, "null", "https://not-yet-registered.example"]) {
    assert.equal(await match(url, {type: "main_frame", initiator}), first[0].id);
    assert.equal(await match("https://deny.safe.example/", {type: "main_frame", initiator}), 3);
    assert.equal(await match("https://ordinary.example/", {type: "main_frame", initiator}), null);
  }
  assert.equal(reads(), 1);
  assert.equal(await match("https://source.test:82/path", {type: "main_frame"}), null);
  assert.equal(await match("https://sub.source.test/path", {type: "main_frame"}), null);
  assert.equal(await match("https://different.example/path", {type: "main_frame"}), 1);
  assert.equal(await match("https://same.co.uk/path", {type: "main_frame", initiator: "https://other.co.uk"}), null);
});

test("document header changes supply no block evidence and preserve feed attribution", async () => {
  const {match, state, first} = setup();
  state.rules.push({id: 6, priority: 11, action: {type: "modifyHeaders", responseHeaders: [
    {header: "content-security-policy", operation: "append", value: "base-uri 'self'"}
  ]}, condition: {resourceTypes: ["main_frame", "sub_frame"], regexFilter: "^https?://"}});
  for (const type of ["main_frame", "sub_frame"]) {
    assert.equal(await match("https://ordinary.example/", {type, initiator: undefined}), null);
    assert.equal(await match("https://feed.test/", {type, initiator: undefined}), first[0].id);
  }
});

test("private navigation rules supply evidence only for their own tabs", async () => {
  const {match, state} = setup();
  state.rules.push({id: 7, priority: 1, action: {type: "block"},
    condition: {resourceTypes: ["main_frame"], initiatorDomains: ["internal"], tabIds: [9]}});
  const request = {type: "main_frame", initiator: "http://internal"};
  assert.equal(await match("https://ordinary.example/", {...request, tabId: 9}), 7);
  assert.equal(await match("https://ordinary.example/", {...request, tabId: 8}), null);
});

test("YouTube mid-roll requests match only the dedicated endpoint", async () => {
  const {match} = setup();
  const request = {type: "xmlhttprequest", initiator: "https://www.youtube.com"};
  for (const host of ["www.youtube.com", "m.youtube.com", "www.youtube-nocookie.com"]) {
    assert.equal(await match("https://" + host + "/get_midroll_info?m_pos=1", request), 54);
  }
  for (const url of ["https://www.youtube.com/get_midroll_info_extra", "https://www.youtube.com/feed/get_midroll_info",
    "https://www.youtube.com/watch?v=local&next=/get_midroll_info", "https://www.youtube.com/youtubei/v1/player",
    "https://www.youtube.com/api/timedtext", "https://media.googlevideo.com/videoplayback",
    "https://unrelated.example/get_midroll_info"]) {
    assert.equal(await match(url, request), null, url);
  }
  assert.equal(await setup({blockResources: false}).match("https://www.youtube.com/get_midroll_info", request), null);
});

test("YouTube first-party measurement blocks exact beacon paths and preserves media and navigation", async () => {
  const {match} = setup();
  const origin = "https://www.youtube.com";
  const disabled = setup({blockResources: false});
  for (const path of ["/ytcs/adview", "/ytcs/adinteraction", "/pcs/activeview", "/ptracking"]) {
    for (const type of ["ping", "xmlhttprequest", "image"]) {
      assert.equal(await match(origin + path + "?local=1", {type}), 61);
    }
    for (const type of ["main_frame", "media", "script"]) assert.equal(await match(origin + path, {type, initiator: origin}), null);
    assert.equal(await disabled.match(origin + path), null);
    assert.equal(await match("https://destination.test" + path), null);
    assert.equal(await match(origin + path + "_extra"), null);
  }
  for (const path of ["/api/stats/atr", "/api/timedtext", "/youtubei/v1/get_watch", "/youtubei/v1/search",
    "/watch?v=local&next=/ptracking"]) {
    assert.equal(await match(origin + path, {type: "xmlhttprequest"}), null, path);
  }
});

test("YouTube quality and embedded-player beacons preserve unrelated quality events and playback APIs", async () => {
  const {match} = setup();
  const disabled = setup({blockResources: false});
  for (const host of ["www.youtube.com", "www.youtube-nocookie.com"]) {
    const origin = "https://" + host;
    for (const path of ["/ptracking?cpn=test", "/api/stats/qoe?event=streamingstats",
      "/api/stats/qoe?ns=yt&event=streamingstats&cpn=test"]) {
      for (const type of ["ping", "xmlhttprequest", "image"]) assert.equal(await match(origin + path, {type}), 61);
      assert.equal(await match(origin + path, {type: "main_frame", initiator: origin}), null);
      assert.equal(await disabled.match(origin + path), null);
    }
    for (const path of ["/api/stats/qoe?event=play", "/api/stats/qoe?other=event=streamingstats",
      "/api/stats/qoe?event=streamingstats_extra", "/api/stats/qoe?next=%26event=streamingstats",
      "/api/timedtext", "/youtubei/v1/player"]) {
      assert.equal(await match(origin + path, {type: "xmlhttprequest"}), null, path);
    }
  }
  assert.equal(await match("https://destination.test/api/stats/qoe?event=streamingstats"), null);
});

test("web player telemetry requires an exact YouTube player host, endpoint and beacon type", async () => {
  const {match} = setup();
  const disabled = setup({blockResources: false});
  const logging = "/youtubei/v1/log_event";
  const routes = ["/api/stats/watchtime", "/api/stats/playback", logging];
  for (const route of routes) {
    for (const host of ["youtube.com", "www.youtube.com", "m.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com"]) {
      const url = "https://" + host + route;
      const expected = route === logging || host.endsWith("youtube-nocookie.com") ? 51 : null;
      for (const type of ["ping", "image", "xmlhttprequest"]) {
        assert.equal(await match(url + "?local=1", {type, initiator: "https://" + host}), expected);
        assert.equal(await match(url, {type, method: "POST"}), expected);
      }
      assert.equal(await match("https://" + host + ":8443" + route), expected);
      for (const type of ["main_frame", "media", "script"]) assert.equal(await match(url, {type, initiator: "https://" + host}), null);
      for (const suffix of ["_test", "/details"]) assert.equal(await match(url + suffix), null);
      assert.equal(await disabled.match(url), null);
    }
    for (const host of ["music.youtube.com", "studio.youtube.com", "tv.youtube.com", "fakewww.youtube.com",
      "m.youtube-nocookie.com", "fakewww.youtube-nocookie.com", "youtubei.googleapis.com",
      "www.facebook.com", "y.facebook.com", "youtube.com.unrelated.test", "unrelated.test"]) {
      for (const port of ["", ":8443"]) assert.equal(await match("https://" + host + port + route), null);
    }
  }
  assert.equal(await match("https://www.youtube.com/tr?id=1"), null);
  assert.equal(await match("https://youtu.be/watch?redirect=/api/stats/watchtime"), null);
  const allowed = setup();
  allowed.state.rules.find(rule => rule.id === 2).condition = {requestDomains: ["youtube.com"], resourceTypes: ["ping"]};
  assert.equal(await allowed.match("https://www.youtube.com" + logging, {type: "ping"}), null);
});

test("streaming ad and telemetry hosts are separate from video, configuration and navigation", async () => {
  const {match} = setup();
  const disabled = setup({blockResources: false});
  for (const url of ["https://pebed.dm-event.net/", "https://secure-gl.imrworldwide.com/cgi-bin/m",
    "https://ep1.adtrafficquality.google/getconfig/sodar", "https://ep2.adtrafficquality.google/sodar/sodar2/257/runner.html",
    "https://bidr.io/", "https://fresnel.vimeocdn.com/add/player-stats", "https://fresnel-events.vimeocdn.com/add/vimeo.play_video",
    "https://player-telemetry.vimeo.com/", "https://analytics.m7g.twitch.tv/", "https://spade.twitch.tv/track",
    "https://edge.ads.twitch.tv/ads"]) {
    for (const type of ["ping", "image", "xmlhttprequest"]) assert.equal(await match(url, {type}), 50);
    assert.equal(await disabled.match(url), null);
    assert.equal(await match(url, {type: "main_frame", initiator: new URL(url).origin}), null);
  }
  for (const url of ["https://dmxleo.dailymotion.com/cdn/manifest/video/fixture.m3u8", "https://geo.dailymotion.com/player.html",
    "https://player.vimeo.com/video/123/config", "https://i.vimeocdn.com/video/poster.jpg",
    "https://gql.twitch.tv/gql", "https://usher.ttvnw.net/api/channel/hls/test.m3u8",
    "https://vod-secure.twitch.tv/edge.ads.twitch.tv/ads"]) {
    assert.equal(await match(url, {type: "xmlhttprequest"}), null, url);
  }
});

test("Vimeo first-party measurement requires a player initiator, the exact host and the SDK route", async () => {
  const {match} = setup();
  const source = {initiator: "https://player.vimeo.com", type: "ping"};
  const disabled = setup({blockResources: false});
  for (const url of ["https://arclight.vimeo.com/add/player-stats", "https://arclight.vimeo.com/player-events",
    "https://arclight.vimeo.com/player-events/log/start?client=test", "https://lensflare.vimeo.com/add/vimeo.play_video"]) {
    assert.equal(await match(url, source), 55);
    assert.equal(await match(url, {...source, type: "xmlhttprequest"}), 55);
    assert.equal(await match(url, {...source, initiator: "https://publisher.test"}), null);
    assert.equal(await match(url, {...source, type: "main_frame", initiator: new URL(url).origin}), null);
    assert.equal(await disabled.match(url, source), null);
  }
  for (const url of ["https://arclight.vimeo.com/player-events-preview", "https://arclight.vimeo.com/add/player-stats-preview",
    "https://arclight.vimeo.com/.com/config", "https://arclight.vimeo.com/video/config",
    "https://other.arclight.vimeo.com/player-events", "https://lensflare.vimeo.com/video/config",
    "https://lensflare.vimeo.com/player-events", "https://arclight.vimeo.com/add/vimeo.play_video"]) {
    assert.equal(await match(url, source), null, url);
  }
});

test("YouTube ad metadata and TV ad initialization require the player, endpoint and explicit ad marker", async () => {
  const {match} = setup();
  const disabled = setup({blockResources: false});
  const player = {initiator: "https://www.youtube.com", type: "xmlhttprequest"};
  const metadata = "https://www.youtube.com/get_video_info?";
  const cdn = "https://video.googlevideo.com/";
  for (const [url, id] of [[metadata + "el=adunit", 62], [metadata + "video_id=sample&el=adunit&hl=en", 62],
    [cdn + "initplayback?source=youtube&c=TVHTML5&oad=1", 63],
    [cdn + "initplayback?source=youtube&cpn=test&c=tvhtml5&cver=1&oad=1", 63]]) {
    assert.equal(await match(url, player), id);
    assert.equal(await match(url, {...player, initiator: "https://unrelated.test"}), null);
    assert.equal(await match(url, {...player, type: "media"}), null);
    assert.equal(await match(url, {...player, type: "main_frame"}), null);
    assert.equal(await disabled.match(url, player), null);
  }
  for (const host of ["music.youtube.com", "tv.youtube.com"]) {
    assert.equal(await match(metadata + "el=adunit", {...player, initiator: "https://" + host}), null);
  }
  for (const url of [metadata + "el=detailpage", metadata + "video_id=adunit", metadata + "el=adunit_extra",
    metadata + "next=el=adunit", cdn + "initplayback?source=youtube&c=TVHTML5&load=1",
    cdn + "initplayback?source=youtube&c=WEB&oad=1", cdn + "initplayback?source=youtube&c=WEB&c=TVHTML5&oad=1",
    cdn + "videoplayback?source=youtube&c=TVHTML5&oad=1",
    "https://other.test/initplayback?source=youtube&c=TVHTML5&oad=1", "https://www.youtube.com/youtubei/v1/player"]) {
    assert.equal(await match(url, player), null, url);
  }
});

test("first-party video ad requests retain endpoint, hostname and settings scope", async () => {
  const {match} = setup();
  const disabled = setup({blockResources: false});
  for (const host of ["www.youporn.com", "you-porn.com"]) {
    const origin = "https://" + host;
    for (const path of ["/_xa/ads", "/_xa/ads_batch/?local=1", "/_xa/deep-ssp?local=1"]) {
      for (const type of ["xmlhttprequest", "sub_frame", "main_frame"]) {
        assert.equal(await match(origin + path, {initiator: origin, type}), 53);
      }
    }
    for (const path of ["/_xa/ads_info", "/_xa/ads_batch_old", "/_xa/deep-ssp-more", "/_xa/tabinfo", "/li/tscp/sct",
      "/embed/1", "/media/file.mp4?next=/_xa/ads"]) {
      assert.equal(await match(origin + path, {initiator: origin}), null);
    }
    assert.equal(await match("https://static.trafficjunky.com/invocation/popunder/script.js", {initiator: origin, type: "script"}), 55);
    const report = {initiator: origin, type: "xmlhttprequest", method: "POST"};
    assert.equal(await match(origin + "/load/fail?slot=1", report), 58);
    assert.equal(await match(origin + "/load/fail-info", report), null);
    for (const patch of [{method: "GET"}, {type: "main_frame"}, {initiator: "https://other.example"}, {initiator: ""}]) {
      assert.equal(await match(origin + "/load/fail", {...report, ...patch}), null);
    }
    assert.equal(await disabled.match(origin + "/load/fail", report), null);
    assert.equal(await disabled.match(origin + "/_xa/ads"), null);
  }
  assert.equal(await match("https://www.linkedin.com/_xa/ads"), null);
  assert.equal(await match("https://unrelated.test/_xa/ads"), null);
});

test("embedded creative clicks and popunders match only the site's ad proxy paths", async () => {
  const {match} = setup();
  const initiator = "https://fr.youporn.com";
  for (const [path, type] of [["_x/example", "main_frame"], ["_z/example", "main_frame"], ["_z/example", "sub_frame"]]) {
    assert.equal(await match("https://flffetre.net/" + path, {initiator, type}), 59);
  }
  for (const path of ["/_z-preview/example", "/help?next=/_x/example", "/_Z/example"]) {
    assert.equal(await match("https://flffetre.net" + path, {initiator, type: "sub_frame"}), null);
  }
  assert.equal(await match("https://flffetre.net/_x/example", {initiator: "https://unrelated.example", type: "sub_frame"}), null);
  assert.equal(await match("https://media.example/_x/example", {initiator, type: "sub_frame"}), null);
  const popup = "https://delivery.trafficjunky.net/ads?zone_id=10&redirect=1&format=popunder";
  const tag = "https://www.googletagmanager.com/gtm.js?id=GTM-LOCAL";
  for (const [url, type] of [[tag, "script"], [tag.replace("gtm.js", "ns.html"), "sub_frame"],
    [popup, "main_frame"], [popup.replace("ads?", "deep-ssp?") + "&slot=2", "main_frame"]]) {
    assert.equal(await match(url, {initiator, type}), 59);
    assert.equal(await match(url, {initiator: "https://other.example", type}), null);
    assert.equal(await match(url, {initiator: "", type}), null);
    assert.equal(await setup({blockResources: false}).match(url, {initiator, type}), null);
  }
  for (const url of [popup + "2", popup.replace("redirect=1", "redirect=0"),
    popup.replace("delivery.trafficjunky.net", "flffetre.net"), tag.replace("gtm.js", "preview"),
    tag.replace("www.googletagmanager.com", "flffetre.net"), tag.replace("GTM-", "other-")]) {
    assert.equal(await match(url, {initiator, type: "main_frame"}), null);
  }
  assert.equal(await setup({blockResources: false}).match("https://flffetre.net/_z/example", {initiator, type: "sub_frame"}), null);
});

test("feed evidence enforces per-source exclusions, exact URLs, method and current resource scope", async () => {
  const {match, reads, first, third, state, replace} = setup();
  assert.equal(await match("https://cdn.feed.test/request"), first[0].id);
  assert.equal(await match("https://other.feed.test/request"), first[0].id);
  assert.equal(await match("https://safe.feed.test/request"), null);
  assert.equal(await match("https://some.safe.feed.test/request"), third[0].id);
  assert.equal(await match("https://url.test/Exact?x=Yes"), first[1].id);
  assert.equal(await match("https://url.test/exact?x=yes"), null);
  assert.equal(await match("https://url.test/Exact?x=Yes&y=1"), null);
  assert.equal(await match("https://cdn.feed.test/", {method: "PURGE"}), first[0].id);
  state.settings.blockResources = false;
  assert.equal(await match("https://cdn.feed.test/"), null);
  assert.equal(await match("https://cdn.feed.test/", {type: "main_frame"}), first[0].id);
  assert.equal(reads(), 1);
  state.settings.blockResources = true;
  replace([{...first[0], condition: {...first[0].condition, requestMethods: ["post"]}}]);
  assert.equal(await match("https://cdn.feed.test/"), null);
  assert.equal(await match("https://cdn.feed.test/", {method: "POST"}), first[0].id);
  assert.equal(reads(), 2);
});

test("overlapping list rules preserve the primary decision, source exceptions and exact URL scope", async () => {
  const {match, first, second, replace, state, reads} = setup();
  const [domain, exact] = first;
  const url = "https://cdn.feed.test/Exact?x=Yes";
  const literal = {...exact, condition: {...exact.condition, urlFilter: "|" + url + "|"}};
  const post = {...domain, id: 120, condition: {...domain.condition, requestMethods: ["post"]}};
  replace([domain, ...second, post, literal, {...literal, id: 121}]);
  const check = async (target, patch, expected, other) => {
    const matches = [];
    assert.equal(await match(target, patch, undefined, matches), expected);
    assert.equal(await match(target, patch), expected);
    assert.deepEqual(matches, other);
  };
  await check(url, {}, domain.id, [second[0].id, exact.id, 121]);
  await check(url + "#part", {method: "POST"}, domain.id, [second[0].id, 120, exact.id, 121]);
  await check(url + "#part", {type: "main_frame"}, domain.id, [second[0].id]);
  await check(url.toLowerCase(), {}, domain.id, [second[0].id]);
  await check("https://other.feed.test/", {}, domain.id, []);
  await check("https://safe.feed.test/", {}, null, []);
  state.settings.blockResources = false;
  await check(url, {}, null, []);
  await check(url, {type: "main_frame"}, domain.id, [second[0].id, exact.id, 121]);
  assert.equal(reads(), 1);
  replace([literal, {...literal, id: 121}]);
  await check(url, {type: "main_frame"}, exact.id, [121]);
});

test("the overlap sample counts distinct rule IDs and stops after the overflow indicator", async () => {
  const {match, first, replace} = setup();
  const rules = Array.from({length: 15}, (_, i) => ({...first[0], id: 120 + i,
    condition: {...first[0].condition, requestDomains: i < 3 ? ["cdn.feed.test", "feed.test"] : ["feed.test"]}}));
  replace(rules);
  const matches = [];
  assert.equal(await match("https://cdn.feed.test/", {}, undefined, matches), 120);
  assert.deepEqual(matches, [121, 122, 123, 124, 125, 126, 127, 128, 129]);
});

test("native matches use only a ready index with the same version and no grouped path evidence", async () => {
  const {match, replace, first, state} = setup();
  const [domain, exact] = first;
  const grouped = "https://ads.doubleclick.net/pixel";
  const route = "https://ads.example/Ad/";
  const rules = [{...domain, condition: {...domain.condition,
    requestDomains: ["doubleclick.net", "safe.example", "ads.example"]}},
    {...exact, condition: {...exact.condition, urlFilter: "|" + grouped + "|"}},
    {...exact, id: 121, condition: {...exact.condition, urlFilter: "|" + route + "|"}}];
  replace(rules);
  const check = async (url, expected, other, patch = {}) => {
    const matches = [];
    assert.equal(await match(url, patch, () => assert.fail("Unexpected feed read"), matches), expected);
    assert.deepEqual(matches, other);
  };
  await check(grouped, 50, []);
  const pending = Promise.withResolvers();
  const building = match("https://unrelated.test/", {}, () => pending.promise);
  await check(grouped, 50, []);
  pending.resolve(rules);
  await building;
  await check(grouped, 50, [domain.id]);
  await check(route, 71, [domain.id, 121]);
  await check("https://safe.doubleclick.net/pixel", null, []);
  await check("https://deny.safe.example/", 3, []);
  await check(grouped, 50, [domain.id], {initiator: "https://reader.test."});
  state.rules = [{id: 5, priority: 10, action: {type: "allow"},
    condition: {initiatorDomains: ["reader.test"], resourceTypes: ["image"]}}, ...state.rules];
  await check(grouped, null, [], {initiator: "https://reader.test."});
  replace([]);
  await check(grouped, 50, []);
});

test("a dotted initiator preserves independent evidence and defers ambiguous exceptions", async () => {
  const {match, state} = setup();
  const url = "https://ads.doubleclick.net/measurement";
  const request = {initiator: "https://reader.test."};
  assert.equal(await match(url, request), 50);
  state.rules = [{id: 5, priority: 10, action: {type: "allow"},
    condition: {initiatorDomains: ["reader.test"], resourceTypes: ["image"]}}, ...state.rules];
  assert.equal(await match(url, request), null);
});

test("long URL hosts retain eligible suffixes and exact navigation rules see fragments", async () => {
  const {match, first} = setup();
  const prefix = "a.".repeat(2048);
  assert.equal(await match("https://" + prefix + "feed.test/a"), first[0].id);
  assert.equal(await match("https://" + prefix + "safe.feed.test/a"), null);
  assert.equal(await match("https://url.test/Exact?x=Yes#"), first[1].id);
  assert.equal(await match("https://url.test/Exact?x=Yes#section"), first[1].id);
  assert.equal(await match("https://url.test/Exact?x=Yes#section", {type: "main_frame", initiator: ""}), null);
  assert.equal(await match("https://url.test/Exact?x=Yes%23section"), null);
});

test("WebSocket filtering keeps HTTP evidence and leaves socket handshakes outside the observer", async () => {
  const {match, state, first, reads} = setup({blockWebSockets: true});
  state.rules.find(rule => rule.id === 4).condition = {resourceTypes: ["main_frame", "image"],
    excludedRequestMethods: ["connect", "delete", "get", "head", "options", "patch", "post", "put", "other"]};
  for (const scheme of ["ws:", "wss:"]) {
    assert.equal(await match(scheme + "//feed.test/chat", {type: "websocket"}), null);
  }
  assert.equal(reads(), 0);
  assert.equal(await match("https://cdn.feed.test/request"), first[0].id);
  assert.equal(await match("https://safe.feed.test/request"), null);
  assert.equal(await match("https://url.test/Exact?x=Yes"), first[1].id);
});

test("concurrent errors share one index and changing a source removes stale evidence", async () => {
  const {match, reads, replace, first} = setup();
  const prior = await Promise.all(Array.from({length: 100}, () => match("https://cdn.feed.test/")));
  assert.ok(prior.every(id => id === first[0].id));
  assert.equal(reads(), 1);
  replace([]);
  assert.equal(await match("https://cdn.feed.test/"), null);
  assert.equal(reads(), 2);
  replace(first);
  await assert.rejects(match("https://cdn.feed.test/", {}, async () => { throw new Error("Read failed"); }), /Read failed/);
  assert.equal(await match("https://cdn.feed.test/"), first[0].id);
});

test("unrecognized imported rule conditions never authorize count or cache expansion", async () => {
  const {match, replace, first} = setup();
  replace([{...first[0], condition: {...first[0].condition, topDomains: ["site.test"]}},
    {...first[1], condition: {...first[1].condition, isUrlFilterCaseSensitive: false}}]);
  assert.equal(await match("https://feed.test/"), null);
  assert.equal(await match("https://url.test/Exact?x=Yes"), null);
});

test("a session pause for one top-level host does not suppress block evidence elsewhere", async () => {
  const {state, match, matcher} = setup({pausedSites: ["paused.example"]});
  state.rules.push({id: 9, priority: 5, action: {type: "allow"},
    condition: {topDomains: ["paused.example"], excludedTabIds: [-1], resourceTypes: ["image"]}});
  assert.equal(await match("https://ads.doubleclick.net/banner"), 50);
  assert.deepEqual(Array.from(matcher.directNavigation(new URL("https://deny.safe.example/"), state.rules)).slice(0, 1), [3]);
});
