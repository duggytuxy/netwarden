import assert from "node:assert/strict";
import { until } from "./chromium.mjs";

// All requests stay on the loopback server and use a disposable browser profile.
const publisher = "https://first-load.example";
const syncHost = "idsync.rlcdn.com";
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
export const adPrivacyHosts = [...probes, ...controls].map(url => new URL(url).hostname);

export function respondAdPrivacy(req, res) {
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
