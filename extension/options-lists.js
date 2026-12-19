"use strict";

globalThis.NetwardenListsPanel = (() => {
  const form = document.getElementById("import-form");
  const editor = document.getElementById("import-editor");
  const source = document.getElementById("list-source");
  const file = document.getElementById("list-file");
  const url = document.getElementById("list-url");
  const list = document.getElementById("imported-lists");
  const addDefaults = document.getElementById("add-default-lists");
  const defaults = Object.keys(NetwardenListSources.defaults || {});
  const countRow = document.getElementById("domain-count");
  const countButton = document.getElementById("count-list-domains");
  const countResult = document.getElementById("domain-count-result");
  const choose = document.getElementById("choose-file");
  const copy = document.getElementById("choose-copy");
  const status = document.getElementById("import-status");
  const categoryStatus = document.getElementById("category-status");
  const switches = Object.entries(NetwardenListSources.catalog).map(([category, entry]) => {
    const label = document.createElement("label");
    label.className = "protection-option";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.id = "category-" + category;
    input.disabled = true;
    input.setAttribute("role", "switch");
    const details = document.createElement("span");
    const title = document.createElement("strong");
    title.id = input.id + "-title";
    title.dataset.i18n = "category" + category[0].toUpperCase() + category.slice(1);
    const note = document.createElement("small");
    note.id = input.id + "-status";
    input.setAttribute("aria-labelledby", title.id);
    input.setAttribute("aria-describedby", note.id + " categories-help categories-scope");
    details.append(title, note);
    label.append(input, details);
    document.getElementById("category-" + entry.group).append(label);
    return {category, input, note, publisher: entry.publisher};
  });
  const errors = new Set([
    "chooseFileError", "invalidUrl", "tooLarge", "downloadFailed", "invalidList",
    "emptyList", "ruleLimit", "unsupportedRule", "storageError", "fileAccessError", "regularWindowRequired", "customSubscriptionConsent",
    "categoryChanged"
  ]);
  let subscriptionsAllowed;
  let language = "auto";
  let summaries = [];
  let refresh = {};
  let selectedHandle;
  let message = "";
  let categoryMessage = false;
  let busy = false;
  let reloadNeeded = false;
  let countRevision = 0;
  let domainCount;

  function translate(key, substitutions) {
    return NetwardenI18n.t(language, key, substitutions);
  }

  function canLink() {
    return subscriptionsAllowed && typeof globalThis.showOpenFilePicker === "function";
  }

  function showMessage(key = "", category = false) {
    message = key;
    categoryMessage = category;
    const target = category ? categoryStatus : status;
    (category ? status : categoryStatus).textContent = "";
    target.dataset.error = String(errors.has(key));
    target.textContent = key ? translate(key) : "";
  }

  function subscription(category) {
    return summaries.find(item => Object.hasOwn(refresh, item.name) && refresh[item.name].category === category);
  }

  function showCategories() {
    for (const {category, input, note, publisher} of switches) {
      const item = subscription(category);
      const info = item && refresh[item.name];
      const manual = !!info && !info.viaCategory;
      input.checked = !!item;
      input.disabled = busy || !subscriptionsAllowed || manual;
      const key = !info ? "categoryInactive" : manual ? "categoryCustom" : "subscribedUrl";
      const selected = categoryMessage === category;
      const error = selected && errors.has(message);
      const failed = info?.status === "error";
      note.dataset.error = String(error || failed);
      const state = error || (selected && busy && message) ? message : key;
      note.textContent = publisher + " · " + translate(state) + (failed ? " " + translate("refreshFailed") : "");
    }
  }

  function removeSubscription(name, info) {
    return request({type: "removeList", name, sourceId: info.id, category: info.viaCategory ? info.category : undefined});
  }

  function cleanLabel(value) {
    return value.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "").trim();
  }

  // Keep the stored key for edits. An address or a restored key can contain a private path.
  function displayName(name, info, index) {
    if (info.type === "https") {
      if (Object.hasOwn(NetwardenListSources.catalog, info.category)) return NetwardenListSources.catalog[info.category].name;
      const preset = Array.from(source.options).find(option => option.value === info.preset);
      if (preset && Object.hasOwn(NetwardenListSources.presets, info.preset)) return preset.textContent;
      return info.origin + " (" + (index + 1) + ")";
    }
    // Older offline copies can retain the original server and path as their key.
    const label = cleanLabel(name);
    if (!label || /[\\/]/.test(label)) return translate("reasonFilterList") + " (" + (index + 1) + ")";
    return label === name ? label : label + " (" + (index + 1) + ")";
  }

  function showSource() {
    for (const option of source.options) option.disabled = !subscriptionsAllowed && option.value !== "file";
    if (!subscriptionsAllowed) source.value = "file";
    document.getElementById("private-lists-help").hidden = subscriptionsAllowed !== false;
    const preset = NetwardenListSources.presets[source.value];
    document.getElementById("file-field").hidden = source.value !== "file";
    document.getElementById("url-field").hidden = source.value !== "url";
    document.getElementById("custom-consent-help").hidden = globalThis.NetwardenFirefox !== true;
    document.getElementById("preset-field").hidden = !preset;
    document.getElementById("threats-help").hidden = source.value !== "threats";
    document.getElementById("ublock-help").hidden = source.value !== "ublockads";
    document.getElementById("preset-url").textContent = preset || "";
    choose.textContent = translate(canLink() ? "linkFile" : "chooseFile");
    copy.hidden = !canLink();
    document.getElementById("file-name").textContent = cleanLabel(selectedHandle?.name || file.files[0]?.name || "") || translate("noFile");
  }

  function invalidateCount() {
    countRevision++;
    domainCount = undefined;
    countResult.textContent = "";
  }

  function showCount() {
    let withDomains = 0;
    countRow.hidden = !subscriptionsAllowed || !summaries.some(item => item.blocked > 0 && ++withDomains === 2);
    countButton.disabled = countRow.hidden || busy || domainCount === "loading";
    if (!domainCount || countRow.hidden) countResult.textContent = "";
    else if (typeof domainCount === "string") countResult.textContent = translate(domainCount);
    else {
      const numbers = new Intl.NumberFormat(NetwardenI18n.resolveLanguage(language));
      countResult.textContent = translate("domainTotals", {
        unique: numbers.format(domainCount.unique), duplicates: numbers.format(domainCount.duplicates)
      });
    }
  }

  countButton.addEventListener("click", async () => {
    if (busy || !subscriptionsAllowed || countRow.hidden || countButton.disabled) return;
    const revision = ++countRevision;
    domainCount = "loading";
    showCount();
    try {
      const reply = await chrome.runtime.sendMessage({type: "countListDomains"});
      if (revision !== countRevision) return;
      domainCount = reply?.ok && [reply.unique, reply.duplicates].every(n => Number.isSafeInteger(n) && n >= 0) ?
        {unique: reply.unique, duplicates: reply.duplicates} : "domainCountUnavailable";
    } catch {
      if (revision !== countRevision) return;
      domainCount = "domainCountUnavailable";
    }
    showCount();
  });

  function showLists() {
    showCategories();
    showCount();
    const installed = new Set(Object.values(refresh).filter(info => info.type === "https").map(info => info.matchingPreset || info.preset));
    addDefaults.disabled = busy || !subscriptionsAllowed || defaults.every(id => installed.has(id));
    const names = Array.from(source.options).filter(option => defaults.includes(option.value)).map(option => option.textContent);
    document.getElementById("default-list-names").textContent = translate("defaultListNames", {names: names.join(" · ")});
    const numbers = new Intl.NumberFormat(NetwardenI18n.resolveLanguage(language));
    const dates = new Intl.DateTimeFormat(NetwardenI18n.resolveLanguage(language), {dateStyle: "short", timeStyle: "short"});
    const entries = summaries.map((item, index) => {
      const info = Object.hasOwn(refresh, item.name) ? refresh[item.name] : {};
      const label = displayName(item.name, info, index);
      const row = document.createElement("li");
      const details = document.createElement("div");
      const name = document.createElement("strong");
      name.dir = "auto";
      name.textContent = label;
      const counts = document.createElement("small");
      counts.textContent = info.status === "pending" ? translate("firstDownload") : translate("ruleCounts", {
        domains: numbers.format(item.blocked),
        exceptions: numbers.format(item.exceptions),
        urls: numbers.format(item.urls),
        skipped: numbers.format(item.skipped)
      });
      const sourceStatus = document.createElement("small");
      let sourceKey = "snapshotOnly";
      if (info.type === "https") sourceKey = "subscribedUrl";
      if (info.type === "file") sourceKey = info.status === "needsReconnect" ? "reconnectNeeded" : "linkedFile";
      const notes = [translate(sourceKey)];
      if (info.origin && (info.category || info.preset)) notes.push(info.origin);
      if (info.status === "error") notes.push(translate(item.blocked || item.urls ? "refreshFailed" : "downloadFailed"));
      for (const key of ["lastChecked", "lastUpdated"]) {
        if (Number.isSafeInteger(info[key]) && info[key] > 0) notes.push(translate(key, {time: dates.format(info[key])}));
      }
      sourceStatus.textContent = notes.join(" · ");
      details.append(name, counts, sourceStatus);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "secondary-button";
      remove.textContent = translate("remove");
      remove.setAttribute("aria-label", translate("removeNamedList", { name: label }));
      remove.disabled = busy || (info.viaCategory && !subscriptionsAllowed);
      remove.addEventListener("click", async () => {
        await run(() => removeSubscription(item.name, info), "listRemoved");
        if (!document.activeElement || document.activeElement === document.body) source.focus();
      });
      const actions = document.createElement("div");
      actions.className = "list-actions";
      actions.append(remove);
      if (canLink() && info.type !== "https" && (info.type !== "file" || info.status === "needsReconnect")) {
        const connect = document.createElement("button");
        connect.type = "button";
        connect.className = "secondary-button";
        connect.textContent = translate("linkFile");
        connect.disabled = busy;
        connect.addEventListener("click", () => run(async () => {
          const handle = await pickFile();
          return handle && importFile(handle, item.name, info.id, label);
        }, "listImported"));
        actions.append(connect);
      }
      row.append(details, actions);
      return row;
    });
    list.replaceChildren(...entries);
  }

  async function request(payload) {
    const result = await chrome.runtime.sendMessage(payload);
    if (result?.error === "fileCollision" && payload.fileImport) return result;
    if (!result?.ok || !Array.isArray(result.lists)) throw new Error(result?.error || "storageError");
    if (payload.type === "getLists") {
      subscriptionsAllowed = result.subscriptionsAllowed === true;
      showSource();
    }
    return result;
  }

  async function run(action, success = "", category = false) {
    if (busy) return;
    busy = true;
    invalidateCount();
    countButton.disabled = true;
    editor.disabled = true;
    showCategories();
    for (const button of list.querySelectorAll("button")) button.disabled = true;
    try {
      const result = await action();
      if (!result) { showMessage(); return; }
      summaries = result.lists;
      refresh = result.refresh || {};
      if (success) showMessage(success, category);
    } catch (error) {
      if (category || error.message === "categoryChanged") {
        // Another options tab may have replaced or removed the chosen source.
        const current = await request({type: "getLists"}).catch(() => undefined);
        if (current) {
          summaries = current.lists;
          refresh = current.refresh || {};
        } else subscriptionsAllowed = false;
      }
      showMessage(errors.has(error.message) ? error.message : "storageError", category);
    } finally {
      busy = false;
      editor.disabled = false;
      showLists();
      if (reloadNeeded && !document.hidden) reloadLists();
    }
  }

  // Keep long display names distinct. HTTPS query parameters stay in the private source record.
  async function sourceName(value) {
    const label = cleanLabel(value);
    if (label === value && label.length <= 200) return label;
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
    const suffix = Array.from(digest.subarray(0, 8), byte => byte.toString(16).padStart(2, "0")).join("");
    return label.slice(0, 181) + " [" + suffix + "]";
  }

  async function pickFile() {
    try {
      const [handle] = await globalThis.showOpenFilePicker({id: "netwarden-lists", multiple: false,
        types: [{description: translate("sourceFile"), accept: {"text/plain": [".txt"]}}]});
      if (handle?.kind !== "file" || !/\.txt$/i.test(handle.name)) throw new Error("chooseFileError");
      return handle;
    } catch (error) {
      if (error.name === "AbortError") return;
      throw new Error(error.message === "chooseFileError" ? "chooseFileError" : "fileAccessError");
    }
  }

  async function beginImport(name, url, filename) {
    const result = await chrome.runtime.sendMessage({type: "beginImport", name, url, filename});
    if (!result?.ok || !result.token) throw new Error(result?.error || "invalidList");
    return result.token;
  }

  async function importFile(handle, existingName, replaceSourceId, existingLabel) {
    let text, selected;
    const filename = handle?.name || file.files[0]?.name;
    if (!filename || !/\.txt$/i.test(filename)) throw new Error("chooseFileError");
    const name = existingName || await sourceName(filename);
    const importToken = await beginImport(name, undefined, filename);
    try {
      selected = handle ? await handle.getFile() : file.files[0];
    } catch { throw new Error("fileAccessError"); }
    if (selected?.name !== filename) throw new Error("chooseFileError");
    try {
      text = await NetwardenListSources.readFile(selected);
    } catch (error) {
      throw new Error(error.message === "tooLarge" ? "tooLarge" : "invalidList");
    }
    const payload = {type: "importList", name, text, fileImport: true, replaceSourceId, importToken};
    for (;;) {
      let result;
      if (handle) {
        const token = crypto.randomUUID();
        try {
          await NetwardenImportStore.stageTransfer(token, handle);
          result = await request({...payload, source: {type: "file", filename: selected.name, token}});
        } finally {
          await NetwardenImportStore.takeTransfer(token).catch(() => {});
        }
      } else result = await request(payload);
      if (result.ok) return result;
      document.getElementById("collision-name").textContent = existingLabel || name;
      const choice = await NetwardenUI.chooseInDialog(document.getElementById("file-collision"));
      if (choice === "replace") payload.replaceSourceId = result.id;
      else if (choice === "keep") {
        delete payload.replaceSourceId;
        payload.keepBoth = true;
      } else return;
    }
  }

  async function importSubscription(address, category, preset) {
    if (!subscriptionsAllowed) throw new Error("regularWindowRequired");
    const location = new URL(NetwardenListSources.normalizeUrl(address));
    if (NetwardenListSources.needsDataConsent(location.href, category, preset) && !await NetwardenListSources.requestDataConsent()) {
      throw new Error("customSubscriptionConsent");
    }
    const name = await sourceName(location.host + location.pathname);
    const importToken = await beginImport(name, location.href);
    const selected = preset ? {preset} : {};
    const download = await chrome.runtime.sendMessage({type: "downloadSubscription", url: location.href, category, ...selected});
    if (!download?.ok) throw new Error(download?.error || "downloadFailed");
    return request({type: "importList", name, importToken, text: download.text,
      source: {type: "https", url: location.href, validators: download.validators, category, ...selected}});
  }

  async function importSource() {
    if (source.value === "file") return importFile(selectedHandle);
    if (source.value !== "url") {
      const preset = defaults.includes(source.value) ? source.value : undefined;
      return importSubscription(NetwardenListSources.presets[source.value], undefined, preset);
    }
    const entered = url.value;
    const result = await importSubscription(entered.trim());
    if (url.value === entered) url.value = "";
    return result;
  }

  window.addEventListener("pagehide", () => { url.value = ""; });

  for (const {category, input} of switches) {
    input.addEventListener("change", async () => {
      const item = subscription(category);
      const info = item && refresh[item.name];
      if (busy || !subscriptionsAllowed || (item && !info.viaCategory) || !!item === input.checked) {
        showCategories();
        return;
      }
      if (item) {
        showMessage("", category);
        await run(() => removeSubscription(item.name, info), "listRemoved", category);
      } else {
        showMessage("importing", category);
        await run(() => importSubscription(NetwardenListSources.categories[category], category), "listImported", category);
      }
      if (document.activeElement === document.body) input.focus({preventScroll: true});
    });
  }

  source.addEventListener("change", () => { showMessage(); showSource(); });
  addDefaults.addEventListener("click", async () => {
    if (busy || !subscriptionsAllowed || addDefaults.disabled) return;
    showMessage("importing");
    await run(() => request({type: "addDefaultLists"}), "defaultListsAdded");
  });
  choose.addEventListener("click", async () => {
    if (!canLink()) return file.click();
    try {
      const handle = await pickFile();
      if (handle) {
        selectedHandle = handle;
        file.value = "";
        showMessage();
        showSource();
      }
    } catch (error) { showMessage(error.message); }
  });
  copy.addEventListener("click", () => file.click());
  file.addEventListener("change", () => { selectedHandle = undefined; showMessage(); showSource(); });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (busy) return;
    showMessage("importing");
    void run(importSource, "listImported");
  });
  let active = false;
  function reloadLists() {
    if (!active) return;
    reloadNeeded = busy;
    if (!busy) void run(() => request({type: "getLists"}));
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") reloadLists();
  });
  (globalThis.NetwardenStorageChanges || chrome.storage.onChanged).addListener((changes, area) => {
    if (area === "local" && Object.hasOwn(changes, "listRefreshRevision")) {
      invalidateCount();
      if (!document.hidden) reloadLists();
    }
  });

  function localize(preference) {
    language = preference;
    showSource();
    showLists();
    showMessage(message, categoryMessage);
  }

  function start(enabled = true) {
    active = enabled;
    if (active) reloadLists();
  }

  function restored(result) {
    invalidateCount();
    summaries = result.lists;
    refresh = result.refresh || {};
    showMessage();
    showLists();
  }

  return Object.freeze({ localize, restored, start });
})();
