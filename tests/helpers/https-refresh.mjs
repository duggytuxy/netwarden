import { recordReceipt } from "./fixture-receipts.mjs";
import assert from "node:assert/strict";
import { until } from "./chromium.mjs";

const name = "destination.test/hourly.txt";
const first = "https://" + name + "?edition=one";
const second = "https://" + name + "?edition=two";
const modified = "Mon, 01 Jan 2024 00:00:00 GMT";

export function httpsSubscriptions() {
  const feeds = new Map([
    [first, {etag: '"first"', body: "old-hourly.example\n"}],
    [second, {etag: '"second"', body: "other-hourly.example\n"}]
  ]);
  const requests = [];
  const probeUrl = "https://destination.test/download-control.txt";
  let probe;
  function finishProbe() {
    if (!probe) return;
    probe.writeHead(200, {"content-type": "text/plain", "cache-control": "no-store"});
    probe.end("disabled-fixture.example\n");
    probe = undefined;
  }
  function respond(req, res) {
    const url = "https://" + req.headers.host + req.url;
    if (url === probeUrl && req.method === "GET") {
      if (probe) res.writeHead(409).end();
      else {
        probe = res;
        res.on("close", () => { if (probe === res) probe = undefined; });
      }
      return true;
    }
    const feed = feeds.get(url);
    if (!feed) return false;
    const headers = {"content-type": "text/plain", "cache-control": "no-store", etag: feed.etag,
      "last-modified": modified, "access-control-allow-origin": "*", "access-control-expose-headers": "etag,last-modified",
      "access-control-allow-headers": "if-none-match,if-modified-since"};
    const status = req.headers["if-none-match"] === feed.etag ? 304 : 200;
    if (req.method === "GET") recordReceipt(requests, {url, status, headers: {
      "if-none-match": req.headers["if-none-match"], "if-modified-since": req.headers["if-modified-since"],
      cookie: req.headers.cookie === undefined ? undefined : true, referer: req.headers.referer === undefined ? undefined : true}});
    res.writeHead(req.method === "OPTIONS" ? 204 : status, headers);
    res.end(req.method === "GET" && status === 200 ? feed.body : undefined);
    return true;
  }
  return {respond, requests, probeUrl, probePending: () => !!probe, finishProbe, change(body, etag) { feeds.set(first, {body, etag}); }};
}

