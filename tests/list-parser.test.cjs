"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../extension/policy.js");
require("../extension/list-parser.js");
const { parse } = globalThis.NetwardenListParser;

test("imports domain and hosts formats with comments, aliases, IDNs and CRLF", () => {
  const result = parse([
    "\uFEFF# Domain blocklist", "! Updated today", "", "example.test", "EXAMPLE.TEST.",
    "0.0.0.0 first.test bücher.test localhost # annotations",
    "::1\tsecond.test", "127.0.0.1 localhost4.localdomain4", "127.0.0.1",
    "192.0.2.1 ordinary-hosts-record.test", "arbitrary-header", "site.localhost"
  ].join("\r\n"));
  assert.deepEqual(result, { domains: ["example.test", "first.test", "xn--bcher-kva.test", "second.test"],
    exceptions: [], urls: [], skipped: 5 });
});

test("accepts only whole-host adblock rules and preserves their exceptions", () => {
  const supported = ["[Adblock Plus 2.0]", "||blocked.test^", "@@||except.test^"];
  const unsupported = ["||scoped.test^$third-party", "@@||scoped.test^$domain=example.org",
    "||path.test/path", "||dns.test^$dnsrewrite=NOERROR", "||host.test^$important",
    "wild*.test", "||any.test", "cosmetic.test##div", "x.test#@#tag", "/example\\.test/",
    "example.test#%#//scriptlet('example')", "foo:bar", "/*/example.test^"];
  assert.deepEqual(parse(supported.concat(unsupported).join("\n")), {
    domains: ["blocked.test"], exceptions: ["except.test"], urls: [], skipped: unsupported.length
  });
});

test("browser filter presets accept explicit hosts only and leave ordinary imports unchanged", async () => {
  const text = ["||ads.test^", "@@||keep.ads.test^", "banner.js", "page.test.ad-row",
    "0.0.0.0 hosts.test", "https://cdn.test/script", "||dns.test^|", "||more.test^$all"].join("\n");
  const expected = {domains: ["ads.test"], exceptions: ["keep.ads.test"], urls: [], skipped: 6};
  assert.deepEqual(parse(text, {adblockOnly: true}), expected);
  assert.deepEqual(await NetwardenListParser.parseAsync(text, {adblockOnly: true, dnsEndAnchors: true}), expected);
  assert.deepEqual(parse(text), {domains: ["ads.test", "banner.js", "page.test.ad-row", "hosts.test"],
    exceptions: ["keep.ads.test"], urls: ["https://cdn.test/script"], skipped: 2});
});

test("only an explicit uAssets option imports whole-host all rules and exceptions", async () => {
  const text = ["||ads.test^$all", "@@||keep.ads.test^$all", "||ordinary.test^",
    "@@||also.ads.test^", "||ADS.test^$all", "||ads.test^$all"].join("\r\n");
  const preset = {adblockOnly: true, ublockAll: true};
  const expected = {domains: ["ads.test", "ordinary.test"], exceptions: ["keep.ads.test", "also.ads.test"],
    urls: [], skipped: 0};
  assert.deepEqual(parse(text, preset), expected);
  assert.deepEqual(await NetwardenListParser.parseAsync(text, preset), expected);
  for (const options of [undefined, {adblockOnly: true}, {dnsEndAnchors: true}, {ublockAll: "true"}]) {
    assert.deepEqual(parse(text, options), {domains: ["ordinary.test"], exceptions: ["also.ads.test"],
      urls: [], skipped: 4});
  }
});

test("all never widens scoped rules, paths, wildcards or document-only filters", () => {
  const unsupported = ["||docs.test^$doc", "||docs.test^$document", "||assets.test^$all,script",
    "@@||assets.test^$all,domain=publisher.test", "||assets.test^$third-party,all", "||ads.test^$all,important",
    "||path.test/path^$all", "||path.test/path$all", "|https://address.test/^$all", "https://url.test/path$all",
    "@@||user@host.test^$all", "||host.test:8080^$all", "||*.test^$all", "||dns.test^|$all", "||test^$all",
    "||localhost^$all", "||127.0.0.1^$all", "||open.test$all", "||multiple.test^$all$all",
    "||case.test^$ALL", "@@||wrong.test^$all,domain=other.test", "||example.test^$all # note"];
  const text = [...unsupported, "!#if env_chromium", "||conditional.test^$all", "!#endif",
    "!+ PLATFORM(windows)", "@@||hint.test^$all"].join("\n");
  assert.deepEqual(parse(text, {adblockOnly: true, ublockAll: true}), {
    domains: [], exceptions: [], urls: [], skipped: unsupported.length + 2
  });
});

