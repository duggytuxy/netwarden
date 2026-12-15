import assert from "node:assert/strict";
import { until } from "./chromium.mjs";

export async function testLinkedFiles(options) {
  const name = "hourly-linked.txt";
  const message = payload => options.evaluate("chrome.runtime.sendMessage(" + JSON.stringify(payload) + ")");
  const choose = async () => {
    // The test supplies an origin-private file to the picker. Chromium performs
    // the actual structured clone, persistence, reads and permission checks.
    await options.evaluate(`globalThis.showOpenFilePicker = async () => [
      await (await navigator.storage.getDirectory()).getFileHandle("hourly-linked.txt")
    ]; true`);
  };
  const write = content => options.evaluate(`(async () => {
    const handle = await (await navigator.storage.getDirectory()).getFileHandle("hourly-linked.txt", {create:true});
    const out = await handle.createWritable();
    await out.write(${JSON.stringify(content)}); await out.close(); return true;
  })()`);
  const info = async () => (await message({type:"getLists"})).refresh?.[name];
  const blockedHosts = () => options.evaluate(`(async () => {
    const entry = (await NetwardenImportStore.snapshot()).entries.find(e => e.summary.name === "hourly-linked.txt");
    if (!entry) return [];
    return (await NetwardenImportStore.read(entry.summary.name)).flatMap(r => r.condition.requestDomains || []);
  })()`);
  // The background commits a source before the options page finishes updating its fieldset.
  async function clickEditor(selector) {
    await until(selector + " enabled", () => options.evaluate(
      "!!document.querySelector(" + JSON.stringify(selector + ":enabled") + ")"));
    await options.click(selector);
  }
  await options.call("Page.bringToFront");
  try {
    await write("before.example\n");
    await choose();
    await options.evaluate(`const control = document.getElementById("list-source");
      control.value = "file"; control.dispatchEvent(new Event("change")); true`);
    await clickEditor("#choose-file");
    await until("linked file selection", () => options.evaluate("document.getElementById('file-name').textContent === 'hourly-linked.txt'"));
    await clickEditor("#import-list");
    await until("persistent file subscription", async () => (await info())?.type === "file");
    assert.deepEqual(await blockedHosts(), ["before.example"]);
    await write("updated.example\n");
    await options.evaluate(`(async () => {
      const entry = (await NetwardenImportStore.snapshot()).entries.find(e => e.summary.name === "hourly-linked.txt");
      entry.source.lastChecked = Date.now() - 3_600_001;
      await NetwardenImportStore.updateEntry(entry);
      await chrome.alarms.create("refreshFilterLists", {when:Date.now()+80, periodInMinutes:60});
      return true;
    })()`);
    await until("hourly updated file rules", async () => (await blockedHosts()).includes("updated.example"), 15000);
    assert.deepEqual(await blockedHosts(), ["updated.example"]);
    await options.evaluate(`(async () => {
      const token = crypto.randomUUID();
      const exported = await chrome.runtime.sendMessage({type:"exportBackup",token});
      if (!exported.ok) throw new Error(exported.error);
      const blob = await NetwardenImportStore.takeTransfer(token);
      await NetwardenImportStore.stageTransfer(token, blob);
      const restored = await chrome.runtime.sendMessage({type:"restoreBackup",token});
      if (!restored.ok) throw new Error(restored.error);
      return true;
    })()`);
    assert.equal((await info()).status, "needsReconnect");
    assert.deepEqual(await blockedHosts(), ["updated.example"]);
    await options.call("Page.reload");
    await until("reconnect button", () => options.evaluate("!!document.querySelector('#imported-lists .list-actions button:nth-child(2)')"));
    await choose();
    await options.click("#imported-lists .list-actions button:nth-child(2)");
    await until("local file reconnected", async () => (await info())?.status === "current");
    await until("reconnect action cleared", () => options.evaluate(
      "!document.querySelector('#imported-lists .list-actions button:nth-child(2)')"));

    await options.evaluate(`globalThis.showOpenFilePicker = async () => {
      const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle("another-folder", {create:true});
      const handle = await directory.getFileHandle("hourly-linked.txt", {create:true});
      const writer = await handle.createWritable();
      await writer.write("second.example"); await writer.close();
      return [handle];
    }; true`);
    await clickEditor("#choose-file");
    await until("second file selected", () => options.evaluate("document.getElementById('file-name').textContent === 'hourly-linked.txt'"));
    await clickEditor("#import-list");
    await until("collision dialog", () => options.evaluate("document.getElementById('file-collision').open"));
    await options.click('#file-collision button[value="keep"]');
    const labels = async () => (await message({type:"getLists"})).lists.map(row => row.name);
    await until("both files retained", async () => (await labels()).includes(name + " (2)"));
    assert.deepEqual(await blockedHosts(), ["updated.example"]);
    const second = async () => (await message({type:"getLists"})).refresh[name + " (2)"];
    const original = (await second()).id;
    await clickEditor("#import-list");
    await until("same linked file updates its numbered entry", async () => (await second()).id !== original);
    assert.deepEqual(await labels(), [name, name + " (2)"]);
    // Removing the original keeps the distinct source and its rules installed.
    await message({type:"removeList", name});
    assert.deepEqual(await labels(), [name + " (2)"]);
  } finally {
    await message({type:"removeList", name});
    await message({type:"removeList", name: name + " (2)"});
    await options.evaluate("navigator.storage.getDirectory().then(d => d.removeEntry('hourly-linked.txt')).catch(() => {})");
    await options.evaluate("navigator.storage.getDirectory().then(d => d.removeEntry('another-folder', {recursive:true})).catch(() => {})");
    await options.call("Page.reload");
    await until("settings ready after local file checks", () => options.evaluate("document.getElementById('settings-form')?.hidden === false"));
  }
}