export async function testHttpsRefresh(options, site, set, open) {
  const {subscription} = site;
  const message = payload => options.evaluate("chrome.runtime.sendMessage(" + JSON.stringify(payload) + ")");
  const listInfo = () => message({type: "getLists"});
  const alarm = () => options.evaluate("chrome.alarms.get('refreshFilterLists')");
  const state = url => options.evaluate(`(async () => {
    const {entries, version} = await NetwardenImportStore.snapshot();
    const entry = entries.find(e => e.source?.url === ${JSON.stringify(url)});
    if (!entry) return null;
    const rules = await chrome.declarativeNetRequest.getDynamicRules({ruleIds:entry.ids});
    return {entry, rules, version};
  })()`);
  const importUrl = async url => {
    const original = (await state(url))?.entry.source.id;
    await options.evaluate(`(() => {
      const control = document.getElementById("list-source");
      control.value = "url"; control.dispatchEvent(new Event("change"));
      document.getElementById("list-url").value = ${JSON.stringify(url)};
    })()`);
    await options.click("#import-list");
    await until("import of the selected subscription", async () => {
      const current = await state(url);
      return current && current.entry.source.id !== original &&
        await options.evaluate("!document.getElementById('import-editor').disabled");
    });
  };
  const refresh = async expectedStatus => {
    const previous = (await state(first)).entry.source.lastChecked;
    await options.evaluate(`(async () => {
      const entry = (await NetwardenImportStore.snapshot()).entries.find(e => e.source.url === ${JSON.stringify(first)});
      entry.source.lastChecked = Date.now() - 3_600_001;
      await NetwardenImportStore.updateEntry(entry);
      await chrome.alarms.create("refreshFilterLists", {when:Date.now()+80, periodInMinutes:60});
    })()`);
    return until("completed subscription refresh", async () => {
      const current = await state(first);
      return current?.entry.source.status === expectedStatus && current.entry.source.lastChecked > previous && current;
    }, 15000);
  };
  const remove = label => message({type: "removeList", name: label});
  let probe;
  try {
    await set({enabled: true, mode: "listed", blockResources: true, allowlist: [], blocklist: []});
    probe = await open("https://destination.test/hourly-probe-page");
    await options.call("Page.bringToFront");
    const hitCount = () => site.hits.filter(hit => hit.host === "first-load.example" && hit.path === "/hourly-probe").length;
    const probeRequest = () => probe.evaluate(`fetch("https://first-load.example/hourly-probe",
      {mode:"no-cors",cache:"no-store"}).then(() => true, () => false)`);
    // An offline snapshot with the same label retains its own rules and identity.
    assert.equal((await message({type: "importList", name, text: "legacy.example\n"})).ok, true);
    await importUrl(first);
    await importUrl(second);
    await importUrl(second);
    const info = await listInfo();
    assert.deepEqual(info.lists.map(l => l.name).sort(), [name, name + " (2)", name + " (3)"]);
    assert.doesNotMatch(JSON.stringify(info), /edition/);
    assert.doesNotMatch(await options.evaluate("document.getElementById('imported-lists').innerText"), /edition/);
    const initial = await state(first);
    const originalSecond = await state(second);
    assert.equal(initial.entry.summary.name, name + " (2)");
    assert.equal(originalSecond.entry.summary.name, name + " (3)");
    assert.equal(initial.entry.source.validators.etag, '"first"');
    assert.deepEqual(initial.rules.flatMap(r => r.condition.requestDomains), ["old-hourly.example"]);
    const scheduled = await until("hourly list alarm", alarm);
    assert.equal(scheduled.periodInMinutes, 60);
    assert.ok(Math.abs(scheduled.scheduledTime - (initial.entry.source.lastChecked + 3_600_000)) < 3000);
    const unchanged = await refresh("current");
    const request = subscription.requests.at(-1);
    assert.equal(request.url, first);
    assert.equal(request.status, 304);
    assert.equal(request.headers["if-none-match"], '"first"');
    assert.equal(request.headers["if-modified-since"], modified);
    assert.equal(request.headers.cookie, undefined);
    assert.equal(request.headers.referer, undefined);
    assert.equal(unchanged.version, initial.version);
    assert.equal(unchanged.entry.source.lastUpdated, initial.entry.source.lastUpdated);
    assert.deepEqual(unchanged.rules, initial.rules);
    assert.equal(await probeRequest(), true);
    const received = hitCount();
    subscription.change("first-load.example\n", '"updated"');
    const changed = await refresh("current");
    assert.ok(changed.version > unchanged.version);
    assert.deepEqual(changed.rules.flatMap(r => r.condition.requestDomains), ["first-load.example"]);
    assert.equal(changed.entry.source.lastUpdated, changed.entry.source.lastChecked);
    assert.equal(await probeRequest(), false);
    assert.equal(hitCount(), received);
    subscription.change("first-load.example\n@@||first-load.example^\n", '"empty"');
    await options.evaluate("document.getElementById('list-url').value = " + JSON.stringify(first));
    await options.click("#import-list");
    await until("manual reimport reports no effective rules", () => options.evaluate(
      "document.getElementById('import-status').textContent === NetwardenI18n.t(document.documentElement.lang, 'emptyList')"));
    assert.deepEqual(await state(first), changed);
    assert.equal(await probeRequest(), false);
    assert.equal(hitCount(), received);
    subscription.change("! no supported rules in this response\n", '"invalid"');
    const invalid = await refresh("error");
    assert.equal(invalid.version, changed.version);
    assert.equal(invalid.entry.source.lastUpdated, changed.entry.source.lastUpdated);
    assert.equal(invalid.entry.source.validators.etag, '"updated"');
    assert.deepEqual(invalid.rules, changed.rules);
    assert.equal(await probeRequest(), false);
    assert.equal(hitCount(), received);
    assert.deepEqual((await state(second)).entry, originalSecond.entry);
    assert.equal(subscription.requests.filter(r => r.url === second).length, 2);
    await remove(name + " (2)");
    assert.equal(await state(first), null);
    assert.equal(await probeRequest(), true);
    assert.equal(hitCount(), received + 1);
    // Removing the base name must not rename the other subscription on re-import.
    await importUrl(second);
    assert.deepEqual((await listInfo()).lists.map(l => l.name).sort(), [name, name + " (3)"]);
    await remove(name + " (3)");
    await remove(name);
    await until("removed subscriptions cancel the hourly alarm", async () => !await alarm());
  } finally {
    await probe?.close();
    for (const item of (await listInfo()).lists.filter(l => l.name.startsWith(name))) await remove(item.name);
    await options.call("Page.reload");
    await until("settings ready after HTTPS checks", () => options.evaluate("document.getElementById('settings-form')?.hidden === false"));
  }
}