test("all cancellations are exact, order independent and separate from bare host entries", () => {
  const options = {ublockAll: true};
  assert.deepEqual(parse("||cancel.test^$all\n||cancel.test^$all,badfilter", options),
    {domains: [], exceptions: [], urls: [], skipped: 0});
  const text = ["||before.test^$badfilter,all", "||before.test^$all", "@@||except.test^$all",
    "@@||except.test^$all,badfilter", "||ordinary.test^", "||ordinary.test^$all,badfilter",
    "||keep.test^$all", "||keep.test^$badfilter", "||keep.test^$all$badfilter",
    "||keep.test^$all,script,badfilter", "||separate.test^$all", "||separate.test^$badfilter,all",
    "0.0.0.0 separate.test", "||active.test^$all", "!#if false", "||active.test^$all,badfilter", "!#endif",
    "@@||keep.test^$all"].join("\n");
  assert.deepEqual(parse(text, options), {domains: ["ordinary.test", "keep.test", "separate.test", "active.test"],
    exceptions: ["keep.test"], urls: [], skipped: 3});
});

test("URL entries retain their exact path, case and query and never become domains", () => {
  const result = parse([
    "HTTPS://BÜCHER.test:443/Case?q=7&b=9", "https://xn--bcher-kva.test/Case?q=7&b=9",
    "http://example.test:8080/Path", "http://example.test", "https://bad.test/file$script",
    "https://bad.test/*", "https://bad.test/path|", "https://bad.test/#private",
    "https://user:pass@bad.test/", "http:///broken.test/", "https://bad.test\\a",
    "https://bad.test/search?q=two words", "javascript:void(0)", "http://bad.test^"
  ].join("\n"));
  assert.deepEqual(result, { domains: [], exceptions: [],
    urls: ["https://xn--bcher-kva.test/Case?q=7&b=9", "http://example.test:8080/Path", "http://example.test/"],
    skipped: 10 });
});

test("DNS end anchors apply only to whole-host rules in the AdGuard DNS preset", () => {
  const text = ["||ads.test^|", "@@||safe.ads.test^|", "@@|exact.ads.test^|", "@@-suffix.ads.test^|",
    "@@||wild-*.ads.test^|", "@@||scoped.ads.test^|$dnstype=A", "||cancel.test^|", "||cancel.test^|$badfilter"].join("\n");
  assert.deepEqual(parse(text, {dnsEndAnchors: true}), {
    domains: ["ads.test"], exceptions: ["safe.ads.test"], urls: [], skipped: 4
  });
  assert.deepEqual(parse(text), {domains: [], exceptions: [], urls: [], skipped: 6});
});

test("skips conditional branches, hints, Safari sections and continuation lines", () => {
  const result = parse([
    "!#if adguard", "||never.test^", "!#if nested", "nested.test", "!#else", "also.test", "!#endif",
    "!#else", "@@||still.never^", "!#endif", "!#include another-list.test",
    "!#safari_cb_affinity(privacy)", "||safari.test^", "!#safari_cb_affinity",
    "!+ PLATFORM(windows)", "! another comment", "windows.test", "||complex.test^ \\",
    "continued.test", "always.test", "!#if false", "unclosed.test"
  ].join("\n"));
  assert.deepEqual(result, { domains: ["always.test"], exceptions: [], urls: [], skipped: 9 });
});

test("badfilter cancels only matching unconditional text, in either order", () => {
  const result = parse([
    "||removed.test^", "||removed.test^$badfilter", "@@||exception.test^$badfilter",
    "@@||exception.test^", "||independent.test^", "||independent.test^$badfilter",
    "0.0.0.0 independent.test", "@@||independent.test^", "0.0.0.0 independent.test$badfilter",
    "||active.test^$script,badfilter", "||active.test^", "!#if false",
    "||active.test^$badfilter", "!#endif", "https://url.test/exact$badfilter", "https://url.test/exact"
  ].join("\n"));
  assert.deepEqual(result.domains, ["independent.test", "active.test"]);
  assert.deepEqual(result.exceptions, ["independent.test"]);
  assert.deepEqual(result.urls, []);
});

test("rejects oversized raw input atomically and skips oversized individual lines", () => {
  assert.throws(() => parse(null), TypeError);
  assert.throws(() => parse("a".repeat(32 * 1024 * 1024 + 1)), RangeError);
  assert.throws(() => parse("\u3000".repeat(12 * 1024 * 1024)), RangeError);
  const result = parse("https://large.test/" + "a".repeat(17000) + "\nvalid.test");
  assert.deepEqual(result, { domains: ["valid.test"], exceptions: [], urls: [], skipped: 1 });
});
