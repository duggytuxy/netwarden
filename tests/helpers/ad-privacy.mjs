import assert from "node:assert/strict";
import { until } from "./chromium.mjs";

// All requests stay on the loopback server and use a disposable browser profile.
const publisher = "https://first-load.example";
const syncHost = "idsync.rlcdn.com";
const tagHost = "www.googletagmanager.com";
const pixel = "https://" + syncHost + "/12345.gif";
const probes = [
  pixel, "https://analytics.tiktok.com/i18n/pixel/events.js", "https://pixel.wp.com/g.gif",
  "https://tr.snapchat.com/p", "https://pixel.quantserve.com/pixel",
  "https://logx.optimizely.com/v1/events", "https://collector.github.com/github/collect",
  "https://sb.scorecardresearch.com/b", "https://static.cloudflareinsights.com/beacon.min.js",
  "https://fastlane.rubiconproject.com/a/api/fastlane.json", "https://prebid-server.rubiconproject.com/openrtb2/auction",
  "https://hbopenbid.pubmatic.com/translator", "https://grid-bidder.criteo.com/openrtb2/auction",
  "https://rtb.openx.net/sync/prebid", "https://htlb.casalemedia.com/openrtb", "https://tlx.3lift.com/s2s/auction",
  "https://ssp-sync.criteo.com/user-sync/iframe", "https://ssbsync-global.smartadserver.com/api/sync",
  "https://ssum.casalemedia.com/usermatchredir", "https://ssum-sec.casalemedia.com/usermatch",
  "https://prebid-match.dotomi.com/match/bounce/current", "https://match.sharethrough.com/fixture/v1",
  "https://sync.1rx.io/usersync2/rmphb"
];
const controls = [
  "https://idsync.rlcdn.com.example/12345.gif", "https://s0.wp.com/wp-content/site.js",
  "https://privacy.criteo.com/opt-out", "https://cmp.osano.com/consent.js",
  "https://accounts.google.com/gsi/client", "https://js.stripe.com/v3/", "https://licensing.bitmovin.com/licensing"
];
export const adPrivacyHosts = [tagHost, ...[...probes, ...controls].map(url => new URL(url).hostname)];

export function respondAdPrivacy(req, res) {
  if (req.headers.host === tagHost && req.url.startsWith("/gtm.js?")) {
    res.writeHead(200, {"cache-control": "no-store", "content-type": "text/javascript"});
    res.end("document.currentScript.dataset.executed = 'yes'");
    return true;
  }
  if (req.headers.host !== syncHost || !["/12345.gif", "/fixture-status"].includes(req.url)) return false;
  if (req.url === "/12345.gif") {
    res.setHeader("Set-Cookie", "__Host-fixture_sync=1; Path=/; Max-Age=600; Secure; HttpOnly; SameSite=None; Partitioned");
    res.writeHead(204, {"cache-control": "no-store"});
    res.end();
    return true;
  }
  res.writeHead(200, {"cache-control": "no-store", "access-control-allow-origin": publisher,
    "access-control-allow-credentials": "true", "content-type": "application/json"});
  res.end(JSON.stringify((req.headers.cookie || "").split("; ").includes("__Host-fixture_sync=1")));
  return true;
}

