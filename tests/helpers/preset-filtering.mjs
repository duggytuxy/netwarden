import assert from "node:assert/strict";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import "../../extension/policy.js";
import "../../extension/list-parser.js";
import "../../extension/list-sources.js";
import { until } from "./chromium.mjs";
import { withToolbar } from "./toolbar-reload.mjs";
import { nativeReceipt } from "./warning-navigation.mjs";

const neutral = "preset-control.test";
const manual = "manual-diagnostic.test";
const starterIds = ["easylist", "easyprivacy", "peterlowe", "ublockads", "ublockbadware", "urlhaus", "adguardfr"];
export const presetIds = ["hagezi", "adguard", "threats", "oisd", "stevenblack", ...starterIds];

export const categoryFixtures = Object.entries(NetwardenListSources.categories).map(([id, address]) => {
  const blocked = id + ".category.test";
  return {id, address, blocked, child: "cdn." + blocked, category: true, domainCount: 1, text: "0.0.0.0 " + blocked + "\n"};
});

function suffixes(host) {
  const labels = host.split(".");
  return labels.map((_, i) => labels.slice(i).join("."));
}

function probes(text, id) {
  const dnsEndAnchors = id === "adguard";
  const adblockOnly = starterIds.includes(id) && id !== "peterlowe" && id !== "urlhaus";
  const ublockAll = id === "ublockads" || id === "ublockbadware";
  const parsed = NetwardenListParser.parse(text, {dnsEndAnchors, adblockOnly, ublockAll});
  const listed = new Set(parsed.domains);
  const exceptions = new Set(parsed.exceptions);
  const domainCount = exceptions.size ? parsed.domains.reduce((count, item) =>
    count + Number(!suffixes(item).some(suffix => exceptions.has(suffix))), 0) : listed.size;
  // Only DNS hostnames can be routed to the loopback HTTPS fixture by name.
  const usable = host => /^[a-z][a-z0-9.-]*\.[a-z]+$/.test(host) &&
    !host.endsWith(".onion") && !suffixes(host).some(name => exceptions.has(name));
  assert.ok(!suffixes(neutral).some(name => listed.has(name)), "Neutral witness must be outside the list");
  // Prefer a DNS-specific exception so a generic import of this preset fails the probe.
  function witness(excepted) {
    if (!exceptions.has(excepted)) return;
    const ancestor = suffixes(excepted).slice(1).find(name => listed.has(name) && usable(name));
    if (ancestor) return {blocked: ancestor, excepted, domainCount};
  }
  if (dnsEndAnchors) {
    for (const match of text.matchAll(/^@@\|\|([a-z0-9.-]+)\^\|\r?$/gm)) {
      const pair = witness(match[1]);
      if (pair) return pair;
    }
  }
  for (const excepted of exceptions) {
    const pair = witness(excepted);
    if (pair) return pair;
  }
  const blocked = parsed.domains.find(usable);
  assert.ok(blocked, "Preset must supply a blockable DNS name");
  return {blocked, domainCount};
}

async function readSnapshot(directory, id) {
  const path = join(directory, id + ".txt");
  const expected = await lstat(path);
  const {maxBytes} = NetwardenListParser;
  assert.ok(expected.isFile() && expected.size <= maxBytes, "Expected a bounded regular publisher snapshot");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    assert.ok(stat.isFile() && stat.dev === expected.dev && stat.ino === expected.ino && stat.size <= maxBytes,
      "Publisher snapshot changed before opening");
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const {bytesRead} = await file.read(buffer, offset, stat.size - offset, offset);
      assert.ok(bytesRead, "Publisher snapshot changed during reading");
      offset += bytesRead;
    }
    assert.equal((await file.stat()).size, stat.size, "Publisher snapshot changed during reading");
    return buffer.toString("utf8");
  } finally {
    await file.close();
  }
}

