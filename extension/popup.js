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
  const openRecovery = document.getElementById("open-recovery");
  const offer = document.getElementById("default-lists-offer");
  const useDefaults = document.getElementById("use-default-lists");
  const actions = document.getElementById("primary-actions");
  const scope = document.getElementById("scope");
  const policy = NetwardenPolicy;
  const levels = {pause: disable, essential: document.getElementById("essential"),
    balanced: enable, enhanced: document.getElementById("enhanced")};
  const diagnose = document.getElementById("diagnose");
  const review = document.getElementById("review-block");
  let reviewToken;
  const controls = document.getElementById("controls");
  const report = document.getElementById("report");
  const back = document.getElementById("back");
  let target, current, pause, level;
  let version = 0;
  const modeNames = { external: "modeExternal", all: "modeAll", listed: "modeListed" };
  let language = "auto";
  let busy = false;

  function display({settings, offerDefaultLists}, regular = false) {
    language = settings.language;
    ui.setTheme(settings.theme);
    ui.localize(language);
    const translate = (key) => NetwardenI18n.t(language, key);
    controls.dataset.recovery = "false";
    openRecovery.hidden = true;
    current = settings;
    NetwardenPopupCount.setEnabled(settings.enabled);
    offer.hidden = offerDefaultLists !== true || !regular || settings.enabled || !!chrome.extension?.inIncognitoContext;
    useDefaults.disabled = offer.hidden;
    const site = settings.enabled && target;
    pause = site && policy.pausedSite(settings, site.host);
    const active = settings.enabled && !pause;
    const reason = site && policy.evaluate(settings, site.url, site.url).reason;
    const blocked = reason === "blocklist";
    level = site && policy.filterLevel(settings, site.host);
    report.hidden = true;
    controls.hidden = false;
    const locked = site && (site.incognito || blocked);
    scope.textContent = site ? site.host : translate("globalScope");
    scope.title = scope.textContent;
    card.dataset.enabled = String(active);
    card.dataset.blocked = String(Boolean(reviewToken));
    heading.textContent = translate(pause ? "sitePauseTitle" : active ? "statusOn" : "statusOff");
    let help = active ? "activeDescription" : "inactiveDescription";
    if (site) {
      help = site.incognito ? "sitePrivate" : blocked ? "siteBlocked" : pause ? "sitePaused" :
        reason === "allowlist" ? "previewAllowed" :
        !settings.blockResources || (!settings.cosmeticFiltering && level !== "essential") ? "limitedSettings" : level + "Help";
    }
    document.getElementById("exception").textContent = ["previewAllowed", "sitePaused", "siteBlocked", "limitedSettings"].includes(help) ?
      translate(help) : "";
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
    actions.classList.toggle("site-levels", Boolean(site));
    document.getElementById("level-title").hidden = !site;
    diagnose.hidden = !site || site.incognito;
    review.hidden = !reviewToken;
    review.disabled = busy;
    if (reviewToken) {
      heading.textContent = translate("warningTitle");
      description.textContent = translate("warningIntro");
      actions.hidden = diagnose.hidden = document.getElementById("level-title").hidden = true;
    }
    if (globalThis.NetwardenFirefox) {
      document.querySelector("#block-count-row span").textContent = translate("blockedInteractions");
    }
    diagnose.disabled = busy;
    levels.essential.hidden = levels.enhanced.hidden = !site;
    for (const [name, button] of Object.entries(levels)) {
      const selected = site ? name === (pause ? "pause" : level) : button === (active ? enable : disable);
      if (site) {
        button.textContent = translate(name);
        button.title = translate(name === "pause" ? "sitePaused" : name + "Help");
      } else button.removeAttribute("title");
      button.disabled = busy || locked || selected;
      button.setAttribute("aria-pressed", String(selected));
    }
  }

  function showError(error) {
    const known = ["siteChanged", "sitePrivate", "siteBlocked", "siteFull", "levelFull", "ruleLimit", "unsupportedRule"];
    feedback.textContent = NetwardenI18n.t(language, known.includes(error?.message) ? error.message : "updateError");
  }

  async function selectedTab() {
    // When the controls open as a page, they never manage a different tab.
    const ownTab = await chrome.tabs.getCurrent();
    if (ownTab) return {target: null, regular: ownTab.incognito === false};
    const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    const regular = tab?.incognito === false;
    if (!Number.isInteger(tab?.id) || tab.id < 0 || !/^https?:\/\//.test(tab.url)) return {regular};
    const host = policy.normalizeHost(new URL(tab.url).hostname);
    if (!host || tab.pendingUrl) throw new Error("siteChanged");
    return {regular, target: {tabId: tab.id, windowId: tab.windowId, url: tab.url, host, incognito: !regular}};
  }

  async function setEnabled(enabled, choice) {
    if (busy || !current) return;
    const site = choice && target;
    if (choice && target !== null && (!site || !current.enabled)) return;
    busy = true;
    version++;
    for (const button of Object.values(levels)) button.disabled = true;
    globalToggle.disabled = diagnose.disabled = review.disabled = true;
    useDefaults.disabled = true;
    feedback.textContent = "";
    try {
      const request = site ?
        {type: "setSiteLevel", level: choice, target, expectedLevel: level, expectedPause: pause || null} :
        {type: "setPopupProtection", enabled, target};
      if (!site && enabled && !current.enabled && !offer.hidden && useDefaults.checked) request.useDefaultLists = true;
      const next = await ui.send(request);
      busy = false;
      reviewToken = undefined;
      display(next);
    } catch (error) {
      busy = false;
      await refresh();
      showError(error);
    }
  }

  function displayReport({rows, cosmetic, interactions, related, network, limited}) {
    const translate = key => NetwardenI18n.t(language, key);
    const reasons = {ad: "reasonAds", tracker: "reasonTrackers", deceptive: "reasonDeceptive",
      imported: "reasonFilterList", manual: "blocklist", mode: "modeTitle", scripts: "restrictScriptSources",
      outbound: "restrictOutbound", other: "reasonOther"};
    const gestures = {siteAd: "reasonAds", deceptive: "reasonDeceptive", blocklist: "blocklist", mode: "modeTitle",
      unsafePassword: "blockUnsafePasswords", domainBlocked: "protectDomains",
      passwordDestination: "guardPasswordDestination", other: "reasonOther"};
    const totals = document.getElementById("report-totals");
    const actions = document.getElementById("report-interactions");
    const additional = document.getElementById("related-lists");
    const rules = document.getElementById("rules");
    document.getElementById("report-host").textContent = target.host;
    document.getElementById("sample").hidden = !limited && !cosmetic?.limited && !interactions?.limited;
    document.querySelector(".report-note").textContent = translate(network ? "diagnosticScope" : "diagnosticFirefox");
    totals.replaceChildren();
    actions.replaceChildren();
    rules.replaceChildren();
    function metric(container, key, count) {
      const label = document.createElement("dt");
      label.textContent = translate(key);
      const value = document.createElement("dd");
      value.dataset.metric = key;
      value.textContent = String(count);
      container.append(label, value);
    }
    for (const [kind, label] of Object.entries(reasons)) {
      const count = rows.reduce((sum, row) => sum + (row.kind === kind ? row.count : 0), 0);
      if (network && count) metric(totals, label, count);
    }
    metric(totals, "hiddenSlots", cosmetic?.hidden ?? translate("unavailable"));
    if (cosmetic?.enhanced) metric(totals, "ofWhichEnhanced", cosmetic.enhanced);
    for (const [reason, label] of Object.entries(gestures)) {
      const count = interactions?.counts?.[reason];
      if (count) metric(actions, label, count);
    }
    actions.hidden = !actions.childElementCount;
    document.getElementById("interaction-title").hidden = actions.hidden;
    additional.hidden = !related?.length;
    additional.textContent = additional.hidden ? "" : NetwardenI18n.t(language, "relatedLists", {names: related.join(", ")});
    document.getElementById("matched").hidden = !rows.length;
    for (const row of rows.sort((a, b) => b.count - a.count)) {
      const item = document.createElement("li");
      const label = document.createElement("span");
      label.textContent = NetwardenI18n.t(language, "warningRule", {id: row.id}) + " · " + (row.source || translate(reasons[row.kind]));
      const value = document.createElement("strong");
      value.textContent = "× " + row.count;
      item.append(label, value);
      rules.append(item);
    }
  }

  async function refresh() {
    const stamp = ++version;
    try {
      const [response, selected] = await Promise.all([ui.send({type: "getSettings"}), selectedTab().catch(() => null)]);
      if (stamp !== version) return;
      if (response.recovery) {
        language = response.settings.language;
        ui.setTheme(response.settings.theme);
        ui.localize(language);
        current = target = reviewToken = undefined;
        report.hidden = offer.hidden = true;
        controls.hidden = openRecovery.hidden = false;
        controls.dataset.recovery = "true";
        card.dataset.enabled = card.dataset.blocked = "false";
        scope.textContent = scope.title = feedback.textContent = "";
        heading.textContent = NetwardenI18n.t(language, "ruleRecoveryTitle");
        description.textContent = NetwardenI18n.t(language, "ruleRecoveryPopup");
        return;
      }
      if (!selected) throw new Error("siteChanged");
      const {target: tab, regular} = selected;
      const pending = !globalThis.NetwardenFirefox && tab && regular && response.settings.enabled ?
        await chrome.runtime.sendMessage({type: "getPendingWarning", tabId: tab.tabId, windowId: tab.windowId}) : null;
      if (stamp !== version) return;
      target = tab;
      reviewToken = pending?.ok ? pending.token : undefined;
      display(response, regular);
    } catch (error) {
      if (stamp !== version) return;
      current = target = undefined;
      card.dataset.enabled = card.dataset.blocked = "false";
      scope.textContent = scope.title = document.getElementById("active-mode").textContent = "";
      report.hidden = offer.hidden = true;
      controls.hidden = false;
      reviewToken = undefined;
      review.hidden = true;
      globalToggle.disabled = true;
      heading.textContent = NetwardenI18n.t(language, "unavailable");
      description.textContent = NetwardenI18n.t(language, error.message === "unsupportedRule" ? "unsupportedRule" : "loadError");
      for (const button of Object.values(levels)) button.disabled = true;
      diagnose.disabled = true;
    }
  }

  ui.localize(language);
  review.addEventListener("click", async event => {
    if (!event.isTrusted || busy || !reviewToken || !target || target.incognito) return;
    busy = true;
    version++;
    globalToggle.disabled = review.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({type: "reviewBlock", tabId: target.tabId,
        windowId: target.windowId, token: reviewToken});
      if (!result?.ok) throw new Error("siteChanged");
      window.close();
    } catch (error) {
      busy = false;
      await refresh();
      showError(error);
    }
  });
  globalToggle.addEventListener("click", () => setEnabled(!current?.enabled));
  for (const [name, button] of Object.entries(levels)) {
    button.addEventListener("click", () => setEnabled(name !== "pause", name));
  }
  diagnose.addEventListener("click", async () => {
    if (busy || !target || !current || target.incognito) return;
    const stamp = version;
    diagnose.disabled = true;
    feedback.textContent = "";
    try {
      const result = await chrome.runtime.sendMessage({type: "getSiteDiagnostics", target});
      if (stamp !== version) return;
      if (!result?.ok) throw new Error("siteChanged");
      displayReport(result);
      controls.hidden = true;
      report.hidden = false;
      document.getElementById("report-title").focus();
    } catch (error) {
      if (stamp === version) showError(error);
    } finally { if (stamp === version) diagnose.disabled = false; }
  });
  back.addEventListener("click", () => {
    controls.hidden = false;
    report.hidden = true;
    diagnose.focus();
  });
  async function openSettings() {
    try {
      await chrome.runtime.openOptionsPage();
      // Firefox for Android can leave its panel covering the new settings tab.
      if (globalThis.NetwardenFirefox && !await chrome.tabs.getCurrent()) window.close();
    } catch (error) {
      showError(error);
    }
  }
  openRecovery.addEventListener("click", openSettings);
  document.getElementById("open-settings").addEventListener("click", openSettings);
  (globalThis.NetwardenStorageChanges || chrome.storage.onChanged).addListener((changes, area) => {
    if (area === "local" && (changes.settings || (!offer.hidden && changes.listRefreshRevision)) && !busy) void refresh();
    // The popup can be open before the browser finishes committing its error page.
    const change = area === "session" && changes.navigationWarnings;
    if (change && !busy && (change.newValue?.[target?.tabId]?.token !== change.oldValue?.[target?.tabId]?.token || !current)) {
      void refresh();
    }
  });
  void refresh();
})();
