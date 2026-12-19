"use strict";

(() => {
  const ui = NetwardenUI;
  const form = document.getElementById("settings-form");
  const editor = document.getElementById("editor");
  const status = document.getElementById("save-status");
  const loadStatus = document.getElementById("load-status");
  const recovery = document.getElementById("rule-recovery");
  const retryRules = document.getElementById("retry-rules");
  const disableRules = document.getElementById("disable-rules");
  const recoveryFeedback = document.getElementById("recovery-feedback");
  let recoveryRevision, toolsStarted = false, settingsEpoch = 0;
  const chip = document.getElementById("state-chip");
  const offer = document.getElementById("default-lists-offer");
  const activate = document.getElementById("activate-protection");
  const useDefaults = document.getElementById("use-default-lists");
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
  const drafts = new Map();
  const pending = new Map();
  let stored, writing, activeField;
  let feedback = "autosave";
  let inspectMessage = "";

  function language() {
    return stored?.language ?? form.elements.language.value;
  }

  function translate(key, substitutions) {
    return NetwardenI18n.t(language(), key, substitutions);
  }

  function localize() {
    ui.localize(language());
    NetwardenListsPanel.localize(language());
    NetwardenAutoBlocksPanel.localize(language());
    NetwardenBackupPanel.localize(language());
    inspectStatus.textContent = inspectMessage ? translate(inspectMessage) : "";
    document.title = translate("settingsTitle") + " | NETwarden";
    for (const option of form.elements.language.options) {
      if (option.value !== "auto") option.textContent = NetwardenLanguageNames[option.value];
    }
  }

  function showState() {
    chip.hidden = false;
    chip.dataset.enabled = String(stored.enabled);
    document.getElementById("current-state").textContent = translate(stored.enabled ? "statusOn" : "statusOff");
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

  function clearError(key) {
    form.elements[key].removeAttribute("aria-invalid");
    document.getElementById(key + "-error").textContent = "";
  }

  function showStatus() {
    if (!recovery.hidden) return;
    const failed = !["saved", "autosave"].includes(feedback);
    const message = failed ? feedback : writing ? "saving" : drafts.size ? "unsaved" : feedback;
    status.dataset.state = failed ? "error" : writing || drafts.size ? "pending" : feedback;
    status.textContent = translate(message);
    status.hidden = false;
  }

  function display(settings) {
    const previous = stored;
    stored = settings;
    if (settings.enabled) offer.hidden = true;
    for (const key of fields) {
      if (!drafts.has(key) && valueOf(key) !== asInput(key, settings)) writeField(key, settings);
    }
    const languageChanged = previous?.language !== settings.language;
    if (languageChanged) localize();
    if (previous?.theme !== settings.theme) ui.setTheme(settings.theme);
    if (chip.hidden || languageChanged || previous?.enabled !== settings.enabled) showState();
    document.getElementById("paused-sites-panel").hidden = !settings.pausedSites.length && !drafts.has("pausedSites");
    showStatus();
    form.hidden = false;
    loadStatus.hidden = true;
  }

  // Keep the snapshot separate from the editable policy and its autosave queue.
  function showRecovery({settings, revision}) {
    recoveryRevision = revision;
    pending.clear();
    editor.disabled = true;
    NetwardenOptionsPreview.clear();
    NetwardenListsPanel.start(false);
    NetwardenAutoBlocksPanel.start(false);
    for (const key of fields) if (!drafts.has(key)) writeField(key, settings);
    localize();
    ui.setTheme(settings.theme);
    document.getElementById("paused-sites-panel").hidden = !settings.pausedSites.length;
    chip.hidden = status.hidden = offer.hidden = loadStatus.hidden = true;
    recovery.hidden = form.hidden = false;
    recoveryFeedback.textContent = drafts.size ? translate("unsaved") : "";
  }

  // A storage event can overtake a settings response. Consolidate changes
  // into one fresh read, never a second stop request.
  async function readCurrent(stop = false) {
    const read = () => ui.send({type: "getSettings"});
    let epoch = settingsEpoch;
    const result = stop ? await ui.send({type: "disableRejectedPolicy", revision: recoveryRevision}).catch(error => {
      if (error.message !== "siteChanged") throw error;
      return undefined;
    }) : await read();
    if (result && epoch === settingsEpoch) return result;
    epoch = settingsEpoch;
    const latest = await read();
    if (epoch !== settingsEpoch) throw new Error("siteChanged");
    return latest;
  }

  async function recover(stop) {
    if (recovery.hidden || retryRules.disabled) return;
    retryRules.disabled = disableRules.disabled = true;
    recoveryFeedback.textContent = translate("loading");
    try {
      const result = await readCurrent(stop);
      if (result.recovery) {
        showRecovery(result);
        if (!drafts.size) recoveryFeedback.textContent = translate("ruleRecoveryTitle");
      } else {
        feedback = "autosave";
        showLoaded(result);
      }
    } catch {
      recoveryFeedback.textContent = translate("updateError");
    } finally {
      retryRules.disabled = disableRules.disabled = false;
    }
  }

  retryRules.addEventListener("click", () => recover(false));
  disableRules.addEventListener("click", () => recover(true));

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
    if (editor.disabled || inspector.hidden || inspectButton.disabled) return;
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

  async function startRegularTools(offerDefaultLists) {
    try {
      const tab = await chrome.tabs.getCurrent();
      if (tab?.incognito !== false || chrome.extension.inIncognitoContext) return;
    } catch {
      return;
    }
    offer.hidden = offerDefaultLists !== true || stored.enabled;
    document.getElementById("inspect-form").addEventListener("submit", inspect);
    inspector.hidden = false;
    NetwardenOptionsPreview.start(waitForWrites);
  }

  // Only one write is in flight. A newer edit to the same field replaces the
  // queued one, even if the user has switched back to the original value.
  async function flush() {
    while (pending.size) {
      const [key, edit] = pending.entries().next().value;
      pending.delete(key);
      activeField = key;
      const request = {type: "updateSettings", patch: {[key]: edit.value}};
      if (key === "enabled" && edit.useDefaultLists && !offer.hidden) request.useDefaultLists = true;
      if (key === "pausedSites") request.previousSites = edit.base;
      else if (lists.includes(key)) request.previousList = edit.base;
      try {
        const {settings} = await ui.send(request);
        if (drafts.get(key) === edit) drafts.delete(key);
        else drafts.get(key).base = settings[key];
        display(settings);
      } catch (error) {
        const conflict = error.message === "siteChanged" || error.message === "listChanged";
        const latest = await readCurrent().catch(() => ({settings: stored}));
        if (latest.recovery) {
          // A cold worker can refuse a rule while this editor is already open.
          // Preserve typed text but never replay queued changes on recovery.
          for (const field of drafts.keys()) if (!lists.includes(field)) drafts.delete(field);
          return showRecovery(latest);
        }
        // Never replay an edit based on a superseded list over another tab's changes.
        if (conflict || drafts.get(key) === edit) {
          drafts.delete(key);
          pending.delete(key);
        }
        const known = ["invalidSettings", "sitePrivate", "ruleLimit", "unsupportedRule", "listChanged"];
        feedback = error.message === "siteChanged" ? "pausedListChanged" :
          known.includes(error.message) ? error.message : "updateError";
        if (lists.includes(key)) document.getElementById(key + "-error").textContent = translate(feedback);
        if (latest.offerDefaultLists !== true) offer.hidden = true;
        display(latest.settings);
      }
    }
  }

  async function waitForWrites() {
    while (writing) await writing;
  }

  function commit(key) {
    if (!stored || editor.disabled || !fields.includes(key)) return;
    if (lists.includes(key)) {
      if (!drafts.has(key) && valueOf(key) === asInput(key, stored)) return;
      clearError(key);
    }
    const value = lists.includes(key) ? listValue(key) : valueOf(key);
    if (value === null) {
      drafts.set(key, {base: drafts.get(key)?.base ?? stored[key], value: null});
      feedback = "invalidSettings";
      showStatus();
      return;
    }
    return enqueue(key, {value, base: drafts.get(key)?.base ?? stored[key]});
  }

  function enqueue(key, edit) {
    drafts.set(key, edit);
    pending.set(key, edit);
    feedback = "saved";
    NetwardenOptionsPreview.clear();
    writing ??= flush().finally(() => {
      activeField = undefined;
      writing = undefined;
      showStatus();
    });
    showStatus();
    return writing;
  }

  activate.addEventListener("click", async () => {
    if (offer.hidden || activate.disabled || editor.disabled || stored?.enabled !== false) return;
    activate.disabled = useDefaults.disabled = true;
    try {
      await enqueue("enabled", {value: true, useDefaultLists: useDefaults.checked});
    } finally {
      activate.disabled = useDefaults.disabled = false;
    }
  });

  form.addEventListener("input", event => {
    if (event.target === inspectSite) {
      showInspection();
      return;
    }
    const key = event.target.name;
    if (!stored || editor.disabled || !lists.includes(key)) return;
    // Do not install a syntactically valid prefix while someone is typing a rule.
    clearError(key);
    pending.delete(key);
    if (activeField !== key && valueOf(key) === asInput(key, stored)) drafts.delete(key);
    else drafts.set(key, {base: drafts.get(key)?.base ?? stored[key]});
    feedback = "autosave";
    showStatus();
  });
  form.addEventListener("change", event => commit(event.target.name));
  form.addEventListener("focusout", event => {
    // After a keyboard commit, returning to the focus-time value can omit change.
    const key = event.target.name;
    const draft = drafts.get(key);
    if (draft && !Object.hasOwn(draft, "value")) return commit(key);
  });
  form.addEventListener("keydown", event => {
    if (!event.isComposing && event.key === "Enter" && (event.ctrlKey || event.metaKey) && lists.includes(event.target.name)) {
      event.preventDefault();
      return commit(event.target.name);
    }
  });
  form.addEventListener("submit", event => event.preventDefault());
  (globalThis.NetwardenStorageChanges || chrome.storage.onChanged).addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.settings) settingsEpoch++;
    if (changes.listRefreshRevision) offer.hidden = true;
    if (changes.settings || changes.listRefreshRevision) NetwardenOptionsPreview.invalidate();
    if (!recovery.hidden) {
      if (changes.settings) void recover(false);
      return;
    }
    if (changes.settings?.newValue && stored) display(changes.settings.newValue);
  });

  function restored(result) {
    drafts.clear();
    offer.hidden = true;
    for (const key of lists) clearError(key);
    feedback = "autosave";
    NetwardenOptionsPreview.clear();
    display(result.settings);
    NetwardenListsPanel.restored(result);
  }

  async function prepareBackup(isRestore) {
    if (isRestore) editor.disabled = true;
    await waitForWrites();
    return () => { editor.disabled = !recovery.hidden; };
  }

  function showLoaded(result) {
    recovery.hidden = true;
    recoveryRevision = undefined;
    editor.disabled = false;
    display(result.settings);
    NetwardenListsPanel.start();
    NetwardenAutoBlocksPanel.start();
    if (toolsStarted) return;
    toolsStarted = true;
    NetwardenBackupPanel.start(restored, prepareBackup);
    startRegularTools(result.offerDefaultLists);
  }

  localize();
  readCurrent().then(result => {
    if (result.recovery) return showRecovery(result);
    showLoaded(result);
  }).catch(error => {
    loadStatus.textContent = translate(error.message === "unsupportedRule" ? "unsupportedRule" : "loadError");
  });
})();
