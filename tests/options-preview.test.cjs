"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const read = file => fs.readFileSync(path.join(__dirname, "..", "extension", file), "utf8");
const result = (decision, evidence = []) => ({ok: true, host: "shop.example", decision, evidence});

function element(tag) {
  return {
    tag, children: [], dataset: {}, listeners: {}, value: "",
    addEventListener(type, fn) { this.listeners[type] = fn; },
    setAttribute(key, value) { this[key] = value; },
    removeAttribute(key) { delete this[key]; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    set textContent(value) { this.children = [value]; },
    get textContent() { return this.children.map(child => child.textContent ?? child).join(" "); }
  };
}

function setup(reply, wait = async () => {}, privateContext = false) {
  const elements = {};
  const html = read("options.html");
  for (const [, id, rest] of html.matchAll(/ id="(preview-[^"]+)"([^>]*)>/g)) {
    elements[id] = element(id);
    elements[id].hidden = /\bhidden\b/.test(rest);
  }
  const sources = html.match(/<select id="list-source">([\s\S]*?)<\/select>/)[1];
  elements["list-source"] = {options: Array.from(sources.matchAll(/<option value="(\w+)"[^>]*>([^<]+)/g),
    ([, value, textContent]) => ({value, textContent}))};
  const calls = [];
  const context = vm.createContext({
    URL, window: element("window"),
    document: {documentElement: {lang: "en"}, getElementById: id => elements[id], createElement: element},
    chrome: {extension: {inIncognitoContext: privateContext}, runtime: {sendMessage(message) {
      calls.push(structuredClone(message));
      return reply(message);
    }}}
  });
  const scripts = [...html.matchAll(/<script defer src="([^"]+)"/g)].map(match => match[1]);
  assert.ok(scripts.indexOf("options-backup.js") < scripts.indexOf("options-preview.js"));
  assert.ok(scripts.indexOf("options-preview.js") < scripts.indexOf("options.js"));
  for (const file of scripts) {
    if (["locale-data.js", "locales/interface.js", "locales/warning.js", "i18n.js", "threats.js",
      "policy.js", "list-sources.js", "options-preview.js"].includes(file)) {
      vm.runInContext(read(file), context, {filename: file});
    }
  }
  const preview = context.NetwardenOptionsPreview;
  preview.start(wait);
  const input = elements["preview-address"];
  const edit = (value = "shop.example") => { input.value = value; input.listeners.input(); };
  const submit = () => {
    let prevented = false;
    const pending = elements["preview-form"].listeners.submit({preventDefault() { prevented = true; }});
    assert.ok(prevented);
    return pending;
  };
  return {calls, elements, context, preview, input, edit, submit, output: elements["preview-result"], button: elements["preview-run"]};
}

test("a local preview waits for pending writes and runs only on explicit submit in regular windows", async () => {
  const privateView = setup(null, undefined, true);
  assert.ok(privateView.elements["preview-panel"].hidden);
  assert.equal(privateView.elements["preview-form"].listeners.submit, undefined);
  const gate = Promise.withResolvers();
  const view = setup(() => result("unmatched"), () => gate.promise);
  view.edit();
  assert.equal(view.calls.length, 0);
  const pending = view.submit();
  assert.ok(view.button.disabled);
  await view.submit();
  assert.equal(view.calls.length, 0);
  gate.resolve();
  await pending;
  assert.deepEqual(view.calls, [{type: "previewNavigation", address: "https://shop.example/"}]);
  assert.ok(!view.button.disabled && !view.output.hidden);
  assert.match(view.output.textContent, /does not establish that the site is safe/);
  assert.equal(view.output.children[1].tag, "bdi");
  assert.equal(view.output.children[1].textContent, "shop.example");
  view.context.window.listeners.pagehide();
  assert.equal(view.input.value, "");
  assert.ok(view.output.hidden);
});

