import assert from "node:assert/strict";
import { until } from "./chromium.mjs";

// A network refusal leaves Chromium in charge of the document. Only the
// trusted options page reads the pending receipt for the active tab.
export async function nativeReceipt(tab, options, url) {
  await tab.call("Page.bringToFront");
  const host = new URL(url).hostname;
  const record = await until("pending native evidence for " + host, () => options.evaluate(`(async () => {
    const [active] = await chrome.tabs.query({active: true, currentWindow: true});
    if (active?.url !== ${JSON.stringify(url)} || active.pendingUrl || active.status !== 'complete') return null;
    const {navigationWarnings} = await chrome.storage.session.get("navigationWarnings");
    const row = navigationWarnings?.[active.id];
    if (!row?.pending || row.target !== active.url) return null;
    return {tabId: active.id, token: row.token, host: row.host, evidence: row.evidence};
  })()`));
  assert.equal(record.host, host);
  assert.ok(record.token && record.evidence.length);
  const {frameTree} = await tab.call("Page.getFrameTree");
  assert.equal(frameTree.frame.url, "chrome-error://chromewebdata/");
  assert.equal(frameTree.frame.unreachableUrl, url);
  return record;
}

export function warningControls(browser, options, targets, extensionUrl) {
  async function toolbar(tab, check) {
    await tab.call("Page.bringToFront");
    const existing = new Set((await targets()).map(target => target.targetId));
    await options.evaluate("chrome.action.openPopup()");
    const entry = await until("the real toolbar popup", async () => (await targets()).find(target =>
      !existing.has(target.targetId) && target.url === extensionUrl + "/popup.html"));
    const panel = await browser.page(entry.targetId);
    const visible = async () => (await targets()).some(target => target.targetId === entry.targetId);
    try {
      await check(panel);
    } finally {
      if (await visible()) await panel.evaluate("window.close()").catch(() => {});
      await until("closed warning popup", async () => !await visible());
    }
  }

  async function review(tab, url) {
    const record = await nativeReceipt(tab, options, url);
    await toolbar(tab, async panel => {
      await until("review action for this tab", () => panel.evaluate(
        "document.querySelector('#review-block:enabled')?.checkVisibility()"));
      // Opening the toolbar is not consent to navigate or to bypass any rule.
      assert.equal((await tab.call("Page.getFrameTree")).frameTree.frame.unreachableUrl, url);
      await panel.click("#review-block");
      await until("the requested warning in the original tab", () => tab.evaluate(
        "location.href.startsWith(" + JSON.stringify(extensionUrl + "/warning.html#") + ") && " +
        "document.querySelector('#warning-host')?.textContent === " + JSON.stringify(record.host)));
    });
    const token = await tab.evaluate("location.hash.slice(1)");
    assert.ok(token && token !== record.token, "Review must issue a new page token");
    assert.ok(await options.evaluate(`chrome.storage.session.get("navigationWarnings").then(s => {
      const current = s.navigationWarnings?.[${record.tabId}];
      return current && !current.pending && current.token === ${JSON.stringify(token)};
    })`), "The displayed token must belong to this reviewed tab");
    assert.equal(await options.evaluate(`chrome.declarativeNetRequest.getSessionRules().then(rules =>
      rules.some(r => r.action.type === 'allow' && r.condition.tabIds?.includes(${record.tabId})
        && r.condition.resourceTypes?.includes('main_frame')))`), false, "Review granted a navigation permit");
    return record.tabId;
  }

  async function noReview(tab) {
    await toolbar(tab, async panel => {
      await until("popup settings loaded", () => panel.evaluate("document.querySelector('#status-card')?.dataset.enabled"));
      assert.equal(await panel.evaluate("document.querySelector('#review-block').checkVisibility()"), false);
      await until("no stale evidence for the selected tab", () => options.evaluate(`(async () => {
        const [active] = await chrome.tabs.query({active: true, currentWindow: true});
        const {navigationWarnings} = await chrome.storage.session.get("navigationWarnings");
        return active && !navigationWarnings?.[active.id];
      })()`));
    });
  }
  return {review, noReview};
}

