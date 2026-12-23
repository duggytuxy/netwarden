"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const files = ["browser-api", "threats", "policy", "locale-data", "i18n", "cosmetic", "content"].map((name) =>
  readFileSync(path.join(__dirname, "..", "extension", name + ".js"), "utf8"));
const settle = () => new Promise(resolve => setImmediate(resolve));

class MouseEvent {}

class EventSource {
  listeners = new Map();
  options = new Map();
  addEventListener(type, handler, options) {
    if (options?.signal?.aborted) return;
    this.options.set(type, options);
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(handler);
    this.listeners.set(type, listeners);
    options?.signal?.addEventListener("abort", () => {
      listeners.splice(listeners.indexOf(handler), 1);
    }, { once: true });
  }
  emit(type, extra = {}) {
    const event = {
      type, isTrusted: true, cancelable: true, stopped: false, defaultPrevented: false, timeStamp: performance.now(),
      composedPath: () => [event.target], stopPropagation() {},
      stopImmediatePropagation() { this.stopped = true; },
      preventDefault() { this.defaultPrevented = true; }, ...extra
    };
    if (type === "click" && !extra.plainEvent) Object.setPrototypeOf(event, MouseEvent.prototype);
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
      if (event.stopped) break;
    }
    return event;
  }
}

class Element extends EventSource {
  children = [];
  get firstElementChild() { return this.children[0] ?? null; }
  constructor(localName, attributes = {}) {
    super();
    this.localName = localName;
    this.namespaceURI = "http://www.w3.org/1999/xhtml";
    this.attributes = new Map(Object.entries(attributes));
  }
  querySelectorAll(selector) {
    if (selector !== "*") return [];
    this.treeQueries = (this.treeQueries || 0) + 1;
    return this.children.flatMap(child => [child, ...child.querySelectorAll("*")]);
  }
  append(...children) {
    for (const child of children) child.parent = this;
    this.children.push(...children);
  }
  remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  getAttributeNS(ns, key) { return this.getAttribute(ns + ":" + key); }
  setAttribute(key, value) { this.attributes.set(key, value); }
  attachShadow({ mode }) {
    this.root = new ShadowRoot("shadow");
    this.root.mode = mode;
    return this.root;
  }
}
class HTMLFormElement extends Element {
  controls = [];
  get elements() { return this.controls; }
}
class HTMLAnchorElement extends Element {}
class HTMLAreaElement extends HTMLAnchorElement {}
for (const key of ["protocol", "username", "password", "hostname", "origin", "pathname", "search"]) {
  Object.defineProperty(HTMLAnchorElement.prototype, key, {
    get() { return URL.parse(this.getAttribute("href"), this.baseURI)?.[key] ?? ""; }
  });
}
class HTMLInputElement extends Element {
  matches(selector) { return selector === ":disabled" && !!this.disabled; }
  closest(selector) { return selector === "datalist" && this.parent?.localName === selector ? this.parent : null; }
}
class ShadowRoot extends Element {}

function page({ url = "https://inbox.example/mail", settings = { enabled: true },
  iframe = false, incognito = false, origin = new URL(url).origin, initialReply, autoNavigation, watchRoots = false,
  retired = false, update = false, sheets = [], marker, firefox = false } = {}) {
  const document = new EventSource();
  document.readyState = "loading";
  document.adoptedStyleSheets = [...sheets];
  document.baseURI = url;
  document.querySelector = () => null;
  document.getElementsByTagName = () => ({*[Symbol.iterator]() {
    const base = document.querySelector("base[target]");
    if (base) yield base;
  }});
  document.documentElement = new Element("html");
  document.createElement = name => new Element(name);
  const window = new EventSource();
  window.top = iframe ? {} : window;
  window.navigation = new EventSource();
  const timers = new Map();
  const messages = [];
  const payloads = [];
  const clock = { now: Date.now() };
  let receive, rootChanged, descendantsChanged;
  let parsedSheets = 0;
  const observations = new Map();
  const chrome = {
    dom: { openOrClosedShadowRoot: node => node.root || null },
    extension: { inIncognitoContext: incognito },
    runtime: { id: retired ? undefined : "cabfdgebfbmllpfkbnjebfggmgidngkp",
      onMessage: {addListener(handler) { receive = handler; }},
      async sendMessage(message) {
      messages.push(message.type);
      payloads.push(message);
      if (messages.length === 1 && initialReply) return initialReply;
      if (message.type !== "getSettings" || message.includeSettings === false) return {ok: true};
      return { ok: true, settings, autoNavigation };
    } }
  };
  const context = vm.createContext({ window, document, location: new URL(url), chrome, origin, URL, AbortController,
    Date: class extends Date { static now() { return clock.now; } },
    ...(watchRoots ? {MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(target, options) {
        if (target === document && !options.subtree) rootChanged = this.callback;
        if (target === document && options.subtree) descendantsChanged = this.callback;
        if (target instanceof ShadowRoot) observations.set(target, (observations.get(target) || 0) + 1);
      }
      disconnect() {}
    }} : {}),
    MouseEvent, HTMLElement: Element, Element, ShadowRoot, HTMLFormElement, HTMLInputElement, HTMLAnchorElement, HTMLAreaElement,
    CSSStyleSheet: class {
      replaceSync(css) {
        parsedSheets++;
        this.css = css;
        this.cssRules = [{type: 1, cssText: css}];
      }
    }, setTimeout(callback, delay) {
      timers.set(callback, delay);
      return callback;
    }, clearTimeout(callback) { timers.delete(callback); } });
  function inject() {
    if (firefox) context.NetwardenFirefox = true;
    for (const script of files) vm.runInContext(script, context);
  }
  function signalUpdate() {
    vm.runInContext(readFileSync(path.join(__dirname, "../extension/update-context.js"), "utf8"), context);
  }
  function preview() {
    vm.runInContext(readFileSync(path.join(__dirname, "../extension/first-mask.js"), "utf8"), context);
  }
  if (update) signalUpdate();
  if (marker === "before") preview();
  inject();
  if (marker === "after") preview();

  function make(tag, attributes = {}) {
    const constructors = {form: HTMLFormElement, input: HTMLInputElement, a: HTMLAnchorElement, area: HTMLAreaElement};
    const Constructor = constructors[tag] || Element;
    const node = new Constructor(tag, attributes);
    node.baseURI = document.baseURI;
    node.ownerDocument = document;
    return node;
  }
  function activate(type, path, extra = {}) {
    return window.emit(type, { target: path[0], composedPath: () => path, ...extra });
  }
  return { document, window, chrome, make, activate, inject, signalUpdate, preview, messages, payloads, clock,
    added: nodes => descendantsChanged([{addedNodes: nodes}]), observations,
    get cosmetic() { return context.NetwardenCosmetic; },
    get parsedSheets() { return parsedSheets; },
    interactions: () => structuredClone(context.NetwardenInteractionSummary?.()),
    replaceDocument() {
      window.listeners.clear();
      document.listeners.clear();
      document.documentElement = make("html");
      rootChanged([]);
    },
    receive(message, sender = {id: chrome.runtime.id}) { receive(message, sender); },
    change(patch) {
      settings = { ...settings, ...patch };
      receive({type: "refreshDocumentSettings", settings}, {id: chrome.runtime.id});
    },
    tick(delay) {
      for (const [callback, ms] of [...timers]) {
        if (ms <= delay && timers.delete(callback)) callback();
      }
    },
    notice: () => document.documentElement.children.at(-1),
    noticeBody: () => document.documentElement.children.at(-1).root.children[0].children[0].children[1].textContent
  };
}

test("the session marker covers only common slots and hands one sheet to the final policy", async () => {
  for (const marker of ["before", "after"]) {
    const reply = Promise.withResolvers();
    const theme = {};
    const p = page({marker, sheets: [theme], initialReply: reply.promise});
    const sheet = p.document.adoptedStyleSheets[1];
    const early = sheet.css;
    assert.match(early, /div\[data-ad-slot\]/);
    assert.match(early, /a\[href\]/);
    assert.doesNotMatch(early, /display: contents|data-ad-unit-id/);
    p.preview();
    assert.deepEqual(p.messages, ["getSettings"]);
    reply.resolve({ok: true, settings: {enabled: true, filterLevel: "enhanced"}});
    await settle();
    p.tick(500);
    assert.deepEqual([...p.document.adoptedStyleSheets], [theme, sheet]);
    assert.ok(sheet.css.includes(early));
    assert.match(sheet.css, /data-ad-unit-id/);
    p.change({enabled: false});
    p.preview();
    assert.deepEqual([...p.document.adoptedStyleSheets], [theme]);
  }
});

test("an unconfirmed mask expires and stale replies cannot defeat a pause", async () => {
  for (const action of ["timeout", "refresh", "refused", "replacement", "failed"]) {
    const reply = Promise.withResolvers();
    const theme = {};
    const p = page({marker: "after", watchRoots: true, sheets: [theme], initialReply: reply.promise});
    assert.equal(p.document.adoptedStyleSheets.length, 2);
    if (action === "refresh") p.change({enabled: false});
    if (action === "replacement") p.replaceDocument();
    if (action === "timeout") p.tick(150);
    if (action === "refused") reply.resolve({ok: false, error: "notAllowed"});
    if (action === "failed") reply.reject(new Error("Context lost"));
    await settle();
    p.preview();
    assert.deepEqual([...p.document.adoptedStyleSheets], [theme]);
    reply.resolve({ok: true, settings: {enabled: true}});
    await settle();
    assert.equal(p.document.adoptedStyleSheets.length, ["timeout", "replacement"].includes(action) ? 2 : 1);
  }
});

test("the marker never anticipates a private, inherited, opaque or recovering document", async () => {
  for (const scenario of [{incognito: true}, {iframe: true}, {origin: "null"}, {update: true},
    {retired: true}, {url: "about:blank", origin: "https://inbox.example"}]) {
    const p = page({...scenario, marker: "before", initialReply: new Promise(() => {})});
    p.preview();
    assert.equal(p.document.adoptedStyleSheets.length, 0);
  }
});

