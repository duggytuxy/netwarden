"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = new vm.Script(readFileSync(join(__dirname, "../firefox/firefox-update.js"), "utf8"));
const settle = () => new Promise(resolve => setImmediate(resolve));

function event() {
  const handlers = new Set();
  return {
    addListener(fn) { handlers.add(fn); },
    removeListener(fn) { handlers.delete(fn); },
    fire(...args) { for (const fn of handlers) fn(...args); },
    get size() { return handlers.size; }
  };
}

function fixture({version = "1.0", existing, setup, sample = 2 ** 31} = {}) {
  let now = 0, id = 0, created = 0;
  const scheduled = new Map(existing ? [[existing.name, existing]] : []);
  const timers = new Map(), reloads = [];
  const runtime = {getManifest: () => ({version}), onUpdateAvailable: event(), reload: () => reloads.push(now)};
  const tabs = {onActivated: event(), onUpdated: event(), query: async () => []};
  const starts = event();
  const webRequest = {onBeforeRequest: starts, onCompleted: event(), onErrorOccurred: event()};
  const alarms = {
    onAlarm: event(),
    create(name, {when}) { created++; scheduled.set(name, {name, scheduledTime: when}); },
    get: async name => scheduled.get(name),
    clear: async name => scheduled.delete(name)
  };
  const browser = {runtime, tabs, webRequest, alarms};
  const context = {
    browser, queue: Promise.resolve(), restoreReads: Promise.resolve(), activeDownloads: new Set(),
    crypto: {getRandomValues: values => values.fill(sample)},
    Date: {now: () => 100000 + now}, performance: {now: () => now},
    setTimeout(fn, delay) { timers.set(++id, {fn, at: now + delay}); return id; },
    clearTimeout(key) { timers.delete(key); }
  };
  setup?.(browser);
  script.runInNewContext(context);

  // The host alarm is independent of page timers. Tests deliver it explicitly,
  // including after discarding the original event page.
  async function advance(to) {
    await settle();
    assert.ok(to >= now);
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > to) break;
      timers.delete(next[0]);
      now = next[1].at;
      next[1].fn();
      await settle();
    }
    now = to;
  }
  return {
    advance, context, reloads, tabs, webRequest, alarms, runtime,
    announce: () => runtime.onUpdateAvailable?.fire({version: "1.1"}),
    observers: () => tabs.onActivated.size + tabs.onUpdated.size + starts.size +
      webRequest.onCompleted.size + webRequest.onErrorOccurred.size,
    get alarm() { return scheduled.get("netwarden-update-" + version); },
    get guard() { return scheduled.get("netwarden-update-" + version + "-limit"); },
    get created() { return created; }, get timerCount() { return timers.size; },
    get registrations() { return id; }
  };
}

test("only a Firefox update starts observation and a quiet handover releases it once", async () => {
  const f = fixture();
  f.alarms.onAlarm.fire({name: "purgeExpiredBlocks"});
  assert.equal(f.observers(), 0);
  assert.equal(f.timerCount, 0);
  f.announce();
  f.announce();
  await f.advance(1000);
  assert.equal(f.observers(), 5);
  assert.equal(f.created, 1);
  const alarm = f.alarm;
  assert.equal(alarm.scheduledTime, 120000);
  f.webRequest.onCompleted.fire({tabId: -1});
  f.webRequest.onBeforeRequest.fire({tabId: -1});
  f.tabs.onUpdated.fire(1, {title: "Unrelated"});
  await f.advance(2999);
  assert.deepEqual(f.reloads, []);
  await f.advance(3000);
  f.alarms.onAlarm.fire(alarm);
  f.announce();
  assert.deepEqual(f.reloads, [3000]);
  assert.equal(f.observers(), 0);
  assert.equal(f.timerCount, 0);
  assert.equal(f.alarm, undefined);
});

