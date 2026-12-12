"use strict";

(() => {
  const ui = NetwardenUI;
  const card = document.getElementById("status-card");
  const heading = document.getElementById("status-title");
  const description = document.getElementById("status-description");
  const feedback = document.getElementById("feedback");
  const enable = document.getElementById("enable");
  const disable = document.getElementById("disable");
  const globalToggle = document.getElementById("global-toggle");
  const actions = document.getElementById("primary-actions");
  const scope = document.getElementById("scope");
  const policy = NetwardenPolicy;
  let target, current, pause;
  let version = 0;
  const modeNames = { external: "modeExternal", all: "modeAll", listed: "modeListed" };
  let language = "auto";
  let busy = false;

  function display(settings) {
    language = settings.language;
    ui.setTheme(settings.theme);
    ui.localize(language);
    const translate = (key) => NetwardenI18n.t(language, key);
    current = settings;
    const site = settings.enabled && target;
    pause = site && policy.pausedSite(settings, site.host);
    const active = settings.enabled && !pause;
    const blocked = site && policy.evaluate(settings, site.url, site.url).reason === "blocklist";
    const locked = site && (site.incognito || blocked);
    scope.textContent = site ? site.host : translate("globalScope");
    scope.title = scope.textContent;
    card.dataset.enabled = String(active);
    heading.textContent = translate(pause ? "sitePauseTitle" : active ? "statusOn" : "statusOff");
    let help = active ? "activeDescription" : "inactiveDescription";
    if (site) help = site.incognito ? "sitePrivate" : blocked ? "siteBlocked" : pause ? "sitePaused" : "siteActive";
    description.textContent = pause && pause !== site.host && !locked ?
      NetwardenI18n.t(language, "siteResumeParent", {host: pause}) : translate(help);
    // A real toolbar panel has only an explicitly global command when
    // the browser does not expose a manageable web page.
    const standalone = target === null;
    globalToggle.hidden = standalone;
    globalToggle.disabled = busy || standalone;
    globalToggle.textContent = translate(settings.enabled ? "globalDisable" : "globalEnable");
    actions.hidden = !standalone && !site;
    document.getElementById("active-mode").textContent = translate(modeNames[settings.mode]);
    enable.disabled = busy || locked || active;
    disable.disabled = busy || locked || !active;
    enable.setAttribute("aria-pressed", String(active));
    disable.setAttribute("aria-pressed", String(!active));
  }

  function showError(error) {
    const known = ["siteChanged", "sitePrivate", "siteBlocked", "siteFull", "ruleLimit"];
    feedback.textContent = NetwardenI18n.t(language, known.includes(error?.message) ? error.message : "updateError");
  }

  async function selectedTab() {
    // When the controls open as a page, they never manage a different tab.
    if (await chrome.tabs.getCurrent()) return null;
    const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    if (!Number.isInteger(tab?.id) || tab.id < 0 || !/^https?:\/\//.test(tab.url)) return;
    const host = policy.normalizeHost(new URL(tab.url).hostname);
    if (!host || tab.pendingUrl) throw new Error("siteChanged");
    return {tabId: tab.id, windowId: tab.windowId, url: tab.url, host, incognito: tab.incognito !== false};
  }

  async function setEnabled(enabled, global = false) {
    if (busy || !current) return;
    const site = !global && target;
    if (!global && target !== null && (!site || !current.enabled)) return;
    busy = true;
    version++;
    enable.disabled = disable.disabled = globalToggle.disabled = true;
    feedback.textContent = "";
    try {
      const next = await ui.send(site ?
        {type: "setSiteProtection", enabled, target, expectedPause: pause || null} :
        {type: "setPopupProtection", enabled, target});
      busy = false;
      display(next);
    } catch (error) {
      busy = false;
      await refresh();
      showError(error);
    }
  }

  async function refresh() {
    const stamp = ++version;
    try {
      const [settings, tab] = await Promise.all([ui.send({type: "getSettings"}), selectedTab()]);
      if (stamp !== version) return;
      target = tab;
      display(settings);
    } catch {
      if (stamp !== version) return;
      current = undefined;
      globalToggle.disabled = true;
      heading.textContent = NetwardenI18n.t(language, "unavailable");
      description.textContent = NetwardenI18n.t(language, "loadError");
      enable.disabled = disable.disabled = true;
    }
  }

  ui.localize(language);
  globalToggle.addEventListener("click", () => setEnabled(!current?.enabled, true));
  enable.addEventListener("click", () => setEnabled(true));
  disable.addEventListener("click", () => setEnabled(false));
  document.getElementById("open-settings").addEventListener("click", async () => {
    try {
      await chrome.runtime.openOptionsPage();
      // Firefox for Android can leave its panel covering the new settings tab.
      if (globalThis.NetwardenFirefox && !await chrome.tabs.getCurrent()) window.close();
    } catch (error) {
      showError(error);
    }
  });
  (globalThis.NetwardenStorageChanges || chrome.storage.onChanged).addListener((changes, area) => {
    if (area === "local" && changes.settings && !busy) void refresh();
  });
  void refresh();
})();
