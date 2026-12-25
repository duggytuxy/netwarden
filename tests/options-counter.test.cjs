"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const turn = () => new Promise(resolve => setImmediate(resolve));

function load(context, name) {
  const script = fs.readFileSync(path.join(__dirname, "..", "extension", name), "utf8");
  vm.runInContext(script, context, { filename: name });
}

function event() {
  const handlers = [];
  return {
    addListener(fn) { handlers.push(fn); },
    fire(...args) { for (const fn of handlers) fn(...args); }
  };
}

function elements() {
  const items = new Map();
  function node() {
    return {
      children: [], listeners: {}, dataset: {},
      querySelectorAll() { return []; }, setAttribute(key, value) { this[key] = value; }, focus() {},
      addEventListener(type, fn) { this.listeners[type] = fn; },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; }
    };
  }
  return {
    ...node(), createElement: node,
    getElementById(id) {
      if (!items.has(id)) items.set(id, node());
      return items.get(id);
    }
  };
}

test("restoring Firefox custom feeds requests consent on the resume click and respects denial", async () => {
  for (const [decision, grant, expected] of [["resume", true, "resume"], ["resume", false, undefined],
    ["offline", false, "offline"], ["cancel", false, undefined]]) {
    const document = elements();
    const find = id => document.getElementById(id);
    const resume = new EventTarget();
    find("backup-review").querySelector = () => resume;
    find("backup-file").files = [new Blob(["backup"])];
    let active = false, prompts = 0, committed;
    const context = vm.createContext({document, NetwardenFirefox: true, setTimeout, clearTimeout,
      crypto: {randomUUID: () => "token"}, NetwardenI18n: {t: (_l, k) => k},
      NetwardenSettingsBackup: {maxBytes: 100}, NetwardenImportStore: {stageTransfer() {}, takeTransfer: async () => {}},
      NetwardenListSources: {async requestDataConsent() { assert.ok(active); prompts++; return grant; }},
      NetwardenUI: {async chooseInDialog() {
        active = true;
        if (decision === "resume") resume.dispatchEvent(new Event("click"));
        active = false;
        return decision;
      }},
      chrome: {extension: {inIncognitoContext: false}, tabs: {getCurrent: async () => ({incognito: false})},
        runtime: {async sendMessage(message) {
          if (!message.approval) return {ok: false, error: "reviewSubscriptions", approval: "reviewed", origins: [], customSubscription: true};
          committed = message.decision;
          return {ok: true};
        }}}
    });
    load(context, "options-backup.js");
    await context.NetwardenBackupPanel.start(() => {});
    await find("restore-backup").listeners.click();
    assert.equal(prompts, Number(decision === "resume"));
    assert.equal(committed, expected);
    assert.equal(find("backup-consent-help").hidden, false);
    if (decision === "resume" && !grant) assert.equal(find("backup-status").textContent, "customSubscriptionConsent");
  }
});

test("popup counter follows the current tab and window, including delayed replies and the display cap", async () => {
  const document = elements();
  const onActivated = event(), onChanged = event();
  const pending = [];
  const chrome = {
    tabs: { query: async () => [{ id: 8, windowId: 2 }], onActivated }, storage: { onChanged },
    runtime: { sendMessage: m => new Promise(done => pending.push({ m, done })) }
  };
  load(vm.createContext({ document, chrome }), "popup-count.js");
  await turn();
  const label = document.getElementById("block-count");
  const row = document.getElementById("block-count-row");
  assert.equal(pending[0].m.tabId, 8);
  onChanged.fire({ "badge.8": { newValue: 3 } }, "session");
  assert.equal(pending.length, 1);
  pending[0].done({ ok: true, count: 2 });
  await turn();
  assert.equal(label.textContent, "3");
  onChanged.fire({ "badge.9": { newValue: 99 } }, "session");
  onChanged.fire({ "badge.8": { newValue: 99 } }, "local");
  onActivated.fire({ tabId: 9, windowId: 7 });
  assert.equal(pending.length, 1);
  assert.equal(label.textContent, "3");
  for (const [count, text] of [[1000, "1000"], [1001, "1001"], [9999, "9999"], [10000, "9999+"], [10001, "9999+"]]) {
    onChanged.fire({ "badge.8": { newValue: count } }, "session");
    assert.equal(label.textContent, text);
  }
  onActivated.fire({ tabId: 12, windowId: 2 });
  onActivated.fire({ tabId: 14, windowId: 2 });
  pending[2].done({ ok: true, count: null });
  pending[1].done({ ok: true, count: 452 });
  await turn();
  assert.equal(row.hidden, true);
  assert.equal(label.textContent, "");
  onChanged.fire({ "badge.12": { newValue: 4 } }, "session");
  assert.equal(row.hidden, true);
});