test("preview reasons display public list names and rule numbers without disclosing addresses or custom sources", async () => {
  const view = setup(() => ({...result("blocked", [
    {kind: "list", ruleId: 100, source: "CERT Polska Warning List", domain: "shop.example"},
    {kind: "list", ruleId: 101, source: "oisd big", domain: "shop.example"},
    {kind: "list", ruleId: 102, source: "secret-file.txt", exact: true},
    {kind: "list", ruleId: 103, restored: true, domain: "shop.example"},
    {kind: "builtin", ruleId: 54},
    {kind: "embeddedBrand", ruleId: 56, domain: "github.com"},
    {kind: "lookalike", ruleId: 57, domain: "google.com"}
  ]), truncated: true}));
  const address = "https://shop.example/secret-path?token=secret#secret";
  view.edit(address);
  await view.submit();
  assert.equal(view.calls[0].address, address);
  const text = view.output.textContent;
  assert.equal(view.output.dataset.decision, "blocked");
  for (const phrase of ["Rule 100", "CERT Polska Warning List", "oisd big", "Filter list", "exact match",
    "Restored filter snapshot", "Built-in", "github.com", "google.com", "Only the first"]) assert.ok(text.includes(phrase), phrase);
  assert.doesNotMatch(text, /secret|token|https:/);
});

test("the local preview recognizes only one strict web address from an explicit query field", () => {
  const {includedAddress} = setup(null).context.NetwardenListSources;
  const inspect = suffix => includedAddress(new URL("https://shop.example/" + suffix));
  for (const suffix of ["", "#?next=https://other.test", "?comment=https://other.test",
    "?url=https://shop.example/home", "?path=https://other.test/?next=https://third.test"]) {
    assert.equal(inspect(suffix), undefined);
  }
  for (const suffix of ["?url", "?url=", "?url=token", "?url=%2F%2Fother.test", "?url=javascript:alert(1)",
    "?url=https://other.test&url=https://other.test", "?next=/&URL=https://other.test", "?url=https%253A%252F%252Fother.test",
    "?target=https://user:pass@other.test", "?next=https://other.test/%zz", "?url=https://other.test/%FF",
    "?url=https://other.test/a+b", "?next=https://127.1", "?dest=https://other.test/%5C", "?url=https://other.test/%0A"]) {
    assert.equal(inspect(suffix), null, suffix);
  }
  for (const key of ["url", "%75rl", "target", "dest", "destination", "Redirect", "redirect_url", "redirect_uri",
    "next", "continue", "return_url", "return_to"]) {
    const inner = "https://other.test:8080/Path?x=a%2Bb&n=1#section";
    assert.equal(inspect("?" + key + "=" + encodeURIComponent(inner)).href, inner);
  }
});

test("included verdicts never echo paths, secrets or unexpected hosts and disappear on edit", async () => {
  const secondary = {...result("blocked", [{kind:"manual", domain:"deny.test", ruleId:3}]), host:"deny.test"};
  const view = setup(() => ({...result("allowed"), included:secondary}));
  const address = "https://shop.example/?next=" + encodeURIComponent("https://deny.test/private?token=secret");
  view.edit(address);
  await view.submit();
  assert.deepEqual(view.calls, [{type:"previewNavigation", address}]);
  assert.equal(view.output.dataset.decision, "allowed");
  const box = view.output.children.at(-1);
  assert.equal(box.dataset.decision, "blocked");
  assert.match(box.textContent, /deny\.test.*Rule 3.*No redirect was followed/);
  assert.equal(box.children.find(node => node.tag === "bdi").dir, "ltr");
  assert.doesNotMatch(view.output.textContent, /https:|token|secret|private/);
  view.edit(address);
  assert.equal(view.output.children.length, 0);
  secondary.host = "unexpected.test";
  await view.submit();
  assert.equal(view.output.dataset.decision, "allowed");
  assert.match(view.output.textContent, /could not finish/);
  assert.doesNotMatch(view.output.textContent, /unexpected|deny.test/);
  view.edit(address + "&next=https://another.test");
  await view.submit();
  assert.match(view.output.textContent, /Only the original link/);
  assert.doesNotMatch(view.output.textContent, /another|unexpected|deny.test/);
  view.edit("https://shop.example/" + "a".repeat(2049));
  await view.submit();
  assert.equal(view.calls.length, 3);
  assert.equal(view.output.dataset.decision, "error");
  assert.match(read("options.html"), /id="preview-address"[^>]+maxlength="2050"/);
});

