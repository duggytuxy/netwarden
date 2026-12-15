"use strict";

globalThis.NetwardenFeedRefresh = (() => {
  const hour = 3600000;
  const alarmName = "refreshFilterLists";

  function fileValidators(input) {
    const result = {};
    for (const key of ["etag", "lastModified"]) {
      const value = input?.[key];
      if (typeof value === "string" && value.length <= 1024 && !/[\x00-\x1f\x7f]/.test(value)) result[key] = value;
    }
    return result;
  }

  function validators(input = {}) {
    if (Array.isArray(input?.parts) && input.parts.length === NetwardenListSources.ublockParts?.length) {
      return {parts: input.parts.map(fileValidators)};
    }
    return fileValidators(input);
  }

  async function forImport(input, takeHandle) {
    const now = Date.now();
    const common = {id: crypto.randomUUID(), lastChecked: now, lastUpdated: now, status: "current"};
    if (!input) return {...common, type: "snapshot", status: "needsReconnect"};
    if (input.type === "https") {
      const url = NetwardenListSources.normalizeUrl(input.url);
      const source = {...common, type: "https", url, validators: validators(input.validators)};
      if (input.preset !== undefined) {
        if (!NetwardenListSources.isDefault(url, input.preset) || input.category !== undefined) throw new Error("invalidList");
        source.preset = input.preset;
      }
      if (input.category !== undefined) {
        if (input.category !== NetwardenListSources.categoryFor(url)) throw new Error("invalidList");
        source.category = input.category;
      }
      if (url === NetwardenListSources.presets.adguard) source.dnsEndAnchors = true;
      return source;
    }
    if (input.type !== "file" || !NetwardenSettingsBackup.validFileName(input.filename)) throw new Error("invalidList");
    let handle;
    if (input.token !== undefined) {
      if (typeof input.token !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input.token)) {
        throw new Error("invalidList");
      }
      handle = await takeHandle(input.token);
      if (handle?.kind !== "file" || handle.name !== input.filename || typeof handle.queryPermission !== "function" ||
          typeof handle.getFile !== "function") throw new Error("invalidList");
    }
    return {...common, type: "file", filename: input.filename, handle, status: handle ? "current" : "needsReconnect"};
  }

  function migrate(entry) {
    let changed = false;
    if (!entry.source?.id) {
      // Only these presets existed before subscriptions stored their source URLs.
      const {hagezi, adguard, threats} = NetwardenListSources.presets;
      const preset = [hagezi, adguard, threats].find(address => address === "https://" + entry.summary.name);
      const common = {id: crypto.randomUUID(), lastChecked: null, lastUpdated: null};
      entry.source = preset ? {...common, type: "https", url: preset, status: "current", validators: {}} :
        {...common, type: "snapshot", status: "needsReconnect"};
      changed = true;
    }
    if (entry.source.type === "https" && (typeof entry.source.url !== "string" || entry.source.url.length > 16384)) {
      // Preserve the installed rules when a legacy normalized address exceeds the input limit.
      entry.source = {type: "snapshot", id: crypto.randomUUID(), status: "needsReconnect",
        lastChecked: null, lastUpdated: null};
      changed = true;
    }
    // A retired or renamed category stays removable from the ordinary list manager.
    if (entry.source.category !== undefined && (entry.source.type !== "https" ||
        entry.source.category !== NetwardenListSources.categoryFor(entry.source.url))) {
      delete entry.source.category;
      changed = true;
    }
    if (entry.source.type === "https" && entry.source.url === NetwardenListSources.presets.adguard &&
        !entry.source.dnsEndAnchors) {
      // Re-read the same bytes once under DNS syntax. Installed rules remain
      // active until a valid replacement commits, including across restarts.
      delete entry.fingerprint;
      entry.source = {...entry.source, dnsEndAnchors: true, validators: {}, lastChecked: null};
      changed = true;
    }
    return changed;
  }

  function migrateCatalog(entries) {
    const urls = new Set(), changed = [];
    for (const entry of entries) {
      let modified = migrate(entry);
      if (entry.source.type === "https") {
        if (urls.has(entry.source.url)) {
          entry.source = {type: "snapshot", id: crypto.randomUUID(), status: "needsReconnect",
            lastChecked: null, lastUpdated: null};
          modified = true;
        } else urls.add(entry.source.url);
      }
      if (modified) changed.push(entry);
    }
    return changed;
  }

  function info(entries) {
    const presets = new Map(Object.entries(NetwardenListSources.presets).map(([id, url]) => [url, id]));
    return Object.fromEntries(entries.map(({summary, source}) => [summary.name, {
      type: source?.type || "snapshot", status: source?.status || "needsReconnect",
      id: source?.id, origin: source?.type === "https" ? new URL(source.url).origin : undefined,
      preset: source?.type === "https" && !Object.hasOwn(NetwardenListSources.defaults || {}, presets.get(source.url)) ?
        presets.get(source.url) : source?.preset,
      matchingPreset: source?.type === "https" ? presets.get(source.url) : undefined,
      // A manually added or restored URL never grants the category switch removal rights.
      category: source?.type === "https" ? NetwardenListSources.categoryFor(source.url) : undefined,
      viaCategory: source?.type === "https" && !!source.category && source.category === NetwardenListSources.categoryFor(source.url),
      lastChecked: source?.lastChecked ?? null, lastUpdated: source?.lastUpdated ?? null
    }]));
  }

  function subscriptionName(entries, base, url) {
    const same = entries.find(entry => entry.source?.type === "https" && entry.source.url === url);
    if (same) return same.summary.name;
    return unusedName(entries, base);
  }

  function unusedName(entries, base) {
    const occupied = new Set(entries.map(entry => entry.summary.name));
    if (!occupied.has(base)) return base;
    for (let number = 2; ; number++) {
      const suffix = " (" + number + ")";
      const candidate = base.slice(0, 256 - suffix.length) + suffix;
      if (!occupied.has(candidate)) return candidate;
    }
  }

  async function fileDestination(entries, name, source, message) {
    const existing = entries.find(entry => entry.summary.name === name);
    // A row's reconnect action or an explicit collision choice identifies the generation
    // the user saw. A removed or replaced row must never silently become the target.
    if (message.replaceSourceId) {
      if (!existing) return {error: "invalidList"};
      return message.replaceSourceId === existing.source.id ? {name} : {error: "fileCollision", id: existing.source.id};
    }
    if (source.handle) {
      for (const entry of entries) {
        if (entry.source?.filename !== source.filename || !entry.source.handle) continue;
        try {
          if (await source.handle.isSameEntry(entry.source.handle)) return {name: entry.summary.name};
        } catch { /* A revoked or unavailable handle cannot establish file identity. */ }
      }
    }
    if (message.keepBoth === true) return {name: unusedName(entries, name)};
    if (!existing) return {name};
    return {error: "fileCollision", id: existing.source.id};
  }

  function dueAt(source, now) {
    if (source?.type !== "https" && !(source?.type === "file" && source.handle)) return Infinity;
    return Number.isFinite(source.lastChecked) && source.lastChecked <= now ? source.lastChecked + hour : now;
  }

  function create(readEntries, finish, fetchUpdate = (...args) => NetwardenListSources.fetchUpdate(...args)) {
    const pending = [];
    let running = 0, filesRunning = 0;
    let revision = 0;
    const active = new Set();
    const retryAfter = new Map();
    function due(source, now) {
      return Math.max(dueAt(source, now), retryAfter.get(source?.id) || 0);
    }
    async function schedule(entries) {
      const current = ++revision;
      entries ??= await readEntries();
      if (current !== revision) return;
      if (active.size) {
        const installed = new Set(entries.map(entry => entry.source?.id));
        for (const id of active) if (!installed.has(id)) active.delete(id);
      }
      const now = Date.now();
      let next = Infinity;
      for (const {source} of entries) {
        next = Math.min(next, active.has(source?.id) ? now + hour : due(source, now));
      }
      if (!Number.isFinite(next)) {
        if (await chrome.alarms.get(alarmName) && current === revision) await chrome.alarms.clear(alarmName);
        return;
      }
      // The repeat is a fallback if Chromium stops the worker mid-transfer.
      // Every completed batch and new import re-arms the earliest actual due time.
      await chrome.alarms.create(alarmName, {when: Math.max(now + 50, next), periodInMinutes: 60});
    }

    async function check(entry) {
      const {source} = entry;
      const lastChecked = Date.now();
      let result;
      try {
        if (source.type === "https") {
          result = await fetchUpdate(source.url, source.validators, source.category, source.preset);
        } else {
          const controller = new AbortController();
          let timer;
          const linked = async () => {
            if (await source.handle.queryPermission({mode: "read"}) !== "granted") return {status: "needsReconnect"};
            if (controller.signal.aborted || !active.has(source.id)) return;
            const file = await source.handle.getFile();
            if (controller.signal.aborted || !active.has(source.id)) return;
            return {text: await NetwardenListSources.readFile(file, controller.signal)};
          };
          try {
            result = await Promise.race([linked(), new Promise(resolve => {
              timer = setTimeout(() => { controller.abort(); resolve({status: "error"}); }, 25000);
            })]);
            if (!result) return false;
          } finally {
            clearTimeout(timer);
          }
        }
      } catch (error) {
        const lost = source.type === "file" && ["NotAllowedError", "NotFoundError", "SecurityError"].includes(error.name);
        result = {status: lost ? "needsReconnect" : "error"};
      }
      return finish(entry, result, lastChecked);
    }

    function dispatch() {
      while (running < 3) {
        // Leave at least one slot for HTTPS checks if a local file provider is stalled.
        const index = pending.findIndex(job => job.entry.source.type !== "file" || filesRunning < 2);
        if (index < 0) return;
        const {entry, resolve} = pending.splice(index, 1)[0];
        if (!active.has(entry.source.id)) { resolve(false); continue; }
        running++;
        if (entry.source.type === "file") filesRunning++;
        check(entry).then(resolve, () => {
          retryAfter.set(entry.source.id, Date.now() + hour);
          resolve(false);
        }).finally(() => {
          running--;
          if (entry.source.type === "file") filesRunning--;
          active.delete(entry.source.id);
          dispatch();
        });
      }
    }

    async function run() {
      const now = Date.now();
      for (const [id, after] of retryAfter) if (after <= now) retryAfter.delete(id);
      const entries = await readEntries();
      const jobs = [];
      for (const entry of entries) {
        if (active.has(entry.source.id) || due(entry.source, now) > now) continue;
        active.add(entry.source.id);
        jobs.push(new Promise(resolve => pending.push({entry, resolve})));
      }
      if (!jobs.length) return schedule(entries);
      // A new alarm can queue other due sources while a previous check is running.
      dispatch();
      try {
        await schedule(entries);
        if ((await Promise.all(jobs)).some(Boolean)) {
          await (globalThis.NetwardenPrivateStorage || chrome.storage.local).set({listRefreshRevision: crypto.randomUUID()});
        }
      } finally {
        await schedule();
      }
    }

    return {schedule, run};
  }

  return Object.freeze({alarmName, create, forImport, migrate, migrateCatalog, info, validators, subscriptionName, fileDestination});
})();