test("the popup fences old replies, late batches and a reset before the first session write", async () => {
  const document = elements();
  const onActivated = event(), onChanged = event();
  const pending = [];
  const chrome = {
    tabs: {query: async () => [{id: 8, windowId: 2}], onActivated}, storage: {onChanged},
    runtime: {sendMessage: m => new Promise(done => pending.push({m, done}))}
  };
  const ctx = vm.createContext({document, chrome});
  const change = newValue => onChanged.fire({"badge.8": {newValue}}, "session");
  const label = document.getElementById("block-count");
  load(ctx, "popup-count.js");
  await turn();
  change(3);
  pending[0].done({ok:true, count:7});
  await turn();
  assert.equal(label.textContent, "7");
  change(6);
  assert.equal(label.textContent, "7");
  ctx.NetwardenPopupCount.setEnabled(true);
  assert.equal(pending.length, 1);
  change(undefined);
  ctx.NetwardenPopupCount.setEnabled(false);
  pending[1].done({ok:true, count:9});
  change(8);
  await turn();
  assert.equal(label.textContent, "0");
  ctx.NetwardenPopupCount.setEnabled(true);
  pending[2].done({ok:true, count:1});
  await turn();
  assert.equal(label.textContent, "1");
  ctx.NetwardenPopupCount.setEnabled(false);
  assert.equal(label.textContent, "0");
  ctx.NetwardenPopupCount.setEnabled(true);
  pending[3].done({ok:true, count:4});
  await turn();
  change(0);
  pending[4].done({ok:true, count:0});
  await turn();
  assert.equal(label.textContent, "0");
  change(1);
  assert.equal(label.textContent, "1");
});

test("the popup retries a lost reply once and reconciles decreasing batches with the current worker", async () => {
  for (const fault of ["lost", "permanent", "denied"]) {
    const document = elements(), onChanged = event();
    let calls = 0;
    const chrome = {
      tabs: {query: async () => [{id:8, windowId:2}], onActivated:event()}, storage: {onChanged},
      runtime: {async sendMessage() {
        calls++;
        if (fault === "denied") return {ok:false};
        if (fault === "permanent" || calls === 1) throw new Error("Transport failure");
        return {ok:true, count:calls === 2 ? 1 : 2};
      }}
    };
    load(vm.createContext({document, chrome}), "popup-count.js");
    await turn();
    assert.equal(calls, fault === "denied" ? 1 : 2);
    if (fault !== "lost") {
      assert.equal(document.getElementById("block-count-row").hidden, true);
      continue;
    }
    assert.equal(document.getElementById("block-count").textContent, "1");
    for (const newValue of [45, 2]) onChanged.fire({"badge.8": {newValue}}, "session");
    await turn();
    assert.equal(calls, 3);
    assert.equal(document.getElementById("block-count").textContent, "2");
  }
});

