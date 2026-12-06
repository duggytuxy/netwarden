import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { until } from "./chromium.mjs";

export async function testSettingsTransfer(browser, options, set, directory) {
  const message = payload => options.evaluate("chrome.runtime.sendMessage(" + JSON.stringify(payload) + ")");
  const original = (await message({type: "getSettings"})).settings;
  const name = "portable-test.txt";
  await browser.send("Browser.setDownloadBehavior", {behavior: "allow", downloadPath: directory});
  try {
    await set({language: "it", theme: "dark", allowlist: ["trusted.example"], blocklist: ["custom.example"],
      blockUnsafePasswords: true, blockWebSockets: true, restrictBaseUri: true});
    assert.ok((await message({type: "importList", name, text:
      "blocked.example\n@@||allowed.blocked.example^\nhttps://exact.example/Path?case=Keep"})).ok);
    const saved = (await message({type: "getSettings"})).settings;
    await options.click("#export-backup");
    const filename = join(directory, "NETwarden-settings.netwarden");
    const text = await until("the saved backup file", () => readFile(filename, "utf8"));
    const [header, list] = text.trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(header.settings, saved);
    assert.deepEqual(list, {name, subscription:null, domains:["blocked.example"], exceptions:["allowed.blocked.example"],
      urls:["https://exact.example/Path?case=Keep"], counts:{blocked:1, exceptions:1, urls:1, skipped:0}});
    await message({type:"removeList", name});
    await set({language: "en", theme: "light", allowlist: [], blocklist: [], blockUnsafePasswords: false,
      blockWebSockets: false, restrictBaseUri: false});
    const {root} = await options.call("DOM.getDocument");
    const {nodeId} = await options.call("DOM.querySelector", {nodeId: root.nodeId, selector: "#backup-file"});
    await options.call("DOM.setFileInputFiles", {nodeId, files:[filename]});
    await until("chosen backup file", () => options.evaluate("!document.getElementById('restore-backup').disabled"));
    await options.click("#restore-backup");
    await until("restored list in the options page", () => options.evaluate(
      "document.getElementById('imported-lists').textContent.includes('portable-test.txt') && document.documentElement.lang === 'it'"));
    assert.deepEqual((await message({type:"getSettings"})).settings, saved);
    assert.equal((await message({type:"getLists"})).lists[0].name, name);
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
      const restored = await send({type: "restoreBackup", token});
      globalThis.transferTest = {before, after: restored.lists, bytes: blob.size};
    })().catch(error => { globalThis.transferTest = {error: error.message}; }); true`);
  const result = await until("restored installed list catalog", () => options.evaluate("globalThis.transferTest"), 60000);
  assert.ifError(result.error);
  assert.equal(result.before.length, count);
  assert.deepEqual(result.after, result.before);
  assert.ok(result.bytes > 0);
}
