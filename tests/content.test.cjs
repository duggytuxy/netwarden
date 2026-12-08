"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const files = ["threats", "policy", "locale-data", "i18n", "cosmetic", "content"].map((name) =>
  readFileSync(path.join(__dirname, "..", "extension", name + ".js"), "utf8"));
const settle = () => new Promise(resolve => setImmediate(resolve));

class MouseEvent {}

class EventSource {
  listeners = new Map();
  addEventListener(type, handler, options) {
    if (options?.signal?.aborted) return;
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
  constructor(localName, attributes = {}) {
    super();
    this.localName = localName;
    this.namespaceURI = "http://www.w3.org/1999/xhtml";
    this.attributes = new Map(Object.entries(attributes));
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
  iframe = false, incognito = false, origin = new URL(url).origin, storageRead, initialReply, autoNavigation } = {}) {
  const document = new EventSource();
  document.adoptedStyleSheets = [];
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
  const messages = [];
  const payloads = [];
  const clock = { now: Date.now() };
  let onChange;
  const chrome = {
    dom: { openOrClosedShadowRoot: node => node.root || null },
    extension: { inIncognitoContext: incognito },
    storage: {
      local: { get: async key => key === "autoNavigation" ? { autoNavigation }
        : { settings: storageRead ? await storageRead : settings } },
      onChanged: { addListener: listener => { onChange = listener; } }
    },
    runtime: { id: "cabfdgebfbmllpfkbnjebfggmgidngkp", async sendMessage(message) {
      messages.push(message.type);
      payloads.push(message);
      if (message.type === "enableProtection") {
        settings = { ...settings, enabled: true };
        onChange({ settings: { newValue: settings } }, "local");
      }
      if (messages.length === 1 && initialReply) return initialReply;
      if (message.type === "getSettings" && message.includeSettings === false) return { ok: true, autoNavigation };
      return { ok: true, settings, autoNavigation };
    } }
  };
  const context = vm.createContext({ window, document, location: new URL(url), chrome, origin, URL, AbortController,
    Date: class extends Date { static now() { return clock.now; } },
    MouseEvent, HTMLElement: Element, Element, ShadowRoot, HTMLFormElement, HTMLInputElement, HTMLAnchorElement, HTMLAreaElement,
    CSSStyleSheet: class { replaceSync(css) { this.css = css; } }, setTimeout: () => 1, clearTimeout() {} });
  function inject() {
    for (const script of files) vm.runInContext(script, context);
  }
  inject();

  function make(tag, attributes = {}) {
    const constructors = {form: HTMLFormElement, input: HTMLInputElement, a: HTMLAnchorElement, area: HTMLAreaElement};
    const Constructor = constructors[tag] || Element;
    const node = new Constructor(tag, attributes);
    node.baseURI = document.baseURI;
    return node;
  }
  function activate(type, path, extra = {}) {
    return window.emit(type, { target: path[0], composedPath: () => path, ...extra });
  }
  return { document, window, chrome, make, activate, inject, messages, payloads, clock,
    project(value) {
      autoNavigation = value;
      onChange({ autoNavigation: { newValue: value } }, "local");
    },
    change(patch) {
      settings = { ...settings, ...patch };
      onChange({ settings: { newValue: settings } }, "local");
    },
    notice: () => document.documentElement.children.at(-1)
  };
}

test("overlapping injections register one guard and keep ownership of its cosmetic sheet", async () => {
  const p = page();
  p.inject();
  await settle();
  assert.deepEqual(p.messages, ["getSettings"]);
  const [sheet] = p.document.adoptedStyleSheets;
  assert.ok(sheet);
  p.inject();
  await settle();
  assert.equal(p.window.listeners.get("click").length, 1);
  assert.deepEqual(p.messages, ["getSettings"]);
  p.change({ mode: "all" });
  assert.deepEqual([...p.document.adoptedStyleSheets], [sheet]);
  const link = p.make("a", { href: "/local" });
  assert.ok(p.activate("click", [link], { isTrusted: true, button: 0 }).defaultPrevented);
  assert.deepEqual(p.messages, ["getSettings", "blockedInteraction"]);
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
  p.change({ enabled: false });
  p.activate("click", [link], { isTrusted: true, button: 0 });
  assert.deepEqual(blocked().map(message => Object.keys(message)), [["type"], ["type"]]);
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
  assert.equal(p.activate("click", [custom], click).defaultPrevented, true);
  const privatePage = page({incognito: true, settings: {enabled: true, mode: "all"}});
  const frame = page({iframe: true, settings: {enabled: true, mode: "listed", blockResources: false, blocklist: ["deny.example"]}});
  await settle();
  const child = privatePage.make("a", {href: "https://destination.example/", target: "_blank"});
  assert.equal(privatePage.activate("click", [child], click).defaultPrevented, true);
  const frameButton = frame.make("span", {role: "link", "data-href": "https://deny.example/"});
  assert.equal(frame.activate("click", [frameButton], click).defaultPrevented, true);
  assert.equal(p.notice(), undefined);
  assert.deepEqual(p.messages, ["getSettings"]);
});

test("reports only a canonical host for genuine deceptive native destinations", async () => {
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
  p.change({ blocklist: ["xn--bcher-kva.test"] });
  assert.ok(p.activate("click", [link], click).stopped);
  p.change({ allowlist: ["xn--bcher-kva.test"], blocklist: [] });
  assert.equal(p.activate("click", [link], click).stopped, false);
  const reports = p.payloads.filter(x => x.type === "blockedInteraction").map(x => ({ ...x }));
  for (const warning of p.payloads.filter(x => x.type === "openLinkWarning")) {
    assert.equal(warning.target, "https://redacted@xn--bcher-kva.test/");
  }
  assert.deepEqual(reports, [
    { type: "blockedInteraction", deceptiveHost: "xn--bcher-kva.test" },
    { type: "blockedInteraction", deceptiveHost: "xn--bcher-kva.test" },
    { type: "blockedInteraction" }, { type: "blockedInteraction" }
  ]);
});

test("a trusted click on an embedded official hostname reports only the observed destination host", async () => {
  const p = page({settings: {enabled: true, mode: "listed"}});
  await settle();
  const link = p.make("a", {href: "https://paypal.com.fixture.test/path?private=value"});
  const click = {isTrusted: true, button: 0, detail: 1};
  assert.ok(p.activate("click", [link], click).stopped);
  assert.deepEqual(p.payloads.filter(x => x.type === "blockedInteraction").map(x => ({...x})), [
    {type: "blockedInteraction", deceptiveHost: "paypal.com.fixture.test"}
  ]);
});

test("cached imported domains only intercept eligible exact-host native same-tab links", async () => {
  const autoNavigation = { version: 3, hosts: [{ host: "known.test", expiresAt: Date.now() + 60000 }] };
  const setup = { settings: { enabled: true, mode: "listed" }, autoNavigation };
  const p = page(setup);
  const frame = page({ ...setup, iframe: true });
  await settle();
  const click = { isTrusted: true, button: 0, detail: 1 };
  const href = "https://known.test/path";
  const link = p.make("a", { href });
  assert.ok(p.activate("click", [link], click).stopped);
  assert.deepEqual(p.payloads.slice(-2).map(message => ({...message})), [
    {type: "blockedInteraction"}, {type: "openLinkWarning", target: href}
  ]);
  for (const attrs of [{ href: "https://child.known.test/" }, { href, target: "_blank" },
    { href, target: "namedFrame" }, { href, download: "" }, { href: href + "#section" },
    { href: "ftp://known.test/" }]) {
    assert.equal(p.activate("click", [p.make("a", attrs)], click).stopped, false);
  }
  for (const change of [{ ctrlKey: true }, { shiftKey: true }, { metaKey: true }, { altKey: true },
    { isTrusted: false }]) assert.equal(p.activate("click", [link], { ...click, ...change }).stopped, false);
  assert.equal(p.activate("auxclick", [link], { ...click, button: 1 }).stopped, false);
  assert.equal(p.activate("click", [p.make("button"), link], click).stopped, false);
  assert.equal(p.activate("click", [p.make("button", { "data-url": href })], click).stopped, false);
  assert.equal(frame.activate("click", [frame.make("a", { href })], click).stopped, false);
  p.document.querySelector = () => p.make("base", { target: "_blank" });
  assert.equal(p.activate("click", [link], click).stopped, false);
  link.setAttribute("target", "_self");
  assert.ok(p.activate("click", [link], click).stopped);
  p.change({ allowlist: ["known.test"] });
  assert.equal(p.activate("click", [link], click).stopped, false);
  p.change({ blocklist: ["known.test"] });
  assert.ok(p.activate("click", [link], click).stopped);
});

test("local expiry, feed invalidation and registration epochs prevent stale cache blocks", async () => {
  const expiresAt = Date.now() + 60000;
  const hosts = [{ host: "known.test", expiresAt }];
  const reply = Promise.withResolvers();
  const p = page({ settings: { enabled: true, mode: "listed" }, initialReply: reply.promise });
  await settle();
  const link = p.make("a", { href: "https://known.test/" });
  const click = () => p.activate("click", [link], { isTrusted: true, button: 0, detail: 1 }).stopped;
  p.project({ version: 2, hosts: [] });
  reply.resolve({ ok: true, autoNavigation: { version: 1, hosts } });
  await settle();
  assert.equal(click(), false);
  p.project({ version: 3, hosts });
  assert.equal(click(), true);
  p.clock.now = expiresAt;
  assert.equal(click(), false);
  const renewed = [{ host: "known.test", expiresAt: expiresAt + 60000 }];
  p.project({ version: 4, hosts: renewed });
  p.change({ enabled: false });
  assert.equal(click(), false);
  p.project({ version: 5, hosts: [] });
  p.change({ enabled: true });
  assert.equal(click(), false);
  await settle();
  assert.equal(click(), false);
  p.project({ version: 6, hosts: renewed });
  assert.equal(click(), true);
  p.window.emit("pageshow", { isTrusted: true, persisted: true });
  assert.equal(click(), false);
  await settle();
  assert.equal(click(), true);
  p.project({ version: 7, hosts: [] });
  p.project({ version: 6, hosts: renewed });
  assert.equal(click(), false);
});

test("a cache broadcast never activates early blocking for an unregistered document", async () => {
  const p = page({ settings: { enabled: true, mode: "listed" } });
  await settle();
  p.project({ version: 1, hosts: [{ host: "known.test", expiresAt: Date.now() + 60000 }] });
  const link = p.make("a", { href: "https://known.test/" });
  assert.equal(p.activate("click", [link], { isTrusted: true, button: 0 }).stopped, false);
});

test("private documents neither reuse projected domains nor report deceptive hostnames", async () => {
  const value = { version: 3, hosts: [{ host: "known.test", expiresAt: Date.now() + 60000 }] };
  const p = page({ incognito: true, settings: { enabled: true, mode: "listed" }, autoNavigation: value });
  await settle();
  p.project({ ...value, version: 4 });
  const click = { isTrusted: true, button: 0 };
  assert.equal(p.activate("click", [p.make("a", { href: "https://known.test/" })], click).stopped, false);
  assert.ok(p.activate("click", [p.make("a", { href: "https://name@known.test/" })], click).stopped);
  assert.deepEqual(Object.keys(p.payloads.at(-1)), ["type"]);
});

test("sponsored LinkedIn links stop on keyboard or new-tab activation and report only their host", async () => {
  const url = "https://www.linkedin.com/feed/";
  const p = page({ url, settings: { enabled: true, mode: "listed" } });
  await settle();
  const ad = p.make("a", { href: "/li/tscp/sct?sample=1", target: "_blank" });
  assert.ok(p.activate("keydown", [ad], { key: "Enter", isTrusted: true }).stopped);
  assert.ok(p.activate("click", [ad], { isTrusted: true, button: 0, detail: 0 }).stopped);
  const reports = () => p.payloads.filter(message => message.type === "blockedInteraction");
  assert.deepEqual(reports().map(m => ({...m})), [{ type: "blockedInteraction", adHost: "www.linkedin.com" }]);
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
  assert.match(sheet.css, /iframe\[id\^="google_ads_iframe_"/);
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
    p.chrome.storage.local.get = () => { throw new Error("Extension context invalidated."); };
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

test("stale asynchronous reads cannot undo a live settings change", async () => {
  const storageRead = Promise.withResolvers();
  const initialReply = Promise.withResolvers();
  const p = page({ settings: { enabled: false }, storageRead: storageRead.promise,
    initialReply: initialReply.promise });
  p.change({ enabled: true, mode: "all" });
  storageRead.resolve({ enabled: false });
  initialReply.resolve({ ok: true, settings: { enabled: false } });
  await settle();
  assert.equal(p.activate("click", [p.make("a", { href: "/folder" })]).stopped, true);
  assert.deepEqual(p.messages, ["getSettings"]);
});

test("standby pages leave the worker asleep and restored active pages register again", async () => {
  const p = page({ settings: { enabled: false } });
  await settle();
  assert.deepEqual(p.messages, []);
  p.change({ enabled: true });
  assert.deepEqual(p.messages, ["getSettings"]);
  p.window.emit("pageshow", { isTrusted: false, persisted: true });
  p.window.emit("pageshow", { isTrusted: true, persisted: false });
  await settle();
  assert.deepEqual(p.messages, ["getSettings"]);
  p.window.emit("pageshow", { isTrusted: true, persisted: true });
  await settle();
  assert.deepEqual(p.messages, ["getSettings", "getSettings"]);
});

test("page registration requests settings only when its local read fails", async () => {
  const normal = page();
  await settle();
  assert.equal(normal.payloads[0].includeSettings, false);
  const storageRead = Promise.withResolvers();
  const recovered = page({ storageRead: storageRead.promise });
  storageRead.reject(new Error("Local storage unavailable"));
  await settle();
  assert.equal(recovered.payloads[0].includeSettings, true);
  const link = recovered.make("a", { href: "https://other.example/" });
  assert.equal(recovered.activate("click", [link]).defaultPrevented, true);
});

test("only trusted activation in a recognized top-level mailbox enables protection", async () => {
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
  assert.deepEqual(p.messages, []);
  enable.emit("click", { isTrusted: true });
  await settle();
  assert.ok(p.messages.includes("enableProtection"));
  assert.equal(p.notice(), undefined);
  assert.equal(p.activate("click", [p.make("a", { href: "https://other.example/" })]).stopped, true);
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