test("an activation during the initial popup query uses the current tab in the same window", async () => {
  const document = elements(), onActivated = event();
  const first = Promise.withResolvers();
  let queries = 0;
  const calls = [];
  const chrome = {
    tabs: {query: async filter => {
      if (!queries++) return first.promise;
      assert.equal(filter.windowId, 2);
      return [{id: 11, windowId: 2}];
    }, onActivated},
    storage: {onChanged:event()},
    runtime: {async sendMessage(m) { calls.push(m.tabId); return {ok:true, count:2}; }}
  };
  load(vm.createContext({document, chrome}), "popup-count.js");
  onActivated.fire({tabId:11, windowId:2});
  onActivated.fire({tabId:13, windowId:4});
  first.resolve([{id:8, windowId:2}]);
  await turn();
  assert.deepEqual(calls, [11]);
  assert.equal(queries, 2);
});

test("automatic blocklist renders only live domains, throttles visible refreshes and clears on command", async () => {
  const document = elements();
  const onChanged = event();
  const timers = new Map();
  let nextTimer = 0;
  let calls = [];
  const sendMessage = async ({ type }) => {
    calls.push(type);
    const entries = [
      { host: "unit.example", kind: "ad", expiresAt: Date.now() + 100000 },
      { host: "not-a-domain/path?query", kind: "tracker", expiresAt: Date.now() + 200000 },
      { host: "expired.example", kind: "list", expiresAt: Date.now() - 1 }
    ];
    return { ok: true, available: false, entries: type === "clearAutoBlocks" ? [] : entries };
  };
  const ctx = vm.createContext({
    document, URL, chrome: { runtime: { sendMessage }, storage: { onChanged } },
    setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); }
  });
  for (const script of ["policy.js", "locale-data.js", "locales/interface.js", "i18n.js", "options-cache.js"]) load(ctx, script);
  ctx.NetwardenAutoBlocksPanel.start();
  await turn();
  ctx.NetwardenAutoBlocksPanel.localize("fr");
  const rows = document.getElementById("auto-blocks-rows");
  assert.equal(rows.children.length, 1);
  assert.equal(rows.children[0].children[0].textContent, "unit.example");
  assert.equal(rows.children[0].children[1].textContent, "Publicité");
  for (let i = 0; i < 10; i++) onChanged.fire({ autoBlocks: {} }, "local");
  assert.equal([...timers.values()].filter(item => item.ms === 750).length, 1);
  assert.deepEqual(calls, ["getAutoBlocks"]);
  const clear = document.getElementById("clear-auto-blocks");
  await clear.listeners.click();
  assert.deepEqual(calls, ["getAutoBlocks", "clearAutoBlocks"]);
  assert.equal(clear.disabled, true);
  assert.equal(document.getElementById("auto-blocks-region").hidden, true);
  document.hidden = true;
  onChanged.fire({ autoBlocks: {} }, "local");
  assert.equal([...timers.values()].filter(item => item.ms === 750).length, 0);
});

test("the worker and popup share their localized count label in every supported locale", () => {
  const context = vm.createContext({});
  load(context, "locale-data.js");
  load(context, "i18n.js");
  for (const language of Object.keys(context.NetwardenPageMessages)) {
    const label = context.NetwardenI18n.t(language, "blockedTab");
    assert.ok(label && label !== "blockedTab");
  }
});

