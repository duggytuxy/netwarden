"use strict";

globalThis.NetwardenBlockCount = (() => {
  const overflow = 10_000;
  const batchMs = 80;
  const prefix = "badge.";
  const retryDelays = [300, 1200, 4800];
  const values = new Map();
  const displayed = new Map();
  const dirty = new Map();
  const privateTabs = new Map();
  let timer;
  let retries = 0;
  let enabled;
  let language;
  let resetPending = false;

  function key(tabId) { return prefix + tabId; }

  // Retry a transient read once. Never replace an unread total with zero.
  function readSession(fields) {
    return chrome.storage.session.get(fields).catch(() => chrome.storage.session.get(fields));
  }

  async function get(tabId) {
    if (enabled === false) return 0;
    if (!values.has(tabId)) {
      const field = key(tabId);
      const n = (await readSession(field))[field];
      values.set(tabId, Number.isInteger(n) && n > 0 ? Math.min(n, overflow) : 0);
    }
    return values.get(tabId);
  }

  async function paint(tabId, count, {preference = language, checkBrowser = false, batchAt} = {}) {
    const total = count >= overflow ? "9999+" : count ? String(count) : "";
    // Firefox can clip a fourth digit. Chromium can clip the trailing plus.
    let text = total;
    if (count >= overflow) text = "⁹⁹⁹⁹⁺";
    else if (count >= 1000 && globalThis.NetwardenFirefox) {
      text = total.replace(/[0-9]/g, digit => "⁰¹²³⁴⁵⁶⁷⁸⁹"[digit]);
    }
    const title = total ? "NETwarden\n" + NetwardenI18n.t(preference, "blockedTab") + " (" + total + ")" : "NETwarden";
    const updates = [];
    try {
      let previous = displayed.get(tabId);
      if (checkBrowser) {
        const [text, title] = await Promise.all([
          chrome.action.getBadgeText({tabId}), chrome.action.getTitle({tabId})
        ]);
        previous = {text, title};
      }
      if (previous?.text !== text) updates.push(chrome.action.setBadgeText({tabId, text}));
      if (previous?.title !== title) updates.push(chrome.action.setTitle({tabId, title}));
      if (updates.length) await Promise.all(updates);
      displayed.set(tabId, {text, title, count, batchAt});
    } catch {
      // One failed setter must not let a slower sibling outlive the next reset.
      if (updates.length) await Promise.allSettled(updates);
      displayed.delete(tabId); // A tab can close while its toolbar state is being read.
      // Saturated tabs receive no further paints. Check once and repair only
      // the missing property without scheduling another storage write.
      if (count >= overflow && !checkBrowser) await paint(tabId, count, {preference, checkBrowser: true});
    }
  }

  // Only a continuing burst in every pending tab can share a second window.
  // Stop at the earliest quiet tab's deadline, even when other tabs stay busy.
  function burstDelay(deadline) {
    const now = performance.now();
    for (const [id, last] of dirty) {
      const previous = displayed.get(id);
      const count = values.get(id);
      if (previous?.batchAt === undefined || now - previous.batchAt > 2 * batchMs ||
          count - previous.count < 4 || count >= overflow - 1) return 0;
      deadline = Math.min(deadline, last + batchMs);
    }
    return deadline - now;
  }

  function schedule(enqueue, delay, deadline = 0) {
    if (timer !== undefined || !dirty.size) return;
    const pending = {};
    timer = pending;
    pending.id = setTimeout(() => enqueue(() => flush(enqueue, pending, deadline)).catch(() => {}), delay);
  }

  function cancelBatch() {
    if (timer) clearTimeout(timer.id);
    timer = undefined;
    retries = 0;
  }

  async function flush(enqueue, pending, deadline) {
    // Disabling protection can invalidate an already queued callback.
    if (timer !== pending) return;
    timer = undefined;
    const wait = deadline && burstDelay(deadline);
    if (wait > 0) return schedule(enqueue, wait);
    const snapshot = Array.from(dirty.keys(), id => [id, values.get(id)]);
    const update = Object.fromEntries(snapshot.map(([id, n]) => [key(id), n]));
    // Retries, restores and language changes are not fresh traffic.
    const batch = retries ? {} : {batchAt: performance.now()};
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
      await Promise.all(snapshot.map(([id, n]) => paint(id, n, batch)));
    }
  }

  // The worker serializes all mutations. Bursts of pixels update the toolbar and
  // session storage together, at most once per batch.
  async function increment(tabId, enqueue, amount = 1) {
    if (!enabled) return;
    const count = values.get(tabId) ?? await get(tabId);
    if (count < overflow) {
      values.set(tabId, Math.min(overflow, count + amount));
      const now = performance.now();
      dirty.set(tabId, now);
      if (!timer) schedule(enqueue, batchMs, now + 2 * batchMs);
    } else if (!timer && dirty.size) {
      // An exhausted retry can leave the saturated value unsaved.
      schedule(enqueue, batchMs);
    }
  }

  async function forget(tabId) {
    privateTabs.delete(tabId);
    dirty.delete(tabId);
    if (!dirty.size) cancelBatch();
    values.delete(tabId);
    displayed.delete(tabId);
    await chrome.storage.session.remove(key(tabId));
  }

  async function restore(tabId) {
    if (enabled === false) return;
    const n = await get(tabId);
    if (n) await paint(tabId, n, {checkBrowser: true});
  }

  async function isPrivate(tabId, closed) {
    if (!privateTabs.has(tabId)) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab || closed?.()) return true;
      privateTabs.set(tabId, tab.incognito !== false);
    }
    return privateTabs.get(tabId);
  }

  async function countedTabs({reset = false} = {}) {
    const tabs = await chrome.tabs.query({}).catch(() => chrome.tabs.query({}));
    if (!tabs.length) return [];
    let saved;
    try {
      saved = await readSession(tabs.map(tab => key(tab.id)));
    } catch (error) {
      if (!reset) throw error;
      // At cold start the open tab IDs can be the only known badge keys.
      return tabs.map(({id}) => [id]);
    }
    return tabs.map(({id}) => {
      const current = values.get(id);
      // A zero can mask a failed removal. Only a reset may revisit that key.
      return [id, reset && current === 0 ? saved[key(id)] : current ?? saved[key(id)]];
    })
      .filter(([, n]) => Number.isInteger(n) && n > 0);
  }

  // These browser-wide settings outlive the worker. Apply them at browser
  // startup or installation, so waking for navigation never restyles other tabs.
  async function initializeToolbar() {
    await Promise.all([
      NetwardenBrowser.disableAutomaticBadge?.(),
      chrome.action.setBadgeBackgroundColor({color: "#155343"}),
      chrome.action.setBadgeTextColor({color: "#FFFFFF"})
    ]);
  }

  async function resetCounts() {
    cancelBatch();
    let ids;
    try {
      ids = (await countedTabs({reset: true})).map(([id]) => id);
      resetPending = false;
    } catch {
      // A failed browser query must not leave known badges on the toolbar.
      resetPending = true;
      ids = [...new Set([...displayed.keys(), ...values.keys()])];
    }
    dirty.clear();
    values.clear();
    privateTabs.clear();
    if (ids.length) {
      const keys = ids.map(key);
      // Retry here, never behind a later reactivation and its new counts.
      try {
        await chrome.storage.session.remove(keys).catch(() => chrome.storage.session.remove(keys));
      } catch {
        // A browser may refuse removal but still accept a zero for the next worker.
        for (const id of ids) values.set(id, 0);
        const zeros = Object.fromEntries(keys.map(field => [field, 0]));
        await chrome.storage.session.set(zeros).catch(() => {});
      }
      await Promise.all(ids.map(id => paint(id, 0)));
    }
    displayed.clear();
  }

  async function configure(active, preference = "auto") {
    const toggled = enabled !== active;
    if (!toggled && language === preference) return;
    // Retry an incomplete reset before accepting the next session's first block.
    if (toggled && (!active || resetPending)) await resetCounts();
    if (active && language !== preference) {
      // Toolbar discovery is best effort. Counting must resume independently.
      const changed = await countedTabs().catch(() => []);
      const options = {preference, checkBrowser: enabled === undefined};
      await Promise.all(changed.map(([id, n]) => paint(id, n, options)));
    }
    language = preference;
    enabled = active;
  }

  return Object.freeze({ initializeToolbar, configure, increment, get, restore, forget, isPrivate });
})();
