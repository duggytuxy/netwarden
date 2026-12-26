"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const read = file => fs.readFileSync(path.join(__dirname, "..", "extension", file), "utf8");
const domains = size => Array.from({length: size}, (_, i) => "source" + i + ".example");
const submit = {preventDefault() {}};

async function options({tab = {incognito: false}, privateContext = false, inspect, beforeWrite, readSettings, stop} = {}) {
  const elements = {mode: {name: "mode"}};
  for (const [, id, rest] of read("options.html").matchAll(/ id="([^"]+)"([^>]*)>/g)) {
    elements[id] = {
      name: id, dataset: {}, listeners: {}, value: "", hidden: /\bhidden\b/.test(rest),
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
  const panel = {localize() {}, start() {}, clear() {}, invalidate() {}, restored() {}};
  const backup = {localize() {}, start(restored, prepare) { this.restored = restored; this.prepare = prepare; }};
  const context = vm.createContext({
    URL, document: {getElementById: id => elements[id], documentElement: {dataset: {}}, querySelectorAll: () => []},
    matchMedia: () => ({addEventListener() {}}),
    NetwardenListsPanel: panel, NetwardenAutoBlocksPanel: panel, NetwardenBackupPanel: backup, NetwardenOptionsPreview: panel,
    chrome: {
      tabs: {getCurrent: async () => tab}, extension: {inIncognitoContext: privateContext},
      storage: {onChanged: {addListener(handler) { changed = handler; }}},
      runtime: {
        getManifest: () => ({version: "1"}),
        async sendMessage(message) {
          if (message.type === "getSettings") return readSettings ? readSettings(settings) : {ok: true, settings};
          calls.push(structuredClone(message));
          if (message.type === "disableRejectedPolicy") return stop(settings);
          if (message.type === "inspectScriptSources") return inspect(message);
          const error = await beforeWrite?.(message);
          if (error) return {ok: false, error};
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
    elements, calls, backup, defaults: context.NetwardenPolicy.defaults, translate: context.NetwardenI18n.t,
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
    change: id => form.listeners.change({target: elements[id]}),
    blur: id => form.listeners.focusout({target: elements[id]}),
    key: (id, keys) => form.listeners.keydown({target: elements[id], key: "Enter", ...submit, ...keys}),
    inspect: () => elements["inspect-form"].listeners.submit(submit)
  };
}

test("Firefox opens the saved settings read-only, preserves the language and permits only explicit recovery", async () => {
  const revision = "a".repeat(64);
  let broken = true;
  const {elements, calls, backup, input, change} = await options({
    readSettings: settings => broken ? {ok: true, settings: {...settings, enabled: true, language: "fr",
      theme: "dark", blocklist: ["manual.test"]}, recovery: true, revision} : {ok: true, settings},
    stop: settings => {
      broken = false;
      return {ok: true, settings: {...settings, enabled: false, language: "fr", blocklist: ["manual.test"]}};
    }
  });
  assert.equal(elements["rule-recovery"].hidden, false);
  assert.equal(elements.editor.disabled, true);
  assert.equal(elements["state-chip"].hidden, true);
  assert.equal(elements["save-status"].hidden, true);
  assert.equal(elements.blocklist.value, "manual.test");
  assert.equal(elements.language.value, "fr");
  assert.equal(backup.restored, undefined);
  input("blockResources", false);
  await change("blockResources");
  await elements["retry-rules"].listeners.click();
  assert.equal(elements.editor.disabled, true);
  assert.ok(elements["recovery-feedback"].textContent);
  assert.deepEqual(calls, []);
  await elements["disable-rules"].listeners.click();
  assert.deepEqual(calls, [{type: "disableRejectedPolicy", revision}]);
  assert.equal(elements.editor.disabled, false);
  assert.equal(elements["rule-recovery"].hidden, true);
  assert.equal(elements["state-chip"].dataset.enabled, "false");
  assert.equal(elements.blocklist.value, "manual.test");
  assert.equal(typeof backup.restored, "function");
});

test("a settings notification during Firefox recovery wins over a late success without repeating the stop", async () => {
  for (const stop of [false, true]) {
    const wait = Promise.withResolvers();
    let reads = 0;
    const {elements, calls, refresh} = await options({
      readSettings(settings) {
        reads++;
        if (reads === 1) return {ok: true, settings: {...settings, enabled: true}, recovery: true, revision: "b".repeat(64)};
        if (!stop && reads === 2) return wait.promise;
        return {ok: true, settings};
      },
      stop: () => wait.promise
    });
    const button = elements[stop ? "disable-rules" : "retry-rules"];
    const pending = button.listeners.click();
    assert.ok(button.disabled);
    refresh({enabled: false, blocklist: ["latest.test"]});
    await button.listeners.click();
    wait.resolve({ok: true, settings: {enabled: true}});
    await pending;
    assert.equal(reads, stop ? 2 : 3);
    assert.equal(elements["state-chip"].dataset.enabled, "false");
    assert.equal(elements.blocklist.value, "latest.test");
    assert.equal(calls.length, Number(stop));
  }
});

test("an external shutdown wins over a stale settings read after an ordinary refused edit", async () => {
  const started = Promise.withResolvers();
  const wait = Promise.withResolvers();
  let reads = 0;
  const {elements, input, change, refresh, calls} = await options({
    readSettings(settings) {
      if (++reads !== 2) return {ok: true, settings};
      started.resolve();
      return wait.promise;
    },
    beforeWrite: () => "unsupportedRule"
  });
  refresh({enabled: true});
  input("blockResources", false);
  const edit = change("blockResources");
  await started.promise;
  refresh({enabled: false, blocklist: ["new.test"]});
  wait.resolve({ok: true, settings: {enabled: true}});
  await edit;
  assert.equal(reads, 3);
  assert.equal(calls.length, 1);
  assert.equal(elements["state-chip"].dataset.enabled, "false");
  assert.equal(elements.blocklist.value, "new.test");
});

test("a failed write can enter recovery without erasing a draft or replaying it on retry", async () => {
  let broken = false;
  const {elements, calls, input, change, refresh} = await options({
    readSettings: settings => broken ? {ok: true, settings, recovery: true, revision: "c".repeat(64)} : {ok: true, settings},
    beforeWrite() { broken = true; return "unsupportedRule"; }
  });
  refresh({enabled: true});
  input("blocklist", "typing.test");
  input("blockResources", false);
  await change("blockResources");
  assert.ok(elements.editor.disabled && elements["state-chip"].hidden && elements["save-status"].hidden);
  assert.equal(elements.blocklist.value, "typing.test");
  broken = false;
  await elements["retry-rules"].listeners.click();
  assert.equal(elements.editor.disabled, false);
  assert.equal(elements.blocklist.value, "typing.test");
  assert.equal(elements["state-chip"].dataset.enabled, "true");
  assert.equal(calls.length, 1);
});

test("the three opt-ins persist separately and list edits survive unrelated updates", async () => {
  const {elements, input, change, calls, refresh} = await options();
  for (const id of ["protectDomains", "guardPasswordDestination", "restrictScriptSources"]) {
    assert.equal(elements[id].checked, false);
    input(id, true);
    await change(id);
    assert.deepEqual(calls.at(-1).patch, {[id]: true});
    assert.equal(elements[id].checked, true);
  }
  input("protectedDomains", "  Bank.example. \n\nshop.example");
  input("scriptProfiles", " SHOP.example    CDN.example\nbank.example ");
  refresh({language: "fr", blocklist: ["manual.example"]});
  assert.equal(calls.length, 3);
  await change("protectedDomains");
  await change("scriptProfiles");
  assert.deepEqual(calls.slice(-2).map(call => Object.keys(call.patch)), [["protectedDomains"], ["scriptProfiles"]]);
  assert.equal(elements.protectedDomains.value, "bank.example\nshop.example");
  assert.equal(elements.scriptProfiles.value, "shop.example cdn.example\nbank.example");
  assert.equal(elements.blocklist.value, "manual.example");
  assert.equal(elements.language.value, "fr");
  assert.equal(elements.save, undefined);
  input("restrictScriptSources", false);
  await change("restrictScriptSources");
  assert.equal(elements.scriptProfiles.value, "shop.example cdn.example\nbank.example");
  input("scriptProfiles", "");
  input("protectedDomains", "");
  await change("scriptProfiles");
  await change("protectedDomains");
  assert.deepEqual(calls.slice(-2).map(call => call.patch), [{scriptProfiles: []}, {protectedDomains: []}]);
  assert.equal(elements["save-status"].dataset.state, "saved");
});

test("validation points to invalid entries and never submits a partial update", async () => {
  const {elements, calls, input, change} = await options();
  for (const [id, text, error] of [
    ["protectedDomains", "bank.example\n\n*.example", /3/],
    ["protectedDomains", "https://bank.example", /1/],
    ["protectedDomains", "127.0.0.1", /1/],
    ["protectedDomains", "ban\u200bk.example", /1/],
    ["protectedDomains", domains(33).join("\n"), /32/],
    ["outboundProfiles", "bank.example *.example", /line 1/i],
    ["outboundProfiles", "a.example\n\npay.a.example", /line 3/],
    ["scriptProfiles", "bank.example https://cdn.example", /line 1/i],
    ["scriptProfiles", "a.example\n\npay.a.example", /line 3/],
    ["scriptProfiles", domains(17).join("\n"), /line 17/],
    ["scriptProfiles", "shop.example " + domains(33).join(" "), /line 1/]
  ]) {
    input(id, text);
    await change(id);
    assert.equal(elements[id]["aria-invalid"], "true");
    assert.equal(elements["save-status"].dataset.state, "error");
    assert.match(elements[id + "-error"].textContent, error);
    assert.equal(calls.length, 0);
    input(id, "");
  }
  input("protectedDomains", domains(32).join("\n"));
  input("scriptProfiles", domains(16).map(site => site + " " + domains(32).map(host => "cdn." + host).join(" ")).join("\n"));
  await change("protectedDomains");
  await change("scriptProfiles");
  assert.equal(calls[0].patch.protectedDomains.length, 32);
  assert.equal(calls[1].patch.scriptProfiles.length, 16);
  assert.equal(elements.save, undefined);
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
  assert.equal(elements.save, undefined);
  input("language", "fr");
  await page.change("language");
  assert.notEqual(elements["inspect-status"].textContent, "inspectReview");
  assert.doesNotMatch(elements["inspect-status"].textContent, /main document/);
  assert.deepEqual(calls.at(-1).patch, {language: "fr"});
  input("inspect-site", "bank.example");
  assert.equal(elements["inspect-suggestion"].value, "");
  assert.equal(elements["inspect-suggestion"].hidden, true);
});

test("private, unverified and invalid requests never start inspection", async () => {
  for (const optionsPatch of [{privateContext: true}, {tab: {incognito: true}}, {tab: null}]) {
    const {elements, calls} = await options(optionsPatch);
    assert.equal(elements["script-inspector"].hidden, true);
    assert.equal(elements.restrictOutbound.disabled, true);
    assert.equal(elements.outboundProfiles.disabled, true);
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

test("rapid reversals, storage notifications and simultaneous changes preserve the last choice", async () => {
  const gate = Promise.withResolvers();
  const {input, change, calls, elements, refresh} = await options({beforeWrite: () => gate.promise});
  input("protectDomains", true);
  const saving = change("protectDomains");
  input("protectDomains", false);
  change("protectDomains");
  for (const mode of ["external", "listed", "all"]) {
    input("mode", mode);
    change("mode");
  }
  refresh({protectDomains: true});
  assert.equal(elements.protectDomains.checked, false);
  assert.equal(elements["save-status"].dataset.state, "pending");
  assert.equal(calls.length, 1);
  gate.resolve();
  await saving;
  assert.deepEqual(calls.map(call => call.patch), [{protectDomains: true}, {protectDomains: false}, {mode: "all"}]);
  assert.equal(elements.protectDomains.checked, false);
  assert.equal(elements.mode.value, "all");
  assert.equal(elements["save-status"].dataset.state, "saved");
});

test("drafts cannot install partial exceptions or clobber another window's changes", async () => {
  const page = await options({beforeWrite: message => message.previousList && "listChanged"});
  const {input, change, key, calls, elements, refresh} = page;
  input("allowlist", "example.org");
  input("allowlist", "");
  refresh({allowlist: ["other.example"]});
  assert.equal(elements.allowlist.value, "other.example");
  input("allowlist", "draft.example");
  input("blocklist", "*.bad");
  await change("blocklist");
  input("protectDomains", true);
  await change("protectDomains");
  assert.deepEqual(calls.map(call => call.patch), [{protectDomains: true}]);
  assert.equal(elements.blocklist["aria-invalid"], "true");
  assert.equal(elements["save-status"].dataset.state, "pending");
  refresh({allowlist: ["new.example"]});
  await key("allowlist", {ctrlKey: true, isComposing: true});
  assert.equal(calls.length, 1);
  await key("allowlist", {ctrlKey: true});
  assert.deepEqual(calls[1].previousList, ["other.example"]);
  assert.equal(elements.allowlist.value, "new.example");
  assert.equal(elements.blocklist.value, "*.bad");
  assert.match(elements["allowlist-error"].textContent, /changed elsewhere/);
  assert.equal(elements["save-status"].dataset.state, "error");
});

test("failed changes roll back and backups wait for all writes before replacing drafts", async () => {
  const gate = Promise.withResolvers();
  const {input, change, key, elements, calls, backup, defaults} = await options({
    beforeWrite: message => message.patch.theme ? "storageError" : gate.promise
  });
  input("theme", "dark");
  await change("theme");
  assert.equal(elements.theme.value, "auto");
  assert.equal(elements["save-status"].dataset.state, "error");
  input("allowlist", "draft.example");
  input("pausedSites", "one.example");
  key("pausedSites", {metaKey: true});
  input("pausedSites", "two.example");
  change("pausedSites");
  const ready = backup.prepare(true);
  assert.equal(elements.editor.disabled, true);
  gate.resolve();
  const unlock = await ready;
  assert.deepEqual(calls.slice(1).map(call => call.previousSites), [[], ["one.example"]]);
  assert.equal(elements.pausedSites.value, "two.example");
  backup.restored({settings: {...defaults(), allowlist: ["restored.example"]}});
  unlock();
  assert.equal(elements.editor.disabled, false);
  assert.equal(elements.allowlist.value, "restored.example");
});

test("leaving a field persists a reversal of a keyboard commit even without another change event", async () => {
  const {input, key, blur, calls, elements} = await options();
  input("allowlist", "allowed.example");
  await key("allowlist", {ctrlKey: true});
  input("allowlist", "");
  await blur("allowlist");
  await blur("allowlist");
  assert.deepEqual(calls.map(call => call.patch), [{allowlist: ["allowed.example"]}, {allowlist: []}]);
  assert.equal(elements["save-status"].dataset.state, "saved");
});

test("a rejected second language change leaves the page in the confirmed language", async () => {
  const {input, change, elements, translate} = await options({beforeWrite: message => message.patch.language === "de" && "storageError"});
  input("language", "fr");
  const saving = change("language");
  input("language", "de");
  change("language");
  await saving;
  assert.equal(elements.language.value, "fr");
  assert.equal(elements["save-status"].textContent, translate("fr", "updateError"));
  assert.equal(elements["current-state"].textContent, translate("fr", "statusOff"));
});

test("outbound destinations remain independent from script sources and require explicit activation", async () => {
  const {elements, input, change, calls} = await options();
  assert.equal(elements.restrictOutbound.checked, false);
  assert.equal(elements.restrictOutbound.disabled, false);
  input("outboundProfiles", "  HR.example   PAY.example\nother.test ");
  await change("outboundProfiles");
  assert.deepEqual(calls.at(-1).patch, {outboundProfiles: ["hr.example pay.example", "other.test"]});
  assert.equal(elements.outboundProfiles.value, "hr.example pay.example\nother.test");
  assert.deepEqual(calls.at(-1).previousList, []);
  assert.equal(elements.restrictOutbound.checked, false);
  input("restrictOutbound", true);
  await change("restrictOutbound");
  assert.deepEqual(calls.at(-1).patch, {restrictOutbound: true});
  assert.equal(elements.scriptProfiles.value, "");
  assert.equal(elements.restrictScriptSources.checked, false);
});

for (const [list, toggle] of [["outboundProfiles", "restrictOutbound"], ["scriptProfiles", "restrictScriptSources"]]) {
  test(list + " cannot activate an earlier profile after a rejected or superseded edit", async () => {
    for (const failure of ["ruleLimit", "listChanged", "unsupportedRule", "edit"]) {
      const gate = Promise.withResolvers();
      const {elements, input, change, calls, refresh} = await options({beforeWrite: () => gate.promise});
      refresh({[list]: ["previous.example"]});
      input(list, "site.example destination.example");
      const save = change(list);
      input(toggle, true);
      change(toggle);
      input("theme", "dark");
      change("theme");
      if (failure === "edit") input(list, "site.example other.example");
      gate.resolve(failure === "edit" ? undefined : failure);
      await save;
      assert.deepEqual(calls.map(call => Object.keys(call.patch)), [[list], ["theme"]]);
      assert.equal(elements[toggle].checked, false);
      assert.equal(elements["save-status"].dataset.state, "error");
    }
  });

  test(list + " rejects activation on invalid input, translates the error and keeps disabling available", async () => {
    const {elements, input, change, calls, refresh, translate} = await options();
    refresh({[list]: ["previous.example"]});
    input(list, "site.example\n\napp.example https://wrong.example");
    await change(list);
    input(toggle, true);
    await change(toggle);
    assert.equal(elements[toggle].checked, false);
    assert.equal(calls.length, 0);
    refresh({language: "fr", [toggle]: true});
    assert.equal(elements[list + "-error"].textContent, translate("fr", "invalidHost", {line: 3}));
    input(toggle, false);
    await change(toggle);
    assert.deepEqual(calls.map(call => call.patch), [{[toggle]: false}]);
    assert.ok(!Object.hasOwn(calls[0], "previousList"));
    assert.ok(elements[list].value.endsWith("wrong.example"));
  });

  test(list + " activates only the normalized list after a successful delayed save", async () => {
    const gate = Promise.withResolvers();
    const {input, change, calls, elements, refresh} = await options({beforeWrite: () => gate.promise});
    refresh({[list]: ["previous.example"]});
    input(list, " ".repeat(8400) + "APP.example    API.test  ");
    const save = change(list);
    input(toggle, true);
    change(toggle);
    gate.resolve();
    await save;
    const canonical = ["app.example api.test"];
    assert.deepEqual(calls.map(call => call.patch), [{[list]: canonical}, {[toggle]: true}]);
    assert.deepEqual(calls[1].previousList, canonical);
    assert.equal(elements[toggle].checked, true);
    assert.equal(elements[list].value, canonical[0]);
  });
}

test("outbound state reflects committed profiles and warns about broad parent destinations on label boundaries", async () => {
  const {elements, input, change, refresh, translate, backup, defaults} = await options();
  const status = elements["outbound-status"];
  assert.equal(status.textContent, "");
  refresh({enabled: true, restrictOutbound: true});
  assert.equal(status.textContent, translate("en", "outboundEmpty"));
  assert.equal(status.dataset.warning, "true");
  input("outboundProfiles", "unrelated.test myexample.test example.test\n\nApp.TEAM.example TEAM.example");
  assert.equal(status.textContent, translate("en", "outboundEmpty"));
  await change("outboundProfiles");
  assert.equal(status.textContent, translate("en", "outboundParent", {line: 2}));
  refresh({language: "fr"});
  assert.equal(status.textContent, translate("fr", "outboundParent", {line: 2}));
  refresh({outboundProfiles: ["a.test example.test myexample.test"]});
  assert.equal(status.textContent, translate("fr", "outboundSaved", {count: 1}));
  assert.equal(status.dataset.warning, "false");
  refresh({enabled: false});
  assert.ok(status.textContent.includes(translate("fr", "statusOff")));
  backup.restored({settings: defaults()});
  assert.equal(status.textContent, "");
});
