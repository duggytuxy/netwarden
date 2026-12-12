"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
require("../extension/threats.js");
require("../extension/policy.js");
require("../extension/protection-rules.js");
require("../extension/request-matcher.js");

const mixed = new URL("https://g\u043eogle.com").hostname;
const doubleMixed = new URL("https://g\u043e\u03bfgle.com").hostname;
const doubleProton = new URL("https://\u0440r\u043eton.me").hostname;
const settings = { ...NetwardenPolicy.defaults(), enabled: true, mode: "listed" };
const decide = (url, patch = {}) => NetwardenPolicy.evaluate({...settings, ...patch}, "https://mail.example.test/", url);

test("embedding requires complete labels and two following labels outside an official domain", () => {
  for (const host of ["google.com.account.test", "login.paypal.com.fixture.test", "MICROSOFT.com.a.b.test."]) {
    assert.equal(decide("https://" + host + ":8443/help").reason, "deceptive", host);
  }
  for (const url of ["https://google.com.au/", "https://maps.google.com.au/", "https://accounts.google.com/",
    "https://examplegoogle.com.site.test/", "https://google.community.site.test/",
    "https://apple.com.docs.microsoft.com/", "https://example.test/google.com.account.test?q=paypal.com.x.test"]) {
    assert.equal(decide(url).blocked, false, url);
  }
});

test("a single mixed-script collision must reproduce a configured brand and its official suffix", () => {
  assert.equal(decide("https://mail." + mixed + "/").reason, "deceptive");
  for (const domain of ["bücher.test", "δοκιμή.test", "café.com", "g\u043eogle.test",
    "g\u043eogle.com.example", "more-g\u043eogle.com", "google.com"]) {
    assert.equal(decide("https://" + domain + "/").blocked, false, domain);
  }
  const lookalike = "https://" + mixed + "/";
  assert.equal(decide(lookalike, {blockDeceptive: false}).blocked, false);
  assert.equal(decide(lookalike, {allowlist: [mixed]}).reason, "allowlist");
  assert.equal(decide(lookalike, {allowlist: [mixed], blocklist: [mixed]}).reason, "blocklist");
});

test("two substitutions in the same brand label match across scripts, suffixes and subdomains", () => {
  for (const host of [doubleMixed, doubleProton]) {
    assert.equal(decide("https://" + host + "/").reason, "deceptive", host);
    assert.equal(decide("http://mail." + host + ".:8080/").reason, "deceptive", host);
  }
  const allowed = "trusted." + doubleMixed;
  assert.equal(decide("https://" + allowed + "/", {allowlist: [doubleMixed]}).reason, "allowlist");
  assert.equal(decide("https://" + doubleMixed + "/", {allowlist: [allowed]}).reason, "deceptive");
  assert.equal(decide("https://" + allowed + "/", {allowlist: [allowed], blocklist: [doubleMixed]}).reason, "blocklist");
  assert.equal(decide("https://" + doubleMixed + "/", {blockDeceptive: false}).blocked, false);
  for (const host of ["g\u043e\u03bfgle.test", "g\u043e\u03bfgles.com", doubleMixed + ".example.com",
    "\u0440r\u043eton.com", "proton.me", "bücher.com"]) {
    assert.equal(decide("https://" + host + "/").blocked, false, host);
  }
});

test("native lookalike rules cover typed navigations and retain manual, scheme and resource scope", async () => {
  const current = {
    settings: {...settings, allowlist: ["trusted.google.com.fixture.test", "allowed." + mixed, "trusted." + doubleMixed]},
    rules: [], catalog: {version: 0, entries: []}
  };
  const marker = {id: 4, priority: 1024, action: {type: "allow"},
    condition: {regexFilter: "^https?://$", resourceTypes: ["main_frame"]}};
  current.rules = [...NetwardenProtectionRules.build(current.settings), marker];
  const report = (url, type = "main_frame") => NetwardenRequestMatcher.match({
    tabId: 7, type, url, method: "GET", error: "net::ERR_BLOCKED_BY_CLIENT"
  }, current, () => { throw new Error("Unexpected feed read"); });
  assert.equal(await report("https://google.com.fixture.test:8443/path"), 56);
  assert.equal(await report("http://mail." + mixed + "/"), 57);
  assert.equal(await report("https://" + doubleMixed + "/"), 57);
  assert.equal(await report("https://mail." + doubleProton + "/"), 57);
  assert.equal(await report("https://trusted." + doubleMixed + "/"), null);
  assert.equal(await report("https://" + doubleMixed + "/thumbnail", "image"), null);
  assert.equal(await report("ftp://" + doubleMixed + "/"), null);
  assert.equal(await report("https://" + doubleMixed + ".example.com/"), null);
  assert.equal(await report("https://allowed." + mixed + "/"), null);
  assert.equal(await report("https://trusted.google.com.fixture.test/"), null);
  assert.equal(await report("https://parent.google.com.suffix.microsoft.com/"), null);
  assert.equal(await report("https://google.com.fixture.test/file", "image"), null);
  assert.equal(await report("https://safe.test/?url=https://google.com.fixture.test/"), null);
  assert.equal(await report("https://google.com.fixture.test@safe.test/"), 52);
  assert.equal(await report("ftp://" + mixed + "/"), null);
});

const risk = NetwardenThreats.domainRisk;

