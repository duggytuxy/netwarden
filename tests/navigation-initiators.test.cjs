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
    state = await change(2, 0, "new");
    assert.ok(has(hosts[0]));
    assert.equal(has("new"), false);
    state = await change(1, 0, hosts[1]);
    assert.ok(has(hosts[0]), "The other frame still owns this suffix");
    state = await change(1, 1, "replacement");
    assert.equal(has(hosts[0]), false);
    assert.ok(has("replacement"), "Replacing the last owner must release its slot");
    state = await api.update(state, settings, {tabId: 1, closed: true});
    assert.equal(has("replacement"), false);
    state = await change(2, 0, "new");
    assert.ok(has("new"));
    tabs.pop();
    state = await api.restore(settings, state);
    assert.equal(has("new"), false, "A worker wake must reclaim a tab that closed");
  });
}
