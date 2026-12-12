"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const read = file => fs.readFileSync(path.join(__dirname, "..", "extension", file), "utf8");
const domains = size => Array.from({length: size}, (_, i) => "source" + i + ".example");
const submit = {preventDefault() {}};

async function options({tab = {incognito: false}, privateContext = false, inspect} = {}) {
  const elements = {mode: {}};
  for (const [, id, rest] of read("options.html").matchAll(/ id="([^"]+)"([^>]*)>/g)) {
    elements[id] = {
      dataset: {}, listeners: {}, value: "", hidden: /\bhidden\b/.test(rest),
      addEventListener(type, fn) { this.listeners[type] = fn; },
      setAttribute(key, value) { this[key] = value; },
      removeAttribute(key) { delete this[key]; },
      focus() { this.focused = true; }
    };
  }
  const form = elements["settings-form"];
  form.elements = elements;
  elements.language.options = [];
  const calls = [];
  let settings, changed;
  const panel = {localize() {}, start() {}};
  const context = vm.createContext({
    URL, document: {getElementById: id => elements[id], documentElement: {dataset: {}}, querySelectorAll: () => []},
    matchMedia: () => ({addEventListener() {}}),
    NetwardenListsPanel: panel, NetwardenAutoBlocksPanel: panel, NetwardenBackupPanel: panel,
    chrome: {
      tabs: {getCurrent: async () => tab}, extension: {inIncognitoContext: privateContext},
      storage: {onChanged: {addListener(handler) { changed = handler; }}},
      runtime: {
        getManifest: () => ({version: "1"}),
        async sendMessage(message) {
          if (message.type === "getSettings") return {ok: true, settings};
          calls.push(structuredClone(message));
          if (message.type === "inspectScriptSources") return inspect(message);
          if (!context.NetwardenPolicy.validPatch(message.patch)) return {ok: false, error: "invalidSettings"};
          settings = context.NetwardenPolicy.normalizeSettings({...settings, ...message.patch});
          return {ok: true, settings};
        }
      }
    }
  });
  for (const file of ["policy.js", "locale-data.js", "locales/interface.js", "i18n.js", "ui.js"]) {
    vm.runInContext(read(file), context, {filename: file});
  }
  settings = context.NetwardenPolicy.defaults();
  vm.runInContext(read("options.js"), context, {filename: "options.js"});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(form.hidden, false);
  return {
    elements, calls,
    input(id, value) {
      const target = elements[id];
      if (typeof value === "boolean") target.checked = value;
      else target.value = value;
      form.listeners.input({target});
    },
    refresh(patch) {
      settings = {...settings, ...patch};
      changed({settings: {newValue: settings}}, "local");
    },
    save: () => form.listeners.submit(submit),
    inspect: () => elements["inspect-form"].listeners.submit(submit)
  };
}

test("the three opt-ins persist separately and list edits survive unrelated updates", async () => {
  const {elements, input, save, calls, refresh} = await options();
  for (const id of ["protectDomains", "guardPasswordDestination", "restrictScriptSources"]) {
    assert.equal(elements[id].checked, false);
    input(id, true);
    await save();
    assert.deepEqual(calls.at(-1).patch, {[id]: true});
    assert.equal(elements[id].checked, true);
  }
  input("protectedDomains", "  Bank.example. \n\nshop.example");
  input("scriptProfiles", " SHOP.example    CDN.example\nbank.example ");
  refresh({language: "fr", blocklist: ["manual.example"]});
  await save();
  assert.deepEqual(Object.keys(calls.at(-1).patch).sort(), ["protectedDomains", "scriptProfiles"]);
  assert.equal(elements.protectedDomains.value, "bank.example\nshop.example");
  assert.equal(elements.scriptProfiles.value, "shop.example cdn.example\nbank.example");
  assert.equal(elements.blocklist.value, "manual.example");
  assert.equal(elements.language.value, "fr");
  assert.equal(elements.save.disabled, true);
  input("restrictScriptSources", false);
  await save();
  assert.equal(elements.scriptProfiles.value, "shop.example cdn.example\nbank.example");
  input("scriptProfiles", "");
  input("protectedDomains", "");
  await save();
  assert.deepEqual(calls.at(-1).patch, {scriptProfiles: [], protectedDomains: []});
});