test("the options cache table requests at most one fifty-row page and follows both paging controls", async () => {
  const document = elements();
  const onChanged = event();
  const requested = [];
  const sendMessage = async ({type, offset}) => {
    requested.push(offset);
    const entries = Array.from({length: 50}, (_, i) => ({
      host: "entry" + (offset + i) + ".test", expiresAt: Date.now() + 60000, kind: "ad"
    }));
    return {ok: true, entries, offset, total: 5000};
  };
  const ctx = vm.createContext({document, URL, chrome: {runtime: {sendMessage}, storage: {onChanged}},
    setTimeout: () => 1, clearTimeout() {}});
  for (const script of ["policy.js", "locale-data.js", "locales/interface.js", "i18n.js", "options-cache.js"]) load(ctx, script);
  ctx.NetwardenAutoBlocksPanel.start();
  await turn();
  const find = id => document.getElementById(id);
  assert.equal(find("auto-blocks-rows").children.length, 50);
  assert.equal(find("auto-blocks-pages").hidden, false);
  assert.equal(find("auto-blocks-prev").disabled, true);
  await find("auto-blocks-next").listeners.click();
  assert.equal(find("auto-blocks-prev").disabled, false);
  assert.equal(find("auto-blocks-rows").children[0].children[0].textContent, "entry50.test");
  await find("auto-blocks-prev").listeners.click();
  assert.deepEqual(requested, [0, 50, 0]);
  assert.equal(find("auto-blocks-rows").children.length, 50);
});

async function listsPanel(sendMessage) {
  const document = elements(), window = new EventTarget();
  const find = id => document.getElementById(id);
  const ctx = vm.createContext({document, window, URL, chrome: {runtime: {sendMessage}, storage: {onChanged: event()}}});
  const source = find("list-source");
  source.options = [{value: "url"}, {value: "file"}, {value: "hagezi", textContent: "HaGeZi Multi PRO"}];
  source.value = "url";
  find("list-file").files = [];
  for (const script of ["locale-data.js", "locales/interface.js", "i18n.js", "list-sources.js", "options-lists.js"]) load(ctx, script);
  ctx.NetwardenListsPanel.start();
  await turn();
  return {find, window, source, submit: async () => {
    find("import-form").listeners.submit({preventDefault() {}});
    await turn();
  }};
}

test("list labels hide custom paths, preserve public names and remove the selected source by its internal key", async () => {
  const origin = "https://lists.example";
  const sources = [
    ["lists.example/private-first", {type: "https", origin, id: "first"}],
    ["lists.example/private-second", {type: "https", origin, id: "second"}],
    ["private-preset", {type: "https", origin: "https://cdn.jsdelivr.net", preset: "hagezi"}],
    ["private-category", {type: "https", origin: "https://hole.cert.pl", category: "phishing"}],
    ["lists.example/private-backup", {type: "snapshot"}],
    ["example\u202e.txt", {type: "file"}]
  ];
  const lists = sources.map(([name]) => ({name, blocked: 1, exceptions: 0, urls: 0, skipped: 0}));
  const requests = [];
  const {find} = await listsPanel(async payload => {
    requests.push(payload);
    return {ok: true, subscriptionsAllowed: true, lists, refresh: Object.fromEntries(sources)};
  });
  const rows = find("imported-lists").children;
  const labels = rows.map(row => row.children[0].children[0].textContent);
  assert.ok(labels[0].includes(origin) && labels[1].includes(origin));
  assert.notEqual(labels[0], labels[1]);
  assert.equal(labels[2], "HaGeZi Multi PRO");
  assert.equal(labels[3], "CERT Polska Warning List");
  assert.ok(labels[5].includes("example.txt"));
  for (const [i, row] of rows.entries()) {
    const remove = row.children[1].children[0];
    assert.ok(remove["aria-label"].includes(labels[i]));
    assert.doesNotMatch(JSON.stringify(row), /private|\u202e/);
  }
  await rows[1].children[1].children[0].listeners.click();
  assert.equal(requests.at(-1).name, sources[1][0]);
  assert.equal(requests.at(-1).sourceId, "second");
  find("list-file").files = [{name: "local\u2066.txt"}];
  find("list-file").listeners.change();
  assert.equal(find("file-name").textContent, "local.txt");
});

