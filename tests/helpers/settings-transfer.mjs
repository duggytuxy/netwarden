import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { until } from "./chromium.mjs";

async function checkTransferLifetime(options) {
  // Freeze only this disposable options page's clock. Chromium owns the real transactions.
  const result = await options.evaluate(`(async () => {
    const {stageTransfer, takeTransfer, clearTransfer} = NetwardenImportStore;
    const original = Date.now, now = original(), hour = 3600000;
    const stage = async created => {
      const token = crypto.randomUUID();
      Date.now = () => created;
      await stageTransfer(token, "fixture");
      return token;
    };
    try {
      const valid = await stage(now - hour + 1);
      const expired = await stage(now - hour);
      const future = await stage(now + 1);
      const malformed = await stage(undefined);
      const abandoned = await stage(now - hour);
      const recent = await stage(now);
      Date.now = () => now;
      const reads = await Promise.all([takeTransfer(valid), takeTransfer(valid)]);
      const denied = await Promise.all([expired, future, malformed].map(takeTransfer));
      await clearTransfer();
      const retained = await takeTransfer(recent);
      Date.now = () => now - hour;
      const removed = await Promise.all([expired, abandoned].map(takeTransfer));
      return {accepted: reads.filter(value => value === "fixture").length,
        denied: denied.every(value => value === undefined), retained, removed: removed.every(value => value === undefined)};
    } finally { Date.now = original; }
  })()`);
  assert.deepEqual(result, {accepted: 1, denied: true, retained: "fixture", removed: true});
}

