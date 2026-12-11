"use strict";

(() => {
  const ui = NetwardenUI;
  const card = document.getElementById("status-card");
  const heading = document.getElementById("status-title");
  const description = document.getElementById("status-description");
  const feedback = document.getElementById("feedback");
  const enable = document.getElementById("enable");
  const disable = document.getElementById("disable");
  const modeNames = { external: "modeExternal", all: "modeAll", listed: "modeListed" };
  let language = "auto";
  let busy = false;

  function display(settings) {
    language = settings.language;
    ui.setTheme(settings.theme);
    ui.localize(language);
    const translate = (key) => NetwardenI18n.t(language, key);
    card.dataset.enabled = String(settings.enabled);
    heading.textContent = translate(settings.enabled ? "statusOn" : "statusOff");
    description.textContent = translate(settings.enabled ? "activeDescription" : "inactiveDescription");
    document.getElementById("active-mode").textContent = translate(modeNames[settings.mode]);
    enable.disabled = busy || settings.enabled;
    disable.disabled = busy || !settings.enabled;
    enable.setAttribute("aria-pressed", String(settings.enabled));
    disable.setAttribute("aria-pressed", String(!settings.enabled));
  }

  function showError() {
    feedback.textContent = NetwardenI18n.t(language, "updateError");
  }

  async function selectedTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!Number.isInteger(tab?.id) || tab.id < 0 || tab.pendingUrl || !/^https?:\/\//.test(tab.url)) return;
    return { tabId: tab.id, windowId: tab.windowId, url: tab.url };
  }

  async function setEnabled(enabled) {
    if (busy) return;
    busy = true;
    enable.disabled = disable.disabled = true;
    feedback.textContent = "";
    try {
      const target = await selectedTab().catch(() => undefined);
      const settings = await ui.send({ type: "setPopupProtection", enabled, target });
      busy = false;
      display(settings);
    } catch {
      busy = false;
      await refresh();
      showError();
    }
  }

  async function refresh() {
    try {
      display(await ui.send({ type: "getSettings" }));
    } catch {
      heading.textContent = NetwardenI18n.t(language, "unavailable");
      description.textContent = NetwardenI18n.t(language, "loadError");
      enable.disabled = disable.disabled = true;
    }
  }

  ui.localize(language);
  enable.addEventListener("click", () => setEnabled(true));
  disable.addEventListener("click", () => setEnabled(false));
  document.getElementById("open-settings").addEventListener("click", () =>
    chrome.runtime.openOptionsPage().catch(showError)
  );
  (globalThis.NetwardenStorageChanges || chrome.storage.onChanged).addListener((changes, area) => {
    if (area === "local" && changes.settings && !busy) void refresh();
  });
  void refresh();
})();