test("interaction checks require complete embedded names followed by at least two labels", () => {
  const domains = ["Example.Test.", "secure.example.co.uk"];
  for (const host of ["example.test.other.test", "login.EXAMPLE.TEST.a.b.test."]) {
    assert.deepEqual(risk(host, domains), {kind: "embeddedBrand", reference: "example.test", block: true});
  }
  assert.deepEqual(risk("secure.example.co.uk.other.test", domains),
    {kind: "embeddedBrand", reference: "secure.example.co.uk", block: true});
  assert.deepEqual(risk("login.google.com.other.test", domains),
    {kind: "embeddedBrand", reference: "google.com", block: true});
  assert.deepEqual(risk("example.test.other.test", [...domains, "other.test"]),
    {kind: "embeddedBrand", reference: "example.test", block: true});
  assert.deepEqual(risk("google.com.example.test", domains),
    {kind: "embeddedBrand", reference: "google.com", block: true});
  for (const host of ["example.test", "shop.example.test.", "example.test.au", "google.com.au",
    "notexample.test.other.test", "example.testing.other.test", "example.co.uk.other.test",
    "example.test.docs.microsoft.com", "google.com.docs.microsoft.com", "example.test.docs.example.test"]) {
    assert.equal(risk(host, domains), null, host);
  }
});

test("interaction checks recognize selected IDN collisions without expanding native rules", () => {
  const domains = ["example.test", "secure.example.co.uk", "dev-box.test"];
  const full = "\u0430\u0440\u0440\u04cf\u0435.com";
  const encoded = new URL("https://" + full).hostname;
  for (const host of [full, encoded, "mail." + encoded + "."]) {
    assert.deepEqual(risk(host, domains), {kind: "lookalike", reference: "apple.com", block: true});
  }
  assert.deepEqual(risk(encoded, [encoded]), {kind: "lookalike", reference: "apple.com", block: true});
  for (const [host, reference] of [
    ["ex\u0430mple.test", "example.test"], ["mail.\u0435\u0445\u0430m\u03c1l\u0435.test.", "example.test"],
    ["se\u0441ure.ex\u0430mple.co.uk", "secure.example.co.uk"], ["\u0501e\u03bd-box.test", "dev-box.test"],
    [mixed, "google.com"], [doubleMixed, "google.com"], [doubleProton, "proton.me"]
  ]) {
    assert.deepEqual(risk(host, domains), {kind: "lookalike", reference, block: true}, host);
  }
  assert.equal(NetwardenThreats.isLookalike(encoded), false);
  assert.equal(NetwardenThreats.rules([], 2).find(rule => rule.id === 57).condition.requestDomains.includes(encoded), false);
  for (const host of ["bücher.test", "δοκιμή.test", "café.com", "ex\u0430mple.org", "ex\u0430mple.test.other",
    "ex\u0430mplé.test", "my-ex\u0430mple.test", "ex\u0430mples.test", "ex\u0430mple.testable", "example.\u0442est",
    "ex\u0430mple.test.example.test", "xn--invalid-.test"]) {
    assert.equal(risk(host, domains), null, host);
  }
});

test("displayed domain mismatches are advisory and cannot downgrade a hostname block", () => {
  const domains = ["example.test"];
  for (const host of ["example.test.other", "notexample.test", "other.test", "192.0.2.1", "[2001:db8::1]"]) {
    assert.deepEqual(risk(host, domains, "Login.EXAMPLE.TEST."), {kind: "mismatch", reference: "example.test", block: false});
  }
  assert.deepEqual(risk("other.test", [], "accounts.google.com"), {kind: "mismatch", reference: "google.com", block: false});
  assert.deepEqual(risk("ex\u0430mple.test", domains, "google.com"), {kind: "lookalike", reference: "example.test", block: true});
  assert.deepEqual(risk("example.test.a.b", domains, "google.com"), {kind: "embeddedBrand", reference: "example.test", block: true});
  assert.equal(risk("www.example.test", domains, "login.example.test"), null);
  for (const displayed of ["other.test", "notexample.test", "example.test.other", "example.test@other.test",
    "https://example.test/", "example.test/path", null, 123]) {
    assert.equal(risk("unrelated.test", domains, displayed), null, displayed);
  }
});

test("typos are advisory and restricted to specific edits on an exact suffix", () => {
  const domains = ["example.test", "shop.test", "secure.co.uk"];
  for (const [host, reference] of [
    ["exampel.test", "example.test"], ["www.exxample.test", "example.test"], ["EXAMPLEE.TEST.", "example.test"],
    ["gogle.com", "google.com"], ["g00gle.com", "google.com"], ["paypa1.com", "paypal.com"],
    ["login.secuer.co.uk", "secure.co.uk"]
  ]) {
    assert.deepEqual(risk(host, domains), {kind: "typo", reference, block: false}, host);
  }
  for (const host of ["example.test", "exampel.org", "exampel.test.other", "exempla.test", "examples.test",
    "ex-am-ple.test", "samples.test", "shpo.test", "googles.com", "goggle.com", "secuer.uk"]) {
    assert.equal(risk(host, domains), null, host);
  }
});

test("interaction checks bound the reference list and ignore invalid host inputs", () => {
  const domains = Array.from({length: 32}, (_, i) => "company" + i + ".test");
  domains.push("extra.test");
  assert.deepEqual(risk("company31.test.other.test", domains),
    {kind: "embeddedBrand", reference: "company31.test", block: true});
  assert.equal(risk("extra.test.other.test", domains), null);
  assert.equal(risk("example.test.other.test", ["example.test/path", "test", {}, null]), null);
  assert.equal(risk("example.test.other.test", "example.test"), null);
  for (const host of [null, {}, 123, "example.test@other.test", "https://example.test", "x".repeat(1025), "x".repeat(64) + ".test"]) {
    assert.equal(risk(host, domains, "google.com"), null);
  }
});
