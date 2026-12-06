import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { until } from "./chromium.mjs";

export async function testToolbarReload(browser, driver, open, targets, extensionUrl, set, site) {
  const path = "/toolbar-reload";
  const secureUrl = "https://first-load.example" + path;
  let plainRequests = 0;
  const server = createServer((req, res) => {
    if (req.url === path) plainRequests++;
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
    res.end("<!doctype html><title>Toolbar fixture</title>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const plainUrl = "http://127.0.0.1:" + server.address().port + path;
  const tabs = [];
  const requests = () => [site.hits.filter(hit =>
    hit.host === "first-load.example" && hit.path === path).length, plainRequests];
  const documents = () => Promise.all(tabs.map(tab => tab.evaluate("performance.timeOrigin")));

  async function toggle(tab, enable) {
    await tab.call("Page.bringToFront");
    const existing = new Set((await targets()).map(target => target.targetId));
    await driver.evaluate("chrome.action.openPopup()");
    const entry = await until("the new toolbar popup", async () => (await targets()).find(target =>
      !existing.has(target.targetId) && target.url === extensionUrl + "/popup.html"));
    const panel = await browser.page(entry.targetId);
    const control = enable ? "#enable" : "#disable";
    try {
      await until("toolbar control ready", () => panel.evaluate(
        "document.querySelector(" + JSON.stringify(control) + ")?.disabled === false"));
      await panel.click(control);
      await until("toolbar saved protection state", () => driver.evaluate(
        "chrome.runtime.sendMessage({type:'getSettings'}).then(r => r.settings.enabled === " + enable + ")"));
    } finally {
      if ((await targets()).some(target => target.targetId === entry.targetId)) {
        await panel.evaluate("window.close()");
        await until("toolbar popup closed", async () => !(await targets()).some(target => target.targetId === entry.targetId));
      }
    }
  }

  try {
    for (const url of [secureUrl, plainUrl, "about:blank"]) {
      const tab = await open(url);
      tabs.push(tab);
      await until("loaded tab " + url, () => tab.evaluate(
        "document.readyState === 'complete' && location.href === " + JSON.stringify(url)));
    }
    const initial = await documents();
    assert.deepEqual(requests(), [1, 1]);
    await toggle(tabs[0], false);
    await until("reloaded HTTPS document", () => tabs[0].evaluate(
      "performance.getEntriesByType('navigation')[0]?.type === 'reload' && document.readyState === 'complete'"));
    const afterHttps = await documents();
    assert.notEqual(afterHttps[0], initial[0]);
    assert.deepEqual(afterHttps.slice(1), initial.slice(1));
    assert.deepEqual(requests(), [2, 1]);

    await toggle(tabs[1], true);
    await until("reloaded HTTP document", () => tabs[1].evaluate(
      "performance.getEntriesByType('navigation')[0]?.type === 'reload' && document.readyState === 'complete'"));
    const afterHttp = await documents();
    assert.notEqual(afterHttp[1], initial[1]);
    assert.deepEqual([afterHttp[0], afterHttp[2]], [afterHttps[0], initial[2]]);
    assert.deepEqual(requests(), [2, 2]);

    await toggle(tabs[2], false);
    await tabs[0].call("Page.bringToFront");
    await set({ enabled: true });
    assert.deepEqual(await documents(), afterHttp);
    assert.deepEqual(requests(), [2, 2]);
  } finally {
    for (const tab of tabs) await tab.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await set({ enabled: true });
  }
}