test("validation points to invalid entries and never submits a partial update", async () => {
  const {elements, calls, input, save} = await options();
  input("guardPasswordDestination", true);
  for (const [id, text, error] of [
    ["protectedDomains", "bank.example\n\n*.example", /3/],
    ["protectedDomains", "https://bank.example", /1/],
    ["protectedDomains", "127.0.0.1", /1/],
    ["protectedDomains", "ban\u200bk.example", /1/],
    ["protectedDomains", domains(33).join("\n"), /32/],
    ["scriptProfiles", "bank.example https://cdn.example", /line 1/],
    ["scriptProfiles", "a.example\n\npay.a.example", /line 3/],
    ["scriptProfiles", domains(17).join("\n"), /line 17/],
    ["scriptProfiles", "shop.example " + domains(33).join(" "), /line 1/]
  ]) {
    input(id, text);
    await save();
    assert.equal(elements[id]["aria-invalid"], "true");
    assert.equal(elements[id].focused, true);
    assert.match(elements[id + "-error"].textContent, error);
    assert.equal(calls.length, 0);
    input(id, "");
  }
  input("protectedDomains", domains(32).join("\n"));
  input("scriptProfiles", domains(16).map(site => site + " " + domains(32).map(host => "cdn." + host).join(" ")).join("\n"));
  await save();
  assert.equal(calls[0].patch.protectedDomains.length, 32);
  assert.equal(calls[0].patch.scriptProfiles.length, 16);
  assert.equal(elements.save.disabled, true);
});

test("inspection returns a review-only line and cannot save any setting", async () => {
  const page = await options({inspect: () => ({ok: true, sources: ["cdn.example", "static.example"]})});
  const {elements, input, calls} = page;
  assert.equal(elements["script-inspector"].hidden, false);
  input("inspect-site", " SHOP.example. ");
  assert.equal(calls.length, 0);
  await page.inspect();
  assert.deepEqual(calls, [{type: "inspectScriptSources", site: "shop.example"}]);
  assert.equal(elements["inspect-suggestion"].value, "shop.example cdn.example static.example");
  assert.equal(elements["inspect-suggestion"].hidden, false);
  assert.match(elements["inspect-status"].textContent, /main document/);
  assert.equal(elements.scriptProfiles.value, "");
  assert.equal(elements.restrictScriptSources.checked, false);
  assert.equal(elements.save.disabled, true);
  input("language", "fr");
  assert.notEqual(elements["inspect-status"].textContent, "inspectReview");
  assert.doesNotMatch(elements["inspect-status"].textContent, /main document/);
  await page.save();
  assert.deepEqual(calls.at(-1).patch, {language: "fr"});
  input("inspect-site", "bank.example");
  assert.equal(elements["inspect-suggestion"].value, "");
  assert.equal(elements["inspect-suggestion"].hidden, true);
});

test("private, unverified and invalid requests never start inspection", async () => {
  for (const optionsPatch of [{privateContext: true}, {tab: {incognito: true}}, {tab: null}]) {
    const {elements, calls} = await options(optionsPatch);
    assert.equal(elements["script-inspector"].hidden, true);
    assert.equal(elements["inspect-form"].listeners.submit, undefined);
    assert.deepEqual(calls, []);
  }
  const {elements, input, inspect, calls} = await options();
  for (const site of ["*.example", "https://shop.example/private", "shop.example cdn.example", "localhost"]) {
    input("inspect-site", site);
    await inspect();
    assert.equal(elements["inspect-status"].dataset.error, "true");
  }
  assert.deepEqual(calls, []);
});

test("stale, malformed and refused inspection replies cannot replace a profile", async () => {
  let reply;
  const {elements, input, inspect, calls} = await options({inspect: () => reply});
  input("scriptProfiles", "shop.example trusted.example");
  input("inspect-site", "shop.example");
  const pending = Promise.withResolvers();
  reply = pending.promise;
  const first = inspect();
  await inspect();
  assert.equal(calls.length, 1);
  input("inspect-site", "bank.example");
  pending.resolve({ok: true, sources: ["cdn.example"]});
  await first;
  assert.equal(elements["inspect-suggestion"].value, "");
  assert.equal(elements["inspect-status"].textContent, "");
  for (reply of [{ok: false}, null, {ok: true, sources: domains(33)},
    ...["<b>x</b>", "cdn.example/path", "other.example\nextra.example", null, "bank.example"]
      .map(source => ({ok: true, sources: [source]}))]) {
    await inspect();
    assert.equal(elements["inspect-button"].disabled, false);
    assert.equal(elements["inspect-status"].dataset.error, "true");
    assert.equal(elements["inspect-suggestion"].hidden, true);
  }
  assert.equal(elements.scriptProfiles.value, "shop.example trusted.example");
  assert.ok(calls.every(call => call.type === "inspectScriptSources"));
});