export async function presetFixtures(directory) {
  const fixtures = [];
  assert.deepEqual(Object.keys(NetwardenListSources.presets).sort(), presetIds.toSorted());
  assert.deepEqual(Object.keys(NetwardenListSources.defaults).sort(), starterIds.toSorted());
  assert.equal(new Set(NetwardenListSources.ublockParts).size, 5);
  assert.equal(NetwardenListSources.ublockParts[2], NetwardenListSources.presets.ublockads);
  assert.ok(new URL(NetwardenListSources.presets.peterlowe).search);
  const root = directory && await realpath(directory);
  if (root) {
    const metadata = await lstat(root);
    assert.ok(metadata.isDirectory() && (process.platform === "win32" || !(metadata.mode & 0o022)), "Use a private or read-only fixture directory");
  }
  for (const [id, address] of Object.entries(NetwardenListSources.presets)) {
    let text;
    const starter = starterIds.includes(id);
    if (root) {
      try { text = await readSnapshot(root, id); }
      catch (error) {
        // Existing five-file snapshot directories remain usable.
        if (!starter || error.code !== "ENOENT") throw error;
      }
    }
    if (text === undefined) {
      if (id === "adguard") text = "||ads.adguard.example^\n@@||safe.ads.adguard.example^|\n";
      else if (id === "oisd") text = "[Adblock Plus]\n! Title: oisd big\n||ads.oisd.example^\n";
      else if (id === "stevenblack") text = "# StevenBlack hosts\n127.0.0.1 localhost\n0.0.0.0 ads.stevenblack.example\n";
      else if (id === "peterlowe" || id === "urlhaus") text = "# Hosts\n127.0.0.1 ads." + id + ".example\n";
      else if (starter) text = "! Fixture\n||ads." + id + ".example^\n@@||safe.ads." + id + ".example^\n";
      else text = Array.from({length: 300}, (_, i) => "entry" + i + "." + id + ".example").join("\n");
      if (id === "easylist" || id === "easyprivacy") text += "||shared.tracker.example^\n";
    }
    fixtures.push({id, address, starter, text, ...probes(text, id)});
  }
  return fixtures;
}

export function presetHosts(presets) {
  return [neutral, manual, ...NetwardenListSources.ublockParts.map(url => new URL(url).hostname),
    ...presets.flatMap(p => [new URL(p.address).hostname, p.blocked, p.child, p.excepted].filter(Boolean))];
}

function downloads(site, address) {
  return site.hits.filter(hit => "https://" + hit.host + hit.path === address && hit.method === "GET").length;
}

export function checkPresetDownloads(site, rounds, extra) {
  for (const preset of [...site.presets, ...categoryFixtures]) {
    const expected = (preset.starter ? rounds : 0) + Number(preset.id === extra);
    const urls = preset.id === "ublockads" ? NetwardenListSources.ublockParts : [preset.address];
    for (const url of urls) assert.equal(downloads(site, url), expected, "HTTPS downloads for " + url);
  }
}

export async function testDefaultLists(site, open, extensionUrl, set) {
  const options = await open(extensionUrl + "/options.html");
  const send = message => options.evaluate("chrome.runtime.sendMessage(" + JSON.stringify(message) + ")");
  const lists = () => send({type: "getLists"});
  const defaults = site.presets.filter(preset => preset.starter);
  const remove = (name, info) => send({type: "removeList", name, sourceId: info.id});
  async function installed() {
    await until("seven starter subscriptions registered", async () => (await lists()).lists.length === starterIds.length);
    const catalog = await until("first check for the seven starter lists", async () => {
      const state = await lists();
      return state.lists.length === starterIds.length &&
        state.lists.every(row => state.refresh[row.name]?.status !== "pending") && state;
    }, 60000);
    const result = new Map();
    for (const row of catalog.lists) {
      const info = catalog.refresh[row.name];
      assert.equal(info.status, "current", row.name);
      assert.equal(info.type, "https");
      result.set(info.preset, {name: row.name, id: info.id, blocked: row.blocked});
    }
    assert.deepEqual([...result.keys()].sort(), starterIds.toSorted());
    for (const preset of defaults) {
      const {host, pathname} = new URL(preset.address);
      const row = result.get(preset.id);
      assert.equal(row.name, host + pathname, preset.id);
      assert.equal(row.blocked, preset.domainCount, preset.id);
    }
    return result;
  }
  try {
    const first = await installed();
    checkPresetDownloads(site, 1);
    assert.equal((await send({type: "getSettings"})).offerDefaultLists, undefined);
    await until("first activation offer retired", () => options.evaluate(
      "document.getElementById('default-lists-offer')?.hidden && document.querySelectorAll('#imported-lists li').length === 7"));
    if (!process.env.NETWARDEN_PRESET_FIXTURES) {
      await until("domain counts available for completed lists", () => options.evaluate(
        "document.querySelector('#count-list-domains:enabled')?.checkVisibility() && " +
        "!document.getElementById('imported-lists').innerText.includes(NetwardenI18n.t('en', 'firstDownload'))"));
      assert.equal(await options.evaluate("document.getElementById('domain-count-result').textContent"), "");
      await options.click("#count-list-domains");
      await until("shared domain counted only once", () => options.evaluate(
        "document.getElementById('domain-count-result').textContent === NetwardenI18n.t('en', 'domainTotals', {unique:8, duplicates:1})"));
    }
    const chosen = first.get("peterlowe");
    assert.equal((await remove(chosen.name, chosen)).ok, true);
    await until("removal clears the previous count", () => options.evaluate(
      "document.querySelectorAll('#imported-lists li').length === 6 && !document.getElementById('domain-count-result').textContent"));
    await set({enabled: false});
    await set({enabled: true});
    assert.equal((await lists()).lists.length, 6);
    checkPresetDownloads(site, 1);
    await until("missing sources can be added explicitly", () => options.evaluate(
      "document.querySelectorAll('#imported-lists li').length === 6 && !!document.querySelector('#add-default-lists:enabled')"));
    await options.click("#add-default-lists");
    const second = await installed();
    checkPresetDownloads(site, 1, "peterlowe");
    assert.notEqual(second.get("peterlowe").id, chosen.id);
    for (const id of starterIds) if (id !== "peterlowe") assert.deepEqual(second.get(id), first.get(id), id);
  } finally {
    try {
      const {lists: rows, refresh} = await lists();
      for (const row of rows) assert.equal((await remove(row.name, refresh[row.name])).ok, true);
      assert.deepEqual((await lists()).lists, []);
    } finally { await options.close(); }
  }
}

