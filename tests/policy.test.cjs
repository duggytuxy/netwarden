"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
require("../extension/threats.js");
require("../extension/policy.js");
const { defaults, normalizeHost, normalizeSettings, validPatch, compileHostRules, pausedSite, evaluate, isWebmail } = globalThis.NetwardenPolicy;
const source = "https://mail.example.test/inbox";

function blocked(target, patch = {}, origin = source) {
  return evaluate({ ...defaults(), enabled: true, ...patch }, origin, target).blocked;
}

test("new profiles start in standby with a webmail invitation", () => {
  assert.deepEqual(defaults(), {
    enabled: false, mode: "listed", allowlist: [], blocklist: [], pausedSites: [], webmailPrompt: true, language: "auto", theme: "auto",
    blockResources: true, blockDeceptive: true, cosmeticFiltering: true, blockUnsafePasswords: false,
    blockWebSockets: false, restrictBaseUri: false,
    protectDomains: false, protectedDomains: [], guardPasswordDestination: false,
    restrictScriptSources: false, scriptProfiles: [], restrictOutbound: false, outboundProfiles: []
  });
  assert.notEqual(defaults().blocklist, defaults().blocklist);
  assert.notEqual(defaults().pausedSites, defaults().pausedSites);
  assert.equal(blocked("https://outside.test"), false);
  assert.equal(blocked("https://denied.test", { enabled: false, blocklist: ["denied.test"] }), false);
});

test("the optional userinfo heuristic applies after manual exceptions in every mode", () => {
  const url = "https://trusted.test@target.test/path";
  assert.equal(blocked(url, {mode: "listed"}), true);
  assert.equal(blocked(url, {mode: "listed", blockDeceptive: false}), false);
  assert.equal(blocked(url, {mode: "listed", allowlist: ["target.test"]}), false);
  assert.equal(blocked(url, {allowlist:["target.test"], blocklist:["target.test"]}), true);
});

test("host entries canonicalize DNS names, IDNs and IP literals", () => {
  const cases = [
    [" Mail.Example.test. ", "mail.example.test"], ["localhost", "localhost"],
    ["bücher.example", "xn--bcher-kva.example"], ["[2001:0db8::1]", "[2001:db8::1]"],
    ["127.0.0.1", "127.0.0.1"], ["xn--bcher-kva.example", "xn--bcher-kva.example"],
    ["1-a.2b.us-east-1.example", "1-a.2b.us-east-1.example"]
  ];
  for (const [input, expected] of cases) assert.equal(normalizeHost(input), expected, input);
});

