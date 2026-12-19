"use strict";

globalThis.NetwardenAutoBlocksPanel = (() => {
  const clear = document.getElementById("clear-auto-blocks");
  const region = document.getElementById("auto-blocks-region");
  const rows = document.getElementById("auto-blocks-rows");
  const status = document.getElementById("auto-blocks-status");
  const kindLabels = new Map([
    ["ad", "reasonAds"], ["ads", "reasonAds"], ["tracker", "reasonTrackers"], ["trackers", "reasonTrackers"],
    ["deceptive", "reasonDeceptive"], ["imported", "reasonFilterList"], ["list", "reasonFilterList"]
  ]);
  const pageSize = 50;
  const pages = document.getElementById("auto-blocks-pages");
  const previous = document.getElementById("auto-blocks-prev");
  const next = document.getElementById("auto-blocks-next");
  let offset = 0;
  let total = 0;
  let entries = [];
  let language = "auto";
  let message = "loading";
  let clearing = false;
  let revision = 0;
  let refreshTimer;
  let expiryTimer;

  function translate(key) {
    return NetwardenI18n.t(language, key);
  }

  let active = false;

  function render() {
    clearTimeout(expiryTimer);
    const now = Date.now();
    entries = entries.filter(entry => entry.expiresAt > now);
    const dates = new Intl.DateTimeFormat(NetwardenI18n.resolveLanguage(language), {
      dateStyle: "short", timeStyle: "short"
    });
    const data = entries.map(({ host, kind, expiresAt }) => {
      const row = document.createElement("tr");
      const domain = document.createElement("td");
      domain.textContent = host;
      domain.dir = "ltr";
      const reason = document.createElement("td");
      reason.textContent = translate(kindLabels.get(kind) || "reasonOther");
      const expiry = document.createElement("td");
      const time = document.createElement("time");
      time.dateTime = new Date(expiresAt).toISOString();
      time.textContent = dates.format(expiresAt);
      expiry.append(time);
      row.append(domain, reason, expiry);
      return row;
    });
    rows.replaceChildren(...data);
    region.hidden = !entries.length;
    clear.disabled = clearing || !total;
    pages.hidden = total <= pageSize;
    previous.disabled = clearing || offset === 0;
    next.disabled = clearing || offset + pageSize >= total;
    const label = message || (entries.length ? "" : "autoBlocksEmpty");
    status.textContent = label ? translate(label) : "";
    if (active && entries.length && !document.hidden) {
      // The worker returns a fixed expiry. Remove stale rows even if the page stays open.
      const firstExpiry = Math.min(...entries.map(entry => entry.expiresAt));
      expiryTimer = setTimeout(() => { render(); scheduleRefresh(); }, Math.min(2147483647, firstExpiry - now + 1));
    }
  }

  async function update(type, start = offset) {
    const current = ++revision;
    try {
      const response = await chrome.runtime.sendMessage({ type, offset: start });
      if (current !== revision) return;
      if (!response?.ok || !Array.isArray(response.entries)) throw new Error("Cache unavailable");
      offset = Number.isSafeInteger(response.offset) ? response.offset : 0;
      total = Number.isSafeInteger(response.total) ? response.total : response.entries.length;
      entries = response.entries.slice(0, pageSize).filter(entry =>
        typeof entry?.host === "string" && NetwardenPolicy.normalizeHost(entry.host) === entry.host &&
        Number.isFinite(entry.expiresAt) && entry.expiresAt <= 8640000000000000
      );
      message = type === "clearAutoBlocks" ? "autoBlocksCleared" : "";
    } catch {
      if (current === revision) message = "autoBlocksError";
    } finally {
      if (current === revision) render();
    }
  }

  function scheduleRefresh() {
    if (!active || document.hidden || refreshTimer !== undefined) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      if (!document.hidden && !clearing) void update("getAutoBlocks");
    }, 750);
  }

  clear.addEventListener("click", async () => {
    if (clearing) return;
    clearing = true;
    clear.disabled = true;
    clearTimeout(refreshTimer);
    refreshTimer = undefined;
    try {
      await update("clearAutoBlocks", 0);
    } finally {
      clearing = false;
      render();
    }
  });
  previous.addEventListener("click", () => update("getAutoBlocks", Math.max(0, offset - pageSize)));
  next.addEventListener("click", () => update("getAutoBlocks", offset + pageSize));
  (globalThis.NetwardenStorageChanges || chrome.storage.onChanged).addListener((changes, area) => {
    if (area === "local" && (Object.hasOwn(changes, "autoBlocks") ||
        Object.keys(changes).some(key => key.startsWith("autoBlockSlot.")))) scheduleRefresh();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      clearTimeout(expiryTimer);
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
    } else {
      scheduleRefresh();
    }
  });
  function start(enabled = true) {
    active = enabled;
    if (active) {
      if (!document.hidden) void update("getAutoBlocks");
    } else {
      revision++;
      clearTimeout(expiryTimer);
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
    }
  }

  function localize(preference) {
    language = preference;
    render();
  }

  return Object.freeze({ localize, start });
})();
