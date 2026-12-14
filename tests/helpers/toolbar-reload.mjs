import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { until } from "./chromium.mjs";

export async function withToolbar(browser, driver, targets, extensionUrl, tab, check) {
  await tab.call("Page.bringToFront");
  const existing = new Set((await targets()).map(target => target.targetId));
  await driver.evaluate("chrome.action.openPopup()");
  const entry = await until("the new toolbar popup", async () => (await targets()).find(target =>
    !existing.has(target.targetId) && target.url === extensionUrl + "/popup.html"));
  const panel = await browser.page(entry.targetId);
  try {
    await check(panel);
  } finally {
    if ((await targets()).some(target => target.targetId === entry.targetId)) {
      await panel.evaluate("window.close()");
      await until("toolbar popup closed", async () => !(await targets()).some(target => target.targetId === entry.targetId));
    }
  }
}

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

  const tracker = new URL("https://script.hotjar.com/preset-probe/toolbar-reload");
  const deliveries = () => site.hits.filter(hit => hit.host === tracker.host && hit.path === tracker.pathname).length;
  async function checkTracker(allowedOnHttps, allowedOnHttp) {
    for (const [index, allowed] of [allowedOnHttps, allowedOnHttp].entries()) {
      const before = deliveries();
      const reached = await tabs[index].evaluate(
        "fetch(" + JSON.stringify(tracker.href) + ", {cache:'no-store'}).then(r => r.ok, () => false)");
      assert.equal(reached, allowed, "tracker fetch in tab " + index);
      assert.equal(deliveries() - before, Number(allowed), "tracker receipts for tab " + index);
    }
  }

  async function reloaded(tab, previous) {
    await until("a new, fully reloaded document", () => tab.evaluate(
      "performance.timeOrigin !== " + previous + " && document.readyState === 'complete' && " +
      "performance.getEntriesByType('navigation')[0]?.type === 'reload'"));
  }

  async function toggle(tab, control, enabled, pausedSites = [], level, expectedHidden) {
    await withToolbar(browser, driver, targets, extensionUrl, tab, async panel => {
      await until("toolbar control ready " + control, () => panel.evaluate(
        "!!document.querySelector(" + JSON.stringify(control + ":enabled") + ")?.getClientRects().length"));
      await until("full-width toolbar popup without horizontal scrolling", () => panel.evaluate(
        "document.documentElement.clientWidth >= 350 && document.documentElement.scrollWidth <= document.documentElement.clientWidth"));
      if (tab === tabs[2]) assert.ok(await panel.evaluate("document.getElementById('primary-actions').hidden"));
      if (level) {
        assert.equal(await panel.evaluate("document.querySelectorAll('.site-levels .button').length"), 4);
        await panel.click("#diagnose");
        await until("diagnostic in the active toolbar", () => panel.evaluate(
          "!document.querySelector('#report').hidden && !!document.querySelector('#report-totals dd[data-metric=hiddenSlots]')"));
        assert.ok(await panel.evaluate("document.activeElement.id === 'report-title' && !document.querySelector('#back').matches(':focus')"));
        await panel.call("Input.dispatchKeyEvent", {type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8});
        await panel.call("Input.dispatchKeyEvent", {type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8});
        assert.ok(await panel.evaluate("document.querySelector('#back').matches(':focus-visible') && getComputedStyle(document.querySelector('#back')).outlineStyle !== 'none'"));
        const stats = await panel.evaluate(`Object.fromEntries(Array.from(document.querySelectorAll('#report-totals dd'),
          e => [e.dataset.metric, Number(e.textContent)]))`);
        assert.ok(stats.reasonTrackers >= 1, "observed tracker");
        assert.equal(stats.hiddenSlots, expectedHidden);
        assert.ok(await panel.evaluate("Array.from(document.querySelectorAll('#rules li')).some(row => row.textContent.includes('50'))"));
        await panel.click("#back");
        await until("level control restored", () => panel.evaluate("!document.querySelector('#controls').hidden && document.activeElement.id === 'diagnose'"));
      }
      await panel.click(control);
      await until("toolbar saved protection state for " + control, async () => {
        const {settings} = await driver.evaluate("chrome.runtime.sendMessage({type:'getSettings'})");
        const wanted = !level || level === "balanced" ? [] : ["first-load.example " + level];
        return settings.enabled === enabled && JSON.stringify(settings.pausedSites) === JSON.stringify(pausedSites) &&
          (!level || JSON.stringify(settings.siteLevels || []) === JSON.stringify(wanted));
      });
    });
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
    await checkTracker(false, false);
    await toggle(tabs[0], "#global-toggle", false);
    await reloaded(tabs[0], initial[0]);
    const afterHttps = await documents();
    assert.notEqual(afterHttps[0], initial[0]);
    assert.deepEqual(afterHttps.slice(1), initial.slice(1));
    assert.deepEqual(requests(), [2, 1]);

    // Prove both origins can reach the same local resource without filtering.
    await checkTracker(true, true);
    await toggle(tabs[1], "#global-toggle", true);
    await reloaded(tabs[1], initial[1]);
    const afterHttp = await documents();
    assert.notEqual(afterHttp[1], initial[1]);
    assert.deepEqual([afterHttp[0], afterHttp[2]], [afterHttps[0], initial[2]]);
    assert.deepEqual(requests(), [2, 2]);

    await toggle(tabs[2], "#global-toggle", false);
    await toggle(tabs[2], "#global-toggle", true);
    await set({ enabled: false });
    await tabs[0].call("Page.bringToFront");
    await set({ enabled: true });
    assert.deepEqual(await documents(), afterHttp);
    assert.deepEqual(requests(), [2, 2]);
    await checkTracker(false, false);

    // Keep both documents open throughout the site pause, reload and resume.
    await toggle(tabs[0], "#disable", true, [new URL(secureUrl).hostname]);
    await reloaded(tabs[0], afterHttp[0]);
    const paused = await documents();
    assert.deepEqual(paused.slice(1), afterHttp.slice(1));
    assert.deepEqual(requests(), [3, 2]);
    await checkTracker(true, false);

    const options = await open(extensionUrl + "/options.html");
    try {
      await until("paused site shown separately from destination exceptions", () => options.evaluate(
        "!!document.querySelector('#pausedSites')?.getClientRects().length && " +
        "document.querySelector('#pausedSites').value === 'first-load.example' && !document.querySelector('#allowlist').value"));
      await options.evaluate(`const change = (id, value) => {
        const input = document.getElementById(id);
        input.value = value;
        input.dispatchEvent(new Event('input', {bubbles:true}));
      };
      change("pausedSites", "stale.example");
      change("blocklist", "draft.example");`);
      await set({pausedSites: ["first-load.example", "new.example"]});
      await options.evaluate("document.getElementById('pausedSites').dispatchEvent(new Event('change', {bubbles:true}))");
      await until("fresh pauses and unsaved blocklist after a conflicting edit", () => options.evaluate(
        "document.querySelector('#pausedSites').value.split('\\n').includes('new.example') && " +
        "document.querySelector('#blocklist').value === 'draft.example' && document.querySelector('#save-status').dataset.state === 'error'"));
      const updated = await driver.evaluate("chrome.runtime.sendMessage({type:'getSettings'})");
      assert.deepEqual(updated.settings.pausedSites, ["first-load.example", "new.example"]);
      assert.ok(!updated.settings.blocklist.includes("draft.example"));
      await set({pausedSites: ["first-load.example"], allowlist: ["first-load.example"]});
    } finally {
      await options.close();
    }

    await tabs[0].call("Page.reload");
    await reloaded(tabs[0], paused[0]);
    const persisted = await documents();
    assert.deepEqual(persisted.slice(1), afterHttp.slice(1));
    assert.deepEqual(requests(), [4, 2]);
    await checkTracker(true, false);

    await toggle(tabs[0], "#enable", true);
    await reloaded(tabs[0], persisted[0]);
    assert.deepEqual((await documents()).slice(1), afterHttp.slice(1));
    assert.deepEqual(requests(), [5, 2]);
    await checkTracker(false, false);
    const {settings} = await driver.evaluate("chrome.runtime.sendMessage({type:'getSettings'})");
    assert.deepEqual(settings.allowlist, ["first-load.example"]);
    await set({allowlist: [], cosmeticFiltering: true});
    for (const [choice, level, before] of [["#essential", "essential", 1], ["#enhanced", "enhanced", 0], ["#enable", "balanced", 2]]) {
      const prior = await documents();
      await tabs[0].evaluate('document.body.innerHTML = \'<div data-ad-unit-id="rail" data-ad-size="300x250" style="min-height:250px"></div><ins class="adsbygoogle"></ins>\'');
      await until("site level applied", () => tabs[0].evaluate(
        "Array.from(document.querySelectorAll('div,ins')).filter(e => getComputedStyle(e).display === 'none').length === " + before));
      await checkTracker(false, false);
      await toggle(tabs[0], choice, true, [], level, before);
      await reloaded(tabs[0], prior[0]);
      assert.deepEqual((await documents()).slice(1), prior.slice(1));
    }
  } finally {
    for (const tab of tabs) await tab.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await set({ enabled: true, pausedSites: [], allowlist: [] });
  }
}