test("tab requests starting before the quiet check defer handover without reading request data", async () => {
  let observed;
  const f = fixture({setup: ({webRequest}) => {
    const add = webRequest.onBeforeRequest.addListener;
    webRequest.onBeforeRequest.addListener = (fn, ...args) => {
      observed = structuredClone(args);
      add(fn);
    };
  }});
  assert.equal(observed, undefined);
  f.announce();
  assert.deepEqual(observed, [{urls: ["http://*/*", "https://*/*"]}]);
  await f.advance(2700);
  const request = new Proxy({tabId: 0, incognito: true}, {
    get(target, name) {
      assert.equal(name, "tabId");
      return target[name];
    }
  });
  f.webRequest.onBeforeRequest.fire(request);
  await f.advance(3025);
  assert.deepEqual(f.reloads, []);
  f.webRequest.onCompleted.fire(request);
  await f.advance(6025);
  assert.deepEqual(f.reloads, [6025], "a start and its completion count as a single transfer");
  assert.equal(f.observers(), 0);
});

test("activity at confirmation, drain or an asynchronous check cancels an early handover", async () => {
  for (const phase of ["confirmation", "drain", "snapshot", "write"]) {
    const f = fixture(), wait = Promise.withResolvers();
    if (phase === "snapshot") f.tabs.query = () => wait.promise;
    if (phase === "write") f.context.queue = wait.promise;
    f.announce();
    if (phase === "confirmation") {
      f.webRequest.onCompleted.fire({tabId: 1});
      f.webRequest.onErrorOccurred.fire({tabId: 1});
    }
    if (phase === "drain") {
      for (let t = 1000; t <= 17000; t += 1000) {
        await f.advance(t);
        f.webRequest.onCompleted.fire({tabId: 1});
      }
    }
    const start = phase === "confirmation" ? 3590 : phase === "drain" ? 17990 : 3050;
    await f.advance(start);
    f.webRequest.onBeforeRequest.fire({tabId: 1});
    wait.resolve([]);
    await f.advance(start + 50);
    assert.deepEqual(f.reloads, [], phase);
    f.webRequest.onErrorOccurred.fire({tabId: 1});
    await f.advance(20001);
    assert.deepEqual(f.reloads, [start + 50 + (phase === "drain" ? 200 : 3000)], phase);
    assert.equal(f.observers(), 0);
  }
});

test("a missing or refused start observer keeps the original quiet checks", async () => {
  for (const fault of ["absent", "getter", "refused", "cleanup"]) {
    const f = fixture({setup: ({webRequest}) => {
      if (fault === "absent") delete webRequest.onBeforeRequest;
      if (fault === "getter") Object.defineProperty(webRequest, "onBeforeRequest", {
        get() { throw new Error("Unavailable"); }
      });
      if (fault === "refused" || fault === "cleanup") {
        const add = webRequest.onBeforeRequest.addListener;
        webRequest.onBeforeRequest.addListener = fn => { add(fn); throw new Error("Refused"); };
        if (fault === "cleanup") {
          const remove = webRequest.onBeforeRequest.removeListener;
          let attempts = 0;
          webRequest.onBeforeRequest.removeListener = fn => {
            if (++attempts === 1) throw new Error("Still busy");
            remove(fn);
          };
        }
      }
    }});
    f.announce();
    await f.advance(2800);
    assert.equal(f.observers(), fault === "cleanup" ? 5 : 4);
    f.webRequest.onErrorOccurred.fire({tabId: 1});
    await f.advance(6000);
    assert.deepEqual(f.reloads, [5800]);
    assert.equal(f.observers(), 0);
  }
});

test("starts alone cannot create a grace period or allocate timers per request", async () => {
  const f = fixture();
  f.announce();
  for (let t = 0; t < 20000; t += 100) {
    await f.advance(t);
    const timers = f.registrations;
    for (let i = 0; i < 100; i++) f.webRequest.onBeforeRequest.fire({tabId: 2});
    assert.equal(f.registrations, timers);
  }
  await f.advance(30000);
  assert.deepEqual(f.reloads, [20000]);
  assert.equal(f.created, 1);
  assert.equal(f.observers(), 0);
});

test("navigation, activation, completed requests and blocked requests extend only the quiet window", async () => {
  const f = fixture();
  f.announce();
  for (const [i, notify] of [
    () => f.tabs.onUpdated.fire(1, {status: "loading"}),
    () => f.tabs.onActivated.fire({tabId: 2}),
    () => f.webRequest.onCompleted.fire({tabId: 2, incognito: true}),
    () => f.webRequest.onErrorOccurred.fire({tabId: 0}),
    () => f.tabs.onUpdated.fire(2, {url: "https://example.test/"})
  ].entries()) {
    await f.advance((i + 1) * 2500);
    notify();
  }
  await f.advance(15499);
  assert.deepEqual(f.reloads, []);
  await f.advance(15500);
  assert.deepEqual(f.reloads, [15500]);
});

