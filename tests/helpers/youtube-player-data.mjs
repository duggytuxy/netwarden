import assert from "node:assert/strict";
import { until } from "./chromium.mjs";

const player = {
  playabilityStatus: { status: "OK" }, videoDetails: { videoId: "fixture-one" },
  streamingData: { formats: [{ url: "https://media.googlevideo.com/video" }] },
  captions: { fixture: true }, adPlacements: [{ ad: "first" }], adSlots: [{ slot: "start" }], playerAds: [{ ad: 1 }]
};
const endpoint = "/youtubei/v1/player?metadata-fixture";
const watch = "/youtubei/v1/get_watch?metadata-fixture";
const recommendations = {contents: {playerResponse: player}, retained: "Ordinary recommendations"};
const watchResult = [{playerResponse: player}, {response: recommendations}];
const fixturePath = "/watch?v=metadata-fixture";
const cleaned = { ...player, adPlacements: [], adSlots: [], playerAds: [] };
function watchText(metadata) {
  return '[ { "playerResponse" : ' + JSON.stringify(metadata).replace('"captions":', '"opaque":9007199254740993,"captions":') +
    ', "label": "escaped \\" and ]é" },\n{ "watchNextResponse" : ' + JSON.stringify(recommendations) +
    ', "opaque": 9007199254740995 } ]\n';
}

export function respondYouTubePlayerData(req, res) {
  if (req.url === fixturePath) {
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store", "content-security-policy": "script-src 'nonce-fixture'" });
    res.end(`<!doctype html><title>Player metadata fixture</title><script nonce="fixture">
      var ytInitialPlayerResponse = ${JSON.stringify(player)};
      window.initialAdCount = ytInitialPlayerResponse.adPlacements.length;
      if (initialAdCount) fetch('/synthetic-preroll');
      </script>`);
    return true;
  }
  const isWatch = req.url.startsWith(watch);
  if (!isWatch && !req.url.startsWith(endpoint) && req.url !== "/ordinary-player-data") return false;
  res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  if (req.url.endsWith("&chunks") || req.url.endsWith("&stall")) {
    const body = Buffer.from(watchText(player));
    const cut = body.indexOf('"adPlacements"') + 4;
    res.write(body.subarray(0, cut));
    const timer = setTimeout(() => res.end(body.subarray(cut)), req.url.endsWith("&stall") ? 650 : 20);
    res.on("close", () => clearTimeout(timer));
    return true;
  }
  if (req.url.endsWith("&unknown")) { res.end('[{ "other" : {"adSlots": [7]} } ]'); return true; }
  if (req.url.endsWith("&large")) {
    res.end('[{"pad":"' + "p".repeat(2 * 1024 * 1024) + '","playerResponse":' + JSON.stringify(player) + '}]');
    return true;
  }
  res.end((req.url.endsWith("&prefix") ? ")]}'\n" : "") + JSON.stringify(isWatch ? watchResult : player));
  return true;
}

