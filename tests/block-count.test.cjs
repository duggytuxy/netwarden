"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const scripts = ["browser-api.js", "locale-data.js", "i18n.js", "block-count.js"].map(file =>
  readFileSync(path.join(__dirname, "../extension", file), "utf8"));

async function create(stored = {}) {
  const timers = new Map();
  const paints = new Map();
  const titles = new Map();
  const writes = {badge: 0, title: 0};
  const attempts = [];
  const badgeOptions = [];
  let nextTimer = 0;
  let failures = 0;
  const chrome = {
    storage: {session: {
      async get(keys) {
        const fields = Array.isArray(keys) ? keys : [keys];
        return Object.fromEntries(fields.map(key => [key, stored[key]]));
      },
      async set(update) {
        attempts.push({...update});
        if (failures > 0) {
          failures--;
          throw new Error("Session write unavailable");
        }
        Object.assign(stored, update);
      },
      async remove(keys) {
        for (const key of Array.isArray(keys) ? keys : [keys]) delete stored[key];
      }
    }},
    declarativeNetRequest: {
      async setExtensionActionOptions(options) { badgeOptions.push({...options}); }
    },
    tabs: {async query() { return [{id: 1}, {id: 2}]; }},
    action: {
      async getBadgeText({tabId}) { return paints.get(tabId) ?? ""; },
      async getTitle({tabId}) { return titles.get(tabId) ?? "NETwarden"; },
      async setBadgeText({tabId, text}) { writes.badge++; paints.set(tabId, text); },
      async setTitle({tabId, title}) { writes.title++; titles.set(tabId, title); },
      async setBadgeBackgroundColor() {}, async setBadgeTextColor() {}
    },
    i18n: {getUILanguage: () => "de"}
  };
  const ctx = vm.createContext({
    chrome, navigator: {languages: ["de-DE", "fr-FR"]},
    setTimeout(work, delay) {
      timers.set(++nextTimer, {work, delay});
      return nextTimer;
    },
    clearTimeout(id) { timers.delete(id); }
  });
  for (const script of scripts) vm.runInContext(script, ctx);
  const api = ctx.NetwardenBlockCount;
  await api.configure(true);
  async function fire() {
    assert.equal(timers.size, 1, "expected one pending flush");
    const [id, { work, delay }] = timers.entries().next().value;
    timers.delete(id);
    await work();
    return delay;
  }
  const caption = (language, n) => "NETwarden\n" + ctx.NetwardenPageMessages[language].blockedTab + " (" + n + ")";
  return {api, badgeOptions, stored, timers, attempts, paints, titles, writes, fire, caption, fail(n) { failures = n; },
    increment: tabId => api.increment(tabId, work => work())};
}

test("Chromium startup disables the native count so the toolbar displays the extension count", async () => {
  const f = await create();
  await f.api.initializeToolbar();
  assert.deepEqual(f.badgeOptions, [{displayActionCountAsBadgeText: false}]);
});

test("a failed batched session write still paints each tab and a retry saves the latest count", async () => {
  const f = await create();
  await f.increment(1);
  await f.increment(2);
  f.fail(1);
  const initialDelay = await f.fire();
  assert.equal(f.paints.get(1), "1");
  assert.equal(f.paints.get(2), "1");
  assert.deepEqual(f.stored, {});
  await f.increment(2);
  assert.ok(await f.fire() > initialDelay);
  assert.deepEqual(f.stored, {"badge.1":1, "badge.2":2});
  assert.equal(f.paints.get(2), "2");
  assert.equal(f.timers.size, 0);
});

test("persistent failure bounds retries and a later saturated counter persists without incrementing again", async () => {
  const f = await create({"badge.1":1000});
  f.fail(Infinity);
  await f.increment(1);
  const delays = [];
  while (f.timers.size && delays.length < 10) delays.push(await f.fire());
  assert.equal(f.timers.size, 0);
  assert.ok(delays.length > 1 && delays.length <= 5);
  assert.equal(f.attempts.length, delays.length);
  assert.ok(delays.every((delay, i) => !i || delay > delays[i - 1]));
  assert.equal(f.paints.get(1), "¹⁰⁰⁰⁺");
  assert.equal(f.paints.get(1).normalize("NFKC"), "1000+");
  assert.equal(await f.api.get(1), 1001);
  assert.equal(f.stored["badge.1"], 1000);

  f.fail(0);
  await f.increment(1);
  await f.fire();
  assert.equal(f.stored["badge.1"], 1001);
  await f.increment(1);
  assert.equal(f.timers.size, 0, "persisted overflow needs no new write");
});

test("a pending retry cannot reintroduce a closed tab or a disabled badge", async () => {
  const f = await create();
  await f.increment(1);
  await f.increment(2);
  f.fail(1);
  await f.fire();
  await f.api.forget(1);
  await f.fire();
  assert.deepEqual(f.stored, {"badge.2":1});
  await f.increment(2);
  f.fail(1);
  await f.fire();
  await f.api.configure(false);
  assert.equal(f.timers.size, 0);
  assert.deepEqual(f.stored, {});
  assert.equal(f.paints.get(2), "");
});

test("tooltips follow the shared automatic locale and repaint persisted and pending counts on language changes", async () => {
  const f = await create({"badge.1":1001});
  assert.equal(f.titles.get(1), f.caption("de", "1000+"));
  await f.increment(2);
  await f.api.configure(true, "es");
  assert.equal(f.titles.get(1), f.caption("es", "1000+"));
  assert.equal(f.titles.get(2), f.caption("es", "1"));
  await f.fire();
  assert.equal(f.titles.get(2), f.caption("es", "1"));
  await f.api.configure(true, "auto");
  assert.equal(f.titles.get(2), f.caption("de", "1"));
});

test("unchanged badge text survives retries, repeated document registration and language-only updates without redraw", async () => {
  const f = await create();
  await f.increment(1);
  f.fail(1);
  await f.fire();
  await f.fire();
  await f.api.restore(1);
  await f.api.restore(1);
  assert.deepEqual(f.writes, {badge: 1, title: 1});
  await f.api.configure(true, "es");
  assert.deepEqual(f.writes, {badge: 1, title: 2});
  f.paints.delete(1); // Chromium cleared the text on navigation.
  await f.api.restore(1);
  assert.equal(f.paints.get(1), "1");
  assert.deepEqual(f.writes, {badge: 2, title: 2});
});
