"use strict";

// Loaded only in the Firefox event page, after the policy queue. Firefox
// owns the update. A page may keep the browser busy but cannot start an
// update, choose the package or move the deadline.
(() => {
  const {runtime, alarms, tabs, webRequest} = browser;
  if (!runtime.onUpdateAvailable?.addListener || !runtime.reload || !alarms?.onAlarm ||
      !alarms.create || !alarms.get || !alarms.clear || !tabs?.query) return;
  const filter = {urls: ["http://*/*", "https://*/*"]};
  const observers = [
    [tabs.onUpdated, navigation], [tabs.onActivated, activity],
    [webRequest?.onCompleted, transfer, filter], [webRequest?.onErrorOccurred, transfer, filter]
  ];
  if (observers.some(([event]) => !event?.addListener || !event.removeListener)) return;
  // Keep the optional, non-blocking signal last so the existing observations
  // still work when Firefox declines registration.
  try {
    const starts = webRequest.onBeforeRequest;
    if (starts?.addListener && starts.removeListener) observers.push([starts, started, filter]);
  } catch { /* The terminal events still provide the original quiet check. */ }

  const name = "netwarden-update-" + runtime.getManifest().version;
  const guard = name + "-limit";
  const quietMs = 3000;
  const limitMs = 20000;
  const drainMs = 2000;
  const gapMs = 200;
  const streamGapMs = 500;
  // Leave 100 ms inside the 30 s budget for browser scheduling. Firefox
  // controls when it actually wakes the event page and installs the update.
  const graceMs = 9900;
  const maxConfirmationMs = 1000;
  let attached = 0;
  let released = false;
  let generation = 0;
  let lastActivity, lastTransfer, streamStart, confirmBurst, confirmationMs;
  let drainAt, hardAt, hardWhen, checkTimer, deadlineTimer;
  let guardRequested, guardReady, inGrace;

  function activity() {
    lastActivity = performance.now();
  }

  function navigation(id, change) {
    if (change.status || Object.hasOwn(change, "url")) activity();
  }

  function networkActivity() {
    activity();
    // Another quiet window cannot fit. Stop receiving transfer events before
    // the swap, keeping the tab listeners as the pending-offer guard.
    if (inGrace && checkTimer !== undefined && lastActivity + streamGapMs >= hardAt) {
      clearTimeout(checkTimer);
      checkTimer = undefined;
      detach(true);
    }
  }

  // A slow request can start just before a quiet check. Only its terminal
  // event counts towards bursts and the extra time for sustained traffic.
  function started(request) {
    if (request.tabId >= 0) networkActivity();
  }

  function transfer(request) {
    if (!(request.tabId >= 0)) return;
    networkActivity();
    // Two tab transfers within one short gap form a burst. Firefox can
    // deliver several events with the same timestamp. Never retain the tab.
    confirmBurst = lastActivity - lastTransfer <= gapMs;
    if (lastActivity - lastTransfer > streamGapMs) streamStart = lastActivity;
    lastTransfer = lastActivity;
  }

  function sustained(now) {
    return lastTransfer - streamStart >= quietMs && now - lastTransfer < streamGapMs;
  }

  // Only a sustained stream can need this second wake-up. Its absolute
  // deadline was fixed at notification, never relative to a later callback.
  async function armGuard(cycle) {
    guardRequested = true;
    try {
      await alarms.create(guard, {when: hardWhen});
      const alarm = await alarms.get(guard);
      if (cycle === generation) guardReady = alarm?.scheduledTime === hardWhen;
    } catch { /* Without a confirmed guard the original deadline wins. */ }
  }

  function normalLimit() {
    if (inGrace || released) return;
    const now = performance.now();
    // A pending check timer means we are waiting for traffic to subside,
    // not stuck on a tab query, download, restore or settings transaction.
    if (!guardReady || checkTimer === undefined || !sustained(now) || now >= hardAt) return release();
    inGrace = true;
    clearTimeout(deadlineTimer);
    deadlineTimer = setTimeout(release, Math.ceil(hardAt - now));
  }

  function detach(transfersOnly) {
    while (attached) {
      const [event, listener] = observers[attached - 1];
      if (transfersOnly && listener !== transfer && listener !== started) break;
      try { event.removeListener(listener); }
      catch {
        // Retry on release. A failed cleanup must never prevent installation.
        if (transfersOnly) return;
      }
      attached--;
    }
  }

  function release() {
    if (released) return;
    released = true;
    const clearGuard = guardRequested || !attached;
    // Invalidate pending API calls even if Firefox refuses the reload and
    // starts a new cycle before those calls settle.
    generation++;
    clearTimeout(checkTimer);
    clearTimeout(deadlineTimer);
    detach(false);
    // Cleanup must never prevent an update. Firefox clears alarms on unload.
    try { void alarms.clear(name).catch(() => {}); } catch { /* Already closing. */ }
    if (clearGuard) {
      try { void alarms.clear(guard).catch(() => {}); } catch { /* Already closing. */ }
    }
    try { runtime.reload(); }
    catch {
      // A synchronous refusal must not silence later Firefox notifications.
      released = false;
    }
  }

  function schedule(at) {
    // The alarm and deadline timer already cover the end of the budget.
    if (at >= (guardRequested ? hardAt : drainAt + drainMs)) return;
    const cycle = generation;
    checkTimer = setTimeout(() => check(cycle), Math.max(0, Math.ceil(at - performance.now())));
  }

  // One sample per pending update keeps periodic page traffic from always
  // meeting the same confirmation boundary. This only affects timing.
  function confirmationDelay() {
    const range = maxConfirmationMs - gapMs;
    try {
      const [sample] = crypto.getRandomValues(new Uint32Array(1));
      return gapMs + Math.floor(range * sample / 2 ** 32);
    } catch {
      return gapMs + range / 2;
    }
  }

  function waiting() {
    const now = performance.now();
    const stream = sustained(now);
    if (now >= drainAt && stream && !guardRequested) void armGuard(generation);
    const gap = stream || inGrace ? streamGapMs : gapMs;
    const due = Math.max(lastActivity + gap, Math.min(lastActivity + quietMs, drainAt));
    if (now < due) {
      schedule(due);
      return true;
    }
    if (!confirmBurst || now >= drainAt) return false;

    confirmBurst = false;
    confirmationMs ??= confirmationDelay();
    schedule(Math.min(drainAt, now + confirmationMs));
    return true;
  }

  async function check(cycle) {
    if (cycle !== generation) return;
    checkTimer = undefined;
    if (waiting()) return;
    let loading = true;
    try { loading = (await tabs.query({status: "loading"})).length > 0; }
    catch { /* An unavailable snapshot is not evidence that tabs are idle. */ }
    if (cycle !== generation) return;
    if (loading) {
      if (performance.now() >= drainAt) return;
      activity();
    }
    if (waiting()) return;
    // Backup decoding is serialized separately and can enqueue a later write.
    // Subscription downloads also run outside the policy queue. Neither may
    // hold the deadline or leave temporary download permits unnecessarily.
    const writes = queue, restores = restoreReads;
    await Promise.all([writes, restores]);
    if (cycle !== generation) return;
    if (writes !== queue || restores !== restoreReads || activeDownloads.size) {
      // If another transaction arrived during the final checks, leave the
      // remaining budget to it without repeatedly joining a changing queue.
      if (performance.now() >= drainAt) return;
      activity();
    }
    if (!waiting()) release();
  }

  async function arm(deadline, cycle) {
    // Repeated notifications after an event page wake must not extend an
    // existing alarm. Firefox versions returning void from create need a read.
    // Only a new event page can inherit an outstanding offer. In the same
    // page a retry follows a refused reload, possibly with failed cleanup.
    const [existing, previousGuard] = cycle === 0 ?
      await Promise.all([alarms.get(name), alarms.get(guard)]) : [];
    if (cycle !== generation) return;
    if (previousGuard) {
      guardRequested = true;
      if (previousGuard.scheduledTime > Date.now() && previousGuard.scheduledTime <= hardWhen) return;
      return release();
    }
    if (existing) {
      if (existing.scheduledTime > Date.now() && existing.scheduledTime <= deadline) return;
      return release();
    }
    await alarms.create(name, {when: deadline});
    if (cycle !== generation) return;
    const alarm = await alarms.get(name);
    if (cycle !== generation) return;
    if (!alarm || alarm.scheduledTime !== deadline) return release();
    schedule(Math.min(lastActivity + quietMs, drainAt));
  }

  function onUpdate() {
    if (attached || released) return;
    const deadline = Date.now() + limitMs;
    drainAt = performance.now() + limitMs - drainMs;
    hardAt = drainAt + drainMs + graceMs;
    hardWhen = deadline + graceMs;
    guardRequested = guardReady = inGrace = false;
    checkTimer = undefined;
    deadlineTimer = setTimeout(normalLimit, limitMs);
    activity();
    lastTransfer = streamStart = -Infinity;
    confirmationMs = undefined;
    confirmBurst = false;
    // Observe only while Firefox has a pending update. Keep only volatile
    // timing signals, with no request log, site identifiers or new permissions.
    try {
      for (const [event, ...args] of observers) {
        event.addListener(...args);
        attached++;
      }
    } catch {
      const [event, listener] = observers[attached];
      if (listener !== started) return release();
      // A partially registered listener may need one more cleanup at release.
      try { event.removeListener(started); } catch { attached++; }
    }
    const cycle = generation;
    void arm(deadline, cycle).catch(() => {
      if (cycle === generation) release();
    });
  }

  // After suspension there is no evidence for granting extra time.
  alarms.onAlarm.addListener(alarm => {
    // Clearing an alarm cannot recall an event already queued by Firefox.
    // Only retries in this same event page know the new offer's deadlines.
    if (generation !== 0 && (!attached ||
        alarm.scheduledTime !== (alarm.name === guard ? hardWhen : hardWhen - graceMs))) return;
    if (alarm.name === guard) release();
    else if (alarm.name === name) normalLimit();
  });
  runtime.onUpdateAvailable.addListener(onUpdate);
})();
