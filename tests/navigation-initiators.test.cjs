"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const settings = {enabled: true, mode: "external"};

for (const incognito of [false, true]) {
  test("a full " + (incognito ? "private" : "regular") + " registration set retains live frames and reclaims retired references", async () => {
    const tabs = [{id: 1, incognito}, {id: 2, incognito}];
    const context = vm.createContext({chrome: {tabs: {query: async () => tabs, get: async id => tabs.find(t => t.id === id)}}});
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/navigation-initiators.js"), "utf8"), context);
    const api = context.NetwardenNavigationInitiators;
    const hosts = Array.from({length: 4096}, (_, i) => "suffix" + i);
    let state = {regular: incognito ? [] : hosts, privateTabs: incognito ? {1: hosts, 2: []} : {},
      frames: {1: {0: hosts[0], 1: hosts[0]}}};
    state = await api.restore(settings, state);
    const change = (tabId, frameId, initiator) => api.update(state, settings,
      {tabId, frameId, incognito, initiator, documentId: "fixture-document"});
    const has = host => (incognito ? Object.values(state.privateTabs).flat() : state.regular).includes(host);
    state = await change(2, 0, "fresh-intranet");
    assert.ok(has(hosts[0]));
    assert.equal(has("fresh-intranet"), false);
    state = await change(1, 0, hosts[1]);
    assert.ok(has(hosts[0]), "The other frame still owns this suffix");
    state = await change(1, 1, "replacement");
    assert.equal(has(hosts[0]), false);
    assert.ok(has("replacement"), "Replacing the last owner must release its slot");
    state = await api.update(state, settings, {tabId: 1, closed: true});
    assert.equal(has("replacement"), false);
    state = await change(2, 0, "fresh-intranet");
    assert.ok(has("fresh-intranet"));
    tabs.pop();
    state = await api.restore(settings, state);
    assert.equal(has("fresh-intranet"), false, "A worker wake must reclaim a tab that closed");
  });
}

test("older session registrations migrate to the fixed baseline while private-only hosts stay private", async () => {
  const tabs = [{id: 5, incognito: false}, {id: 7, incognito: true}];
  const context = vm.createContext({chrome: {tabs: {query: async () => tabs}}});
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/navigation-initiators.js"), "utf8"), context);
  const api = context.NetwardenNavigationInitiators;
  const previous = {regular: ["com", "255", "work-intranet"], privateTabs: {7: ["org", "private-intranet"]},
    frames: {5: {0: "com", 1: "work-intranet"}, 7: {0: "org", 1: "private-intranet"}}};
  const state = await api.restore(settings, previous);
  assert.deepEqual(structuredClone(state), {regular: ["work-intranet"], privateTabs: {7: ["private-intranet"]},
    frames: {5: {1: "work-intranet"}, 7: {1: "private-intranet"}}});
  for (const mode of ["all", "external"]) {
    const rules = [];
    api.addRules(rules, mode, state);
    const [regular, scoped] = rules;
    const hosts = regular.condition.initiatorDomains;
    assert.equal(new Set(hosts).size, hosts.length);
    assert.ok(["com", "org", "arpa", "xn--p1ai", "test", "0", "255", "work-intranet"].every(h => hosts.includes(h)));
    assert.ok(!hosts.includes("private-intranet"));
    assert.deepEqual(structuredClone(scoped.condition.tabIds), [7]);
    assert.deepEqual(structuredClone(scoped.condition.initiatorDomains), ["private-intranet"]);
    assert.equal(regular.condition.domainType, mode === "external" ? "thirdParty" : undefined);
    const same = [];
    api.addRules(same, mode, state);
    assert.equal(same[0], regular);
  }
  const changed = await api.update(state, settings, {tabId: 5, frameId: 1, documentId: "current", initiator: "com"});
  assert.deepEqual(structuredClone(changed.regular), []);
  const listed = [];
  api.addRules(listed, "listed", changed);
  assert.equal(listed.length, 0);
});