test("a replacement can retire one interrupted preview and preserves ambiguous sheets", async () => {
  const prior = page({marker: "before", initialReply: new Promise(() => {})});
  const [partial] = prior.document.adoptedStyleSheets;
  const theme = {cssRules: [{type: 1, cssText: "body { color: green; }"}]};
  for (const enabled of [false, true]) {
    for (const timing of ["early", "pending", "late"]) {
      const p = page({settings: {enabled}, update: timing === "early", sheets: [theme, partial]});
      if (timing === "pending") p.signalUpdate();
      await settle();
      if (timing === "late") p.signalUpdate();
      p.change({enabled: false});
      assert.deepEqual([...p.document.adoptedStyleSheets], [theme]);
    }
  }
  const copies = [theme, partial, {cssRules: structuredClone(partial.cssRules)}];
  const p = page({update: true, sheets: copies});
  await settle();
  p.change({enabled: false});
  assert.deepEqual([...p.document.adoptedStyleSheets], copies);
});

test("overlapping injections register one guard and keep ownership of its cosmetic sheet", async () => {
  const p = page();
  const engine = p.cosmetic;
  p.inject();
  await settle();
  assert.deepEqual(p.messages, ["getSettings"]);
  const [sheet] = p.document.adoptedStyleSheets;
  assert.ok(sheet);
  p.inject();
  await settle();
  assert.equal(p.cosmetic, engine);
  assert.equal(p.window.listeners.get("click").length, 1);
  assert.deepEqual(p.messages, ["getSettings"]);
  p.change({ mode: "all" });
  assert.deepEqual([...p.document.adoptedStyleSheets], [sheet]);
  const link = p.make("a", { href: "/local" });
  assert.ok(p.activate("click", [link], { isTrusted: true, button: 0 }).defaultPrevented);
  assert.deepEqual(p.messages, ["getSettings", "getSettings", "blockedInteraction"]);
  p.change({ enabled: false });
  assert.equal(p.document.adoptedStyleSheets.length, 0);
  assert.equal(p.activate("click", [link]).defaultPrevented, false);
});

test("capture handles dynamically added, nested and explicit button links", async () => {
  const p = page();
  await settle();
  const link = p.make("a", { href: "https://other.example/" });
  const button = p.make("button");
  for (const [type, extra] of [
    ["click", { ctrlKey: true }], ["keydown", { key: "Enter" }],
    ["auxclick", { button: 1 }], ["contextmenu", {}], ["dragstart", {}]
  ]) {
    const event = p.activate(type, [button, link], extra);
    assert.ok(event.defaultPrevented && event.stopped, type);
  }
  assert.equal(p.notice().getAttribute("data-netwarden-notice"), "blocked");
  assert.equal(p.activate("click", [p.make("button", { "data-href": "//other.example/" })]).stopped, true);
  assert.equal(p.activate("keydown", [p.make("span", { role: "button", "data-url": "//other.example/" })],
    { key: " " }).stopped, true);
  assert.equal(p.activate("keydown", [link], { key: " " }).stopped, false);
  assert.equal(p.activate("auxclick", [link], { button: 2 }).stopped, false);
  assert.equal(p.activate("click", [p.make("a", { href: "/folder/1" })]).stopped, false);
  assert.equal(p.activate("click", [button]).stopped, false);
});

test("counts only genuine, newly canceled primary and middle clicks, with no destination data", async () => {
  const p = page();
  await settle();
  const link = p.make("a", { href: "https://other.example/private?token=sample" });
  const blocked = () => p.payloads.filter(message => message.type === "blockedInteraction");
  p.activate("click", [link], { isTrusted: true, button: 0, detail: 1 });
  p.activate("auxclick", [link], { isTrusted: true, button: 1 });
  assert.equal(blocked().length, 2);
  for (const [type, extra] of [
    ["contextmenu", { isTrusted: true }],
    ["dragstart", { isTrusted: true }], ["click", { isTrusted: true, button: 2 }],
    ["click", { isTrusted: true, button: 0, defaultPrevented: true }]
  ]) {
    assert.ok(p.activate(type, [link], extra).defaultPrevented);
  }
  p.activate("click", [p.make("a", { href: "/local" })], { isTrusted: true, button: 0 });
  assert.equal(p.interactions().counts.mode, 2);
  p.change({ enabled: false });
  p.activate("click", [link], { isTrusted: true, button: 0 });
  assert.equal(p.interactions().counts.mode, 0);
  assert.deepEqual(blocked().map(message => Object.keys(message)), [["type"], ["type"]]);
});

test("the interaction breakdown is local to a confirmed regular main document", async () => {
  for (const options of [{incognito: true}, {incognito: null}, {iframe: true}, {origin: "null"}]) {
    const p = page(options);
    await settle();
    p.change({enabled: true, mode: "all"});
    assert.ok(p.activate("click", [p.make("a", {href: "/private"})], {button: 0}).defaultPrevented);
    assert.equal(p.interactions(), undefined);
    assert.deepEqual({...p.payloads.at(-1)}, {type: "blockedInteraction"});
  }
});

test("only fixed counters survive an interaction, and only for the current document and policy", async () => {
  const p = page({settings: {enabled: true, mode: "all", blocklist: ["deny.test"]}, watchRoots: true});
  await settle();
  const click = href => p.activate("click", [p.make("a", {href, target: "_blank"})], {button: 0});
  const empty = {counts: {siteAd: 0, deceptive: 0, unsafePassword: 0, domainBlocked: 0,
    passwordDestination: 0, blocklist: 0, mode: 0, other: 0}, limited: false};
  assert.deepEqual(p.interactions(), empty);
  for (const href of ["/ordinary", "https://deny.test/private?token=sample", "mailto:fixture@example.test"]) {
    assert.ok(click(href).defaultPrevented);
  }
  const expected = {counts: {...empty.counts, mode: 1, blocklist: 1, other: 1}, limited: false};
  p.inject();
  p.change({language: "fr", theme: "dark"});
  assert.deepEqual(p.interactions(), expected);
  assert.ok(p.payloads.slice(1).every(message => Object.keys(message).join() === "type"));
  p.change({blocklist: ["elsewhere.test"]});
  assert.deepEqual(p.interactions(), empty);
  click("/again");
  p.change({blockDeceptive: false});
  assert.deepEqual(p.interactions(), empty);
  click("/again");
  p.window.emit("pageshow", {persisted: true, isTrusted: false});
  assert.equal(p.interactions().counts.mode, 1);
  p.window.emit("pageshow", {persisted: true});
  await settle();
  assert.deepEqual(p.interactions(), empty);
  click("/again");
  p.replaceDocument();
  assert.deepEqual(p.interactions(), empty);
  click("/again");
  assert.equal(p.interactions().counts.mode, 1);
});

test("each interaction counter saturates independently and flags dropped counts", async () => {
  const p = page({settings: {enabled: true, mode: "all", blocklist: ["deny.test"]}});
  await settle();
  p.document.documentElement = null; // No notification UI needed for this counter test.
  const link = p.make("a", {href: "/ordinary"});
  const click = () => p.activate("click", [link], {button: 0});
  for (let i = 0; i < 10000; i++) click();
  assert.equal(p.interactions().counts.mode, 10000);
  assert.equal(p.interactions().limited, false);
  click();
  link.setAttribute("href", "https://deny.test/");
  click();
  assert.equal(p.interactions().counts.mode, 10000);
  assert.equal(p.interactions().counts.blocklist, 1);
  assert.equal(p.interactions().limited, true);
  p.change({enabled: false});
  assert.equal(p.interactions().limited, false);
  assert.equal(p.interactions().counts.mode, 0);
});

test("scripted non-navigation events leave page handlers and notices alone", async () => {
  const p = page({settings: {enabled: true, mode: "listed", blocklist: ["deny.example"]}});
  await settle();
  for (const host of ["allow.example", "deny.example"]) {
    const href = "https://" + host + "/article";
    const link = p.make("a", {href});
    for (const type of ["keydown", "contextmenu", "auxclick", "dragstart", "submit"]) {
      const event = p.activate(type, [link], {isTrusted: false, key: "Enter", button: 1});
      assert.equal(event.defaultPrevented, false);
      assert.equal(event.stopped, false);
    }
    for (const node of [link, p.make("button", {"data-url": href}), p.make("span", {role: "link", "data-url": href})]) {
      assert.equal(p.activate("click", [node], {isTrusted: false, button: 0}).defaultPrevented, false);
    }
  }
  assert.equal(p.notice(), undefined);
  assert.deepEqual(p.messages, ["getSettings"]);
});

test("scripted real links retain in-page protections outside native network coverage", async () => {
  const p = page({settings: {enabled: true, mode: "external"}});
  await settle();
  const mail = p.make("a", {href: "mailto:person@example.test"});
  const click = {isTrusted: false, button: 0};
  assert.equal(p.activate("click", [mail], {...click, plainEvent: true}).defaultPrevented, false);
  assert.equal(p.activate("click", [mail], click).defaultPrevented, true);
  const sameSite = p.make("a", {href: p.document.baseURI.replace("https://", "https://sub.")});
  assert.equal(p.activate("click", [sameSite], click).defaultPrevented, true);
  const custom = p.make("button", {"data-url": "mailto:person@example.test"});
  assert.equal(p.activate("click", [custom], click).defaultPrevented, false);
  const privatePage = page({incognito: true, settings: {enabled: true, mode: "all"}});
  const frame = page({iframe: true, settings: {enabled: true, mode: "listed", blockResources: false, blocklist: ["deny.example"]}});
  await settle();
  const child = privatePage.make("a", {href: "https://destination.example/", target: "_blank"});
  assert.equal(privatePage.activate("click", [child], click).defaultPrevented, true);
  const frameButton = frame.make("span", {role: "link", "data-href": "https://deny.example/"});
  assert.equal(frame.activate("click", [frameButton], click).defaultPrevented, false);
  assert.equal(p.notice(), undefined);
  assert.deepEqual(p.messages, ["getSettings"]);
});