export async function testYouTubePlayerData(open, set, site) {
  await set({ enabled: true, mode: "listed", blockResources: true, cosmeticFiltering: false, allowlist: [], blocklist: [] });
  const preRolls = () => site.hits.filter(hit => hit.host === "www.youtube.com" && hit.path === "/synthetic-preroll").length;
  const before = preRolls();
  const page = await open("https://www.youtube.com" + fixturePath);
  async function readPlayer() {
    return page.evaluate(`fetch(${JSON.stringify(endpoint)}).then(response => response.json())`);
  }
  try {
    await until("inline player metadata", () => page.evaluate("Number.isInteger(window.initialAdCount)"));
    assert.equal(await page.evaluate("initialAdCount"), 0);
    assert.deepEqual(await page.evaluate("ytInitialPlayerResponse"), cleaned);
    assert.deepEqual(await readPlayer(), cleaned);
    const watchResponse = await page.evaluate(`fetch(${JSON.stringify(watch)}).then(response => response.json())`);
    assert.deepEqual(watchResponse, [{playerResponse: cleaned}, {response: recommendations}]);
    const chunks = await page.evaluate(`(async () => {
      const response = await fetch(new Request(${JSON.stringify(watch + "&chunks")}));
      const clone = response.clone();
      const reader = response.body.getReader({mode:"byob"});
      let cloneError;
      try { response.clone(); } catch (error) { cloneError = error.name; }
      const decoder = new TextDecoder();
      let text = "";
      for (;;) {
        const {value, done} = await reader.read(new Uint8Array(127));
        if (done) break;
        text += decoder.decode(value, {stream:true});
      }
      return [text + decoder.decode(), await clone.text(), response.url, clone.url, response.bodyUsed, cloneError];
    })()`);
    const chunksUrl = "https://www.youtube.com" + watch + "&chunks";
    assert.deepEqual(chunks, [watchText(cleaned), watchText(cleaned), chunksUrl, chunksUrl, true, "TypeError"]);
    assert.equal(await page.evaluate(`fetch(${JSON.stringify(watch + "&unknown")}).then(r => r.text())`),
      '[{ "other" : {"adSlots": [7]} } ]');
    assert.equal(await page.evaluate(`fetch(${JSON.stringify(watch + "&large")}).then(r => r.json()).then(data => data[0].playerResponse.playerAds.length)`), 1);
    assert.equal(await page.evaluate(`fetch(${JSON.stringify(watch + "&stall")}).then(r => r.text())`), watchText(player));
    const canceled = await page.evaluate(`(async () => {
      const url = ${JSON.stringify(watch + "&stall")};
      const controller = new AbortController();
      const response = await fetch(url, {signal: controller.signal});
      const pending = response.body.getReader().read();
      controller.abort();
      const error = await pending.then(() => "", e => e.name);
      const reader = (await fetch(url)).body.getReader();
      const next = reader.read();
      await reader.cancel();
      return [error, (await next).done];
    })()`);
    assert.deepEqual(canceled, ["AbortError", true]);
    assert.equal(preRolls(), before);
    const text = await page.evaluate(`fetch(${JSON.stringify(endpoint + "&prefix")}).then(response => response.text())`);
    assert.equal(text.substring(0, 5), ")]}'\n");
    assert.deepEqual(JSON.parse(text.slice(5)), cleaned);
    assert.deepEqual(await page.evaluate("fetch('/ordinary-player-data').then(r => r.json())"), player);
    // Saving a policy does not wait for injections into open or suspended tabs.
    // Wait for this document to switch, then check the first response exactly once.
    await page.evaluate("window.fixtureFilteredFetch = window.fetch; true");
    await set({allowlist: ["youtube.com"]});
    await until("open player releases its filter", () => page.evaluate(
      "typeof window.fixtureFilteredFetch === 'function' && window.fetch !== window.fixtureFilteredFetch"), 1000);
    assert.deepEqual(await readPlayer(), player);
    await page.call("Page.navigate", {url: "https://www.youtube.com" + fixturePath});
    await until("allowlisted player fetches the synthetic preroll", () => preRolls() > before);
    assert.equal(await page.evaluate("initialAdCount"), 1);
    await page.evaluate("window.fixtureOriginalFetch = window.fetch; true");
    await set({allowlist: []});
    await until("open player applies its filter", () => page.evaluate(
      "typeof window.fixtureOriginalFetch === 'function' && window.fetch !== window.fixtureOriginalFetch"), 1000);
    assert.deepEqual(await readPlayer(), cleaned);
    await set({blockResources: false, cosmeticFiltering: true});
    await until("open player restores its original fetch", () => page.evaluate(
      "typeof window.fixtureOriginalFetch === 'function' && window.fetch === window.fixtureOriginalFetch"), 1000);
    assert.deepEqual(await readPlayer(), player);
    await set({blockResources: true, enabled: false});
    assert.deepEqual(await readPlayer(), player);
    await page.call("Page.navigate", {url: "https://destination.test/player-settings"});
    await until("ordinary publisher document", () => page.evaluate("document.title === 'Local inbox fixture'"));
    await set({enabled: true});
    assert.deepEqual(await readPlayer(), player, "The new publisher document keeps its original response");
    await page.call("Page.navigate", {url: "https://www.youtube.com" + fixturePath});
    await until("new YouTube document reads the current preference", () => page.evaluate("window.initialAdCount === 0"));
    assert.deepEqual(await readPlayer(), cleaned);
  } finally { await page.close(); }
}
