"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const scripts = ["browser-api.js", "locale-data.js", "i18n.js", "block-count.js"].map(file =>
  readFileSync(path.join(__dirname, "../extension", file), "utf8"));

async function create(stored = {}, firefox = false, {prepare, active = true} = {}) {
  const timers = new Map();
  const paints = new Map();
  const titles = new Map();
  const writes = {badge: 0, title: 0};
  const attempts = [];
  const badgeOptions = [];
  let nextTimer = 0;
  let now = 0;
  let failures = 0;
  let removeFailures = 0;
  let removals = 0;
  let unavailable;
  const chrome = {
    storage: {session: {
      async get(keys) {
        if (unavailable === "get") throw new Error("Session read unavailable");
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
        removals++;
        if (removeFailures > 0) {
          removeFailures--;
          throw new Error("Session removal unavailable");
        }
        for (const key of Array.isArray(keys) ? keys : [keys]) delete stored[key];
      }
    }},
    declarativeNetRequest: {
      async setExtensionActionOptions(options) { badgeOptions.push({...options}); }
    },
    tabs: {async query() {
      if (unavailable === "query") throw new Error("Tab lookup unavailable");
      return [{id: 1}, {id: 2}];
    }},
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
    chrome, NetwardenFirefox: firefox, navigator: {languages: ["de-DE", "fr-FR"]},
    performance: {now: () => now},
    setTimeout(work, delay) {
      timers.set(++nextTimer, {work, delay, due: now + delay});
      return nextTimer;
    },
    clearTimeout(id) { timers.delete(id); }
  });
  for (const script of scripts) vm.runInContext(script, ctx);
  const api = ctx.NetwardenBlockCount;
  prepare?.(chrome);
  await api.configure(active);
  async function fire() {
    assert.equal(timers.size, 1, "expected one pending flush");
    const [id, { work, delay, due }] = timers.entries().next().value;
    timers.delete(id);
    now = Math.max(now, due);
    await work();
    return delay;
  }
  const caption = (language, n) => "NETwarden\n" + ctx.NetwardenPageMessages[language].blockedTab + " (" + n + ")";
  return {api, chrome, badgeOptions, stored, timers, attempts, paints, titles, writes, fire, caption, fail(n) { failures = n; },
    advance(ms) { now += ms; },
    get time() { return now; },
    get removals() { return removals; },
    unavailable(method) { unavailable = method; },
    failRemoval(n) { removeFailures = n; },
    increment: (tabId, count = 1) => api.increment(tabId, work => work(), count)};
}

test("Chromium startup disables the native count so the toolbar displays the extension count", async () => {
  const f = await create();
  await f.api.initializeToolbar();
  assert.deepEqual(f.badgeOptions, [{displayActionCountAsBadgeText: false}]);
});

test("a missing startup inventory cannot freeze counts or overwrite an unread total", async () => {
  for (const firefox of [false, true]) {
    for (const fault of ["query", "get"]) {
      let reads = 0;
      const f = await create({"badge.1":49}, firefox, {prepare(chrome) {
        const api = fault === "query" ? chrome.tabs : chrome.storage.session;
        const original = api[fault];
        api[fault] = async keys => {
          if (reads++ < 2) throw new Error("Inventory unavailable");
          return original(keys);
        };
      }});
      assert.equal(reads, 2);
      f.unavailable("get");
      await assert.rejects(f.increment(1), /unavailable/);
      assert.equal(f.timers.size, 0);
      f.unavailable();
      await f.increment(1);
      await f.fire();
      assert.equal(f.stored["badge.1"], 50);
    }
  }
});

test("a cold reset only clears open tabs' badge keys when their inventory cannot be read", async () => {
  const prepare = chrome => {
    const read = chrome.storage.session.get;
    chrome.storage.session.get = keys => Array.isArray(keys) ? Promise.reject(new Error("No inventory")) : read(keys);
  };
  const f = await create({"badge.1":49, "badge.3":8, unrelated:42}, true, {prepare, active:false});
  assert.deepEqual(f.stored, {"badge.3":8, unrelated:42});
  await f.api.configure(true, "es");
  await f.increment(1);
  await f.fire();
  assert.equal(f.stored["badge.1"], 1);
  assert.equal(f.titles.get(1), f.caption("es", "1"));
});

