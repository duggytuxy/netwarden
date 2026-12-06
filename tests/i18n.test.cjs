"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const extension = path.join(__dirname, "..", "extension");
const read = file => fs.readFileSync(path.join(extension, file), "utf8");
const supported = ["de", "en", "es", "fr", "it", "nl", "pl", "pt"];

function loadCatalogs(interfacePage, browserLanguage = "en") {
  const context = vm.createContext({ chrome: { i18n: { getUILanguage: () => browserLanguage } } });
  const scripts = ["locale-data.js", "i18n.js"];
  if (interfacePage) scripts.push("locales/interface.js", "locales/warning.js");
  for (const file of scripts) vm.runInContext(read(file), context, { filename: file });
  return context;
}

function placeholders(message) {
  return [...message.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
}

test("all supported languages cover the same strings and substitutions", () => {
  const { NetwardenLanguageNames, NetwardenPageMessages, NetwardenInterfaceMessages } = loadCatalogs(true);
  assert.deepEqual(Object.keys(NetwardenLanguageNames).sort(), supported);
  for (const catalog of [NetwardenPageMessages, NetwardenInterfaceMessages]) {
    const keys = Object.keys(catalog.en).sort();
    assert.deepEqual(Object.keys(catalog).sort(), supported);
    for (const lang of supported) {
      assert.deepEqual(Object.keys(catalog[lang]).sort(), keys);
      for (const key of keys) {
        const value = catalog[lang][key];
        assert.equal(typeof value, "string", lang + "." + key);
        assert.ok(value.trim(), lang + "." + key);
        assert.deepEqual(placeholders(value), placeholders(catalog.en[key]));
      }
    }
  }
});

test("in-page messages load independently and honor region, preference and fallback", () => {
  const { NetwardenI18n, NetwardenInterfaceMessages } = loadCatalogs(false, "fr-CA");
  assert.equal(NetwardenInterfaceMessages, undefined);
  assert.equal(NetwardenI18n.t("auto", "enable"), "Activer");
  assert.equal(NetwardenI18n.t("IT", "enable"), "Attiva");
  assert.equal(NetwardenI18n.t("es-MX", "blockedTitle"), "Enlace bloqueado");
  assert.equal(NetwardenI18n.t("sv-SE", "enable"), "Enable");
  for (const [region, language] of [["de-AT", "de"], ["nl-BE", "nl"], ["pl-PL", "pl"], ["pt-BR", "pt"], ["pt_PT", "pt"]]) {
    assert.equal(NetwardenI18n.resolveLanguage(region), language);
    assert.notEqual(NetwardenI18n.t(region, "enable"), "Enable");
  }
  assert.equal(NetwardenI18n.resolveLanguage("toString"), "en");
});

test("validation messages interpolate line numbers in each language", () => {
  const { NetwardenI18n } = loadCatalogs(true);
  for (const language of supported) {
    const text = NetwardenI18n.t(language, "invalidHost", { line: 42 });
    assert.match(text, /42/);
    assert.doesNotMatch(text, /[{}]/);
  }
});

test("automatic language follows the browser UI then its ordered language preferences", () => {
  const context = loadCatalogs(true, "nl-BE");
  context.navigator = { languages: ["sv-SE", "fr-BE", "it-IT"], language: "fr-BE" };
  assert.equal(context.NetwardenI18n.resolveLanguage("auto"), "nl");
  context.chrome.i18n.getUILanguage = () => "sv-SE";
  assert.equal(context.NetwardenI18n.resolveLanguage("auto"), "fr");
  assert.equal(context.NetwardenI18n.resolveLanguage("es"), "es");
  context.chrome.i18n.getUILanguage = () => "it-CH";
  assert.equal(context.NetwardenI18n.resolveLanguage("auto"), "it");
});

test("every declared popup, options and warning label has a translation", () => {
  const { NetwardenI18n } = loadCatalogs(true);
  for (const html of ["popup.html", "options.html", "warning.html"]) {
    for (const match of read(html).matchAll(/data-i18n(?:-label)?="([^"]+)"/g)) {
      for (const language of supported) {
        assert.notEqual(NetwardenI18n.t(language, match[1]), match[1], language + "." + match[1]);
      }
    }
  }
});

test("native manifest localization is present and within Chromium length limits", () => {
  const manifest = JSON.parse(read("manifest.json"));
  const keys = [...new Set([...JSON.stringify(manifest).matchAll(/__MSG_(\w+)__/g)].map(match => match[1]))];
  const nativeLocales = supported.flatMap(language => language === "pt" ? ["pt_BR", "pt_PT"] : [language]);
  assert.deepEqual(fs.readdirSync(path.join(extension, "_locales")).sort(), nativeLocales.sort());
  for (const language of nativeLocales) {
    const native = JSON.parse(read("_locales/" + language + "/messages.json"));
    for (const key of keys) assert.ok(native[key]?.message, language + "." + key);
    assert.ok(native.extensionDescription.message.length <= 132);
  }
});

test("appearance follows system changes and preserves a manual override", () => {
  let systemChanged;
  const media = {
    matches: true,
    addEventListener(type, handler) {
      assert.equal(type, "change");
      systemChanged = handler;
    }
  };
  const root = { dataset: {} };
  const context = vm.createContext({
    document: { documentElement: root },
    matchMedia: query => {
      assert.equal(query, "(prefers-color-scheme: dark)");
      return media;
    }
  });
  vm.runInContext(read("ui.js"), context);
  assert.equal(root.dataset.appearance, "dark");
  context.NetwardenUI.setTheme("light");
  systemChanged();
  assert.equal(root.dataset.appearance, "light");
  context.NetwardenUI.setTheme("auto");
  assert.equal(root.dataset.appearance, "dark");
  media.matches = false;
  systemChanged();
  assert.equal(root.dataset.appearance, "light");
  context.NetwardenUI.setTheme("dark");
  assert.equal(root.dataset.appearance, "dark");
});

test("import statistics name each count in every supported language", () => {
  const { NetwardenI18n } = loadCatalogs(true);
  for (const language of supported) {
    const text = NetwardenI18n.t(language, "ruleCounts", { domains: 11, exceptions: 22, urls: 33, skipped: 44 });
    assert.match(text, /11.*22.*33.*44/);
    assert.doesNotMatch(text, /[{}]/);
  }
});