test("deceptive native destinations increment the aggregate and redact credentials in warnings", async () => {
  const p = page({ settings: { enabled: true, mode: "listed" } });
  await settle();
  const href = "https://fixture:sample@BÜCHER.test/private?token=sample";
  const click = { isTrusted: true, button: 0, detail: 1 };
  const link = p.make("a", { href });
  assert.ok(p.activate("click", [link], click).stopped);
  const form = p.make("form", { action: href });
  const submitter = p.make("button");
  submitter.form = form;
  submitter.type = "submit";
  assert.ok(p.activate("click", [submitter, form], click).stopped);
  assert.ok(p.activate("click", [p.make("button", { "data-href": href })], click).stopped);
  assert.ok(p.activate("click", [link], { ...click, isTrusted: false }).stopped);
  assert.equal(p.interactions().counts.deceptive, 3);
  p.change({ blocklist: ["xn--bcher-kva.test"] });
  assert.ok(p.activate("click", [link], click).stopped);
  p.change({ allowlist: ["xn--bcher-kva.test"], blocklist: [] });
  assert.equal(p.activate("click", [link], click).stopped, false);
  const reports = p.payloads.filter(x => x.type === "blockedInteraction").map(x => ({ ...x }));
  for (const warning of p.payloads.filter(x => x.type === "openLinkWarning")) {
    assert.equal(warning.target, "https://redacted@xn--bcher-kva.test/");
  }
  assert.deepEqual(reports, [
    { type: "blockedInteraction" },
    { type: "blockedInteraction" },
    { type: "blockedInteraction" }, { type: "blockedInteraction" }
  ]);
});

test("a deceptive hostname counts a trusted interaction without adding a host to the report", async () => {
  const p = page({settings: {enabled: true, mode: "listed"}});
  await settle();
  const link = p.make("a", {href: "https://paypal.com.fixture.test/path?private=value"});
  const click = {isTrusted: true, button: 0, detail: 1};
  assert.ok(p.activate("click", [link], click).stopped);
  assert.deepEqual(p.payloads.filter(x => x.type === "blockedInteraction").map(x => ({...x})), [
    {type: "blockedInteraction"}
  ]);
});

test("legacy projections never turn an imported host into a document rule", async () => {
  const projection = {version: 3, hosts: [{host: "known.test", expiresAt: Date.now() + 60000}]};
  for (const context of [{}, {iframe: true}, {incognito: true}]) {
    const p = page({...context, settings: {enabled: true, mode: "listed"}, autoNavigation: projection});
    await settle();
    const link = p.make("a", {href: "https://known.test/path"});
    for (const event of ["click", "auxclick", "keydown"]) {
      assert.equal(p.activate(event, [link], {button: event === "auxclick" ? 1 : 0, key: "Enter"}).stopped, false);
    }
    assert.deepEqual(p.messages, ["getSettings"]);
    p.change({blocklist: ["known.test"]});
    assert.ok(p.activate("click", [link], {button: 0}).stopped);
  }
});

test("regular and private documents use the same redacted warning request", async () => {
  for (const incognito of [false, true]) {
    const p = page({incognito, settings: {enabled: true, mode: "listed"}});
    await settle();
    const link = p.make("a", {href: "https://name@known.test/"});
    assert.ok(p.activate("click", [link], {button: 0}).stopped);
    assert.deepEqual(p.payloads.slice(-2).map(row => ({...row})), [
      {type: "blockedInteraction"}, {type: "openLinkWarning", target: "https://redacted@known.test/"}
    ]);
  }
});

test("sponsored LinkedIn links stop on keyboard or new-tab activation and count only the interaction", async () => {
  const url = "https://www.linkedin.com/feed/";
  const p = page({ url, settings: { enabled: true, mode: "listed" } });
  await settle();
  const ad = p.make("a", { href: "/li/tscp/sct?sample=1", target: "_blank" });
  assert.ok(p.activate("keydown", [ad], { key: "Enter", isTrusted: true }).stopped);
  assert.ok(p.activate("click", [ad], { isTrusted: true, button: 0, detail: 0 }).stopped);
  const reports = () => p.payloads.filter(message => message.type === "blockedInteraction");
  assert.deepEqual(reports().map(m => ({...m})), [{ type: "blockedInteraction" }]);
  assert.equal(p.interactions().counts.siteAd, 1);
  assert.equal(p.activate("click", [p.make("a", { href: "/jobs/view/1" })]).stopped, false);
  p.change({ allowlist: ["linkedin.com"] });
  assert.equal(p.activate("click", [ad]).stopped, false);
  p.change({ allowlist: [], blockResources: false });
  assert.equal(p.activate("click", [ad]).stopped, false);
  assert.equal(reports().length, 1);
  const privatePage = page({ url, incognito: true, settings: { enabled: true, mode: "listed" } });
  await settle();
  assert.ok(privatePage.activate("auxclick", [ad], { isTrusted: true, button: 1 }).stopped);
  assert.deepEqual(Object.keys(privatePage.payloads.at(-1)), ["type"]);
});

test("keyboard repeats, releases and keyboard-generated clicks count as one activation", async () => {
  const p = page();
  await settle();
  const button = p.make("button", { "data-href": "https://other.example/" });
  const key = { key: " ", isTrusted: true };
  p.activate("keydown", [button], { ...key, timeStamp: 10 });
  p.activate("keydown", [button], { ...key, repeat: true, timeStamp: 500 });
  p.activate("keyup", [button], { ...key, timeStamp: 4000 });
  p.activate("click", [button], { isTrusted: true, button: 0, detail: 0, timeStamp: 4001 });
  assert.equal(p.messages.filter(value => value === "blockedInteraction").length, 1);
  assert.equal(p.interactions().counts.mode, 1);
  p.activate("keydown", [button], { ...key, key: "Enter", timeStamp: 4100 });
  p.activate("click", [button], { isTrusted: true, button: 0, detail: 1, timeStamp: 4101 });
  assert.equal(p.messages.filter(value => value === "blockedInteraction").length, 3);
});

test("a form blocked on submit counts once per matching input activation", async () => {
  const p = page();
  await settle();
  const form = p.make("form", { action: "https://other.example/send" });
  const field = p.make("input");
  field.form = form;
  field.type = "text";
  const count = () => p.messages.filter(type => type === "blockedInteraction").length;
  // A programmatic requestSubmit() may itself carry isTrusted.
  assert.ok(p.activate("submit", [form], { isTrusted: true, timeStamp: 10 }).stopped);
  assert.equal(count(), 0);
  p.activate("keydown", [field, form], { key: "Enter", isTrusted: true, timeStamp: 20 });
  const otherForm = p.make("form", { action: "https://different.example/send" });
  p.activate("submit", [otherForm], { isTrusted: true, timeStamp: 21 });
  p.activate("submit", [form], { isTrusted: true, timeStamp: 22 });
  p.activate("submit", [form], { isTrusted: true, timeStamp: 23 });
  assert.equal(count(), 1);
  p.activate("keydown", [field, form], { key: "Enter", isTrusted: true, timeStamp: 30 });
  p.activate("submit", [form], { isTrusted: true, timeStamp: 2300 });
  assert.equal(count(), 1);
  assert.equal(p.interactions().counts.mode, 1);
});