test("custom addresses clear on success and page hide, preserving corrections and failed imports", async () => {
  const address = "https://lists.example/path-secret?token=fixture";
  const calls = [];
  let success = false, change;
  const {find, window, submit} = await listsPanel(async payload => {
    calls.push(payload);
    if (payload.type === "beginImport") return {ok: true, token: "intent"};
    if (payload.type === "downloadSubscription") return {ok: true, text: "blocked.example"};
    if (payload.type === "importList") {
      change?.();
      if (!success) return {ok: false, error: "invalidList"};
    }
    return {ok: true, subscriptionsAllowed: true, lists: []};
  });
  const input = find("list-url");
  input.value = address;
  await submit();
  assert.equal(input.value, address);
  success = true;
  await submit();
  assert.equal(calls.at(-1).source.url, address);
  assert.equal(input.value, "");
  input.value = address;
  change = () => { input.value = "https://other.example/new"; };
  await submit();
  assert.equal(input.value, "https://other.example/new");
  window.dispatchEvent(new Event("pagehide"));
  assert.equal(input.value, "");
});

test("private options allow saved copies and removal while blocking subscriptions before downloading", async () => {
  const document = elements();
  const find = id => document.getElementById(id);
  const requests = [];
  const item = {name: "copy.txt", blocked: 1, exceptions: 0, urls: 0, skipped: 0};
  const sendMessage = async payload => {
    requests.push(payload);
    if (payload.type === "beginImport") return {ok: true, token: "local-copy"};
    return {ok: true, subscriptionsAllowed: false, lists: payload.type === "removeList" ? [] : [item]};
  };
  const source = find("list-source");
  source.options = ["file", "url", "hagezi", "adguard", "threats", "oisd", "stevenblack"].map(value => ({value}));
  find("list-file").files = [{name: "copy.txt"}];
  const calls = [];
  const ctx = vm.createContext({document, window: new EventTarget(), URL, chrome: {runtime: {sendMessage}, storage: {onChanged: event()}},
    NetwardenListSources: {presets: {}, catalog: {gambling: {group: "content", publisher: "Example"}},
      fetchUpdate() { calls.push("https"); }, async readFile() { return "blocked.test"; }},
    showOpenFilePicker() { calls.push("handle"); }});
  for (const script of ["locale-data.js", "locales/interface.js", "i18n.js", "options-lists.js"]) load(ctx, script);
  ctx.NetwardenListsPanel.start();
  await turn();
  assert.deepEqual(source.options.filter(option => !option.disabled).map(option => option.value), ["file"]);
  assert.equal(find("private-lists-help").hidden, false);
  const category = find("category-content").children[0].children[0];
  assert.equal(category.disabled, true);
  category.checked = true;
  await category.listeners.change();
  assert.equal(category.checked, false);
  assert.deepEqual(calls, []);
  assert.equal(find("choose-copy").hidden, true);
  const actions = find("imported-lists").children[0].children[1].children;
  assert.equal(actions.length, 1);
  const submit = async () => {
    find("import-form").listeners.submit({preventDefault() {}});
    await turn();
  };
  source.value = "url";
  find("list-url").value = "https://list.test/private";
  await submit();
  assert.match(find("import-status").textContent, /regular window/);
  source.value = "file";
  await submit();
  assert.deepEqual(JSON.parse(JSON.stringify(requests.at(-1))),
    {type: "importList", name: "copy.txt", text: "blocked.test", fileImport: true, importToken: "local-copy"});
  await actions[0].listeners.click();
  assert.equal(requests.at(-1).type, "removeList");
  assert.deepEqual(calls, []);
});

