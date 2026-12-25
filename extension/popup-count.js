"use strict";

globalThis.NetwardenPopupCount = (() => {
  const row = document.getElementById("block-count-row");
  const label = document.getElementById("block-count");
  let windowId;
  let tabId;
  let enabled;
  let activationPending = false;
  let available = false;
  let sequence = 0;
  let latestCount;
  let lastBatch;

  function display(count) {
    const valid = Number.isInteger(count) && count >= 0;
    const text = valid ? (count > 9999 ? "9999+" : String(count)) : "";
    if (label.textContent !== text) label.textContent = text;
    row.hidden = !valid;
  }

  async function read(id, retry = true) {
    const snapshot = ++sequence;
    tabId = id;
    latestCount = 0;
    lastBatch = 0;
    available = false;
    display(null);
    if (!Number.isInteger(id) || id < 0) return;
    if (enabled === false) return display(0);
    try {
      const result = await chrome.runtime.sendMessage({ type: "getBlockCount", tabId: id });
      if (sequence !== snapshot) return;
      available = result?.ok && Number.isInteger(result.count) && result.count >= 0;
      if (available) {
        // A session batch may be older than the live reply, or vice versa.
        latestCount = Math.max(latestCount, result.count);
        display(latestCount);
      }
    } catch {
      // Retry a lost reply once, never a denial or a different tab.
      if (retry && snapshot === sequence) await read(id, false);
    }
  }

  chrome.tabs.onActivated.addListener(info => {
    if (windowId === undefined) activationPending = true;
    else if (info.windowId === windowId && info.tabId !== tabId) void read(info.tabId);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "session" || tabId === undefined || enabled === false) return;
    const change = changes["badge." + tabId];
    if (!change) return;
    if (Number.isInteger(change.newValue) && change.newValue > 0) {
      // Two session batches arriving in reverse order can straddle a reset.
      // A single batch behind a live reply is normal and needs no extra read.
      if (change.newValue < lastBatch) return void read(tabId);
      lastBatch = change.newValue;
      if (change.newValue <= latestCount) return;
      latestCount = change.newValue;
      if (available) display(latestCount);
    } else {
      void read(tabId);
    }
  });

  chrome.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
    if (!tab) return;
    windowId = tab.windowId;
    if (activationPending) {
      const snapshot = sequence;
      [tab] = await chrome.tabs.query({active: true, windowId});
      if (snapshot !== sequence || tab?.windowId !== windowId) return;
    }
    void read(tab.id);
  }).catch(() => { /* The active tab may have closed with the popup. */ });

  // Disabling before the first flush can remove a key that never existed.
  function setEnabled(active) {
    const previous = enabled;
    enabled = active;
    if (tabId !== undefined && previous !== active && (!active || previous === false)) void read(tabId);
  }

  return Object.freeze({setEnabled});
})();