test("manual and paused rule explanations use the current interface language", async () => {
  for (const [decision, kind, ruleId] of [["blocked", "manual", 3], ["allowed", "allowed", 2], ["paused", "paused", 5]]) {
    const view = setup(() => result(decision, [{kind, domain: "shop.example", ruleId}]));
    view.context.document.documentElement.lang = "fr";
    view.edit();
    await view.submit();
    assert.equal(view.output.dataset.decision, decision);
    assert.ok(view.output.textContent.includes("Règle nº " + ruleId));
  }
});

test("invalid addresses and unexpected replies show a generic localized error without echoing private text", async () => {
  for (const reply of [() => { throw new Error("secret"); }, () => ({ok: false, error: "secret"}),
    () => ({...result("allowed"), host: "secret.test"}), () => result("__proto__"),
    () => result("blocked", [{kind: "list", domain: "https://secret.test", ruleId: 100}])]) {
    const view = setup(reply);
    view.edit("https://user:secret@shop.example/");
    await view.submit();
    assert.equal(view.calls.length, 0);
    assert.equal(view.input["aria-invalid"], "true");
    assert.match(view.output.textContent, /without credentials/);
    assert.doesNotMatch(view.output.textContent, /secret/);
    view.edit();
    assert.equal(view.input["aria-invalid"], undefined);
    await view.submit();
    assert.ok(!view.button.disabled);
    assert.equal(view.output.dataset.decision, "error");
    assert.match(view.output.textContent, /could not finish/);
    assert.doesNotMatch(view.output.textContent, /secret/);
  }
});

test("edits cancel queued requests and settings changes invalidate late results", async () => {
  const writes = Promise.withResolvers(), sent = Promise.withResolvers(), old = Promise.withResolvers();
  const view = setup(() => {
    if (view.calls.length === 1) { sent.resolve(); return old.promise; }
    return result("off");
  }, () => writes.promise);
  view.edit("previous.example");
  const pending = view.submit();
  view.edit();
  writes.resolve();
  await pending;
  assert.equal(view.calls.length, 0);
  const first = view.submit();
  await sent.promise;
  view.preview.clear();
  assert.ok(view.output.hidden && !view.button.disabled);
  await view.submit();
  old.resolve(result("allowed"));
  await first;
  assert.equal(view.output.dataset.decision, "off");
  assert.match(view.output.textContent, /Protection is off/);
  view.edit("other.example");
  assert.equal(view.output.children.length, 0);
});

test("a save notification during a pending write keeps the requested test but invalidates a dispatched test", async () => {
  const writes = Promise.withResolvers(), sent = Promise.withResolvers(), reply = Promise.withResolvers();
  const view = setup(() => { sent.resolve(); return reply.promise; }, () => writes.promise);
  view.edit();
  const pending = view.submit();
  view.preview.invalidate();
  assert.ok(view.button.disabled && !view.output.hidden);
  writes.resolve();
  await sent.promise;
  assert.equal(view.calls.length, 1);
  view.preview.invalidate();
  reply.resolve(result("allowed"));
  await pending;
  assert.ok(!view.button.disabled && view.output.hidden);
  assert.equal(view.output.children.length, 0);
});

test("editing the address still cancels a preview waiting for its own save notification", async () => {
  const writes = Promise.withResolvers();
  const view = setup(() => result("allowed"), () => writes.promise);
  view.edit();
  const pending = view.submit();
  view.preview.invalidate();
  view.edit("other.example");
  writes.resolve();
  await pending;
  assert.equal(view.calls.length, 0);
  assert.ok(!view.button.disabled && view.output.hidden);
});
