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