export async function testSettingsTransfer(browser, options, set, directory, subscription) {
  const message = payload => options.evaluate("chrome.runtime.sendMessage(" + JSON.stringify(payload) + ")");
  const original = (await message({type: "getSettings"})).settings;
  const name = "portable-test.txt";
  await options.call("Page.bringToFront");
  await checkTransferLifetime(options);
  await browser.send("Browser.setDownloadBehavior", {behavior: "allow", downloadPath: directory});
  try {
    await set({language: "it", theme: "dark", pausedSites: ["pause.example"], allowlist: ["trusted.example"], blocklist: ["custom.example"],
      blockUnsafePasswords: true, blockWebSockets: true, restrictBaseUri: true,
      guardPasswordDestination: true, protectDomains: true, protectedDomains: ["bank.test"],
      restrictScriptSources: true, scriptProfiles: ["store.test cdn.test"],
      restrictOutbound: true, outboundProfiles: ["store.test api.test"]});
    assert.ok((await message({type: "importList", name, text:
      "blocked.example\n@@||allowed.blocked.example^\nhttps://exact.example/Path?case=Keep"})).ok);
    const saved = (await message({type: "getSettings"})).settings;
    await options.click("#export-backup");
    const filename = join(directory, "NETwarden-settings.netwarden");
    const text = await until("the saved backup file", () => readFile(filename, "utf8"));
    const [header, list] = text.trim().split("\n").map(line => JSON.parse(line));
    assert.equal(header.version, 9);
    assert.deepEqual(header.settings, {siteLevels: [], ...saved});
    assert.deepEqual(list, {name, subscription:null, domains:["blocked.example"], exceptions:["allowed.blocked.example"],
      urls:["https://exact.example/Path?case=Keep"], counts:{blocked:1, exceptions:1, urls:1, skipped:0}});
    await message({type:"removeList", name});
    await set({language: "en", theme: "light", pausedSites: [], allowlist: [], blocklist: [], blockUnsafePasswords: false,
      blockWebSockets: false, restrictBaseUri: false, guardPasswordDestination: false,
      protectDomains: false, protectedDomains: [], restrictScriptSources: false, scriptProfiles: [],
      restrictOutbound: false, outboundProfiles: []});
    const {root} = await options.call("DOM.getDocument");
    const {nodeId} = await options.call("DOM.querySelector", {nodeId: root.nodeId, selector: "#backup-file"});
    await options.call("DOM.setFileInputFiles", {nodeId, files:[filename]});
    await until("chosen backup file", () => options.evaluate("!document.getElementById('restore-backup').disabled"));
    await options.click("#restore-backup");
    await until("restored list in the options page", () => options.evaluate(
      "document.getElementById('imported-lists').textContent.includes('portable-test.txt') && document.documentElement.lang === 'it'"));
    assert.deepEqual((await message({type:"getSettings"})).settings, saved);
    assert.equal(await options.evaluate("document.getElementById('pausedSites').value"), "pause.example");
    assert.ok(await options.evaluate("!!document.getElementById('pausedSites').getClientRects().length"));
    assert.equal((await message({type:"getLists"})).lists[0].name, name);

    const url = "https://destination.test/hourly.txt?edition=two";
    const foreign = join(directory, "third-party.netwarden");
    const remote = {...list, subscription: {type:"https", url}};
    await writeFile(foreign, [header, remote].map(row => JSON.stringify(row)).join("\n"));
    const hits = () => subscription.requests.filter(row => row.url === url).length;
    const before = hits();
    const choose = async () => {
      await options.call("DOM.setFileInputFiles", {nodeId, files:[foreign]});
      await options.click("#restore-backup");
      await until("restore waits for source approval", () => options.evaluate("document.getElementById('backup-review').open"));
      assert.equal(await options.evaluate("document.getElementById('backup-origins').innerText.trim()"), new URL(url).origin);
      assert.equal(hits(), before);
    };
    await choose();
    await options.click('#backup-review button[value="cancel"]');
    await until("cancelled restore", () => options.evaluate("!document.getElementById('choose-backup').disabled"));
    assert.equal((await message({type:"getLists"})).refresh[name].type, "snapshot");
    // Cancel retains the selection. The following action imports its effective
    // rules without granting the backup's HTTPS address a recurring request.
    await options.click("#restore-backup");
    await until("review before offline restore", () => options.evaluate("document.getElementById('backup-review').open"));
    await options.click('#backup-review button[value="offline"]');
    await until("restored offline", () => options.evaluate("document.getElementById('backup-file').files.length === 0"));
    assert.equal((await message({type:"getLists"})).refresh[name].type, "snapshot");
    assert.equal(hits(), before);
    await choose();
    await options.click('#backup-review button[value="resume"]');
    await until("explicitly approved subscription starts its first check", () => hits() > before);
    assert.equal((await message({type:"getLists"})).refresh[name].origin, new URL(url).origin);
  } finally {
    await message({type:"removeList", name});
    await set(original);
    await options.call("Page.reload");
    await until("options ready after transfer", () => options.evaluate(
      "document.getElementById('settings-form')?.hidden === false && !document.getElementById('import-editor').disabled"));
    await browser.send("Browser.setDownloadBehavior", {behavior: "default"});
  }
}

export async function testCatalogTransfer(options, count) {
  // Large imports can take longer than one debugger call. Poll progress in the
  // fixture page and keep the full archive inside the extension origin.
  await options.evaluate(`globalThis.transferTest = null;
    (async () => {
      async function send(payload) {
        const response = await chrome.runtime.sendMessage(payload);
        if (!response.ok) throw new Error(response.error);
        return response;
      }
      const before = (await send({type: "getLists"})).lists;
      const token = crypto.randomUUID();
      await send({type: "exportBackup", token});
      const blob = await NetwardenImportStore.takeTransfer(token);
      await send({type: "removeList", name: before[0].name});
      await NetwardenImportStore.stageTransfer(token, blob);
      const request = {type: "restoreBackup", token};
      const preview = await chrome.runtime.sendMessage(request);
      if (preview.error !== "reviewSubscriptions" || !preview.approval) throw new Error("Missing subscription review");
      const restored = await send({...request, decision: "resume", approval: preview.approval});
      globalThis.transferTest = {before, after: restored.lists, bytes: blob.size};
    })().catch(error => { globalThis.transferTest = {error: error.message}; }); true`);
  const result = await until("restored installed list catalog", () => options.evaluate("globalThis.transferTest"), 60000);
  assert.ifError(result.error);
  assert.equal(result.before.length, count);
  assert.deepEqual(result.after, result.before);
  assert.ok(result.bytes > 0);
}
