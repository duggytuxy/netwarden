import assert from "node:assert/strict";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import "../../extension/policy.js";
import "../../extension/list-parser.js";
import "../../extension/list-sources.js";
import { until } from "./chromium.mjs";
import { nativeReceipt } from "./warning-navigation.mjs";

const neutral = "preset-control.test";

export const categoryFixtures = Object.entries(NetwardenListSources.categories).map(([id, address]) => {
  const blocked = id + ".category.test";
  return {id, address, blocked, child: "cdn." + blocked, category: true, domainCount: 1, text: "0.0.0.0 " + blocked + "\n"};
});

function suffixes(host) {
  const labels = host.split(".");
  return labels.map((_, i) => labels.slice(i).join("."));
}

function probes(text, dnsEndAnchors) {
  const parsed = NetwardenListParser.parse(text, {dnsEndAnchors});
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
  const root = directory && await realpath(directory);
  if (root) {
    const metadata = await lstat(root);
    assert.ok(metadata.isDirectory() && (process.platform === "win32" || !(metadata.mode & 0o022)), "Use a private or read-only fixture directory");
  }
  for (const [id, address] of Object.entries(NetwardenListSources.presets)) {
    let text;
    if (root) text = await readSnapshot(root, id);
    else if (id === "adguard") text = "||ads.adguard.example^\n@@||safe.ads.adguard.example^|\n";
    else if (id === "oisd") text = "[Adblock Plus]\n! Title: oisd big\n||ads.oisd.example^\n";
    else if (id === "stevenblack") text = "# StevenBlack hosts\n127.0.0.1 localhost\n0.0.0.0 ads.stevenblack.example\n";
    else text = Array.from({length: 300}, (_, i) => "entry" + i + "." + id + ".example").join("\n");
    fixtures.push({id, address, text, ...probes(text, id === "adguard")});
  }
  return fixtures;
}

export function presetHosts(presets) {
  return [neutral, ...presets.flatMap(p => [new URL(p.address).hostname, p.blocked, p.child, p.excepted].filter(Boolean))];
}

export async function testPresetFiltering(preset, site, open, options, selectValue, listRecords) {
  const source = new URL(preset.address);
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
    const downloads = () => site.hits.filter(hit => hit.host === source.host && hit.path === source.pathname).length;
    assert.equal(downloads(), 0, "Opening settings must not fetch an optional preset");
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
      assert.equal(downloads(), 1, "The selected source must be fetched once on import");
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