test("a page cannot keep a security update pending indefinitely or allocate a timer per request", async () => {
  const f = fixture();
  f.announce();
  for (let second = 1; second < 18; second++) {
    await f.advance(second * 1000);
    for (let i = 0; i < 1000; i++) f.webRequest.onErrorOccurred.fire({tabId: 2});
    f.announce();
    assert.equal(f.timerCount, 2);
  }
  f.context.Date.now = () => 0;
  await f.advance(20000);
  assert.deepEqual(f.reloads, [18000]);
  assert.ok(f.registrations <= 10);
  assert.equal(f.created, 1);
  assert.equal(f.observers(), 0);
});

test("a tab still loading or a failed snapshot postpones the quiet check", async () => {
  const f = fixture();
  let calls = 0;
  f.tabs.query = async ({status}) => {
    assert.equal(status, "loading");
    if (++calls === 1) return [{}];
    if (calls === 2) throw new Error("Tab closed");
    return [];
  };
  f.announce();
  await f.advance(10000);
  assert.deepEqual(f.reloads, [9000]);
});

test("activity arriving during a tab check and settings transaction is rechecked before release", async () => {
  const f = fixture();
  const tabs = Promise.withResolvers(), write = Promise.withResolvers();
  f.tabs.query = () => tabs.promise;
  f.context.queue = write.promise;
  f.announce();
  await f.advance(4000);
  f.tabs.onUpdated.fire(1, {status: "complete"});
  tabs.resolve([]);
  await f.advance(7100);
  assert.deepEqual(f.reloads, []);
  f.context.queue = Promise.resolve();
  write.resolve();
  await f.advance(10100);
  assert.deepEqual(f.reloads, [10100]);
});

test("the deadline survives a stalled Firefox API, restore or changed queue during the final drain", async () => {
  for (const kind of ["query", "alarm", "restore", "download", "new write"]) {
    const f = fixture(), wait = Promise.withResolvers();
    if (kind === "query") f.tabs.query = () => wait.promise;
    else if (kind === "alarm") f.alarms.get = () => wait.promise;
    else if (kind === "restore") f.context.restoreReads = wait.promise;
    else if (kind === "download") f.context.activeDownloads.add(40);
    else f.context.queue = wait.promise;
    f.announce();
    await f.advance(18500);
    if (kind === "new write") {
      f.context.queue = Promise.withResolvers().promise;
      wait.resolve();
    }
    await f.advance(19999);
    assert.deepEqual(f.reloads, []);
    await f.advance(20000);
    wait.resolve([]);
    await f.advance(23000);
    assert.deepEqual(f.reloads, [20000]);
    assert.equal(f.timerCount, 0);
  }
});

test("a one-shot alarm survives suspension, rejects old versions and keeps the first deadline", async () => {
  const old = fixture();
  old.announce();
  await old.advance(500);
  const existing = old.alarm;
  const fresh = fixture({version: "1.1"});
  fresh.alarms.onAlarm.fire(existing);
  assert.deepEqual(fresh.reloads, []);
  for (const duplicate of [true, false]) {
    const wake = fixture({existing});
    if (duplicate) {
      await wake.advance(10000);
      wake.announce();
    }
    await wake.advance(20000);
    assert.equal(wake.created, 0);
    assert.deepEqual(wake.reloads, []);
    wake.alarms.onAlarm.fire(existing);
    await wake.advance(40000);
    assert.deepEqual(wake.reloads, [20000]);
  }
});