export async function testCategoryDiagnostics(browser, options, open, targets, extensionUrl, set, site, listRecords) {
  const hosts = categoryFixtures.map(({blocked}) => blocked);
  assert.equal(new Set(hosts).size, 18);
  assert.deepEqual(await listRecords(), []);
  await set({enabled: true, mode: "listed", blockResources: true, blockDeceptive: false, blocklist: [manual], allowlist: [], pausedSites: []});
  const address = "https://destination.test/category-diagnostics";
  const probe = await open(address);
  const installed = [];
  async function checkRequests(stage, filtered) {
    const path = "/preset-probe/category-diagnostics/" + stage + "?token=fixture-only";
    const urls = [...hosts, neutral].map(host => "https://" + host + path);
    const results = await probe.evaluate(`Promise.all(${JSON.stringify(urls)}.map(url =>
      fetch(url, {cache: "no-store"}).then(response => response.text()).catch(() => null)))`);
    const expected = filtered ? [neutral] : [...hosts, neutral];
    assert.deepEqual(results, [...hosts, neutral].map(host => expected.includes(host) ? "Preset probe" : null));
    assert.deepEqual(site.hits.filter(hit => hit.path === path).map(hit => hit.host).sort(), expected.sort());
  }
  async function toggle(id, enable) {
    const selector = "#category-" + id;
    await until("category switch ready " + id, () => options.evaluate(
      "!document.hidden && document.querySelector('" + selector + ":enabled')?.checked === " + !enable));
    await options.click(selector);
    await until("category switch saved " + id, () => options.evaluate(
      "document.querySelector('" + selector + ":enabled')?.checked === " + enable));
  }
  try {
    await until("category fixture document", () => probe.evaluate("document.readyState === 'complete' && document.title === 'Local inbox fixture'"));
    await checkRequests("before", false);
    try {
      await options.call("Page.bringToFront");
      for (const {id} of categoryFixtures) {
        await toggle(id, true);
        installed.push(id);
      }
      const ruleIds = await options.evaluate(`chrome.declarativeNetRequest.getDynamicRules().then(rules =>
        Object.fromEntries(rules.filter(rule => rule.id >= 100).map(rule => [rule.condition.requestDomains[0], rule.id])))`);
      assert.deepEqual(Object.keys(ruleIds).sort(), [...hosts].sort());
      await probe.call("Page.bringToFront");
      await checkRequests("filtered", true);
      // Exercise a separate, real click cancellation without changing this document or its settings.
      await probe.evaluate(`(() => {
        const link = document.createElement("a");
        link.id = "manual-probe";
        link.textContent = "Manual rule";
        link.href = "https://${manual}/preset-probe/manual?token=fixture-only";
        document.body.append(link);
      })()`);
      await probe.click("#manual-probe");
      // The toolbar reads a snapshot. Wait for 18 network observations and one canceled interaction.
      await until("category requests and one interaction counted in this tab", () => options.evaluate(`(async () => {
        const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
        return tab?.url === ${JSON.stringify(address)} && await chrome.action.getBadgeText({tabId: tab.id}) === "19";
      })()`));
      assert.ok(!site.hits.some(hit => hit.host === manual), "The manually blocked click must not reach the server");
      await withToolbar(browser, options, targets, extensionUrl, probe, async panel => {
        await until("category diagnostics ready", () => panel.evaluate("document.querySelector('#diagnose:enabled')?.checkVisibility()"));
        await panel.click("#diagnose");
        await until("category report visible", () => panel.evaluate("!document.querySelector('#report').hidden"));
        const report = await panel.evaluate(`({
          host: document.getElementById("report-host").textContent,
          total: document.querySelector("#report-totals dd[data-metric=reasonFilterList]")?.textContent,
          manualClick: document.querySelector("#report-interactions dd[data-metric=blocklist]")?.textContent,
          manualNetwork: document.querySelector("#report-totals dd[data-metric=blocklist]")?.textContent,
          rows: Array.from(document.querySelectorAll("#rules li"), row => row.textContent)
        })`);
        assert.equal(report.host, new URL(address).hostname);
        assert.equal(Number(report.total), hosts.length);
        assert.equal(report.manualClick, "1");
        assert.equal(report.manualNetwork, undefined);
        assert.equal(report.rows.length, hosts.length);
        assert.doesNotMatch(JSON.stringify(report), /fixture-only|\.category\.test|manual-diagnostic|preset-probe/);
        for (const {id, blocked} of categoryFixtures) {
          const label = NetwardenListSources.catalog[id].name;
          const rule = new RegExp("\\b" + ruleIds[blocked] + "\\b");
          assert.ok(report.rows.some(row => row.includes(label) && rule.test(row)), "Missing rule and public label for " + id);
        }
      });
    } finally {
      await options.call("Page.bringToFront");
      for (const id of installed.reverse()) await toggle(id, false);
    }
    assert.deepEqual(await listRecords(), []);
    await checkRequests("removed", false);
  } finally {
    await probe.close();
    await set({blocklist: []});
  }
}

