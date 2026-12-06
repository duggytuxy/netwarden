import assert from "node:assert/strict";
import { until } from "./chromium.mjs";

export async function testWarningNavigation(open, options, set, site, extensionUrl, targets) {
  const message = payload => options.evaluate("chrome.runtime.sendMessage(" + JSON.stringify(payload) + ")");
  const original = (await message({ type: "getSettings" })).settings;
  const source = "https://first-load.example/warning-origin";
  const target = "https://destination.test/warning-article?selection=fixture-choice";
  const article = target + "#chapter-two";
  const exception = "https://safe.destination.test/warning-article";
  const lists = [
    ["warning-domains.txt", "||destination.test^\n@@||safe.destination.test^"],
    ["warning-exact.txt", target]
  ];
  const visits = url => site.hits.filter(hit => "https://" + hit.host + hit.path === url).length;
  const warningTabs = async () => (await targets()).filter(target =>
    target.url.startsWith(extensionUrl + "/warning.html#")).map(target => target.targetId).sort();
  const loaded = (tab, url) => until("document at " + url, () => tab.evaluate(
    "location.href === " + JSON.stringify(url) + " && document.readyState === 'complete'"));
  const warning = (tab, names) => until("warning with matching list evidence", async () => {
    const details = await tab.evaluate(`(() => {
      const button = document.getElementById('warning-continue');
      if (!button || button.disabled || !button.checkVisibility()) return null;
      const sources = Array.from(document.querySelectorAll('#evidence-list .warning-source'), row => ({
        name: row.querySelector('strong')?.innerText,
        rule: Number(row.querySelector('.warning-rule')?.innerText.match(/[0-9]+$/)?.[0])
      }));
      return { url: location.href, sources, text: document.body.innerText };
    })()`);
    if (!details?.url.startsWith(extensionUrl + "/warning.html#")) return false;
    assert.deepEqual(details.sources.map(item => item.name).sort(), [...names].sort());
    assert.equal(new Set(details.sources.map(item => item.rule)).size, names.length);
    assert.ok(details.sources.every(item => Number.isInteger(item.rule) && item.rule >= 100));
    assert.ok(!details.url.includes("fixture-choice"));
    assert.ok(!details.text.includes("fixture-choice"));
    return details;
  });
  const tabs = [];
  try {
    await set({ enabled: true, mode: "listed", blockResources: true, allowlist: [], blocklist: [] });
    for (const [name, text] of lists) assert.equal((await message({ type: "importList", name, text })).ok, true);
    const tab = await open(source);
    tabs.push(tab);
    await loaded(tab, source);
    const before = await tab.evaluate("performance.timeOrigin");
    const previousWarnings = await warningTabs();
    assert.equal(await tab.evaluate("fetch(" + JSON.stringify(target) +
      ", {mode:'no-cors'}).then(() => true, () => false)"), false);
    await until("reported the blocked subresource", async () => (await message({type: "getAutoBlocks"}))
      .entries.some(item => item.host === "destination.test" && item.kind === "imported"));
    assert.equal(await tab.evaluate("performance.timeOrigin"), before);
    assert.deepEqual(await warningTabs(), previousWarnings);
    assert.equal(visits(target), 0);

    const names = lists.map(([name]) => name);
    await tab.call("Page.navigate", { url: target });
    await warning(tab, names);
    assert.equal(visits(target), 0);
    await tab.click("#warning-back");
    await loaded(tab, source);
    assert.equal(visits(target), 0);

    await tab.call("Page.navigate", { url: article });
    await warning(tab, [names[0]]);
    await tab.click("#warning-continue");
    await loaded(tab, article);
    assert.equal(visits(target), 1);
    const second = await open(source);
    tabs.push(second);
    await loaded(second, source);
    await second.call("Page.navigate", { url: target });
    await warning(second, names);
    await tab.call("Page.reload");
    await warning(tab, [names[0]]);
    assert.equal(visits(target), 1);

    const nearby = "https://destination.test/warning-other";
    await second.call("Page.navigate", { url: nearby });
    await warning(second, [names[0]]);
    assert.equal(visits(nearby), 0);
    await second.call("Page.navigate", { url: exception });
    await loaded(second, exception);
    assert.equal(visits(exception), 1);
  } finally {
    for (const tab of tabs) await tab.close();
    for (const [name] of lists) assert.equal((await message({ type: "removeList", name })).ok, true);
    await set(original);
  }
}