test("missing capabilities leave Firefox in control, and partial setup or cleanup cannot strand the update", async () => {
  const missing = fixture({setup: ({webRequest}) => { delete webRequest.onCompleted; }});
  assert.equal(missing.runtime.onUpdateAvailable.size, 0);
  function fail() { throw new Error("Unavailable"); }
  for (const setup of [
    ({webRequest}) => { webRequest.onCompleted.addListener = fail; },
    ({alarms}) => { alarms.create = fail; },
    ({alarms}) => { alarms.create = () => {}; },
    ({alarms, tabs}) => { alarms.get = fail; alarms.clear = fail; tabs.onActivated.removeListener = fail; }
  ]) {
    const f = fixture({setup});
    f.announce();
    await f.advance(21000);
    assert.deepEqual(f.reloads, [0]);
    assert.equal(f.timerCount, 0);
  }
});

test("backup decoding, a newly queued commit and a list download get time to finish", async () => {
  const f = fixture();
  const restore = Promise.withResolvers(), write = Promise.withResolvers();
  f.context.restoreReads = restore.promise;
  f.announce();
  await f.advance(4000);
  assert.deepEqual(f.reloads, []);
  f.context.queue = write.promise;
  restore.resolve();
  await f.advance(8000);
  assert.deepEqual(f.reloads, []);
  f.context.activeDownloads.add(40);
  write.resolve();
  await f.advance(9000);
  assert.deepEqual(f.reloads, []);
  f.context.activeDownloads.clear();
  await f.advance(11000);
  assert.deepEqual(f.reloads, [11000]);
});

test("a new Firefox notification can proceed after a synchronous reload refusal", async () => {
  const f = fixture();
  const reload = f.runtime.reload;
  f.runtime.reload = () => { throw new Error("Closing"); };
  f.announce();
  await f.advance(5000);
  assert.equal(f.observers(), 0);
  assert.equal(f.timerCount, 0);
  f.runtime.reload = reload;
  f.announce();
  await f.advance(8000);
  assert.deepEqual(f.reloads, [8000]);
});

test("late results from a refused reload cannot release or delay a later notification", async () => {
  for (const kind of ["queue", "loading", "alarm", "missing", "reject"]) {
    const f = fixture(), wait = Promise.withResolvers();
    const {get} = f.alarms, {query} = f.tabs, {reload} = f.runtime;
    let attempts = 0;
    f.runtime.reload = () => { attempts++; throw new Error("Closing"); };
    if (kind === "queue") f.context.queue = wait.promise;
    else if (kind === "loading") f.tabs.query = () => wait.promise;
    else f.alarms.get = () => wait.promise;
    f.announce();
    await f.advance(20100);
    assert.equal(attempts, 1);
    f.context.queue = Promise.resolve();
    f.tabs.query = query;
    f.alarms.get = get;
    f.runtime.reload = reload;
    f.announce();
    await f.advance(20200);
    if (kind === "reject") wait.reject(new Error("Old attempt"));
    else wait.resolve(kind === "alarm" ? f.alarm : kind === "loading" ? [{}] : undefined);
    await f.advance(23099);
    assert.deepEqual(f.reloads, []);
    assert.equal(f.alarm.scheduledTime, 140100);
    assert.equal(f.timerCount, 2);
    await f.advance(23100);
    assert.deepEqual(f.reloads, [23100]);
    assert.equal(f.timerCount, 0);
  }
});

test("the first quiet check after a burst allows time for the next wave", async () => {
  for (const gap of [2999, 3000, 3005, 3100, 3500, 3599]) {
    const f = fixture();
    let snapshots = 0;
    f.tabs.query = async () => { snapshots++; return []; };
    f.announce();
    for (let t = 0; t <= 1800; t += 100) {
      await f.advance(t);
      f.webRequest.onCompleted.fire({tabId: 1});
    }
    await f.advance(1800 + gap);
    assert.deepEqual(f.reloads, []);
    assert.equal(snapshots, 0);
    f.webRequest.onErrorOccurred.fire({tabId: 2, incognito: true});
    await f.advance(1900 + gap);
    f.webRequest.onErrorOccurred.fire({tabId: 2, incognito: true});
    await f.advance(1900 + gap + 3599);
    assert.deepEqual(f.reloads, []);
    await f.advance(1900 + gap + 3600);
    assert.deepEqual(f.reloads, [1900 + gap + 3600]);
    assert.equal(snapshots, 1);
    assert.equal(f.observers(), 0);
  }
});

