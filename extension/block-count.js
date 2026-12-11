"use strict";

globalThis.NetwardenBlockCount = (() => {
  const overflow = 1001;
  const prefix = "badge.";
  const retryDelays = [300, 1200, 4800];
  const values = new Map();
  const displayed = new Map();
  const dirty = new Set();
  const privateTabs = new Map();
  let timer;
  let retries = 0;
  let enabled;
  let language;

  function key(tabId) { return prefix + tabId; }

  async function get(tabId) {
    if (!values.has(tabId)) {
      const field = key(tabId);
      const n = (await chrome.storage.session.get(field))[field];
      values.set(tabId, Number.isInteger(n) && n > 0 ? Math.min(n, overflow) : 0);
    }
    return values.get(tabId);
  }

  async function paint(tabId, count, preference = language, checkBrowser = false) {
    const total = count > 1000 ? "1000+" : count ? String(count) : "";
    // Five standard-width characters clip the plus in Chromium's native badge.
    const text = count > 1000 ? "¹⁰⁰⁰⁺" : total;
    const title = total ? "NETwarden\n" + NetwardenI18n.t(preference, "blockedTab") + " (" + total + ")" : "NETwarden";
    try {
      let previous = displayed.get(tabId);
      if (checkBrowser) {
        const [text, title] = await Promise.all([
          chrome.action.getBadgeText({tabId}), chrome.action.getTitle({tabId})
        ]);
        previous = {text, title};
      }
      const updates = [];
      if (previous?.text !== text) updates.push(chrome.action.setBadgeText({tabId, text}));
      if (previous?.title !== title) updates.push(chrome.action.setTitle({tabId, title}));
      if (updates.length) await Promise.all(updates);
      displayed.set(tabId, {text, title});
    } catch {
      displayed.delete(tabId); // A tab can close while its toolbar state is being read.
    }
  }

  function schedule(enqueue, delay) {
    if (timer !== undefined || !dirty.size) return;
    timer = setTimeout(() => enqueue(() => flush(enqueue)).catch(() => {}), delay);
  }

  async function flush(enqueue) {
    timer = undefined;
    if (!dirty.size) {
      retries = 0;
      return;
    }
    const snapshot = Array.from(dirty, id => [id, values.get(id)]);
    const update = Object.fromEntries(snapshot.map(([id, n]) => [key(id), n]));
    try {
      await chrome.storage.session.set(update);
      for (const [id, n] of snapshot) {
        if (values.get(id) === n) dirty.delete(id);
      }
      retries = 0;
    } catch {
      // Keep every unsaved count. After the last retry, fresh tab activity can retry it.
      if (retries < retryDelays.length) schedule(enqueue, retryDelays[retries++]);
      else retries = 0;
    } finally {
      await Promise.all(snapshot.map(([id, n]) => paint(id, n)));
    }
  }

  // The worker serializes all mutations. Bursts of pixels update the toolbar and
  // session storage together, at most once per batch.
  async function increment(tabId, enqueue, amount = 1) {
    if (!enabled) return;
    const count = await get(tabId);
    if (count < overflow) {
      values.set(tabId, Math.min(overflow, count + amount));
      dirty.add(tabId);
    }
    schedule(enqueue, 80);
  }

  async function forget(tabId) {
    privateTabs.delete(tabId);
    dirty.delete(tabId);
    values.delete(tabId);
    displayed.delete(tabId);
    await chrome.storage.session.remove(key(tabId));
  }

  async function restore(tabId) {
    if (enabled === false) return;
    const n = await get(tabId);
    if (n) await paint(tabId, n, language, true);
  }

  async function isPrivate(tabId) {
    if (!privateTabs.has(tabId)) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) return true;
      privateTabs.set(tabId, tab.incognito !== false);
    }
    return privateTabs.get(tabId);
  }

  async function countedTabs() {
    const tabs = await chrome.tabs.query({});
    const saved = tabs.length ? await chrome.storage.session.get(tabs.map(tab => key(tab.id))) : {};
    return tabs.map(({id}) => [id, values.get(id) ?? saved[key(id)]])
      .filter(([, n]) => Number.isInteger(n) && n > 0);
  }

  // These browser-wide settings outlive the worker. Apply them at browser
  // startup or installation, so waking for navigation never restyles other tabs.
  async function initializeToolbar() {
    await Promise.all([
      chrome.declarativeNetRequest.setExtensionActionOptions?.({displayActionCountAsBadgeText: false}),
      chrome.action.setBadgeBackgroundColor({color: "#155343"}),
      chrome.action.setBadgeTextColor({color: "#FFFFFF"})
    ]);
  }

  async function configure(active, preference = "auto") {
    const toggled = enabled !== active;
    if (!toggled && language === preference) return;
    if (!active && toggled) {
      clearTimeout(timer);
      timer = undefined;
      retries = 0;
      const changed = await countedTabs();
      if (changed.length) await chrome.storage.session.remove(changed.map(([id]) => key(id)));
      await Promise.all(changed.map(([id]) => paint(id, 0)));
      dirty.clear();
      values.clear();
      displayed.clear();
      privateTabs.clear();
    } else if (active && language !== preference) {
      const changed = await countedTabs();
      await Promise.all(changed.map(([id, n]) => paint(id, n, preference, enabled === undefined)));
    }
    language = preference;
    enabled = active;
  }

  return Object.freeze({ initializeToolbar, configure, increment, get, restore, forget, isPrivate });
})();