test("closed shadow listeners attribute the same trusted event to one activation", async () => {
  const p = page();
  await settle();
  const host = p.make("div");
  const root = host.attachShadow({ mode: "closed" });
  const link = p.make("a", { href: "https://other.example" });
  const event = p.activate("click", [host], { isTrusted: true, button: 0, detail: 1 });
  assert.equal(event.defaultPrevented, false);
  event.target = link;
  event.composedPath = () => [link, root, host];
  for (const capture of root.listeners.get("click")) capture(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(p.messages.filter(type => type === "blockedInteraction").length, 1);
});

test("mail and blocked notices follow explicit theme changes and the automatic setting", async () => {
  const p = page({ url: "https://mail.google.com/mail/", settings: { enabled: false } });
  await settle();
  const card = p.notice().root.children[0];
  assert.equal(card.getAttribute("data-theme"), "auto");
  p.change({ theme: "dark" });
  assert.equal(card.getAttribute("data-theme"), "dark");
  p.change({ enabled: true });
  p.activate("click", [p.make("a", { href: "https://other.example/" })]);
  const blocked = p.notice().root.children[0];
  assert.equal(blocked.getAttribute("data-theme"), "dark");
  p.change({ theme: "light" });
  assert.equal(blocked.getAttribute("data-theme"), "light");
  p.change({ theme: "auto" });
  assert.equal(blocked.getAttribute("data-theme"), "auto");
});

test("ad-slot cleanup is reversible, respects document rules and preserves existing page sheets", async () => {
  const p = page({ settings: { enabled: false } });
  const existing = { css: "body { display: block }" };
  p.document.adoptedStyleSheets = [existing];
  await settle();
  assert.deepEqual(p.document.adoptedStyleSheets, [existing]);
  p.change({ enabled: true });
  const sheet = p.document.adoptedStyleSheets[1];
  assert.match(sheet.css, /div-gpt-ad-/);
  assert.ok(sheet.css.includes('iframe:is([id^="google_ads_iframe_"], [name^="google_ads_iframe_"], [id^="aswift_"]):not([srcdoc])'));
  assert.ok(sheet.css.includes('iframe[src^="https://securepubads.g.doubleclick.net/gampad/ads?"]'));
  assert.match(sheet.css, /display: none !important/);
  assert.match(sheet.css, /\[data-ez-ph-id\]/);
  assert.match(sheet.css, /ezoic-pub-ad-placeholder-/);
  assert.match(sheet.css, /position: fixed !important/);
  assert.match(sheet.css, /display: contents !important/);
  p.change({ language: "en" });
  assert.equal(p.document.adoptedStyleSheets[1], sheet);
  p.change({ cosmeticFiltering: false });
  assert.deepEqual([...p.document.adoptedStyleSheets], [existing]);
  p.change({ cosmeticFiltering: true, allowlist: ["inbox.example"] });
  assert.deepEqual([...p.document.adoptedStyleSheets], [existing]);
  p.change({ blocklist: ["inbox.example"] });
  assert.equal(p.document.adoptedStyleSheets.length, 2);
  p.change({ enabled: false });
  assert.deepEqual([...p.document.adoptedStyleSheets], [existing]);
});

// Exercise the aggregate accounting separately from CSS matching. Chromium's
// site fixtures check the selectors against actual elements and live edits.
function cosmeticFixture() {
  const pageSheet = {};
  const document = {adoptedStyleSheets: [pageSheet], body: {}};
  const fixture = {document, pageSheet, nodes: [], walkers: 0, visited: 0, changes: 0, time: 0};
  class Sample {
    constructor(kind = "plain", display = "none") {
      this.kind = kind;
      this.display = display;
    }
    matches(selector) {
      return this.kind === "balanced" ? selector.includes("ins.adsbygoogle") :
        this.kind === "enhanced" && selector.includes("[data-gpt-slot]");
    }
    closest() { return this.hidden; }
    contains(node) { return node.parent === this; }
    get textContent() { throw new Error("Page text is private"); }
    get href() { throw new Error("Addresses are private"); }
  }
  fixture.node = (...args) => new Sample(...args);
  document.createTreeWalker = (root, filter) => {
    assert.equal(root, document.body);
    assert.equal(filter, 1);
    fixture.walkers++;
    let index = 0;
    return {nextNode() { fixture.visited++; return fixture.nodes[index++]; }};
  };
  const location = new URL("https://article.example/");
  const context = vm.createContext({document, location, URL, NodeFilter: {SHOW_ELEMENT: 1}, Node: Sample, Element: Sample,
    performance: {now() { return fixture.time++; }},
    getComputedStyle(node) { return {display: node.display}; },
    CSSStyleSheet: class { replaceSync(css) { this.css = css; fixture.changes++; } }
  });
  for (const file of ["threats", "policy", "cosmetic"]) {
    vm.runInContext(readFileSync(path.join(__dirname, "..", "extension", file + ".js"), "utf8"), context);
  }
  fixture.apply = (filterLevel, patch = {}) => context.NetwardenCosmetic.apply(
    {...context.NetwardenPolicy.defaults(), enabled: true, filterLevel, ...patch}, location);
  fixture.summary = () => structuredClone(context.NetwardenCosmetic.summary());
  fixture.freeze = () => { context.performance.now = () => 0; };
  return fixture;
}

test("the cosmetic summary runs on demand, counts each placement once and never returns page data", () => {
  const f = cosmeticFixture();
  const blank = {hidden: 0, enhanced: 0, limited: false};
  const parent = f.node("balanced");
  f.nodes = [parent, Object.assign(f.node("enhanced"), {parent}), f.node("enhanced"),
    Object.assign(f.node("balanced"), {hidden: true}), f.node("balanced", "block"),
    Object.assign(f.node("enhanced"), {style: {display: "none"}}), Object.assign(f.node("plain"), {matches: "shadowed"})];
  assert.deepEqual(f.summary(), blank);
  f.apply("balanced");
  f.apply("balanced", {language: "fr"});
  assert.equal(f.changes, 1);
  assert.equal(f.walkers, 0);
  assert.deepEqual(f.summary(), {hidden: 1, enhanced: 0, limited: false});
  f.apply("enhanced");
  assert.equal(f.walkers, 1);
  assert.equal(f.document.adoptedStyleSheets.length, 2);
  assert.deepEqual(f.summary(), {hidden: 2, enhanced: 1, limited: false});
  f.nodes = [];
  assert.deepEqual(f.summary(), blank);
  for (const patch of [{allowlist: ["article.example"]}, {enabled: false}, {cosmeticFiltering: false}, {filterLevel: "essential"}]) {
    f.apply("enhanced");
    f.apply("enhanced", patch);
    assert.deepEqual([...f.document.adoptedStyleSheets], [f.pageSheet]);
    assert.deepEqual(f.summary(), blank);
  }
  assert.equal(f.walkers, 3);
});

test("cosmetic summaries stop at independent document, placement, candidate and time budgets", () => {
  const f = cosmeticFixture();
  f.apply("enhanced");
  f.nodes = Array.from({length: 5000}, () => f.node());
  assert.deepEqual(f.summary(), {hidden: 0, enhanced: 0, limited: true});
  assert.ok(f.visited <= 160);
  f.freeze();
  f.visited = 0;
  assert.ok(f.summary().limited);
  assert.equal(f.visited, 4097);
  f.nodes = Array.from({length: 170}, () => f.node("enhanced", "block"));
  assert.deepEqual(f.summary(), {hidden: 0, enhanced: 0, limited: true});
  f.nodes = Array.from({length: 101}, () => f.node("enhanced"));
  assert.deepEqual(f.summary(), {hidden: 100, enhanced: 100, limited: true});
});

test("form submission honors submitter overrides, the base URL and method=dialog", async () => {
  const p = page();
  await settle();
  p.document.baseURI = "https://other.example/";
  const form = p.make("form", { action: "", method: "post" });
  assert.equal(p.activate("submit", [form]).stopped, false);
  const submitter = p.make("button", { formaction: "send" });
  submitter.form = form;
  submitter.type = "submit";
  assert.equal(p.activate("submit", [form], { submitter }).stopped, true);
  assert.equal(p.activate("click", [submitter, form]).stopped, true);
  submitter.setAttribute("formmethod", "dialog");
  assert.equal(p.activate("submit", [form], { submitter }).stopped, false);
  form.setAttribute("action", "https://other.example/");
  // Named form controls can shadow methods and reflected properties on a real form.
  form.getAttribute = p.make("input", { name: "getAttribute" });
  assert.equal(p.activate("submit", [form]).stopped, true);
});

test("native password submissions honor transport, method and manual destination rules without reading values", async () => {
  const p = page({ settings: { enabled: true, mode: "listed", blockUnsafePasswords: true } });
  await settle();
  const form = p.make("form");
  const field = p.make("input", { name: "test-field" });
  field.type = "password";
  Object.defineProperty(field, "value", { get() { throw new Error("Password field value was read"); } });
  form.controls.push(field);
  Object.defineProperty(form, "elements", { value: field });
  const button = p.make("button");
  button.form = form;
  button.type = "submit";
  const send = () => p.activate("submit", [form], { submitter: button, isTrusted: true });

  assert.equal(p.activate("click", [button, form], { isTrusted: true, button: 0 }).defaultPrevented, false);
  const blocked = send();
  assert.ok(blocked.defaultPrevented);
  assert.equal(blocked.stopped, false);
  assert.equal(p.notice().getAttribute("data-netwarden-notice"), "unsafePassword");
  assert.deepEqual({ ...p.payloads.at(-1) }, { type: "blockedInteraction" });
  assert.equal(p.interactions().counts.unsafePassword, 1);
  for (const method of ["GET", "Unrecognized", ""]) {
    form.setAttribute("method", method);
    assert.ok(send().defaultPrevented, method);
  }
  form.setAttribute("method", "POST");
  assert.equal(send().defaultPrevented, false);
  button.setAttribute("formaction", "http://sub.destination.test/receive");
  assert.ok(send().defaultPrevented);
  p.change({ allowlist: ["destination.test"] });
  assert.equal(send().defaultPrevented, false);
  p.change({ blocklist: ["sub.destination.test"] });
  assert.equal(send().stopped, true);
  // A submission without a new gesture cannot replace the original password notice.
  assert.equal(p.notice().getAttribute("data-netwarden-notice"), "unsafePassword");
  p.change({ allowlist: [], blocklist: [] });
  button.setAttribute("formmethod", "Dialog");
  assert.equal(send().defaultPrevented, false);
  button.setAttribute("formaction", "");
  button.setAttribute("formmethod", "GET");
  assert.ok(send().defaultPrevented);
  for (const [option, enabled] of [["blockUnsafePasswords", false], ["blockUnsafePasswords", true], ["enabled", false]]) {
    p.change({ [option]: enabled });
    assert.equal(send().defaultPrevented, enabled);
  }
});

test("password checks inspect only named participating inputs of the submitted form", async () => {
  const p = page({ settings: { enabled: true, mode: "listed" } });
  await settle();
  const form = p.make("form");
  const field = p.make("input");
  form.controls.push(field);
  const send = () => p.activate("submit", [form]).defaultPrevented;
  field.type = "password";
  field.setAttribute("name", "sample");
  assert.equal(send(), false, "the password check starts off");
  p.change({ blockUnsafePasswords: true });
  field.setAttribute("name", "");
  assert.equal(send(), false);
  field.setAttribute("name", "sample");
  field.disabled = true;
  assert.equal(send(), false);
  field.disabled = false;
  field.type = "text";
  assert.equal(send(), false);
  field.type = "password";
  assert.ok(send());
  p.make("datalist").append(field);
  assert.equal(send(), false);
  assert.equal(p.activate("submit", [p.make("form")]).defaultPrevented, false);
});

test("recognizes retargeted activation inside a closed shadow root during capture", async () => {
  const p = page();
  await settle();
  const host = p.make("div");
  const shadow = host.attachShadow({ mode: "closed" });
  const link = p.make("a", { href: "https://other.example/" });
  assert.equal(p.activate("click", [host]).stopped, false);
  const inside = shadow.emit("click", { target: link, composedPath: () => [link, shadow, host] });
  assert.equal(inside.defaultPrevented, true);
});

test("a blocked link inside an open shadow root still registers its local form guard", async () => {
  const p = page();
  await settle();
  const host = p.make("div");
  const root = host.attachShadow({ mode: "open" });
  const link = p.make("a", { href: "https://other.example/" });
  assert.ok(p.activate("click", [link, root, host]).defaultPrevented);
  const form = p.make("form", { action: "https://other.example/send" });
  assert.ok(root.emit("submit", { target: form, composedPath: () => [form, root] }).defaultPrevented);
});

test("an already retired context does not read settings or attach document guards", async () => {
  const p = page({retired: true, watchRoots: true});
  await settle();
  assert.deepEqual(p.messages, []);
  assert.equal(p.window.listeners.size, 0);
  assert.equal(p.document.listeners.size, 0);
  assert.equal(p.document.adoptedStyleSheets.length, 0);
});

test("an invalidated extension context retires its page and closed-root guards", async () => {
  for (const idCleared of [true, false]) {
    const p = page();
    await settle();
    const host = p.make("div");
    const shadow = host.attachShadow({ mode: "closed" });
    const link = p.make("a", { href: "https://other.example/" });
    const inside = () => shadow.emit("click", { target: link, composedPath: () => [link, shadow, host] });
    p.activate("click", [host]);
    assert.ok(inside().defaultPrevented);

    if (idCleared) delete p.chrome.runtime.id;
    p.chrome.dom.openOrClosedShadowRoot = () => { throw new Error("Extension context invalidated."); };
    assert.equal(p.activate("click", [host]).defaultPrevented, false);
    assert.equal(inside().defaultPrevented, false);
    assert.equal(p.activate("click", [link]).defaultPrevented, false);
    p.window.emit("pageshow", { isTrusted: true, persisted: true });
    await settle();
    assert.deepEqual(p.messages, ["getSettings"]);
  }
});

test("ordinary links are still guarded when the live context lacks the shadow DOM API", async () => {
  const p = page();
  await settle();
  delete p.chrome.dom;
  assert.ok(p.activate("click", [p.make("a", { href: "https://other.example/" })]).defaultPrevented);
  assert.equal(p.activate("click", [p.make("a", { href: "/local" })]).defaultPrevented, false);
});

test("uses the inherited origin in srcdoc frames independently of their base URL", async () => {
  const p = page({ url: "about:srcdoc", iframe: true, origin: "https://inbox.example" });
  await settle();
  p.document.baseURI = "https://other.example/";
  assert.equal(p.activate("click", [p.make("a", { href: "x" })]).stopped, true);
  assert.equal(p.activate("click", [p.make("a", { href: "https://inbox.example/folder" })]).stopped, false);
  assert.equal(p.messages.includes("getSettings"), true);
});

test("a site-specific invalidation reloads the receiving page and rejects a stale first reply", async () => {
  const initialReply = Promise.withResolvers();
  const p = page({settings: {enabled: true, mode: "all"}, initialReply: initialReply.promise});
  assert.equal(p.interactions(), undefined);
  const notify = {type: "refreshDocumentSettings"};
  p.receive(notify, {id: "other-extension"});
  p.receive(notify, {id: p.chrome.runtime.id, tab: {id: 4}});
  assert.deepEqual(p.messages, ["getSettings"]);
  p.receive(notify);
  initialReply.resolve({ok: true, settings: {enabled: false}});
  await settle();
  assert.deepEqual(p.messages, ["getSettings", "getSettings"]);
  const click = () => p.activate("click", [p.make("a", {href: "/local"})], {button: 0}).stopped;
  assert.ok(click());
  assert.equal(p.interactions().counts.mode, 1);
  p.chrome.runtime.sendMessage = async () => { throw new Error("Worker suspended"); };
  p.receive(notify);
  assert.equal(p.interactions(), undefined);
  await settle();
  assert.ok(click());
  assert.equal(p.interactions(), undefined);
});

test("an older worker reply cannot undo an authenticated settings notification", async () => {
  const initialReply = Promise.withResolvers();
  const p = page({settings: {enabled: false}, initialReply: initialReply.promise});
  p.change({enabled: true, mode: "all"});
  initialReply.resolve({ok: true, settings: {enabled: false}});
  await settle();
  assert.ok(p.activate("click", [p.make("a", {href: "/folder"})]).stopped);
  assert.equal(p.payloads.filter(m => m.type === "getSettings").length, 2);
});

test("cold Chromium documents retry lost replies with a limit and never retry a refusal", async () => {
  for (const scenario of ["late", "permanent", "refused", "paused", "gecko"]) {
    const p = page({url: "https://www.linkedin.com/feed/", firefox: scenario === "gecko",
      initialReply: Promise.resolve({ok: false, error: scenario === "refused" ? "notAllowed" : "storageError"})});
    let attempts = 1;
    p.chrome.runtime.sendMessage = async () => {
      if (++attempts === 3 && scenario === "late") return {ok: true, settings: {enabled: true}};
      throw new Error("Missing reply");
    };
    await settle();
    p.tick(150);
    await settle();
    if (scenario === "paused") p.change({enabled: false});
    for (const delay of [500, 1250, 5000]) {
      p.tick(delay);
      await settle();
    }
    assert.equal(attempts, {late: 3, permanent: 4, refused: 1, paused: 2, gecko: 2}[scenario]);
    assert.equal(p.document.adoptedStyleSheets.length, Number(scenario === "late"));
  }
});

test("an isolated replacement can reconnect an unanswered guard once without replaying stale settings", async () => {
  for (const stale of [false, true]) {
    const reply = Promise.withResolvers();
    const p = page({initialReply: reply.promise, settings: {enabled: !stale}});
    p.signalUpdate();
    p.inject();
    p.signalUpdate();
    await settle();
    reply.resolve({ok: true, settings: {enabled: stale}});
    await settle();
    assert.deepEqual(p.messages, ["getSettings", "getSettings"]);
    assert.equal(p.document.adoptedStyleSheets.length, Number(!stale));
  }
});

test("a uniform first mask covers confirmed LinkedIn reservations and expires without a reply", async () => {
  for (const host of ["www.linkedin.com", "www.linkedin.com.example"]) {
    const profile = page({url: "https://" + host + "/in/example/", marker: "before", initialReply: new Promise(() => {})});
    const [mask] = profile.document.adoptedStyleSheets;
    assert.equal(mask.css.includes("right-rail-ad-banner"), host === "www.linkedin.com");
    assert.equal(mask.css.includes("promoted-badge"), host === "www.linkedin.com");
    profile.tick(150);
    assert.equal(profile.document.adoptedStyleSheets.length, 0);
    const replaced = page({url: "https://" + host + "/feed/", update: true,
      settings: {enabled: false}, sheets: [mask]});
    await settle();
    assert.equal(replaced.document.adoptedStyleSheets.length, 0);
  }
});

test("only a transient initial read failure retries, without overriding newer choices", async () => {
  for (const error of ["notAllowed", "storageError"]) {
    const p = page({settings: {enabled: true, mode: "all"}, initialReply: Promise.resolve({ok: false, error})});
    await settle();
    assert.equal(p.activate("click", [p.make("a", {href: "/local"})]).stopped, false);
    p.tick(150);
    await settle();
    assert.equal(p.messages.length, error === "storageError" ? 2 : 1);
    assert.equal(p.activate("click", [p.make("a", {href: "/local"})]).stopped, error === "storageError");
  }
  const p = page({initialReply: Promise.resolve({ok: false, error: "storageError"})});
  await settle();
  p.change({enabled: false});
  p.tick(150);
  await settle();
  assert.deepEqual(p.messages, ["getSettings"]);
});

test("restores and site invalidations retry a transient read once per current revision", async () => {
  for (const restore of [true, false]) {
    for (const failure of ["lost", "storageError", "notAllowed", "persistent", "superseded", "retired"]) {
      const p = page({settings: {enabled: false}});
      await settle();
      let reads = 0;
      p.chrome.runtime.sendMessage = async message => {
        assert.equal(message.type, "getSettings");
        reads++;
        if (failure === "notAllowed") return {ok: false, error: "notAllowed"};
        if (failure === "persistent" || reads === 1) {
          if (failure === "lost") throw new Error("Worker suspended");
          return {ok: false, error: "storageError"};
        }
        return {ok: true, settings: {enabled: true, mode: "listed"}};
      };
      if (restore) p.window.emit("pageshow", {persisted: true});
      else p.receive({type: "refreshDocumentSettings"});
      await settle();
      assert.equal(reads, 1);
      assert.equal(p.document.adoptedStyleSheets.length, 0);
      if (failure === "superseded") p.change({enabled: false});
      if (failure === "retired") p.chrome.runtime.id = undefined;
      for (let i = 0; i < 3; i++) {
        p.tick(150);
        await settle();
      }
      const recovered = failure === "lost" || failure === "storageError";
      assert.equal(reads, recovered || failure === "persistent" ? 2 : 1, failure);
      assert.equal(p.document.adoptedStyleSheets.length, recovered ? 1 : 0, failure);
    }
  }
});

test("document registration reads settings once and rechecks restored active pages", async () => {
  const p = page({settings: {enabled: false}});
  await settle();
  assert.deepEqual(p.messages, ["getSettings"]);
  p.change({enabled: true});
  p.change({theme: "light"});
  assert.deepEqual(p.messages, ["getSettings", "getSettings"]);
  p.window.emit("pageshow", {isTrusted: false, persisted: true});
  p.window.emit("pageshow", {isTrusted: true, persisted: false});
  await settle();
  assert.equal(p.messages.length, 2);
  p.window.emit("pageshow", {isTrusted: true, persisted: true});
  await settle();
  assert.equal(p.messages.length, 3);
});

test("settings notifications accept only the extension worker", async () => {
  const p = page({settings: {enabled: false}});
  await settle();
  const notification = {type: "refreshDocumentSettings", settings: {enabled: true, mode: "all"}};
  const link = p.make("a", {href: "/local"});
  for (const sender of [{id: "other-extension"}, {id: p.chrome.runtime.id, tab: {id: 4}}]) {
    p.receive(notification, sender);
    assert.equal(p.activate("click", [link]).stopped, false);
  }
  p.receive(notification);
  assert.equal(p.activate("click", [link]).stopped, true);
});

test("only trusted activation in a recognized top-level mailbox opens extension controls", async () => {
  const mail = { settings: { enabled: false }, url: "https://mail.google.com/mail/u/0/" };
  const p = page(mail);
  const frame = page({ ...mail, iframe: true });
  const lookalike = page({ ...mail, url: "https://mail.google.com.example/mail/" });
  await settle();
  assert.equal(frame.notice(), undefined);
  assert.equal(lookalike.notice(), undefined);
  assert.equal(p.notice().getAttribute("data-netwarden-notice"), "webmail");
  assert.equal(p.notice().root.mode, "closed");
  const enable = p.notice().root.children[0].children[1];
  assert.equal(enable.textContent, "Enable");
  enable.emit("click", { isTrusted: false });
  assert.deepEqual(p.messages, ["getSettings"]);
  enable.emit("click", { isTrusted: true });
  await settle();
  assert.deepEqual(p.messages, ["getSettings", "openProtectionControls"]);
  assert.equal(p.notice(), undefined);
  assert.equal(p.activate("click", [p.make("a", {href: "https://other.example/"})]).stopped, false);
});

test("webmail prompt follows settings and dismissal without taking focus", async () => {
  const p = page({ url: "https://outlook.live.com/mail/", settings: { enabled: false, webmailPrompt: false } });
  await settle();
  assert.equal(p.notice(), undefined);
  p.change({ webmailPrompt: true });
  const dismiss = p.notice().root.children[0].children[2];
  dismiss.emit("click", { isTrusted: false });
  assert.ok(p.notice());
  dismiss.emit("click", { isTrusted: true });
  p.window.navigation.emit("navigatesuccess");
  assert.equal(p.notice(), undefined);
  assert.equal(p.activate("click", [p.make("a", { href: "//other.example/" })]).stopped, false);
});

test("the password guard attaches to a newly announced form root before ordinary input", async () => {
  const p = page({settings: {enabled: true, mode: "listed", blockUnsafePasswords: true}, watchRoots: true});
  await settle();
  const host = p.make("div");
  p.document.documentElement.append(host);
  const root = host.attachShadow({mode: "closed"});
  p.document.emit("netwarden:form-root", {relatedTarget: host});
  const form = p.make("form", {method: "post", action: "https://inbox.example/login"});
  const field = p.make("input", {name: "account-secret"});
  field.type = "password";
  form.controls.push(field);
  root.append(form);
  const submit = () => root.emit("submit", {target: form, composedPath: () => [form, root]});
  assert.equal(root.listeners.get("submit")?.length, 1);
  assert.equal(submit().defaultPrevented, false);
  form.setAttribute("method", "get");
  assert.equal(submit().defaultPrevented, true);
});

test("Chromium shadow lookup only receives HTML elements", () => {
  class HTMLElement extends Element {}
  const host = new HTMLElement("div");
  const root = host.attachShadow({mode: "closed"});
  const calls = [];
  const context = vm.createContext({HTMLElement, chrome: {dom: {
    openOrClosedShadowRoot(node) { calls.push(node); return node.root; }
  }}});
  vm.runInContext(files[0], context);
  for (const tag of ["svg", "path", "math"]) {
    assert.equal(context.NetwardenBrowser.shadowRoot(new Element(tag)), null);
  }
  assert.equal(context.NetwardenBrowser.shadowRoot(host), root);
  assert.deepEqual(calls, [host]);
});

test("leaf additions keep closed shadow guards without subtree queries or duplicate observation", async () => {
  const p = page({settings: {enabled: true, mode: "listed", blockUnsafePasswords: true}, watchRoots: true});
  await settle();
  const leaves = Array.from({length: 512}, () => p.make("div"));
  const host = leaves[100];
  const root = host.attachShadow({mode: "closed"});
  p.document.documentElement.append(...leaves);
  p.added(leaves);
  assert.ok(leaves.every(leaf => !leaf.treeQueries));
  assert.equal(p.observations.get(root), 1);
  p.added([host]);
  assert.equal(p.observations.get(root), 1);
  p.change({blockUnsafePasswords: false});
  p.change({blockUnsafePasswords: true});
  assert.equal(p.observations.get(root), 2);
  assert.equal(root.listeners.get("submit").length, 1);
  const form = p.make("form", {method: "get", action: "/login"});
  const password = p.make("input", {name: "account-secret"});
  password.type = "password";
  form.controls.push(password);
  root.append(form);
  assert.equal(root.emit("submit", {target: form, composedPath: () => [form, root]}).defaultPrevented, true);
});

test("single and overlapping insertions guard every nested form before its first submission", async () => {
  for (const overlap of [false, true]) {
    const p = page({settings: {enabled: true, mode: "listed", blockUnsafePasswords: true}, watchRoots: true});
    await settle();
    const row = p.make("article");
    const host = p.make("div");
    const parent = host.attachShadow({mode: "open"});
    row.append(host);
    host.append(p.make("span"));
    parent.append(p.make("slot"));
    const forms = ["closed", "open"].map(mode => {
      const child = p.make("div");
      parent.append(child);
      const root = child.attachShadow({mode});
      const form = p.make("form", {method: "get", action: "https://inbox.example/login"});
      const field = p.make("input", {name: "account-secret"});
      field.type = "password";
      form.controls.push(field);
      root.append(form);
      return {root, form};
    });
    p.document.documentElement.append(row);
    p.added(overlap ? [row, host, row] : [row]);
    assert.equal(row.treeQueries, 1);
    for (const {root, form} of forms) {
      const submit = () => root.emit("submit", {target: form, composedPath: () => [form, root]});
      assert.equal(p.observations.get(root), 1);
      assert.equal(submit().defaultPrevented, true);
      form.setAttribute("method", "post");
      assert.equal(submit().defaultPrevented, false);
    }
    p.change({blockUnsafePasswords: false});
    p.change({blockUnsafePasswords: true});
    for (const {root} of forms) {
      assert.equal(p.observations.get(root), 2);
      assert.equal(root.listeners.get("submit").length, 1);
    }
  }
});

test("nested shadow discovery stays iterative and uses the isolated element method", async () => {
  const p = page({settings: {enabled: true, blockUnsafePasswords: true}, watchRoots: true});
  await settle();
  const host = p.make("div");
  let root = host.attachShadow({mode: "closed"});
  for (let i = 0; i < 2500; i++) {
    const form = p.make("form");
    form.querySelectorAll = p.make("input");
    Object.defineProperty(form, "firstElementChild", {value: null});
    const child = p.make("div");
    form.append(child);
    root.append(form);
    root = child.attachShadow({mode: "open"});
  }
  p.document.emit("netwarden:form-root", {relatedTarget: host});
  assert.equal(root.listeners.get("submit")?.length, 1);
});

test("final form data protection preserves ordinary fields on a guarded form", async () => {
  const p = page({settings: {enabled: true, mode: "listed", blockUnsafePasswords: true}});
  await settle();
  const form = p.make("form", {action: "/account"});
  const field = p.make("input", {name: "password"});
  field.type = "password";
  form.controls.push(field);
  for (const [method, protectedField] of [["post", true], ["get", false]]) {
    form.setAttribute("method", method);
    p.activate("submit", [form]);
    const data = new Map([["account", "fixture"], ["password", ""]]);
    p.window.emit("formdata", {target: form, formData: data});
    assert.ok(data.has("account"));
    assert.equal(data.has("password"), protectedField);
  }
});

function login(p, action = "/login") {
  const form = p.make("form", {action, method: "post"});
  const field = p.make("input", {name: "credential"});
  field.type = "password";
  field.form = form;
  Object.defineProperty(field, "value", {get() { throw new Error("Read a password value"); }});
  const button = p.make("button");
  button.form = form;
  button.type = "submit";
  form.controls.push(field, button);
  return {form, field, button, focus: () => p.activate("focus", [field]),
    submit: () => p.activate("submit", [form], {submitter: button})};
}

test("the first password focus pins the recipient origin per form without reading values", async () => {
  for (const incognito of [false, true]) {
    const p = page({incognito, settings: {enabled: true, mode: "listed", guardPasswordDestination: true}});
    await settle();
    const {form, field, button, focus, submit} = login(p, "https://id.test/sign-in?token=sample");
    form.getAttribute = field;
    Object.defineProperty(form, "elements", {value: field});
    focus();
    form.setAttribute("action", "https://ID.test:443/other?query=private");
    assert.equal(submit().defaultPrevented, false);
    for (const url of ["https://sub.id.test/", "http://id.test/", "https://id.test:8443/path?private=1"]) {
      form.setAttribute("action", url);
      focus();
      assert.equal(submit().defaultPrevented, true, url);
    }
    assert.equal(p.notice(), undefined);
    assert.equal(p.activate("click", [button, form], {button: 0}).defaultPrevented, false);
    const blocked = submit();
    assert.ok(blocked.defaultPrevented && !blocked.stopped);
    assert.equal(p.notice().getAttribute("data-netwarden-notice"), "passwordDestination");
    assert.match(p.noticeBody(), /https:\/\/id\.test to https:\/\/id\.test:8443/);
    assert.doesNotMatch(p.noticeBody(), /sample|private|path|token/);
    assert.deepEqual(p.payloads.slice(1).map(row => ({...row})), [{type: "blockedInteraction"}]);
    assert.equal(p.interactions()?.counts.passwordDestination, incognito ? undefined : 1);
    const other = login(p, "https://id.test:8443/");
    other.focus();
    assert.equal(other.submit().defaultPrevented, false);
    field.disabled = true;
    assert.equal(submit().defaultPrevented, false);
    field.disabled = false;
    field.setAttribute("name", "");
    assert.equal(submit().defaultPrevented, false);
  }
});

test("password recipients respect existing submitters, base changes, dialog and manual rules", async () => {
  const p = page({settings: {enabled: true, mode: "listed", guardPasswordDestination: true}});
  await settle();
  p.document.baseURI = "https://other.test/";
  const {form, button, focus, submit} = login(p, "");
  button.setAttribute("formaction", "send");
  // Image buttons are absent from the native elements collection.
  const image = p.make("input", {formaction: "https://images.test/send"});
  image.type = "image";
  image.form = form;
  focus();
  assert.ok(p.activate("submit", [form], {submitter: image}).defaultPrevented);
  image.setAttribute("formaction", "");
  assert.equal(p.activate("submit", [form], {submitter: image}).defaultPrevented, false);
  assert.equal(submit().defaultPrevented, false);
  p.document.baseURI = "https://changed.test/";
  assert.ok(submit().defaultPrevented);
  button.setAttribute("formmethod", "dialog");
  assert.equal(submit().defaultPrevented, false);
  button.setAttribute("formmethod", "post");
  button.setAttribute("formaction", "");
  assert.ok(submit().defaultPrevented, "empty override now uses document origin");
  button.attributes.delete("formaction");
  assert.ok(submit().defaultPrevented, "removing a pre-existing override also changes origin");
  assert.equal(p.activate("submit", [form]).defaultPrevented, false);
  button.setAttribute("formaction", "https://other.test/second");
  assert.equal(submit().defaultPrevented, false);
  const added = p.make("button", {formaction: "https://added.test/send"});
  assert.ok(p.activate("submit", [form], {submitter: added}).defaultPrevented);
  button.setAttribute("formaction", "https://allowed.test/");
  p.change({allowlist: ["allowed.test"]});
  assert.equal(submit().defaultPrevented, false);
  p.change({blocklist: ["allowed.test"]});
  assert.ok(submit().stopped);
});

test("password snapshots are bounded and expire on disable or an effective site pause", async () => {
  const settings = {enabled: true, mode: "listed"};
  const p = page({settings, watchRoots: true});
  await settle();
  const {form, field, focus, submit} = login(p);
  focus();
  form.setAttribute("action", "https://first.test/");
  p.change({guardPasswordDestination: true});
  p.activate("focus", [field], {isTrusted: false});
  form.setAttribute("action", "https://second.test/");
  assert.equal(submit().defaultPrevented, false);
  let inspections = 0;
  const ordinary = p.make("input");
  Object.defineProperty(ordinary, "type", {get() { inspections++; return "text"; }});
  form.controls.unshift(...Array(10000).fill(ordinary));
  focus();
  assert.equal(inspections, 128);
  focus();
  assert.equal(submit().defaultPrevented, false);
  assert.equal(inspections, 128, "an unchanged recipient does not rescan the form");
  form.setAttribute("action", "/");
  assert.ok(submit().defaultPrevented);
  assert.ok(inspections >= 10000, "a changed recipient checks even the last field");
  p.change({enabled: false, pausedSites: ["inbox.example"]});
  assert.equal(submit().defaultPrevented, false);
  p.change({enabled: true, pausedSites: []});
  assert.equal(submit().defaultPrevented, false);
  focus();
  form.setAttribute("action", "https://changed.test");
  assert.ok(submit().defaultPrevented);
  p.change({guardPasswordDestination: false});
  assert.equal(submit().defaultPrevented, false);
});

test("a trusted focus reaches open and closed shadow form guards without document-wide discovery", async () => {
  const p = page({settings: {enabled: true, mode: "listed", guardPasswordDestination: true}, watchRoots: true});
  p.document.documentElement.querySelectorAll = () => { throw new Error("Unexpected whole-page discovery"); };
  await settle();
  for (const mode of ["open", "closed"]) {
    const {field, form} = login(p);
    const host = p.make("div");
    const root = host.attachShadow({mode});
    const path = [field, form, root, host];
    p.activate("focus", mode === "closed" ? [host] : path);
    if (mode === "closed") root.emit("focus", {target: field, composedPath: () => path});
    form.setAttribute("action", "https://changed.test/");
    assert.ok(root.emit("submit", {target: form}).defaultPrevented);
  }
});

test("late password changes remove only password names during the same submission task", async () => {
  const p = page({settings: {enabled: true, mode: "listed", guardPasswordDestination: true}});
  await settle();
  const {field, form, button, focus, submit} = login(p);
  focus();
  p.activate("keydown", [field, form], {key: "Enter"});
  assert.equal(submit().defaultPrevented, false);
  const data = () => new Map([["account", ""], ["credential", ""]]);
  const first = data();
  p.window.emit("formdata", {target: form, formData: first});
  assert.ok(first.has("credential"));
  button.setAttribute("formaction", "https://changed.test/path?sensitive=fixture");
  const second = data();
  p.window.emit("formdata", {target: form, formData: second, isTrusted: false});
  assert.ok(second.has("credential"));
  p.window.emit("formdata", {target: form, formData: second});
  assert.deepEqual([...second.keys()], ["account"]);
  assert.equal(p.notice().getAttribute("data-netwarden-notice"), "passwordRemoved");
  assert.equal(p.interactions().counts.passwordDestination, 0);
  assert.doesNotMatch(p.noticeBody(), /sensitive|fixture|path/);
  assert.deepEqual(p.messages, ["getSettings"]);
  p.tick(0);
  const later = data();
  p.window.emit("formdata", {target: form, formData: later});
  assert.ok(later.has("credential"));
});

test("protected domain blocks keep evidence local and honor exceptions, manual rules and site pauses", async () => {
  const settings = {enabled: true, mode: "listed", protectedDomains: ["example.test"]};
  for (const incognito of [false, true]) {
    const p = page({settings, incognito});
    await settle();
    const link = p.make("a", {href: "https://example.test.other.test/path?secret=fixture#fragment"});
    const click = (node, isTrusted = true) => p.activate("click", [node], {button: 0, isTrusted});
    assert.equal(click(link).defaultPrevented, false);
    p.change({protectDomains: true});
    assert.equal(click(link, false).defaultPrevented, false);
    assert.equal(p.notice(), undefined);
    assert.ok(click(link).stopped);
    assert.equal(p.notice().getAttribute("data-netwarden-notice"), "domainBlocked");
    assert.match(p.noticeBody(), /example\.test\.other\.test contains example\.test/);
    assert.doesNotMatch(p.noticeBody(), /path|secret|fixture|fragment/);
    assert.ok(click(p.make("a", {href: "https://ex\u0430mple.test/"})).stopped);
    assert.match(p.noticeBody(), /xn--/);
    assert.equal(click(p.make("a", {href: "https://login.example.test/"})).defaultPrevented, false);
    assert.deepEqual(p.payloads.slice(1).map(row => ({...row})), [{type: "blockedInteraction"}, {type: "blockedInteraction"}]);
    assert.equal(p.interactions()?.counts.domainBlocked, incognito ? undefined : 2);
    p.change({allowlist: ["other.test"]});
    assert.equal(click(link).defaultPrevented, false);
    p.change({blocklist: ["example.test.other.test"]});
    assert.ok(click(link).stopped);
    assert.equal(p.notice().getAttribute("data-netwarden-notice"), "blocked");
    p.change({enabled: false, pausedSites: ["inbox.example"], allowlist: [], blocklist: []});
    assert.equal(click(link).defaultPrevented, false);
  }
});

test("protected domains apply to user-initiated forms without exposing rules to scripted probes", async () => {
  const p = page({settings: {enabled: true, mode: "listed", protectDomains: true, protectedDomains: ["example.test"]}});
  await settle();
  const {form, field, button, submit} = login(p, "https://example.test.other.test/");
  assert.equal(submit().defaultPrevented, false);
  assert.ok(p.activate("click", [button, form], {button: 0}).stopped);
  p.activate("keydown", [field, form], {key: "Enter"});
  assert.ok(submit().stopped);
  assert.equal(p.notice().getAttribute("data-netwarden-notice"), "domainBlocked");
  button.setAttribute("formaction", "https://login.example.test/");
  assert.equal(p.activate("click", [button, form], {button: 0}).defaultPrevented, false);
  assert.equal(submit().defaultPrevented, false);
});

test("typos and short displayed hostname mismatches advise without stopping or reporting", async () => {
  const p = page({settings: {enabled: true, mode: "listed", protectDomains: true, protectedDomains: ["example.test"]}});
  await settle();
  const link = p.make("a", {href: "https://other.test/private"});
  const label = text => { link.firstChild = link.lastChild = {nodeType: 3, data: text, length: text.length}; };
  label("https://example.test/" + "x".repeat(512));
  assert.equal(p.activate("click", [link], {button: 0}).defaultPrevented, false);
  assert.equal(p.notice(), undefined);
  label("https://example.test/private?token=sample");
  assert.equal(p.window.options.get("pointerdown").passive, true);
  assert.equal(p.window.options.get("pointerdown").capture, true);
  assert.ok(!p.window.options.get("click").passive && !p.window.options.get("submit").passive);
  p.activate("pointerover", [link], {pointerType: "mouse"});
  p.activate("pointerdown", [link], {button: 0, isTrusted: false});
  assert.equal(p.notice(), undefined);
  p.activate("pointerdown", [link], {button: 0});
  assert.equal(p.notice().getAttribute("data-netwarden-notice"), "domainAdvice");
  assert.match(p.noticeBody(), /example\.test.*other\.test/);
  assert.doesNotMatch(p.noticeBody(), /private|token|sample/);
  label("Read more");
  link.setAttribute("href", "https://exampel.test/");
  assert.equal(p.activate("click", [link], {button: 0}).defaultPrevented, false);
  assert.match(p.noticeBody(), /exampel\.test.*example\.test/);
  p.change({protectedDomains: []});
  label("paypal.com");
  assert.equal(p.activate("keydown", [link], {key: "Enter"}).defaultPrevented, false);
  assert.match(p.noticeBody(), /paypal\.com.*exampel\.test/);
  assert.deepEqual(p.messages, ["getSettings"]);
});

test("an ordinary top document repairs its own sheet at trusted transitions and retires cleanly", async () => {
  for (const filterLevel of ["balanced", "enhanced"]) {
    const p = page({settings: {enabled: true, filterLevel}, watchRoots: true});
    await settle();
    const [own] = p.document.adoptedStyleSheets;
    const other = {css: "page theme"};
    p.document.adoptedStyleSheets = [other];
    p.document.emit("scrollend", {isTrusted: false});
    assert.deepEqual(p.document.adoptedStyleSheets, [other]);
    p.document.hidden = true;
    p.window.navigation.emit("navigatesuccess");
    assert.deepEqual(p.document.adoptedStyleSheets, [other]);
    p.document.hidden = false;
    p.document.emit("visibilitychange");
    assert.deepEqual([...p.document.adoptedStyleSheets], [other, own]);
    const original = own.css;
    own.disabled = true;
    p.window.emit("load");
    assert.equal(own.disabled, false);
    own.cssRules = [];
    p.document.emit("scrollend");
    assert.equal(own.css, original);
    assert.ok(own.cssRules.length);
    own.replaceSync(".unrelated { color: blue }");
    p.document.emit("scrollend");
    assert.equal(own.css, original);
    own.media = {length: 1, mediaText: "print"};
    p.document.emit("scrollend");
    assert.equal(own.media.mediaText, "");
    delete own.media;
    p.replaceDocument();
    p.document.adoptedStyleSheets = [other];
    p.window.navigation.emit("navigatesuccess");
    assert.deepEqual([...p.document.adoptedStyleSheets], [other, own]);
    p.change({filterLevel: "essential"});
    p.document.emit("scrollend");
    assert.deepEqual([...p.document.adoptedStyleSheets], [other]);
    p.change({filterLevel});
    p.chrome.runtime.id = undefined;
    p.document.emit("scrollend");
    assert.deepEqual([...p.document.adoptedStyleSheets], [other]);
    assert.equal(p.document.listeners.get("scrollend").length, 0);
    assert.deepEqual(p.messages, ["getSettings"]);
  }
  const child = page({iframe: true});
  await settle();
  assert.equal(child.document.listeners.has("scrollend"), false);
});

test("rapid scroll ends use the last sheet directly and repair losses synchronously without trusting edits", async () => {
  for (const filterLevel of ["balanced", "enhanced"]) {
    const p = page({settings: {enabled: true, filterLevel}});
    await settle();
    const [own] = p.document.adoptedStyleSheets;
    const original = own.css;
    const theme = Array.from({length: 40}, () => ({css: "site theme"}));
    const installed = [...theme, own];
    let searches = 0;
    installed.indexOf = function (target) { searches++; return Array.prototype.indexOf.call(this, target); };
    p.document.adoptedStyleSheets = installed;
    const scroll = () => p.document.emit("scrollend");
    for (let i = 0; i < 50; i++) scroll();
    assert.equal(searches, 0);
    installed.unshift(installed.pop());
    for (let i = 0; i < 50; i++) scroll();
    assert.equal(searches, 1);
    assert.deepEqual([...p.document.adoptedStyleSheets], [own, ...theme]);
    installed.splice(15, 0, installed.shift());
    for (let i = 0; i < 50; i++) scroll();
    assert.equal(searches, 2);
    const rearranged = [own, ...theme];
    rearranged.indexOf = installed.indexOf;
    p.document.adoptedStyleSheets = rearranged;
    for (let i = 0; i < 50; i++) scroll();
    assert.equal(searches, 3);
    assert.equal(rearranged[0], own);
    for (let i = 0; i < 6; i++) {
      p.document.adoptedStyleSheets = [...theme];
      own.replaceSync("body { color: red; }");
      scroll();
      assert.equal(own.css, original);
      assert.deepEqual([...p.document.adoptedStyleSheets], [...theme, own]);
    }
    own.disabled = true;
    scroll();
    assert.equal(own.disabled, false);
    own.cssRules = [];
    scroll();
    assert.ok(own.cssRules.length);
    p.change({filterLevel: "essential"});
    scroll();
    p.tick(1000);
    assert.deepEqual([...p.document.adoptedStyleSheets], theme);
    assert.deepEqual(p.messages, ["getSettings"]);
  }
});

test("Firefox skips obsolete templates on an exact update but checks every alternative for ambiguity", async () => {
  const prior = page({firefox: true});
  const partial = page({firefox: true, marker: "before", initialReply: new Promise(() => {})});
  await settle();
  const [full] = prior.document.adoptedStyleSheets;
  const [preview] = partial.document.adoptedStyleSheets;
  const theme = {cssRules: [{type: 1, cssText: "body { color: green; }"}]};
  const next = page({firefox: true, update: true, sheets: [theme, full]});
  await settle();
  assert.equal(next.parsedSheets, 1);
  next.change({enabled: false});
  assert.deepEqual([...next.document.adoptedStyleSheets], [theme]);
  for (const pair of [[full, preview], [preview, full]]) {
    const mixed = page({firefox: true, update: true, sheets: [theme, ...pair]});
    await settle();
    mixed.change({enabled: false});
    assert.deepEqual([...mixed.document.adoptedStyleSheets], [theme, ...pair]);
  }
  let reads = 0;
  const decoys = Array.from({length: 7}, (_, i) => ({
    cssRules: [{type: 1, get cssText() { reads++; return ":is(div) { color: red; }" + i; }}]
  }));
  const many = page({firefox: true, update: true, sheets: [...decoys, full]});
  await settle();
  // The mock represents even a full sheet as one rule, so both families
  // are eligible. No additional parse is needed for subsequent decoys.
  assert.equal(many.parsedSheets, 6);
  assert.equal(reads, decoys.length);
  many.change({enabled: false});
  assert.deepEqual([...many.document.adoptedStyleSheets], decoys);
});

test("profile rule assembly preserves both feedback checks and the theme across policy changes", async () => {
  const reason = value => 'input[type="radio"][name="reason"][value="MemberDisinterestReason_' + value + '"]';
  const pair = ":has(~ dialog " + reason("ANNOYING_OR_NOT_INTERESTING") + ")" +
    ":has(~ dialog " + reason("SEEN_TOO_OFTEN") + ")";
  for (const firefox of [false, true]) {
    const theme = {cssRules: [{type: 1, cssText: "body { color: green; }"}]};
    const p = page({url: "https://www.linkedin.com/in/example/", firefox, sheets: [theme]});
    await settle();
    const original = p.document.adoptedStyleSheets[1].css;
    assert.ok(original.includes(pair));
    for (const filterLevel of ["enhanced", "balanced"]) {
      p.change({filterLevel: "essential"});
      assert.deepEqual([...p.document.adoptedStyleSheets], [theme]);
      p.change({filterLevel});
      assert.equal(p.document.adoptedStyleSheets.length, 2);
      const [first, restored] = p.document.adoptedStyleSheets;
      assert.equal(first, theme);
      assert.ok(restored.css.startsWith(original));
      assert.equal(restored.css.length > original.length, filterLevel === "enhanced");
    }
  }
});

test("Firefox retires only an exact 0.2.11 profile sheet when the rail guard changes", async () => {
  const conflict = ":is(dialog[open], iframe:not(:nth-child(1 of :where(:not(dialog))):where(:nth-last-child(1 of :not(dialog)))))";
  const old = ":not(iframe, dialog:not([open]))";
  const sheet = cssText => ({cssRules: [{type: 1, cssText}]});
  for (const filterLevel of ["balanced", "enhanced"]) {
    const config = {url: "https://www.linkedin.com/in/example/", firefox: true, settings: {enabled: true, filterLevel}};
    const active = page(config);
    await settle();
    const css = active.document.adoptedStyleSheets[0].css;
    assert.equal(css.split(conflict).length, 5);
    const previous = css.replaceAll(conflict, old);
    const theme = sheet("body { color: green; }");
    const edited = sheet(previous + " body { color: red; }");
    const prior = sheet(previous);
    const ambiguous = [prior, sheet(previous)];
    for (const [sheets, keep, index] of [[[theme, prior, edited], [theme, edited], 1], [ambiguous, ambiguous, 2]]) {
      const updated = page({...config, update: true, sheets});
      await settle();
      const installed = [...updated.document.adoptedStyleSheets];
      // Replacement preserves cascade order. Ambiguous sheets stay in place.
      assert.equal(installed.splice(index, 1)[0].css, css);
      assert.deepEqual(installed, keep);
      updated.change({enabled: false});
      await settle();
      assert.deepEqual([...updated.document.adoptedStyleSheets], keep);
    }
  }
});

test("Firefox recognizes prior slot and wrapper guards without removing a page theme or ambiguous matches", async () => {
  for (const filterLevel of ["balanced", "enhanced"]) {
    const settings = {enabled: true, filterLevel};
    const old = page({settings});
    const partial = page({settings, marker: "before", initialReply: new Promise(() => {})});
    const currentPage = page({settings, firefox: true});
    await settle();
    const theme = {cssRules: [{type: 1, cssText: "body { color: green; }"}]};
    // The first local Gecko optimization added an empty-slot shortcut to the
    // released guard. The selector for a nonempty slot was still unchanged.
    const originals = [old, partial].flatMap(prior => {
      const [released] = prior.document.adoptedStyleSheets;
      const end = released.css.indexOf(" { display: none !important; position: fixed");
      const start = released.css.lastIndexOf(":not(:has(", end);
      assert.ok(start > 0 && end > start);
      const cssText = released.css.slice(0, start) + ":is(:empty," + released.css.slice(start, end) +
        ")" + released.css.slice(end);
      return [released, {cssRules: [{type: 1, cssText}]}];
    });
    // The last Firefox build had the original wrapper behind an empty
    // element check, followed by the current grouped slot guard.
    const wrapper = originals[0].css.split("}")[0] + "}";
    const currentCss = currentPage.document.adoptedStyleSheets[0].css;
    const prefixed = ":where(div,span,amp-sticky-ad):where(:not(:empty))" + wrapper + currentCss.slice(currentCss.indexOf("}") + 1);
    originals.push({cssRules: [{type: 1, cssText: prefixed}]});
    const edited = {cssRules: [{type: 1, cssText: prefixed + "body { color: red; }"}]};
    for (const previous of originals) {
      const next = page({settings, firefox: true, update: true, sheets: [theme, previous, edited]});
      await settle();
      const [kept, current] = next.document.adoptedStyleSheets;
      assert.equal(kept, theme);
      assert.notEqual(current, previous);
      assert.ok(current.css.startsWith(":where(div,span,amp-sticky-ad):where(:is(.ad-slot,"));
      assert.match(current.css, /:is\(:empty,:not\(:has\(:is\(:is\(/);
      next.change({enabled: false});
      assert.deepEqual([...next.document.adoptedStyleSheets], [theme, edited]);
    }
    const ambiguous = [theme, ...originals];
    const mixed = page({settings, firefox: true, update: true, sheets: ambiguous});
    await settle();
    mixed.change({enabled: false});
    assert.deepEqual([...mixed.document.adoptedStyleSheets], ambiguous);
  }
});

test("only an isolated update can replace a unique matching sheet before or after static registration", async () => {
  const prior = page();
  await settle();
  const [original] = prior.document.adoptedStyleSheets;
  for (const timing of ["early", "pending", "late", "normal"]) {
    const other = {cssRules: [{type: 1, cssText: "body { color: green; }"}]};
    const p = page({update: timing === "early", sheets: [other, original]});
    if (timing === "pending") p.signalUpdate();
    await settle();
    if (timing === "late") p.signalUpdate();
    assert.equal(p.document.adoptedStyleSheets.length, timing === "normal" ? 3 : 2);
    assert.notEqual(p.document.adoptedStyleSheets.at(-1), original);
    if (timing !== "normal") p.signalUpdate();
    p.change({enabled: false});
    assert.deepEqual([...p.document.adoptedStyleSheets], timing === "normal" ? [other, original] : [other]);
  }
  const copy = () => ({cssRules: [{...original.cssRules[0]}]});
  for (const sheets of [[copy(), copy()], [{...copy(), disabled: true}], [{...copy(), media: {mediaText: "print"}}],
    [{cssRules: [{...original.cssRules[0], cssText: original.css + " "}]}],
    [{cssRules: [...copy().cssRules, {type: 1, cssText: "article {}"}]}],
    [copy(), {get cssRules() { throw new Error("unreadable"); }}],
    [copy(), ...Array.from({length: 8}, () => ({cssRules: []}))]]) {
    const p = page({update: true, sheets});
    await settle();
    p.change({enabled: false});
    assert.deepEqual([...p.document.adoptedStyleSheets], sheets);
  }
});