async function backupPanel(replies, firefox = true) {
  const document = elements();
  const find = id => document.getElementById(id);
  const file = find("backup-file"), original = new Blob(["synthetic settings"]);
  file.files = [original];
  // Clearing a file input drops its selection, leaving the underlying file intact.
  Object.defineProperty(file, "value", {
    get() { return file.files.length ? "local.netwarden" : ""; },
    set(value) { assert.equal(value, ""); file.files = []; }
  });
  const messages = [], staged = [], cleaned = [], restored = [], unlocked = [];
  const timers = new Map();
  let nextTimer = 0;
  const ctx = vm.createContext({document, ...(firefox && {NetwardenFirefox: true}),
    setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, {fn, ms}); return id; },
    clearTimeout(id) { timers.delete(id); },
    chrome: {extension: {inIncognitoContext: false}, tabs: {getCurrent: async () => ({incognito: false})},
      runtime: {async sendMessage(message) {
        messages.push(structuredClone(message));
        const reply = replies.shift();
        if (reply instanceof Error) throw reply;
        return reply;
      }}},
    crypto: {randomUUID: () => "token"}, NetwardenI18n: {t: (_language, key) => key},
    NetwardenUI: {chooseInDialog: async () => "offline"},
    NetwardenSettingsBackup: {maxBytes: 100},
    NetwardenImportStore: {
      async stageTransfer(token, selected) { staged.push({token, selected}); },
      async takeTransfer(token) { cleaned.push(token); }
    }});
  load(ctx, "options-backup.js");
  await ctx.NetwardenBackupPanel.start(result => restored.push(result), isRestore => () => unlocked.push(isRestore));
  return {file, original, messages, staged, cleaned, restored, unlocked, timers,
    restore: find("restore-backup"), save: find("export-backup"), status: find("backup-status")};
}

test("a confirmed Firefox restore updates the editor without another settings request", async () => {
  const result = {ok: true, settings: {enabled: true}, lists: []};
  const panel = await backupPanel([result]);
  await panel.restore.listeners.click();
  assert.deepEqual(panel.messages, [{type: "restoreBackup", token: "token"}]);
  assert.deepEqual(panel.restored, [result]);
  assert.deepEqual(panel.cleaned, ["token"]);
  assert.deepEqual(panel.unlocked, [true]);
  assert.equal(panel.file.value, "");
  assert.equal(panel.status.textContent, "backupRestored");
  assert.equal(panel.timers.size, 0);
});

test("Firefox reads settings once after losing a restore reply without confirming or repeating the import", async () => {
  const request = {type: "restoreBackup", token: "token"};
  const review = {ok: false, error: "reviewSubscriptions", approval: "reviewed", origins: []};
  for (const [lost, read, reviewed] of [
    [undefined, {ok: true, settings: {enabled: true}}, false],
    [null, {ok: true, recovery: true}, false],
    [{ok: "true"}, {ok: true, settings: {enabled: true}}, false],
    [new Error("Disconnected"), new Error("Read failed"), false],
    [new Error("Disconnected"), {ok: false, error: "storageError"}, true]
  ]) {
    const panel = await backupPanel(reviewed ? [review, lost, read] : [lost, read]);
    await panel.restore.listeners.click();
    const expected = [request];
    if (reviewed) expected.push({...request, approval: "reviewed", decision: "offline"});
    assert.deepEqual(panel.messages, [...expected, {type: "getSettings"}]);
    assert.deepEqual(panel.staged, [{token: "token", selected: panel.original}]);
    assert.deepEqual(panel.cleaned, ["token"]);
    assert.deepEqual(panel.unlocked, [true]);
    assert.deepEqual(panel.restored, []);
    assert.equal(panel.file.value, "");
    assert.equal(await panel.original.text(), "synthetic settings");
    assert.equal(panel.restore.disabled, true);
    assert.equal(panel.save.disabled, false);
    assert.equal(panel.status.textContent, "restoreUnconfirmed");
    assert.equal(panel.status.dataset.error, "true");
    assert.equal(panel.timers.size, 0);
  }
});