test("a cold reset retries a failed tab inventory before accepting new blocks", async () => {
  let queries = 0;
  const f = await create({"badge.1":49, unrelated:42}, false, {active:false, prepare(chrome) {
    const query = chrome.tabs.query;
    chrome.tabs.query = async () => {
      if (++queries <= 2) throw new Error("No inventory");
      return query();
    };
  }});
  assert.equal(queries, 2);
  assert.equal(await f.api.get(1), 0);
  await f.api.configure(true);
  assert.equal(queries, 3);
  await f.increment(1);
  await f.fire();
  await f.api.configure(true, "es");
  assert.deepEqual(f.stored, {"badge.1":1, unrelated:42});
});

test("a failed toolbar update cannot release a pending sibling write ahead of reset", async () => {
  for (const slow of ["setBadgeText", "setTitle"]) {
    for (const sync of slow === "setBadgeText" ? [true, false] : [false]) {
      const f = await create();
      const gate = Promise.withResolvers();
      const action = f.chrome.action;
      const other = slow === "setTitle" ? "setBadgeText" : "setTitle";
      const write = action[slow], fail = action[other];
      action[slow] = async arg => {
        action[slow] = write;
        await gate.promise;
        await write(arg);
      };
      action[other] = () => {
        action[other] = fail;
        const error = new Error("Action unavailable");
        if (sync) throw error;
        return Promise.reject(error);
      };
      await f.increment(1);
      let finished = false;
      const reset = f.fire().then(() => f.api.configure(false)).then(() => { finished = true; });
      await new Promise(resolve => setImmediate(resolve));
      gate.resolve();
      assert.equal(finished, false);
      await reset;
      assert.equal(f.paints.get(1), "");
      assert.equal(f.titles.get(1), "NETwarden");
    }
  }
});

test("sustained bursts share a bounded second window and keep the latest value available", async () => {
  for (const firefox of [false, true]) {
    const f = await create({}, firefox);
    await f.increment(1, 4);
    assert.equal(await f.fire(), 80);
    assert.equal(f.stored["badge.1"], 4);
    await f.increment(1, 3);
    f.advance(60);
    await f.increment(1);
    await f.fire();
    assert.equal(f.time, 160);
    assert.equal(await f.api.get(1), 8);
    assert.equal(f.stored["badge.1"], 4);
    f.advance(30);
    await f.increment(1, 2);
    await f.increment(2);
    await f.fire();
    assert.equal(f.time, 220, "continuing activity cannot push back the second deadline");
    assert.deepEqual(f.attempts, [{"badge.1":4}, {"badge.1":10, "badge.2":1}]);
    assert.deepEqual(f.writes, {badge: 3, title: 3});
    assert.equal(f.timers.size, 0);
    const fresh = await create({...f.stored}, firefox);
    assert.equal(await fresh.api.get(1), 10);
    assert.equal(await fresh.api.get(2), 1);
  }
});

test("a quiet tab, a first block, a late callback and both display limits keep the first deadline", async () => {
  for (const kind of ["quiet", "first", "late", "9999", "10000", "idle"]) {
    const f = await create();
    await f.increment(1, 4);
    await f.fire();
    if (kind === "idle") f.advance(500);
    await f.increment(1, 2);
    f.advance(40);
    const amount = kind === "quiet" ? 1 : kind === "9999" || kind === "10000" ? Number(kind) - 6 : 2;
    await f.increment(1, amount);
    if (kind === "first") await f.increment(2);
    if (kind === "late") f.advance(150);
    await f.fire();
    assert.equal(f.stored["badge.1"], 6 + amount, kind);
    if (kind === "first") assert.equal(f.stored["badge.2"], 1);
    assert.equal(f.timers.size, 0, kind);
  }
});

test("wake, navigation and language repaints never delay the first real batch", async () => {
  for (const kind of ["wake", "navigation", "language"]) {
    const f = await create({"badge.1":20});
    if (kind !== "wake") f.advance(500);
    if (kind === "navigation") await f.api.restore(1);
    if (kind === "language") await f.api.configure(true, "es");
    await f.increment(1, 2);
    f.advance(75);
    await f.increment(1, 2);
    assert.equal(await f.fire(), 80);
    assert.equal(f.stored["badge.1"], 24, kind);
    assert.equal(f.timers.size, 0);
  }
});