export async function testPlayerReports({open, set, site, host, popup, options}) {
  const clean = {enabled: true, mode: "listed", blockResources: true, allowlist: [], pausedSites: [], blocklist: []};
  const origin = "https://" + host;
  const report = origin + "/load/fail?slot=1";
  const script = "https://" + tagHost + "/gtm.js?id=GTM-LOCAL";
  const frame = "https://" + tagHost + "/ns.html?id=GTM-LOCAL";
  let tab;
  async function visit(source) {
    await tab?.close();
    tab = await open(source + "/watch/reports");
    await until("local reporting fixture", () => tab.evaluate("document.title === 'Local inbox fixture'"));
  }
  async function check(url, type, allowed) {
    const start = site.hits.length;
    const method = type === "script" || type === "iframe" ? "GET" : type;
    if (type === "script" || type === "iframe") {
      // Frames can fire load even for a refusal. Verify the loopback receipt independently.
      const ran = await tab.evaluate(`new Promise(resolve => {
        const node = document.createElement(${JSON.stringify(type)});
        node.onload = node.onerror = () => {
          node.remove();
          resolve(node.dataset.executed === "yes");
        };
        node.src = ${JSON.stringify(url)};
        document.body.append(node);
      })`);
      if (type === "script") assert.equal(ran, allowed, url);
    } else {
      const init = {method, mode: "no-cors", cache: "no-store"};
      if (method === "POST") init.body = "slot=local";
      const sent = await tab.evaluate("fetch(" + JSON.stringify(url) + "," + JSON.stringify(init) +
        ").then(() => true, () => false)");
      assert.equal(sent, allowed, method + " " + url);
    }
    const methods = site.hits.slice(start).filter(hit => "https://" + hit.host + hit.path === url).map(hit => hit.method);
    assert.deepEqual(methods, allowed ? [method] : [], "Server receipt for " + type + " " + url);
  }
  try {
    await set(clean);
    await visit(origin);
    await tab.call("Page.bringToFront");
    const id = await popup.evaluate("chrome.tabs.query({active:true,currentWindow:true}).then(t => t[0].id)");
    await check(report, "POST", false);
    await check(script, "script", false);
    await check(frame, "iframe", false);
    await check(report, "GET", true);
    await check(report, "HEAD", true);
    await check(origin + "/load/fail-info", "POST", true);
    await check(script.replace("GTM-", "OTHER-"), "script", true);
    await until("only the report, script and frame are counted", async () =>
      await popup.evaluate("chrome.action.getBadgeText({tabId:" + id + "})") === "3");
    const {entries} = await options.evaluate("chrome.runtime.sendMessage({type:'getAutoBlocks'})");
    assert.ok(!entries.some(entry => entry.host === host));
    await set({allowlist: [host]});
    await check(report, "POST", true);
    await check(script, "script", false);
    await visit(publisher);
    await set(clean);
    await check(report, "POST", true);
    await check(script, "script", true);
    await check(frame, "iframe", true);
    for (const patch of [{pausedSites: [host]}, {blockResources: false}]) {
      await set({...clean, ...patch});
      await visit(origin);
      await check(report, "POST", true);
      await check(script, "script", true);
      await check(frame, "iframe", true);
    }
  } finally {
    await tab?.close();
    await set(clean);
  }
}

export async function testAdPrivacy(open, set, site) {
  const clean = {enabled: true, mode: "listed", blockResources: true, allowlist: [], blocklist: []};
  await set(clean);
  const tab = await open(publisher + "/ad-privacy");
  const present = () => tab.evaluate("fetch('https://" + syncHost +
    "/fixture-status', {credentials:'include',cache:'no-store'}).then(response => response.json())");
  async function check(urls, allowed) {
    const start = site.hits.length;
    const results = await tab.evaluate("Promise.all(" + JSON.stringify(urls) + ".map(url => " +
      "fetch(url, {mode:'no-cors',credentials:'include',cache:'no-store'}).then(() => true, () => false)))");
    const arrivals = site.hits.slice(start).map(hit => "https://" + hit.host + hit.path);
    for (const [i, url] of urls.entries()) {
      assert.equal(results[i], allowed, url);
      assert.equal(arrivals.includes(url), allowed, "Server receipt for " + url);
    }
  }
  try {
    await until("advertising privacy fixture", () => tab.evaluate("document.title === 'Local inbox fixture'"));
    await check(probes, false);
    await check(controls, true);
    await set({allowlist: [syncHost]});
    assert.equal(await present(), false, "The blocked response never set a cookie");
    await check([pixel], true);
    assert.equal(await present(), true, "The same permitted response sets a partitioned cookie");
    await check([probes[1]], false);
    await set({blocklist: [syncHost]});
    await check([pixel], false);
    await set({allowlist: [], blocklist: [], blockResources: false});
    await check(probes, true);
    await set({blockResources: true});
    await check([pixel], false);
  } finally {
    await tab.close();
    await set(clean);
  }
}