test("Firefox releases the editor within two seconds and ignores a late settings reply", async () => {
  const read = Promise.withResolvers();
  const panel = await backupPanel([undefined, read.promise]);
  const transfer = panel.restore.listeners.click();
  await turn();
  assert.equal(panel.file.value, "");
  assert.equal(panel.save.disabled, true);
  assert.deepEqual(panel.unlocked, []);
  assert.equal(panel.timers.size, 1);
  const [timer] = panel.timers.values();
  assert.ok(timer.ms > 0 && timer.ms <= 2000);
  timer.fn();
  await transfer;
  assert.equal(panel.timers.size, 0);
  assert.equal(panel.status.textContent, "restoreUnconfirmed");
  assert.equal(panel.save.disabled, false);
  const next = new Blob(["new selection"]);
  panel.file.files = [next];
  panel.file.listeners.change();
  read.resolve({ok: true, settings: {enabled: true}});
  await turn();
  assert.equal(panel.file.files[0], next);
  assert.equal(panel.restore.disabled, false);
  assert.equal(panel.status.textContent, "");
  assert.deepEqual(panel.messages, [{type: "restoreBackup", token: "token"}, {type: "getSettings"}]);
  assert.deepEqual(panel.cleaned, ["token"]);
  assert.deepEqual(panel.unlocked, [true]);
  assert.deepEqual(panel.restored, []);
});

test("explicit restore errors, Chromium and failed exports keep their original response handling", async () => {
  for (const [firefox, restore, reply, status] of [
    [true, true, {ok: false, error: "invalidBackup"}, "invalidBackup"],
    [true, true, {ok: false, error: "storageError"}, "storageError"],
    [false, true, undefined, "storageError"],
    [false, true, new Error("Disconnected"), "storageError"],
    [true, false, undefined, "storageError"],
    [true, false, new Error("Disconnected"), "storageError"]
  ]) {
    const panel = await backupPanel([reply], firefox);
    await (restore ? panel.restore : panel.save).listeners.click();
    assert.deepEqual(panel.messages, [{type: restore ? "restoreBackup" : "exportBackup", token: "token"}]);
    assert.equal(panel.staged.length, Number(restore));
    assert.deepEqual(panel.cleaned, ["token"]);
    assert.deepEqual(panel.unlocked, [restore]);
    assert.deepEqual(panel.restored, []);
    assert.equal(panel.file.files[0], panel.original);
    assert.equal(panel.restore.disabled, false);
    assert.equal(panel.status.textContent, status);
    assert.equal(panel.timers.size, 0);
  }
});

test("backup files reach storage only after the options tab is confirmed as regular", async () => {
  for (const [tab, contextPrivate, allowed] of [
    [{incognito: true}, false, false], [{incognito: false}, true, false],
    [undefined, false, false], [{incognito: false}, false, true]
  ]) {
    const document = elements();
    const section = {};
    const restore = document.getElementById("restore-backup");
    restore.closest = () => section;
    const fixture = new Blob(["settings"]);
    document.getElementById("backup-file").files = [fixture];
    let resolveTab;
    const calls = [];
    const ctx = vm.createContext({document,
      chrome: {extension: {inIncognitoContext: contextPrivate},
        tabs: {getCurrent: () => new Promise(resolve => { resolveTab = resolve; })},
        runtime: {sendMessage: async message => { calls.push(message.type); return {ok: true}; }}},
      crypto: {randomUUID: () => "token"}, NetwardenI18n: {t: (_language, key) => key},
      NetwardenSettingsBackup: {maxBytes: 100},
      NetwardenImportStore: {stageTransfer: async (_token, file) => calls.push(file),
        takeTransfer: async () => calls.push("cleanup")}});
    load(ctx, "options-backup.js");
    const ready = ctx.NetwardenBackupPanel.start(() => calls.push("restored"));
    assert.equal(restore.disabled, true);
    await restore.listeners.click();
    assert.deepEqual(calls, []);
    resolveTab(tab);
    await ready;
    assert.equal(restore.disabled, !allowed);
    assert.equal(Boolean(section.hidden), !allowed);
    await restore.listeners.click();
    assert.deepEqual(calls, allowed ? [fixture, "restoreBackup", "restored", "cleanup"] : []);
  }
});