test("a deferred batch retries the latest total once and never postpones a retry", async () => {
  const f = await create();
  await f.increment(1);
  await f.fire();
  await f.increment(1, 3);
  f.advance(70);
  await f.increment(1);
  await f.fire();
  f.fail(1);
  assert.equal(await f.fire(), 70);
  assert.equal(f.paints.get(1), "5");
  assert.equal(f.stored["badge.1"], 1);
  await f.increment(1, 10);
  await f.increment(2);
  assert.equal(await f.fire(), 300);
  assert.deepEqual(f.stored, {"badge.1":15, "badge.2":1});
  assert.equal(f.timers.size, 0);
});

test("a delayed retry cannot mark a quiet tab as busy", async () => {
  for (const failures of [3, 4]) {
    const f = await create({"badge.1":20});
    f.fail(failures);
    await f.increment(1);
    for (const ms of [80, 300, 1200, 4800]) assert.equal(await f.fire(), ms);
    await f.increment(1, 2);
    f.advance(75);
    await f.increment(1, 2);
    assert.equal(await f.fire(), 80);
    assert.equal(f.stored["badge.1"], 25);
    assert.equal(f.timers.size, 0);
  }
});

test("disabling resets both badges even when session removal fails", async () => {
  for (const failures of [0, 1, 2]) {
    const f = await create({"badge.1":49, "badge.2":5});
    f.failRemoval(failures);
    await f.increment(1);
    await f.api.configure(false);
    assert.equal(f.removals, failures ? 2 : 1);
    assert.equal(f.paints.get(1), "");
    assert.equal(f.paints.get(2), "");
    assert.deepEqual(f.stored, failures < 2 ? {} : {"badge.1":0, "badge.2":0});
    assert.equal(f.attempts.length, failures < 2 ? 0 : 1);
    const restarted = await create({...f.stored});
    assert.equal(await restarted.api.get(1), 0);
    assert.equal(await restarted.api.get(2), 0);
    await f.api.configure(true, "es");
    assert.equal(await f.api.get(1), 0);
    assert.equal(await f.api.get(2), 0);
    await f.increment(1);
    await f.fire();
    assert.equal(f.stored["badge.1"], 1);
    assert.equal(f.paints.get(2), "");
    assert.equal(f.timers.size, 0);
  }
});

test("repeated resets purge old session keys without reviving an untouched tab", async () => {
  for (const failures of [2, 4, Infinity]) {
    const f = await create({"badge.1":49});
    f.failRemoval(failures);
    f.fail(Infinity);
    for (let i = 0; i < 3; i++) {
      await f.api.configure(false);
      await f.api.configure(true, "es");
      assert.equal(await f.api.get(1), 0);
      assert.equal(f.paints.get(1), "");
    }
    if (failures !== Infinity) assert.deepEqual(f.stored, {});
    f.fail(0);
    await f.increment(1);
    await f.fire();
    assert.deepEqual(f.stored, {"badge.1":1});
  }
});

test("disable still clears restored and pending badges when tab or session lookup fails", async () => {
  for (const method of ["get", "query"]) {
    const f = await create({"badge.1":49});
    await f.increment(2);
    f.unavailable(method);
    await f.api.configure(false);
    assert.equal(f.paints.get(1), "");
    assert.equal(f.timers.size, 0);
    assert.equal(await f.api.get(1), 0);
    assert.deepEqual(f.stored, {});
    f.unavailable();
    await f.api.configure(true);
    assert.equal(await f.api.get(2), 0);
  }
});

test("closing the last failed tab cancels its retry without delaying the next tab", async () => {
  const f = await create();
  f.fail(3);
  await f.increment(1);
  for (const ms of [80, 300, 1200]) assert.equal(await f.fire(), ms);
  await f.api.forget(1);
  assert.equal(f.timers.size, 0);
  await f.increment(2);
  assert.equal(await f.fire(), 80);
  assert.deepEqual(f.stored, {"badge.2": 1});
});

