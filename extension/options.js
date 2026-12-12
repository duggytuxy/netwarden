"use strict";

(() => {
  const ui = NetwardenUI;
  const form = document.getElementById("settings-form");
  const editor = document.getElementById("editor");
  const save = document.getElementById("save");
  const status = document.getElementById("save-status");
  const loadStatus = document.getElementById("load-status");
  const chip = document.getElementById("state-chip");
  const toggles = ["webmailPrompt", "blockResources", "blockDeceptive", "cosmeticFiltering", "blockUnsafePasswords", "blockWebSockets", "restrictBaseUri"];
  const lists = ["allowlist", "blocklist", "pausedSites"];
  const fields = ["mode", ...lists, "language", "theme", ...toggles];
  let originalSites;
  let stored;
  let busy = false;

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
    const lines = form.elements[key].value.split(/\r?\n/);
    let error = "";
    for (const [index, raw] of lines.entries()) {
      if (!raw.trim()) continue;
      const host = NetwardenPolicy.normalizeHost(raw.trim());
      if (!host) {
        error = translate("invalidHost", { line: index + 1 });
        break;
      }
      hosts.add(host);
      if (hosts.size > 256) {
        error = translate("listLimit", { limit: 256 });
        break;
      }
    }
    if (error) {
      form.elements[key].setAttribute("aria-invalid", "true");
      document.getElementById(key + "-error").textContent = error;
      return null;
    }
    return [...hosts];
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
  localize();
  ui.send({ type: "getSettings" }).then((settings) => display(settings)).catch(() => {
    loadStatus.textContent = translate("loadError");
  });
})();
