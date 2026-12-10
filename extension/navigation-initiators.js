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

  const referenceLimit = 8192;
  const validId = id => /^(0|[1-9][0-9]*)$/.test(id) && Number.isSafeInteger(Number(id));

  function withFrames(state, frames) {
    if (Object.keys(frames).length) return {...state, frames};
    return compact(state.regular, state.privateTabs);
  }

  function owners(state, tabId) {
    if (Object.hasOwn(state.privateTabs, tabId)) return [state.frames?.[tabId] || {}];
    return Object.entries(state.frames || {}).filter(([id]) => !Object.hasOwn(state.privateTabs, id)).map(([, group]) => group);
  }

  function release(state, tabId, frameId) {
    const group = state.frames?.[tabId];
    if (!group || (frameId !== undefined && !Object.hasOwn(group, frameId))) return state;
    const detached = new Set(frameId === undefined ? Object.values(group) : [group[frameId]]);
    const frames = {...state.frames};
    const remaining = {...group};
    if (frameId !== undefined) delete remaining[frameId];
    if (frameId === undefined || !Object.keys(remaining).length) delete frames[tabId];
    else frames[tabId] = remaining;
    const next = {...state, frames};
    for (const other of owners(next, tabId)) {
      for (const host of Object.values(other)) detached.delete(host);
    }
    if (detached.size) {
      if (Object.hasOwn(state.privateTabs, tabId)) {
        next.privateTabs = {...state.privateTabs, [tabId]: state.privateTabs[tabId].filter(host => !detached.has(host))};
      } else next.regular = state.regular.filter(host => !detached.has(host));
    }
    return withFrames(next, frames);
  }

  async function restore(settings, saved) {
    if (!needed(settings) || !saved) return empty;
    const validHosts = hosts => Array.isArray(hosts) && hosts.length <= limit &&
      hosts.every(host => typeof host === "string" && host.length > 0 && host.length <= 253);
    if (!validHosts(saved.regular) || !saved.privateTabs || typeof saved.privateTabs !== "object" ||
        Array.isArray(saved.privateTabs)) return empty;
    let privateCount = 0;
    for (const [tabId, hosts] of Object.entries(saved.privateTabs)) {
      if (!validId(tabId) || !validHosts(hosts) || (privateCount += hosts.length) > limit) return empty;
    }
    let count = 0;
    let state = {regular: saved.regular, privateTabs: saved.privateTabs};
    if (saved.frames && typeof saved.frames === "object" && !Array.isArray(saved.frames)) {
      const valid = Object.entries(saved.frames).every(([tabId, group]) => validId(tabId) && group &&
        typeof group === "object" && !Array.isArray(group) && Object.entries(group).every(([frame, host]) =>
          ++count <= referenceLimit && validId(frame) && (saved.privateTabs[tabId] || saved.regular).includes(host)));
      if (valid) state.frames = saved.frames;
    }
    if (!Object.keys(saved.privateTabs).length && !state.frames) return compact(state.regular, saved.privateTabs);
    const tabs = await chrome.tabs.query({});
    const live = new Set(tabs.map(tab => String(tab.id)));
    for (const id of Object.keys(state.frames || {})) {
      if (!live.has(id)) state = release(state, id);
    }
    const active = Object.fromEntries(tabs.filter(tab => tab.incognito && Number.isInteger(tab.id))
      .map(tab => [tab.id, state.privateTabs[tab.id] || []]));
    return withFrames(compact(state.regular, active), state.frames || {});
  }

  function recordFrame(state, source, covered, alreadyOwned) {
    if (!source.documentId || !Number.isInteger(source.frameId) || source.frameId < 0 ||
        !Number.isInteger(source.tabId) || source.tabId < 0) return state;
    // A pre-upgrade suffix with unknown owners remains pinned for this session.
    if (covered && !alreadyOwned) return state;
    const frames = state.frames || {};
    const count = Object.values(frames).reduce((sum, group) => sum + Object.keys(group).length, 0);
    if (count < referenceLimit) return {...state, frames: {...frames,
      [source.tabId]: {...frames[source.tabId], [source.frameId]: source.initiator}}};
    // At the metadata limit, pin this suffix conservatively. Never remove its
    // native protection while an unrecorded frame might still be using it.
    if (!alreadyOwned) return state;
    const next = {};
    for (const [id, group] of Object.entries(frames)) {
      const sameScope = source.incognito ? id === String(source.tabId) : !Object.hasOwn(state.privateTabs, id);
      const kept = sameScope ? Object.fromEntries(Object.entries(group).filter(([, host]) => host !== source.initiator)) : group;
      if (Object.keys(kept).length) next[id] = kept;
    }
    return withFrames(state, next);
  }

  async function update(previous, settings, source) {
    if (!needed(settings)) return empty;
    if (!source) return previous;
    const {initiator, incognito, tabId, frameId} = source;
    if (source.closed) {
      const next = release(previous, tabId);
      if (!Object.hasOwn(next.privateTabs, tabId)) return next;
      const active = {...next.privateTabs};
      delete active[tabId];
      return withFrames(compact(next.regular, active), next.frames || {});
    }
    if (!initiator) {
      if (!incognito || !source.created || !Object.keys(previous.privateTabs).length ||
          Object.hasOwn(previous.privateTabs, tabId)) return previous;
      return {...previous, privateTabs: {...previous.privateTabs, [tabId]: []}};
    }
    const old = previous.frames?.[tabId]?.[frameId];
    if (source.documentId && old === initiator) return previous;
    let next = source.documentId && old ? release(previous, tabId, frameId) : previous;
    const covered = (incognito ? next.privateTabs[tabId] : next.regular)?.includes(initiator);
    const alreadyOwned = covered && owners(next, tabId).some(group => Object.values(group).includes(initiator));
    if (!covered) {
      if (!incognito) {
        if (next.regular.length >= limit) return next;
        next = {...next, regular: [...next.regular, initiator]};
      } else {
        if (!Number.isInteger(tabId) || tabId < 0) return next;
        const active = Object.keys(next.privateTabs).length ? next.privateTabs : await livePrivateTabs({});
        if (!Object.hasOwn(active, tabId) && !(await chrome.tabs.get(tabId).catch(() => undefined))?.incognito) return next;
        if (Object.values(active).reduce((count, hosts) => count + hosts.length, 0) >= limit) return next;
        next = {...next, privateTabs: {...active, [tabId]: [...(active[tabId] || []), initiator]}};
      }
    }
    return recordFrame(next, source, covered, alreadyOwned);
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
