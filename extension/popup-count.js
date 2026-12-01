"use strict";

(() => {
  const row = document.getElementById("block-count-row");
  const label = document.getElementById("block-count");
  let windowId;
  let tabId;
  let available = false;
  let sequence = 0;
  let latestCount;

  function display(count) {
    const valid = Number.isInteger(count) && count >= 0;
    label.textContent = valid ? (count > 1000 ? "1000+" : String(count)) : "";
    row.hidden = !valid;
  }

  async function read(id) {
    const snapshot = ++sequence;
    tabId = id;
    latestCount = undefined;
    available = false;
    display(null);
    if (!Number.isInteger(id) || id < 0) return;
    try {
      const result = await chrome.runtime.sendMessage({ type: "getBlockCount", tabId: id });
      if (sequence !== snapshot) return;
      available = result?.ok && Number.isInteger(result.count) && result.count >= 0;
      display(available ? latestCount ?? result.count : null);
    } catch {
      // Keep the row hidden when this browser cannot report a count.
    }
  }

  chrome.tabs.onActivated.addListener(info => {
    if (info.windowId === windowId && info.tabId !== tabId) void read(info.tabId);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "session" || tabId === undefined) return;
    const change = changes["badge." + tabId];
    if (!change) return;
    if (Number.isInteger(change.newValue) && change.newValue >= 0) {
      latestCount = change.newValue;
      if (available) display(latestCount);
    } else {
      void read(tabId);
    }
  });

  chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
    if (!tab) return;
    windowId = tab.windowId;
    void read(tab.id);
  }).catch(() => { /* The active tab may have closed with the popup. */ });
})();