export async function testWarningNavigation(open, options, set, site, extensionUrl, targets, controls) {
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
  let stopWatching;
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
    assert.equal((await tab.call("Page.navigate", {url: target})).errorText, "net::ERR_BLOCKED_BY_CLIENT");
    const tabId = await controls.review(tab, target);
    await warning(tab, names);
    assert.equal(visits(target), 0);
    await tab.click("#warning-back");
    await loaded(tab, source);
    await controls.noReview(tab);
    assert.equal(visits(target), 0);

    assert.equal((await tab.call("Page.navigate", {url: article})).errorText, "net::ERR_BLOCKED_BY_CLIENT");
    assert.equal(await controls.review(tab, article), tabId);
    await warning(tab, [names[0]]);
    await tab.click("#warning-continue");
    await loaded(tab, article);
    assert.equal(visits(target), 1);
    const second = await open(source);
    tabs.push(second);
    await loaded(second, source);
    assert.equal((await second.call("Page.navigate", {url: target})).errorText, "net::ERR_BLOCKED_BY_CLIENT");
    const secondId = await controls.review(second, target);
    assert.notEqual(secondId, tabId);
    await warning(second, names);
    await tab.call("Page.reload");
    assert.equal(await controls.review(tab, article), tabId);
    await warning(tab, [names[0]]);
    assert.equal(visits(target), 1);

    const nearby = "https://destination.test/warning-other";
    assert.equal((await second.call("Page.navigate", {url: nearby})).errorText, "net::ERR_BLOCKED_BY_CLIENT");
    assert.equal(await controls.review(second, nearby), secondId);
    await warning(second, [names[0]]);
    assert.equal(visits(nearby), 0);

    // Leave a fully prepared refusal without opening its evidence.
    const abandoned = "https://destination.test/abandoned-receipt";
    assert.equal((await second.call("Page.navigate", {url: abandoned})).errorText, "net::ERR_BLOCKED_BY_CLIENT");
    assert.equal((await nativeReceipt(second, options, abandoned)).tabId, secondId);
    await second.call("Page.navigate", { url: exception });
    await loaded(second, exception);
    await controls.noReview(second);
    assert.equal(visits(abandoned), 0);
    assert.equal(visits(exception), 1);

    // Keep an allowed response pending while a second tab completes a full
    // warning cycle. An obsolete warning must never replace that response.
    const first = "https://destination.test/rapid-block";
    const followUp = "https://safe.destination.test/warning-follow-up";
    const sentinel = "https://destination.test/independent-block";
    await tab.call("Page.navigate", {url: source});
    await loaded(tab, source);
    await second.call("Page.enable");
    const unexpected = [];
    stopWatching = second.on("Page.frameNavigated", ({frame}) => {
      if (!frame.parentId && frame.url.startsWith(extensionUrl + "/warning.html")) unexpected.push(frame.loaderId);
    });
    const denied = await second.call("Page.navigate", {url: first});
    assert.equal(denied.errorText, "net::ERR_BLOCKED_BY_CLIENT");
    const pending = second.call("Page.navigate", {url: followUp}).catch(error => ({errorText: error.message}));
    try {
      await until("allowed follow-up reached the server", () => visits(followUp), 3000);
      assert.equal((await tab.call("Page.navigate", {url: sentinel})).errorText, "net::ERR_BLOCKED_BY_CLIENT");
      assert.equal(await controls.review(tab, sentinel), tabId);
      await warning(tab, [names[0]]);
      assert.equal((await warningTabs()).length, previousWarnings.length + 1);
      assert.equal(visits(first), 0);
      assert.equal(visits(sentinel), 0);
    } finally {
      site.finishFollowUp();
      assert.equal((await pending).errorText, undefined, "A previous block interrupted the allowed navigation");
    }
    await loaded(second, followUp);
    await controls.noReview(second);
    assert.deepEqual(unexpected, [], "An unsolicited warning replaced the allowed page");
    assert.equal(await second.evaluate("document.title"), "Allowed follow-up");
    assert.equal(visits(followUp), 1);
    assert.equal((await warningTabs()).length, previousWarnings.length + 1);
  } finally {
    stopWatching?.();
    for (const tab of tabs) await tab.close();
    for (const [name] of lists) assert.equal((await message({ type: "removeList", name })).ok, true);
    await set(original);
  }
}