export async function testPresetFiltering(preset, site, open, options, selectValue, listRecords) {
  const source = new URL(preset.address);
  const before = downloads(site, source.href);
  const probe = await open("https://destination.test/preset-origin");
  const navigation = await open("about:blank");
  async function check(host, stage, allow) {
    const path = "/preset-probe/" + preset.id + "/" + stage + "/";
    const address = "https://" + host + path;
    const seen = kind => site.hits.some(hit => hit.host === host && hit.path === path + kind);
    const fetched = await probe.evaluate("fetch(" + JSON.stringify(address + "resource") +
      ", {cache:'no-store'}).then(r => r.text()).catch(() => null)");
    assert.equal(fetched, allow ? "Preset probe" : null, "Subresource " + stage + " at " + host);
    assert.equal(seen("resource"), allow, "Subresource server receipt at " + host);
    const result = await navigation.call("Page.navigate", {url: address + "navigation"});
    assert.equal(result.errorText, allow ? undefined : "net::ERR_BLOCKED_BY_CLIENT", "Navigation " + stage + " at " + host);
    // Page.navigate resolves before the document or the native receipt is ready.
    // Finish this probe before reusing its tab for a different rule.
    if (allow) {
      await until("allowed document " + stage + " at " + host, () => navigation.evaluate(
        "location.href === " + JSON.stringify(address + "navigation") + " && document.body?.textContent === 'Preset probe'"));
    } else {
      const {evidence} = await nativeReceipt(navigation, options, address + "navigation");
      assert.ok(evidence.some(row => row.kind === "list" && Number.isInteger(row.ruleId) && row.ruleId >= 100));
    }
    assert.equal(seen("navigation"), allow, "Navigation server receipt at " + host);
  }
  try {
    assert.deepEqual(await listRecords(), []);
    await until("neutral page for subresource requests", () => probe.evaluate("document.title === 'Local inbox fixture'"));
    await check(preset.blocked, "before", true);
    if (preset.child) await check(preset.child, "before", true);
    await check(neutral, "before", true);
    assert.equal(downloads(site, source.href), before, "Opening settings must not fetch a preset");
    if (!preset.starter) assert.equal(before, 0, "Optional sources must wait until selected");
    if (preset.category) {
      await options.click("#category-" + preset.id);
    } else {
      await selectValue("#list-source", preset.id);
      await options.click("#import-list");
    }
    await until("isolated import of " + preset.id, () => options.evaluate(
      "document.querySelectorAll('#imported-lists li').length === 1 && !document.getElementById('import-editor').disabled"), 60000);
    try {
      const [record] = await listRecords();
      assert.equal(record.name, source.host + source.pathname);
      assert.equal(downloads(site, source.href), before + 1, "The selected source must be fetched once on import");
      assert.equal(record.blocked, preset.domainCount);
      await check(preset.blocked, "installed", false);
      if (preset.child) await check(preset.child, "installed", false);
      await check(neutral, "installed", true);
      if (preset.excepted) await check(preset.excepted, "exception", true);
    } finally {
      // Exercise UI removal even if a probe fails, so later sources start clean.
      await options.click(preset.category ? "#category-" + preset.id : "#imported-lists button");
      await until("removal of " + preset.id, () => options.evaluate(
        "document.querySelectorAll('#imported-lists li').length === 0 && !document.getElementById('import-editor').disabled"), 60000);
      assert.deepEqual(await listRecords(), []);
    }
    await check(preset.blocked, "removed", true);
    if (preset.child) await check(preset.child, "removed", true);
    await check(neutral, "removed", true);
  } finally {
    await probe.close();
    await navigation.close();
  }
}
