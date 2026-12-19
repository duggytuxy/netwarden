"use strict";

globalThis.NetwardenBackupPanel = (() => {
  const file = document.getElementById("backup-file");
  const choose = document.getElementById("choose-backup");
  const save = document.getElementById("export-backup");
  const restore = document.getElementById("restore-backup");
  const status = document.getElementById("backup-status");
  const errors = new Set(["invalidBackup", "backupTooLarge", "backupChanged", "ruleLimit", "unsupportedRule", "storageError", "customSubscriptionConsent", "restoreUnconfirmed"]);
  let language = "auto", message = "", busy = false, allowed = false;

  function render() {
    choose.disabled = save.disabled = busy || !allowed;
    restore.disabled = choose.disabled || !file.files.length;
    document.getElementById("backup-name").textContent = file.files[0]?.name || "";
    status.dataset.error = String(errors.has(message));
    status.textContent = message ? NetwardenI18n.t(language, message) : "";
  }

  async function reviewSubscriptions(customSubscription) {
    const dialog = document.getElementById("backup-review");
    document.getElementById("backup-consent-help").hidden = !customSubscription;
    if (!customSubscription) return NetwardenUI.chooseInDialog(dialog);
    // The dialog close event runs after the activation that authorizes a Firefox permission request.
    const resume = dialog.querySelector('button[value="resume"]');
    let consent;
    const request = () => { consent = NetwardenListSources.requestDataConsent().catch(() => false); };
    resume.addEventListener("click", request);
    try {
      const decision = await NetwardenUI.chooseInDialog(dialog);
      if (decision === "resume" && !await consent) throw new Error("customSubscriptionConsent");
      return decision;
    } finally {
      resume.removeEventListener("click", request);
    }
  }

  async function sendTransfer(request) {
    if (!globalThis.NetwardenFirefox || request.type !== "restoreBackup") return chrome.runtime.sendMessage(request);
    let reply;
    try { reply = await chrome.runtime.sendMessage(request); }
    catch { /* The event page can stop after committing the catalog. */ }
    if (typeof reply?.ok === "boolean") return reply;

    // Wake the serialized recovery path once. The active settings alone cannot
    // prove which restore completed. Never replay a file or a consent decision.
    file.value = "";
    let timer;
    try {
      await Promise.race([
        chrome.runtime.sendMessage({type: "getSettings"}),
        new Promise(resolve => { timer = setTimeout(resolve, 2000); })
      ]);
    } catch { /* Keep the same warning if the status read fails. */ }
    finally { clearTimeout(timer); }
    throw new Error("restoreUnconfirmed");
  }

  async function transfer(isRestore, restored, prepare) {
    if (busy || !allowed) return;
    const token = crypto.randomUUID();
    busy = true;
    message = "backupWorking";
    render();
    let unlock;
    try {
      unlock = await prepare?.(isRestore);
      if (isRestore) {
        const selected = file.files[0];
        if (!selected?.size) throw new Error("invalidBackup");
        if (selected.size > NetwardenSettingsBackup.maxBytes) throw new Error("backupTooLarge");
        await NetwardenImportStore.stageTransfer(token, selected);
      }
      const request = {type: isRestore ? "restoreBackup" : "exportBackup", token};
      let result = await sendTransfer(request);
      while (isRestore && result?.error === "reviewSubscriptions") {
        document.getElementById("backup-origins").replaceChildren(...result.origins.map(origin => {
          const item = document.createElement("li");
          item.textContent = origin;
          return item;
        }));
        const decision = await reviewSubscriptions(result.customSubscription === true);
        if (decision !== "offline" && decision !== "resume") { message = ""; return; }
        result = await sendTransfer({...request, approval: result.approval, decision});
      }
      if (!result?.ok) throw new Error(result?.error);
      if (isRestore) {
        restored(result);
        file.value = "";
      } else {
        const blob = await NetwardenImportStore.takeTransfer(token);
        if (!blob) throw new Error("storageError");
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.download = "NETwarden-settings.netwarden";
        link.href = url;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
      message = isRestore ? "backupRestored" : "backupExported";
    } catch (error) {
      message = errors.has(error.message) ? error.message : "storageError";
    } finally {
      unlock?.();
      await NetwardenImportStore.takeTransfer(token).catch(() => {});
      busy = false;
      render();
    }
  }

  async function start(restored, prepare) {
    render();
    choose.addEventListener("click", () => file.click());
    file.addEventListener("change", () => { message = ""; render(); });
    save.addEventListener("click", () => transfer(false, restored, prepare));
    restore.addEventListener("click", () => transfer(true, restored, prepare));
    try {
      // Check the options tab before staging a private file in the extension database.
      const tab = await chrome.tabs.getCurrent();
      allowed = tab?.incognito === false && !chrome.extension.inIncognitoContext;
      if (!allowed) restore.closest("section").hidden = true;
    } catch {
      message = "storageError";
    }
    render();
  }

  function localize(preference) {
    language = preference;
    render();
  }

  return Object.freeze({start, localize});
})();
