"use strict";

globalThis.NetwardenUI = (() => {
  const appearance = matchMedia("(prefers-color-scheme: dark)");
  let theme = "auto";

  function setTheme(preference = "auto") {
    theme = preference;
    const dark = theme === "dark" || (theme === "auto" && appearance.matches);
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.appearance = dark ? "dark" : "light";
  }

  appearance.addEventListener("change", () => setTheme(theme));
  setTheme();

  function localize(language) {
    const substitutions = { version: chrome.runtime.getManifest().version };
    const translate = (key) => NetwardenI18n.t(language, key, substitutions);
    document.documentElement.lang = NetwardenI18n.resolveLanguage(language);
    for (const element of document.querySelectorAll("[data-i18n]")) {
      element.textContent = translate(element.dataset.i18n);
    }
    for (const element of document.querySelectorAll("[data-i18n-label]")) {
      const label = translate(element.dataset.i18nLabel);
      element.setAttribute("aria-label", label);
      element.title = label;
    }
  }

  async function send(message) {
    const result = await chrome.runtime.sendMessage(message);
    if (!result?.ok || !result.settings) {
      throw new Error(result?.error || "Settings unavailable");
    }
    return result.settings;
  }

  function chooseInDialog(dialog) {
    dialog.returnValue = "";
    dialog.showModal();
    return new Promise(resolve => dialog.addEventListener("close", () => resolve(dialog.returnValue), {once: true}));
  }

  return Object.freeze({ localize, send, setTheme, chooseInDialog });
})();
