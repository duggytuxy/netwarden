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
  if (interfacePage) scripts.push("locales/interface.js", "locales/warning.js", "locales/dashboard.js", "locales/audit.js");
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

test("every declared popup, options, dashboard and warning label has a translation", () => {
  const { NetwardenI18n } = loadCatalogs(true);
  for (const html of ["popup.html", "options.html", "warning.html", "dashboard.html"]) {
    for (const match of read(html).matchAll(/data-i18n(?:-label)?="([^"]+)"/g)) {
      for (const language of supported) {
        assert.notEqual(NetwardenI18n.t(language, match[1]), match[1], language + "." + match[1]);
      }
    }
  }
});

test("every category has a distinct translated switch label in each language", () => {
  const context = loadCatalogs(true);
  vm.runInContext(read("list-sources.js"), context);
  const ids = Object.keys(context.NetwardenListSources.catalog);
  for (const language of supported) {
    const labels = ids.map(id => context.NetwardenInterfaceMessages[language]["category" + id[0].toUpperCase() + id.slice(1)]);
    assert.ok(labels.every(label => label?.trim()), language);
    assert.equal(new Set(labels).size, ids.length);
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

function auditFixture() {
  const snapshot = {
    schema: 2, scope: "local-configuration", capturedAt: 1800000000000, enabled: true, mode: "listed",
    protections: {blockResources: true, blockDeceptive: true, cosmeticFiltering: true, blockUnsafePasswords: false,
      blockWebSockets: false, restrictBaseUri: false, protectDomains: false, guardPasswordDestination: false,
      restrictScriptSources: false, restrictOutbound: false},
    counts: {allowlist: 0, blocklist: 1, pausedSites: 3, protectedDomains: 0, scriptProfiles: 0, outboundProfiles: 0},
    lists: {total: 1, categories: 1, files: 0, snapshots: 0, rules: 8, capacity: 4978, domains: 10000,
      urls: 5, exclusions: null, skipped: 2,
      https: {windowMs: 7200000, total: 1, recent: 1, failed: 0, overdue: 0, unknown: 0, rules: 8, recentRules: 8}},
    sample: {expected: 3, found: 2}
  };
  const ctx = loadCatalogs(true);
  ctx.TextEncoder = TextEncoder;
  for (const file of ["audit.js", "audit-pdf.js"]) vm.runInContext(read(file), ctx, {filename: file});
  return {ctx, snapshot};
}

test("dashboard export rejects extra data at every level and impossible sample sizes", () => {
  const {ctx, snapshot} = auditFixture();
  const valid = ctx.NetwardenAudit.validSnapshot;
  assert.ok(valid(snapshot));
  for (const section of [snapshot, snapshot.protections, snapshot.counts, snapshot.sample, snapshot.lists, snapshot.lists.https]) {
    section.url = "https://private.example/token";
    assert.equal(valid(snapshot), false);
    delete section.url;
  }
  for (const found of [-1, 0.5, 4, "3"]) assert.equal(valid({...snapshot, sample: {expected: 3, found}}), false);
  assert.equal(valid({...snapshot, enabled: false}), false);
  snapshot.lists.https.recentRules++;
  assert.equal(valid(snapshot), false);
});

test("each audit stage has a static two-page PDF in every language and identifies the paired JSON", () => {
  const {ctx, snapshot} = auditFixture();
  const data = {version: JSON.parse(read("manifest.json")).version, ...snapshot};
  const hash = require("node:crypto").createHash("sha256").update(JSON.stringify(data, null, 2)).digest("hex");
  for (const lang of supported) {
    const t = key => ctx.NetwardenI18n.t(lang, key);
    const refs = ctx.NetwardenAudit.references(t);
    assert.ok(refs[0].iso.includes(t("auditAnnex") + " A · A.8.23"));
    assert.match(refs[1].nis, /21\(2\)\(e\).*6\.3/);
    for (const stage of ["initial", "surveillance", "renewal"]) {
      const pdf = Buffer.from(ctx.NetwardenPdf.create({data, stage, hash, t, lang})).toString("ascii");
      assert.match(pdf, /^%PDF-1\.4/);
      assert.equal(pdf.match(/\/Type \/Page\b/g).length, 2);
      assert.equal(pdf.split(Buffer.from(hash).toString("hex")).length, 3);
      assert.doesNotMatch(pdf, /\/(?:JavaScript|OpenAction|Launch|URI|EmbeddedFile)\b/);
      assert.ok(pdf.endsWith("%%EOF\n"));
    }
  }
});

test("KPI collection stays independent from browser history and the automatic block cache", () => {
  const manifest = JSON.parse(read("manifest.json"));
  for (const group of ["permissions", "optional_permissions"]) assert.ok(!manifest[group]?.includes("history"));
  const worker = read("background.js");
  const report = worker.slice(worker.indexOf("function dashboardSnapshot("), worker.indexOf("chrome.runtime.onMessage.addListener", worker.indexOf("function dashboardSnapshot(")));
  assert.match(report, /getDynamicRules/);
  assert.doesNotMatch(report + read("dashboard.js") + read("audit.js") + read("audit-pdf.js"),
    /\b(?:automaticBlocks|history|fetch|XMLHttpRequest)\b/);
});

test("the dashboard and PDF distinguish empty selected profiles without changing the aggregate schema", () => {
  const {ctx, snapshot} = auditFixture();
  const data = {...snapshot, version: JSON.parse(read("manifest.json")).version};
  const {noSites, validSnapshot} = ctx.NetwardenAudit;
  for (const [key, list] of [["restrictOutbound", "outboundProfiles"], ["restrictScriptSources", "scriptProfiles"]]) {
    assert.equal(noSites(data, key), false);
    data.protections[key] = true;
    assert.equal(noSites(data, key), true);
    assert.ok(validSnapshot(snapshot));
    const hash = require("node:crypto").createHash("sha256").update(JSON.stringify(data, null, 2)).digest("hex");
    for (const lang of supported) {
      const t = name => ctx.NetwardenI18n.t(lang, name);
      const pdf = Buffer.from(ctx.NetwardenPdf.create({data, stage: "initial", hash, t, lang})).toString("ascii");
      assert.ok(pdf.includes(Buffer.from(t("dashNoSites"), "latin1").toString("hex")), lang);
    }
    data.counts[list] = 1;
    assert.equal(noSites(data, key), false);
  }
  assert.equal(noSites(data, "blockResources"), false);
});