test("only real tab transfers form bursts, including events with identical timestamps", async () => {
  for (const [offsets, expected] of [[[0], 3000], [[0, 0], 3600], [[0, 200], 3800], [[0, 201], 3201]]) {
    const f = fixture();
    f.announce();
    for (const time of offsets) {
      await f.advance(time);
      f.webRequest.onCompleted.fire({tabId: 0});
      f.webRequest.onErrorOccurred.fire({tabId: -1});
    }
    await f.advance(4500);
    assert.deepEqual(f.reloads, [expected]);
  }
});

test("isolated bursts still wait for a short gap or yield to the normal deadline", async () => {
  for (const last of [17800, 17900, 18400, 19700, 19800, 19900]) {
    const f = fixture();
    let snapshots = 0;
    f.tabs.query = async () => { snapshots++; return []; };
    f.announce();
    for (let t = 0; t <= last; t += 100) {
      if (t >= 16500 && t < 17500) continue;
      await f.advance(t);
      for (let i = 0; i < 50; i++) f.webRequest.onCompleted.fire({tabId: 4});
      if (t % 1000 === 0) f.announce();
    }
    await f.advance(21000);
    assert.deepEqual(f.reloads, [Math.min(20000, last + 200)]);
    assert.equal(f.created, 1);
    assert.equal(snapshots, last >= 19800 ? 0 : 1);
    assert.ok(f.registrations <= 28);
    assert.equal(f.observers(), 0);
    assert.equal(f.timerCount, 0);
  }
});

test("one bounded grace lets sustained tab traffic finish, including blocked requests alone", async () => {
  for (const last of [17800, 18400, 19700, 19900, 20000, 26300, 29300, 29400, 29500, 31000]) {
    const f = fixture();
    f.announce();
    for (let t = 0; t <= last && t < 30000; t += 100) {
      await f.advance(t);
      f.webRequest.onErrorOccurred.fire({tabId: 0});
      if (t % 1000 === 0) f.announce();
      if (t === 18000) {
        assert.equal(f.alarm.scheduledTime, 120000);
        assert.equal(f.guard.scheduledTime, 129900);
      }
      if (t === 20000) f.alarms.onAlarm.fire(f.alarm);
    }
    await f.advance(40000);
    assert.deepEqual(f.reloads, [Math.min(29900, last + 500)]);
    assert.equal(f.created, 2);
    assert.ok(f.registrations <= 40);
    assert.equal(f.observers(), 0);
    assert.equal(f.timerCount, 0);
    assert.equal(f.guard, undefined);
    assert.equal(f.alarm, undefined);
  }
});

test("the last half second drops only timing observers and retains the original update budget", async () => {
  for (const blocked of [true, false]) {
    const f = fixture();
    const signal = blocked ? f.webRequest.onErrorOccurred : f.webRequest.onCompleted;
    const counter = () => {};
    f.webRequest.onErrorOccurred.addListener(counter);
    f.announce();
    for (let t = 0; t <= 29300; t += 100) {
      await f.advance(t);
      signal.fire({tabId: 1});
    }
    await f.advance(29399);
    signal.fire({tabId: 0});
    assert.equal(f.observers(), 6);
    await f.advance(29400);
    signal.fire({tabId: 0});
    assert.equal(f.webRequest.onBeforeRequest.size, 0);
    assert.equal(f.webRequest.onCompleted.size, 0);
    assert.equal(f.webRequest.onErrorOccurred.size, 1);
    assert.equal(f.observers(), 3);
    assert.equal(f.timerCount, 1);
    f.announce();
    f.tabs.onActivated.fire({tabId: 2});
    await f.advance(29899);
    assert.equal(f.created, 2);
    assert.equal(f.guard.scheduledTime, 129900);
    assert.deepEqual(f.reloads, []);
    await f.advance(30000);
    assert.deepEqual(f.reloads, [29900]);
    assert.equal(f.timerCount, 0);
    f.webRequest.onErrorOccurred.removeListener(counter);
    assert.equal(f.observers(), 0);
  }
});