test("a timer queued before disable cannot flush the next session", async () => {
  const f = await create();
  let pending;
  await f.api.increment(1, async work => { pending = work; });
  await f.fire();
  await f.api.configure(false);
  await f.api.configure(true);
  await f.increment(2);
  await pending();
  assert.equal(f.attempts.length, 0);
  assert.equal(await f.fire(), 80);
  assert.deepEqual(f.attempts, [{"badge.2": 1}]);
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

test("four-digit tab counts stay exact and a batch saturates only the affected tab", async () => {
  const f = await create({"badge.1": 1001, "badge.2": 9998});
  assert.equal(f.paints.get(1), "1001");
  await f.increment(2);
  await f.fire();
  assert.equal(f.paints.get(2), "9999");
  assert.equal(f.titles.get(2), f.caption("de", "9999"));
  await f.api.increment(2, work => work(), 10000);
  await f.increment(2);
  await f.fire();
  assert.deepEqual(f.stored, {"badge.1": 1001, "badge.2": 10000});
  assert.equal(f.paints.get(2), "⁹⁹⁹⁹⁺");
  assert.equal(f.titles.get(2), f.caption("de", "9999+"));
  assert.equal(f.attempts.length, 2);
  await f.increment(2);
  assert.equal(f.timers.size, 0);
  assert.equal(await f.api.get(1), 1001);
});

test("Firefox keeps narrow toolbar digits separate from the full tooltip", async () => {
  const f = await create({"badge.1": 999, "badge.2": 1001}, true);
  assert.equal(f.paints.get(1), "999");
  assert.equal(f.paints.get(2), "¹⁰⁰¹");
  for (const [count, badge] of [[1000, "¹⁰⁰⁰"], [1234, "¹²³⁴"], [5678, "⁵⁶⁷⁸"], [9999, "⁹⁹⁹⁹"], [10000, "⁹⁹⁹⁹⁺"]]) {
    await f.api.increment(1, work => work(), count - await f.api.get(1));
    await f.fire();
    assert.equal(f.paints.get(1), badge);
    assert.equal(f.titles.get(1), f.caption("de", count === 10000 ? "9999+" : count));
    assert.equal(f.stored["badge.1"], count);
  }
  await f.api.configure(false);
  assert.equal(f.paints.get(1), "");
  assert.equal(f.paints.get(2), "");
});

test("the final badge repairs one refused property without retrying its sibling or session", async () => {
  for (const field of ["setBadgeText", "setTitle"]) {
    for (const permanent of [false, true]) {
      const f = await create({"badge.1":9999});
      const action = f.chrome.action, set = action[field];
      let attempts = 0;
      action[field] = async arg => {
        if (++attempts === 1 || permanent) throw new Error("Unavailable");
        return set(arg);
      };
      await f.increment(1);
      await f.fire();
      await f.increment(1);
      assert.equal(attempts, 2);
      assert.equal(f.attempts.length, 1);
      assert.equal(f.timers.size, 0);
      assert.equal(f.writes[field === "setTitle" ? "badge" : "title"], 2);
      assert.equal(f.stored["badge.1"], 10000);
      if (!permanent) {
        assert.equal(f.paints.get(1), "⁹⁹⁹⁹⁺");
        assert.equal(f.titles.get(1), f.caption("de", "9999+"));
      }
    }
  }
});

test("persistent failure bounds retries and a later saturated counter persists without incrementing again", async () => {
  const f = await create({"badge.1":9999});
  f.fail(Infinity);
  await f.increment(1);
  const delays = [];
  while (f.timers.size && delays.length < 10) delays.push(await f.fire());
  assert.equal(f.timers.size, 0);
  assert.ok(delays.length > 1 && delays.length <= 5);
  assert.equal(f.attempts.length, delays.length);
  assert.ok(delays.every((delay, i) => !i || delay > delays[i - 1]));
  assert.equal(f.paints.get(1), "⁹⁹⁹⁹⁺");
  assert.equal(f.paints.get(1).normalize("NFKC"), "9999+");
  assert.equal(await f.api.get(1), 10000);
  assert.equal(f.stored["badge.1"], 9999);

  f.fail(0);
  await f.increment(1);
  await f.fire();
  assert.equal(f.stored["badge.1"], 10000);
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
  const f = await create({"badge.1":10000});
  assert.equal(f.titles.get(1), f.caption("de", "9999+"));
  await f.increment(2);
  await f.api.configure(true, "es");
  assert.equal(f.titles.get(1), f.caption("es", "9999+"));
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
