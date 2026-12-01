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
  await options.call("Page.bringToFront");
  try {
    await write("before.example\n");
    await choose();
    await options.evaluate(`const control = document.getElementById("list-source");
      control.value = "file"; control.dispatchEvent(new Event("change")); true`);
    await options.click("#choose-file");
    await until("linked file selection", () => options.evaluate("document.getElementById('file-name').textContent === 'hourly-linked.txt'"));
    await options.click("#import-list");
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
  } finally {
    await message({type:"removeList", name});
    await options.evaluate("navigator.storage.getDirectory().then(d => d.removeEntry('hourly-linked.txt')).catch(() => {})");
    await options.call("Page.reload");
    await until("settings ready after local file checks", () => options.evaluate("document.getElementById('settings-form')?.hidden === false"));
  }
}
