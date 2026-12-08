"use strict";

globalThis.NetwardenNavigationInitiators = (() => {
  const empty = {regular: [], privateTabs: {}};
  const limit = 4096;

  function needed(settings) {
    return settings.enabled && settings.mode !== "listed";
  }

  function compact(regular, privateTabs) {
    if (!Object.values(privateTabs).some(hosts => hosts.length)) privateTabs = empty.privateTabs;
    return !regular.length && privateTabs === empty.privateTabs ? empty : {regular, privateTabs};
  }

  async function livePrivateTabs(saved) {
    const tabs = await chrome.tabs.query({});
    return Object.fromEntries(tabs.filter(tab => tab.incognito && Number.isInteger(tab.id) && tab.id >= 0)
      .map(tab => [tab.id, saved[tab.id] || []]));
  }

  async function restore(settings, saved) {
    if (!needed(settings) || !saved) return empty;
    const validHosts = hosts => Array.isArray(hosts) && hosts.length <= limit &&
      hosts.every(host => typeof host === "string" && host.length > 0 && host.length <= 253);
    if (!validHosts(saved.regular) || !saved.privateTabs || typeof saved.privateTabs !== "object" ||
        Array.isArray(saved.privateTabs)) return empty;
    let privateCount = 0;
    for (const [tabId, hosts] of Object.entries(saved.privateTabs)) {
      if (!/^(0|[1-9][0-9]*)$/.test(tabId) || !validHosts(hosts) || (privateCount += hosts.length) > limit) return empty;
    }
    if (!Object.keys(saved.privateTabs).length) return saved.regular.length ? saved : empty;
    return compact(saved.regular, await livePrivateTabs(saved.privateTabs));
  }

  async function update(previous, settings, source) {
    if (!needed(settings)) return empty;
    if (!source) return previous;
    const {regular, privateTabs} = previous;
    const {initiator, incognito, tabId} = source;
    if (source.closed) {
      if (!Object.hasOwn(privateTabs, tabId)) return previous;
      const active = {...privateTabs};
      delete active[tabId];
      return compact(regular, active);
    }
    if (!incognito) {
      if (!initiator || regular.includes(initiator)) return previous;
      return {regular: [...regular.slice(1 - limit), initiator], privateTabs};
    }
    if (!Number.isInteger(tabId) || tabId < 0) return previous;
    if (!initiator) {
      // Include new private target tabs even before they register an initiating document.
      if (!source.created || !Object.keys(privateTabs).length || Object.hasOwn(privateTabs, tabId)) return previous;
      return {regular, privateTabs: {...privateTabs, [tabId]: []}};
    }
    if (privateTabs[tabId]?.includes(initiator)) return previous;
    // On the first private registration, include existing private target tabs as well.
    const active = Object.keys(privateTabs).length ? {...privateTabs} : await livePrivateTabs({});
    if (!Object.hasOwn(active, tabId)) {
      // A late document message must never recreate a closed tab's private registration.
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      if (!tab?.incognito) return previous;
    }
    // Keep at most one bounded set of private registrations across all tabs.
    const groups = Object.values(active);
    if (groups.reduce((count, hosts) => count + hosts.length, 0) >= limit) {
      const oldest = Object.keys(active).find(id => active[id].length);
      active[oldest] = active[oldest].slice(1);
    }
    active[tabId] = [...(active[tabId] || []), initiator];
    return {regular, privateTabs: active};
  }

  function addRules(rules, mode, {regular, privateTabs}) {
    if (mode === "listed") return;
    const base = {resourceTypes: ["main_frame"], regexFilter: "^https?://"};
    if (mode === "external") base.domainType = "thirdParty";
    if (regular.length) rules.push({id: 1, priority: 1, action: {type: "block"},
      condition: {...base, initiatorDomains: regular}});
    const tabIds = Object.keys(privateTabs).map(Number);
    if (tabIds.length) {
      const hosts = [...new Set(Object.values(privateTabs).flat())];
      if (hosts.length) rules.push({id: 7, priority: 1, action: {type: "block"},
        condition: {...base, initiatorDomains: hosts, tabIds}});
    }
  }

  return Object.freeze({empty, needed, restore, update, addRules});
})();