test("hostname entry rejects URLs, empty labels, wildcards, credentials and ambiguous IP spellings", () => {
  for (const input of [
    "https://example.test", "safe.test/path", "example.test:443", "*.example.test",
    "-", ".test", "double..test", "example.test..", "test%2eexample", "user@example.test",
    "0x7f000001", "127.1", "0177.0.0.1", "[::1]:443", "127.0.0.1?q",
    "a".repeat(64) + ".test", "a.0xff", "1.0xaa", "first-.example", "-first.example",
    ["a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(63)].join("."),
    "name\\path", "a\u0000b", null
  ]) assert.equal(normalizeHost(input), null, String(input));
});

test("stored settings recover field-by-field and input patches reject invalid fields", () => {
  for (const stored of [undefined, null, {}]) assert.equal(normalizeSettings(stored).mode, "external");
  assert.deepEqual(normalizeSettings({
    enabled: true, mode: "other", language: "other", allowlist: ["test", "TEST.", "a/b"], webmailPrompt: false
  }), { ...defaults(), enabled: true, mode: "external", allowlist: ["test"], webmailPrompt: false });
  for (const patch of [
    {}, [], null, { enabled: "true" }, { language: "invalid" }, { mode: "other" }, { theme: "unknown" },
    { allowlist: Array(257).fill("safe.test") }, { allowlist: ["bad:443"] },
    { blocklist: "test" }, { webmailPrompt: 0 }, { restrictBaseUri: "true" }, { unexpected: true }
  ]) assert.equal(validPatch(patch), false);
  assert.equal(validPatch({ ...defaults(), blocklist: ["safe.test"], language: "es" }), true);
  assert.equal(normalizeSettings({ theme: "dark" }).theme, "dark");
  assert.equal(validPatch({ theme: "light" }), true);
  assert.equal(normalizeSettings({ restrictBaseUri: "true" }).restrictBaseUri, false);
  assert.equal(normalizeSettings({ restrictBaseUri: true }).restrictBaseUri, true);
});

test("site pauses normalize independently of destination rules and preserve old profiles", () => {
  const legacy = {enabled: true, mode: "all", allowlist: ["allowed.test"]};
  assert.deepEqual(normalizeSettings(legacy).pausedSites, []);
  assert.equal(pausedSite(legacy, "allowed.test"), undefined);
  assert.equal(pausedSite({...legacy, pausedSites: "allowed.test"}, "allowed.test"), undefined);
  const hosts = [" Example.test. ", "example.test", "bücher.example", "192.0.2.1", "[2001:0db8::1]"];
  assert.ok(validPatch({pausedSites: hosts}));
  const settings = normalizeSettings({...legacy, pausedSites: hosts});
  assert.deepEqual(settings.pausedSites, ["example.test", "xn--bcher-kva.example", "192.0.2.1", "[2001:db8::1]"]);
  assert.deepEqual(settings.allowlist, legacy.allowlist);
  assert.equal(pausedSite(settings, "allowed.test"), undefined);
  assert.equal(pausedSite(settings, "shop.bücher.example"), "xn--bcher-kva.example");
  assert.equal(pausedSite(settings, "192.0.2.1"), "192.0.2.1");
  assert.equal(pausedSite(settings, "[2001:db8::1]"), "[2001:db8::1]");
  assert.equal(evaluate(settings, "https://other.test/", "https://example.test/").reason, "all");
  const full = Array.from({length: 256}, (_, i) => i + ".example");
  assert.ok(validPatch({pausedSites: full}));
  assert.ok(validPatch({pausedSites: []}));
  for (const pausedSites of [null, "example.test", [3], ["https://example.test"], ["*.example.test"],
    ["example.test:443"], [...full, "extra.test"]]) assert.equal(validPatch({pausedSites}), false);
});

test("site pauses match on DNS boundaries and respect manual blocks at any depth", () => {
  const settings = normalizeSettings({pausedSites: ["example.test", "shop.example.test", "under.blocked.test"],
    blocklist: ["bad.example.test", "blocked.test"], allowlist: ["under.blocked.test"]});
  assert.equal(pausedSite(settings, "example.test"), "example.test");
  assert.equal(pausedSite(settings, "child.EXAMPLE.test."), "example.test");
  assert.equal(pausedSite(settings, "deep.shop.example.test"), "example.test");
  for (const host of ["notexample.test", "example.test.invalid", "bad.example.test", "deep.bad.example.test",
    "under.blocked.test", "deeper.under.blocked.test", "https://example.test", null]) {
    assert.equal(pausedSite(settings, host), undefined, String(host));
  }
  assert.equal(pausedSite({...settings, blocklist: ["example.test"]}, "shop.example.test"), undefined);
});

test("external mode compares exact browser origins including scheme and effective port", () => {
  const external = { mode: "external" };
  for (const target of ["/inbox", "#next", "https://mail.example.test:443/inbox"]) {
    assert.equal(blocked(target, external), false, target);
  }
  for (const target of [
    "http://mail.example.test/inbox", "https://mail.example.test:444/",
    "//files.example.test", "https://mail.example.test@other.test", "mailto:help@example.test",
    "data:text/plain,preview", "javascript:void(0)", "http://["
  ]) assert.equal(blocked(target, external), true, target);
  assert.equal(blocked("https://mail.example.test", external, "null"), true);
});

test("explicit deny takes precedence over allow and mode at DNS label boundaries", () => {
  const patch = { blocklist: ["bad.example.test"], allowlist: ["example.test"] };
  for (const mode of ["external", "all", "listed"]) {
    for (const host of ["bad.example.test", "deep.bad.example.test", "bad.example.test.", "bad.example.test.."]) {
      assert.equal(blocked("https://" + host + "/", { ...patch, mode }), true, mode);
    }
    assert.equal(blocked("https://safebad.example.test", { ...patch, mode }), false);
    assert.equal(blocked("https://bad.example.test", { ...patch, mode }, "null"), true);
  }
  assert.equal(blocked("https://outside.test", { ...patch, mode: "listed" }), false);
  assert.equal(blocked("mailto:recipient@example.test", { mode: "listed" }), false);
  assert.equal(blocked("https://example.test.invalid", { ...patch, mode: "external" }), true);
  assert.equal(blocked("https://notexample.test", { ...patch, mode: "external" }), true);
  assert.equal(blocked("#next", { mode: "all" }), true);
});

test("the compiled host index preserves a blocked ancestor over a more specific allowed descendant", () => {
  const settings = { ...defaults(), enabled: true, mode: "listed",
    allowlist: ["trusted.blocked.test", "ok.test"], blocklist: ["blocked.test", "bad.ok.test"] };
  const rules = compileHostRules(settings);
  const from = new URL(source);
  const reason = host => evaluate(settings, from, new URL("https://" + host + "/"), rules).reason;
  assert.equal(reason("child.trusted.blocked.test"), "blocklist");
  assert.equal(reason("ok.test"), "allowlist");
  assert.equal(reason("child.bad.ok.test."), "blocklist");
  assert.equal(reason("notblocked.test"), "unlisted");
});

test("webmail recognition uses verified HTTPS host and mailbox path combinations", () => {
  for (const url of [
    "https://mail.google.com/mail/u/0/#inbox", "https://outlook.live.com/mail/0",
    "https://outlook.office.com/owa/", "https://outlook.office365.com/mail",
    "https://outlook.cloud.microsoft/", "https://mail.yahoo.com/d/folders/1",
    "https://mail.aol.com/", "https://mail.proton.me/u/1/inbox", "https://mail.protonmail.com/",
    "https://app.fastmail.com/mail/Inbox/"
  ]) assert.equal(isWebmail(url), true, url);
  for (const url of [
    "https://mail.google.com.attacker.test/mail", "https://mail.google.com@outside.test/",
    "http://mail.google.com/mail/", "https://user@mail.google.com/mail/", "https://outlook.live.com/calendar/",
    "https://outlook.live.com/mailbox/", "https://mail.google.com:444/mail", "about:blank",
    "https://app.fastmail.com/calendar", "https://mail.google.com/chat/"
  ]) assert.equal(isWebmail(url), false, url);
});

test("LinkedIn sponsored endpoint matching respects URL boundaries, manual rules and resource settings", () => {
  const config = { ...defaults(), enabled: true, mode: "listed" };
  const reason = (raw, changes = {}) => evaluate({ ...config, ...changes }, source, raw).reason;
  for (const url of ["https://www.linkedin.com/li/tscp/sct?sample=1", "http://linkedin.com:8000/li/tscp/sct/", "https://linkedin.com/li/tscp/sct#here"]) {
    assert.equal(reason(url), "siteAd");
    assert.equal(reason(url, { allowlist: ["linkedin.com"] }), "allowlist");
    assert.equal(reason(url, { blocklist: ["linkedin.com"] }), "blocklist");
    assert.equal(reason(url, { blockResources: false }), "unlisted");
  }
  for (const url of ["https://other.example/li/tscp/sct", "https://linkedin.com.example/li/tscp/sct",
    "https://www.linkedin.com/jobs/view/1", "https://www.linkedin.com/li/tscp/sct-more",
    "https://www.linkedin.com/jobs?next=/li/tscp/sct", "https://unused.linkedin.com/li/tscp/sct"]) {
    assert.equal(reason(url), "unlisted");
  }
});

test("optional defenses and script profiles have canonical, bounded and unambiguous scopes", () => {
  const legacy = normalizeSettings({enabled: true, mode: "all"});
  for (const key of ["protectDomains", "restrictScriptSources", "guardPasswordDestination"]) {
    assert.equal(legacy[key], false);
    assert.ok(!validPatch({[key]: 1}));
    assert.ok(validPatch({[key]: true}));
  }
  assert.deepEqual(legacy.protectedDomains, []);
  assert.deepEqual(legacy.scriptProfiles, []);
  const input = {protectedDomains: ["STORE.Test."], scriptProfiles: ["Shop.TEST  b\u00fccher.example", "other.test"]};
  assert.ok(validPatch(input));
  assert.deepEqual(normalizeSettings(input).protectedDomains, ["store.test"]);
  assert.deepEqual(normalizeSettings(input).scriptProfiles, ["shop.test xn--bcher-kva.example", "other.test"]);
  for (const value of ["", "test", "127.0.0.1", "[::1]", "https://shop.test/", "site.test:443", "x.test\u200b",
    "site.test\ncdn.test", "*.test", "site.test/path", null]) {
    assert.ok(!validPatch({protectedDomains: [value]}));
    assert.ok(!validPatch({scriptProfiles: [value]}));
    assert.ok(!validPatch({outboundProfiles: [value]}));
  }
  const sources = Array.from({length: 32}, (_, i) => i + ".example");
  const sites = sources.slice(0, 16);
  assert.ok(validPatch({protectedDomains: sources, scriptProfiles: sites}));
  assert.ok(!validPatch({protectedDomains: [...sources, "extra.test"]}));
  assert.ok(validPatch({scriptProfiles: [["shop.test", ...sources].join(" ")]}));
  for (const scriptProfiles of [null, [...sites, "extra.test"], ["shop.test","Shop.test."],
    ["a.shop.test", "SHOP.test"], ["shop.test", "x.shop.test"], ["store.test store.test"],
    [["shop.test", ...sources, "extra.test"].join(" ")]]) {
    assert.ok(!validPatch({scriptProfiles}));
    assert.ok(!validPatch({outboundProfiles: scriptProfiles}));
  }
  assert.ok(!validPatch({restrictOutbound: "on"}));
  assert.ok(validPatch({outboundProfiles: sites}));
  assert.deepEqual(normalizeSettings({outboundProfiles: input.scriptProfiles}).outboundProfiles,
    ["shop.test xn--bcher-kva.example", "other.test"]);
});

test("an invalid host cannot inherit a site level from the literal host null", () => {
  const settings = normalizeSettings({...defaults(), siteLevels: ["null essential"]});
  assert.equal(globalThis.NetwardenPolicy.filterLevel(settings, "null"), "essential");
  assert.equal(globalThis.NetwardenPolicy.filterLevel(settings, "bad_label.example"), "balanced");
});