test("a failed early removal is retried once at release without work on every transfer", async () => {
  for (const event of ["onBeforeRequest", "onCompleted", "onErrorOccurred"]) {
    const f = fixture();
    const signal = f.webRequest[event];
    const remove = signal.removeListener;
    let attempts = 0;
    signal.removeListener = fn => {
      if (++attempts === 1) throw new Error("Busy");
      remove(fn);
    };
    f.announce();
    for (let t = 0; t <= 29400; t += 100) {
      await f.advance(t);
      signal.fire({tabId: 1});
      if (event === "onBeforeRequest" && t < 29400) f.webRequest.onCompleted.fire({tabId: 1});
    }
    for (let i = 0; i < 1000; i++) signal.fire({tabId: 1});
    assert.equal(attempts, 1);
    assert.equal(f.timerCount, 1);
    await f.advance(30000);
    assert.deepEqual(f.reloads, [29900]);
    assert.equal(attempts, 2);
    assert.equal(f.observers(), 0);
  }
});

test("no extra time for sporadic activity, missing guards or a suspended event page", async () => {
  for (const kind of ["sporadic", "brief", "refused", "missing", "stalled", "suspended"]) {
    const f = fixture();
    const original = f.alarms.create;
    f.alarms.create = (name, spec) => {
      if (name.endsWith("-limit")) {
        if (kind === "refused") throw new Error("Unavailable");
        if (kind === "missing") return;
        if (kind === "stalled") return new Promise(() => {});
      }
      return original(name, spec);
    };
    f.announce();
    for (let t = 0; t < 20000; t += 100) {
      await f.advance(t);
      f.tabs.onActivated.fire({tabId: 2});
      f.webRequest.onCompleted.fire({tabId: -1});
      if ((kind === "sporadic" && t % 600) || (kind === "brief" && t <= 17000)) continue;
      f.webRequest.onCompleted.fire({tabId: 1});
    }
    if (kind === "suspended") {
      const wake = fixture({existing: f.guard});
      await wake.advance(23000);
      wake.announce();
      await wake.advance(29900);
      assert.equal(wake.created, 0);
      wake.alarms.onAlarm.fire(f.guard);
      await wake.advance(45000);
      assert.deepEqual(wake.reloads, [29900]);
      continue;
    }
    await f.advance(30001);
    assert.deepEqual(f.reloads, [20000]);
    assert.equal(f.observers(), 0);
    assert.equal(f.timerCount, 0);
  }
});

test("the normal alarm and timer cannot grant two grace periods or delay a stalled check", async () => {
  for (const kind of ["alarm first", "timer first", "query", "restore", "download"]) {
    const f = fixture();
    const pending = new Promise(() => {});
    if (kind === "query") f.tabs.query = () => pending;
    if (kind === "restore") f.context.restoreReads = pending;
    if (kind === "download") f.context.activeDownloads.add(1);
    f.announce();
    for (let t = 0; t < 30000; t += 100) {
      await f.advance(t);
      if (t === 20000 && kind === "timer first") f.alarms.onAlarm.fire(f.alarm);
      if (kind === "alarm first" && t === 19900) {
        await f.advance(19999);
        f.alarms.onAlarm.fire(f.alarm);
      }
      if (["query", "restore", "download"].includes(kind) && t >= 18000 && t < 19000) continue;
      f.webRequest.onCompleted.fire({tabId: 8});
    }
    await f.advance(32000);
    const blockedCheck = ["query", "restore", "download"].includes(kind);
    assert.deepEqual(f.reloads, [blockedCheck ? 20000 : 29900]);
    assert.equal(f.created, 2);
    assert.equal(f.timerCount, 0);
    assert.equal(f.guard, undefined);
  }
});

test("a navigation signal does not read the address or retain the tab", async () => {
  const f = fixture();
  f.announce();
  await f.advance(2000);
  f.tabs.onUpdated.fire(7, {get url() { throw new Error("Unexpected address read"); }});
  await f.advance(5000);
  assert.deepEqual(f.reloads, [5000]);
  assert.equal(f.observers(), 0);
});

