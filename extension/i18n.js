"use strict";

globalThis.NetwardenI18n = (() => {
  function resolveLanguage(preference) {
    const locales = preference && preference !== "auto" ? [preference] : [
      globalThis.chrome?.i18n?.getUILanguage?.(),
      ...(globalThis.navigator?.languages || []),
      globalThis.navigator?.language
    ];
    for (const locale of locales) {
      const language = String(locale || "").toLowerCase().split(/[-_]/)[0];
      if (Object.hasOwn(globalThis.NetwardenPageMessages, language)) return language;
    }
    return "en";
  }

  function t(preference, key, substitutions = {}) {
    const language = resolveLanguage(preference);
    const message = globalThis.NetwardenPageMessages[language][key]
      ?? globalThis.NetwardenInterfaceMessages?.[language][key]
      ?? key;
    return message.replace(/\{(\w+)\}/g, (original, name) =>
      Object.hasOwn(substitutions, name) ? String(substitutions[name]) : original
    );
  }

  return Object.freeze({ resolveLanguage, t });
})();
