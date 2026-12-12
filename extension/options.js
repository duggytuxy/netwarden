"use strict";

(() => {
  const ui = NetwardenUI;
  const form = document.getElementById("settings-form");
  const editor = document.getElementById("editor");
  const save = document.getElementById("save");
  const status = document.getElementById("save-status");
  const loadStatus = document.getElementById("load-status");
  const chip = document.getElementById("state-chip");
  const inspector = document.getElementById("script-inspector");
  const inspectSite = document.getElementById("inspect-site");
  const inspectButton = document.getElementById("inspect-button");
  const inspectStatus = document.getElementById("inspect-status");
  const suggestion = document.getElementById("inspect-suggestion");
  const toggles = ["webmailPrompt", "blockResources", "blockDeceptive", "cosmeticFiltering",
    "blockUnsafePasswords", "blockWebSockets", "restrictBaseUri", "protectDomains",
    "guardPasswordDestination", "restrictScriptSources"];
  const lists = ["allowlist", "blocklist", "pausedSites", "protectedDomains", "scriptProfiles"];
  const fields = ["mode", ...lists, "language", "theme", ...toggles];
  let originalSites;
  let stored;
  let busy = false;
  let inspectMessage = "";

  function language() {
    return form.elements.language.value;
  }

  function translate(key, substitutions) {
    return NetwardenI18n.t(language(), key, substitutions);
  }

  function localize() {
    ui.localize(language());
    ui.setTheme(form.elements.theme.value);
    NetwardenListsPanel.localize(language());
    NetwardenAutoBlocksPanel.localize(language());
    NetwardenBackupPanel.localize(language());
    inspectStatus.textContent = inspectMessage ? translate(inspectMessage) : "";
    document.title = translate("settingsTitle") + " | NETwarden";
    for (const option of form.elements.language.options) {
      if (option.value !== "auto") option.textContent = NetwardenLanguageNames[option.value];
    }
    if (stored) {
      chip.hidden = false;
      chip.dataset.enabled = String(stored.enabled);
      document.getElementById("current-state").textContent = translate(stored.enabled ? "statusOn" : "statusOff");
    }
  }

  function asInput(key, settings) {
    return lists.includes(key) ? settings[key].join("\n") : settings[key];
  }

  function valueOf(key) {
    const field = form.elements[key];
    return toggles.includes(key) ? field.checked : field.value;
  }

  function writeField(key, settings) {
    const field = form.elements[key];
    if (toggles.includes(key)) field.checked = settings[key];
    else field.value = asInput(key, settings);
  }

  function dirtyFields() {
    return fields.filter((key) => valueOf(key) !== asInput(key, stored));
  }

  function clearErrors() {
    for (const key of lists) {
      form.elements[key].removeAttribute("aria-invalid");
      document.getElementById(key + "-error").textContent = "";
    }
  }

  function updateDirtyState() {
    const dirty = dirtyFields().length > 0;
    status.textContent = dirty ? translate("unsaved") : "";
    save.disabled = busy || !dirty;
  }

  function display(settings, keepDirty = false) {
    const preserve = keepDirty && stored ? dirtyFields() : [];
    stored = settings;
    if (!preserve.includes("pausedSites")) originalSites = settings.pausedSites;
    document.getElementById("paused-sites-panel").hidden = !settings.pausedSites.length && !preserve.includes("pausedSites");
    for (const key of fields) {
      if (!preserve.includes(key)) writeField(key, settings);
    }
    localize();
    updateDirtyState();
    form.hidden = false;
    save.hidden = false;
    loadStatus.hidden = true;
  }

  function listValue(key) {
    const hosts = new Set();
    const profiles = [];
    const limit = key === "protectedDomains" ? NetwardenPolicy.maxProtectedDomains : 256;
    const lines = form.elements[key].value.split(/\r?\n/);
    let error = "";
    for (const [index, raw] of lines.entries()) {
      if (!raw.trim()) continue;
      if (key === "scriptProfiles") {
        // Validate the prefix so overlapping sites point to the conflicting line.
        profiles.push(raw.trim());
        if (!NetwardenPolicy.validPatch({scriptProfiles: profiles})) {
          error = translate("invalidProfile", {line: index + 1});
          break;
        }
        continue;
      }
      const host = key === "protectedDomains" ? NetwardenPolicy.profileHost(raw) : NetwardenPolicy.normalizeHost(raw.trim());
      if (!host) {
        error = translate("invalidHost", { line: index + 1 });
        break;
      }
      hosts.add(host);
      if (hosts.size > limit) {
        error = translate("listLimit", {limit});
        break;
      }
    }
    if (error) {
      form.elements[key].setAttribute("aria-invalid", "true");
      document.getElementById(key + "-error").textContent = error;
      return null;
    }
    return key === "scriptProfiles" ? profiles : [...hosts];
  }

  function showInspection(message = "", line = "") {
    inspectMessage = message;
    inspectStatus.textContent = message ? translate(message) : "";
    inspectStatus.dataset.error = String(message === "inspectFailed" || message === "inspectInvalid");
    suggestion.value = line;
    suggestion.hidden = !line;
  }

  async function inspect(event) {
    event.preventDefault();
    if (busy || inspector.hidden || inspectButton.disabled) return;
    const site = NetwardenPolicy.profileHost(inspectSite.value);
    if (!site) {
      showInspection("inspectInvalid");
      inspectSite.focus();
      return;
    }
    inspectButton.disabled = true;
    showInspection("loading");
    try {
      const reply = await chrome.runtime.sendMessage({type: "inspectScriptSources", site});
      if (!inspectMessage) return;
      const sources = reply?.sources;
      if (reply?.ok !== true || !Array.isArray(sources) || sources.length > NetwardenPolicy.maxScriptSources ||
          ![...sources].every(host => typeof host === "string" && NetwardenPolicy.profileHost(host) === host)) {
        showInspection("inspectFailed");
        return;
      }
      // Page-controlled names stay in a read-only preview, outside the settings patch.
      const line = [site, ...sources].join(" ");
      if (NetwardenPolicy.validPatch({scriptProfiles: [line]})) showInspection("inspectReview", line);
      else showInspection("inspectFailed");
    } catch {
      if (inspectMessage) showInspection("inspectFailed");
    } finally {
      inspectButton.disabled = false;
    }
  }

  async function startInspector() {
    try {
      const tab = await chrome.tabs.getCurrent();
      if (tab?.incognito !== false || chrome.extension.inIncognitoContext) return;
    } catch {
      return;
    }
    document.getElementById("inspect-form").addEventListener("submit", inspect);
    inspector.hidden = false;
  }

  async function submit(event) {
    event.preventDefault();
    if (busy || !stored) return;
    clearErrors();
    const patch = {};
    for (const key of dirtyFields()) {
      patch[key] = lists.includes(key) ? listValue(key) : valueOf(key);
      if (patch[key] === null) {
        form.elements[key].focus();
        status.textContent = "";
        return;
      }
    }
    if (!Object.keys(patch).length) return;
    busy = true;
    editor.disabled = save.disabled = true;
    status.textContent = translate("saving");
    try {
      const previousSites = patch.pausedSites ? originalSites : undefined;
      display(await ui.send({type: "updateSettings", patch, previousSites}));
      status.textContent = translate("saved");
    } catch (error) {
      if (error.message === "siteChanged") {
        // Refresh only the stale list. Preserve edits to unrelated controls.
        const latest = await ui.send({type: "getSettings"}).catch(() => undefined);
        if (latest) {
          writeField("pausedSites", stored);
          display(latest, true);
        }
      }
      const known = ["invalidSettings", "sitePrivate", "ruleLimit"];
      status.textContent = translate(error.message === "siteChanged" ? "pausedListChanged" :
        known.includes(error.message) ? error.message : "updateError");
    } finally {
      busy = false;
      editor.disabled = false;
      save.disabled = dirtyFields().length === 0;
    }
  }

  form.addEventListener("input", event => {
    if (event.target === inspectSite) {
      // Invalidate any result, including one still in flight.
      showInspection();
      return;
    }
    if (!stored) return;
    clearErrors();
    if (event.target === form.elements.language) localize();
    if (event.target === form.elements.theme) ui.setTheme(form.elements.theme.value);
    updateDirtyState();
  });
  form.addEventListener("submit", submit);
  (globalThis.NetwardenStorageChanges || chrome.storage.onChanged).addListener((changes, area) => {
    if (area === "local" && changes.settings?.newValue && stored && !busy) {
      display(changes.settings.newValue, true);
    }
  });

  NetwardenBackupPanel.start(result => {
    display(result.settings);
    NetwardenListsPanel.restored(result);
  });
  startInspector();
  localize();
  ui.send({ type: "getSettings" }).then((settings) => display(settings)).catch(() => {
    loadStatus.textContent = translate("loadError");
  });
})();