test("a queued alarm or failed cleanup from a refused reload cannot shorten the next restore", async () => {
  for (const limit of [20000, 29900]) {
    for (const failedCleanup of [false, true]) {
      const f = fixture();
      const {reload} = f.runtime, {clear} = f.alarms;
      f.runtime.reload = () => { throw new Error("Old attempt refused"); };
      if (failedCleanup) f.alarms.clear = async () => { throw new Error("Cleanup refused"); };
      f.announce();
      if (limit === 20000) f.context.queue = new Promise(() => {});
      for (let t = 0; t < limit; t += 100) {
        await f.advance(t);
        if (limit === 29900) f.webRequest.onErrorOccurred.fire({tabId: 1});
      }
      const old = limit === 20000 ? f.alarm : f.guard;
      assert.equal(old.scheduledTime, 100000 + limit);
      await f.advance(limit + 20);
      assert.equal(f.observers(), 0);
      f.alarms.clear = clear;
      f.runtime.reload = reload;
      f.context.queue = Promise.resolve();
      f.context.restoreReads = new Promise(() => {});
      f.announce();
      await f.advance(limit + 50);
      assert.equal(f.alarm.scheduledTime, 100000 + limit + 20020);
      f.alarms.onAlarm.fire(old);
      await f.advance(limit + 20019);
      assert.deepEqual(f.reloads, []);
      await f.advance(limit + 20020);
      assert.deepEqual(f.reloads, [limit + 20020]);
      assert.equal(f.observers(), 0);
      assert.equal(f.timerCount, 0);
    }
  }
});

test("activity or work during a late check cannot race the update or extend its deadline", async () => {
  for (const kind of ["loading", "failed", "query", "write", "restore", "download", "commit"]) {
    const f = fixture(), wait = Promise.withResolvers();
    let queries = 0;
    f.tabs.query = async () => {
      if (++queries > 1) return [];
      if (kind === "loading") return [{}];
      if (kind === "failed") throw new Error("Unavailable");
      if (kind === "query") return wait.promise;
      return [];
    };
    f.announce();
    for (let t = 1000; t <= 17000; t += 1000) {
      await f.advance(t);
      f.webRequest.onErrorOccurred.fire({tabId: 1});
    }
    if (kind === "download") f.context.activeDownloads.add(1);
    if (kind === "restore") f.context.restoreReads = wait.promise;
    if (kind === "write" || kind === "commit") f.context.queue = wait.promise;
    await f.advance(18050);
    assert.deepEqual(f.reloads, []);
    f.tabs.onActivated.fire({tabId: 1});
    if (kind === "commit") f.context.queue = Promise.resolve();
    wait.resolve([]);
    await f.advance(22000);
    const changed = ["query", "write", "restore"].includes(kind);
    assert.deepEqual(f.reloads, [changed ? 18250 : 20000]);
    assert.equal(f.timerCount, 0);
    assert.equal(f.observers(), 0);
  }
});

test("the bounded confirmation samples once per offer and has a safe fallback", async () => {
  for (const [sample, delay] of [[0, 200], [2 ** 31, 600], [2 ** 32 - 1, 999], [null, 600]]) {
    const f = fixture();
    let samples = 0;
    f.context.crypto.getRandomValues = values => {
      samples++;
      if (sample === null) throw new Error("Unavailable");
      return values.fill(sample);
    };
    f.announce();
    for (const start of [0, 3005, 6010]) {
      await f.advance(start);
      f.webRequest.onCompleted.fire({tabId: 1});
      f.webRequest.onErrorOccurred.fire({tabId: 2});
      f.announce();
      assert.equal(samples, start ? 1 : 0);
    }
    await f.advance(10010);
    assert.deepEqual(f.reloads, [9010 + delay]);
    assert.equal(samples, 1);
    assert.equal(f.created, 1);
    assert.equal(f.observers(), 0);
  }
});

test("a refused reload cannot give the next offer its old confirmation delay", async () => {
  const f = fixture();
  const reload = f.runtime.reload;
  const samples = [0, 2 ** 31];
  f.context.crypto.getRandomValues = values => values.fill(samples.shift());
  f.runtime.reload = () => { throw new Error("Closing"); };
  for (const start of [0, 4000]) {
    f.announce();
    f.webRequest.onCompleted.fire({tabId: 1});
    f.webRequest.onCompleted.fire({tabId: 1});
    await f.advance(start + 4000);
    f.runtime.reload = reload;
  }
  assert.deepEqual(f.reloads, [7600]);
  assert.equal(samples.length, 0);
});
