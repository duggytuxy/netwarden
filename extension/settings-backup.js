"use strict";

globalThis.NetwardenSettingsBackup = (() => {
  const maxBytes = 512 * 1024 * 1024;
  const maxRecord = 128 * 1024 * 1024;
  const maxSources = 10000;
  const format = "netwarden-settings";
  const legacySettingsKeys = ["enabled", "mode", "allowlist", "blocklist", "webmailPrompt", "language", "theme",
    "blockResources", "blockDeceptive", "cosmeticFiltering"];
  const version3Keys = [...legacySettingsKeys, "blockUnsafePasswords", "blockWebSockets"];
  const version4Keys = [...version3Keys, "restrictBaseUri"];
  const version5Keys = [...version4Keys, "pausedSites"];
  const version6Keys = [...version5Keys, "protectDomains", "protectedDomains", "guardPasswordDestination",
    "restrictScriptSources", "scriptProfiles"];
  const settingsKeys = [null, legacySettingsKeys, legacySettingsKeys, version3Keys, version4Keys, version5Keys, version6Keys,
    [...version6Keys, "siteLevels"], [...version6Keys, "siteLevels"],
    [...version6Keys, "siteLevels", "restrictOutbound", "outboundProfiles"]];

  function invalid() { throw new Error("invalidBackup"); }

  function validName(name) {
    return typeof name === "string" && name.length > 0 && name.length <= 256 && name === name.trim() &&
      !/[\u0000-\u001f\u007f]/u.test(name);
  }

  function validFileName(name) {
    return validName(name) && !/[\\/]/u.test(name) && /\.txt$/i.test(name);
  }

  function hasKeys(object, keys) {
    return object && typeof object === "object" && !Array.isArray(object) &&
      keys.length === Object.keys(object).length && keys.every(key => Object.hasOwn(object, key));
  }

  async function create(settings, entries, read) {
    if (entries.length > maxSources) throw new RangeError("backupTooLarge");
    const parts = [];
    let bytes = 0;
    function add(row) {
      const part = new Blob([JSON.stringify(row), "\n"]);
      if (part.size > maxRecord || (bytes += part.size) > maxBytes) throw new RangeError("backupTooLarge");
      parts.push(part);
    }
    // Keep exports readable by earlier versions when the new protections are off.
    let version = 2;
    if (settings.blockUnsafePasswords || settings.blockWebSockets) version = 3;
    if (settings.restrictBaseUri) version = 4;
    if (settings.pausedSites?.length) version = 5;
    if (settings.protectDomains || settings.guardPasswordDestination || settings.restrictScriptSources ||
        settings.protectedDomains?.length || settings.scriptProfiles?.length) version = 6;
    if (settings.siteLevels?.length) version = 7;
    // Keep a manually entered address distinct from an explicitly selected
    // preset, including the five-file uAssets subscription.
    if (entries.some(({source}) => source?.type === "https" && source.preset)) version = 8;
    if (settings.restrictOutbound || settings.outboundProfiles?.length) version = 9;
    const saved = Object.fromEntries(settingsKeys[version].map(key => [key, settings[key]]));
    if (version >= 8) saved.siteLevels ??= [];
    add({format, version, settings: saved, sources: entries.length});
    for (const {summary, source} of entries) {
      const domains = [], exceptions = new Set(), urls = [];
      for (const {condition} of await read(summary.name)) {
        if (condition.urlFilter) urls.push(condition.urlFilter.slice(1, -1));
        else {
          for (const host of condition.requestDomains) domains.push(host);
          for (const host of condition.excludedRequestDomains || []) exceptions.add(host);
        }
      }

      let subscription = null;
      if (source?.type === "https" && source.preset) {
        subscription = {type: "preset", id: source.preset, url: source.url};
      } else if (source?.type === "https") subscription = {type: "https", url: source.url};
      else if (source?.type === "file") subscription = {type: "file", filename: source.filename};
      add({name: summary.name, domains, exceptions: [...exceptions], urls, subscription,
        counts: {blocked: domains.length, exceptions: exceptions.size, urls: urls.length, skipped: summary.skipped}});
    }
    return new Blob(parts, {type: "application/x-ndjson"});
  }

  // Count structures before JSON.parse allocates objects. Source arrays have only
  // string elements. Reserve room for all three legacy host lists plus both
  // sets of site profiles and the bounded field names and scalar strings.
  function recordGuard(header) {
    const stringLimit = header ? 4 * 256 + NetwardenPolicy.maxProtectedDomains +
      2 * NetwardenPolicy.maxScriptProfiles + 40 : 1_000_040;
    const stack = [];
    let quoted = false, escaped = false, inArray = false, length = 0;
    let strings = 0, containers = 0, scalar = 0, keys = 0;
    return bytes => {
      for (const byte of bytes) {
        if (quoted) {
          if (++length > 16384 * 9 * 6 + 2) throw new RangeError("backupTooLarge");
          if (escaped) escaped = false;
          else if (byte === 92) escaped = true;
          else if (byte === 34) quoted = false;
          continue;
        }
        if (byte === 34) {
          if (++strings > stringLimit) throw new RangeError("backupTooLarge");
          quoted = true;
          length = 0;
        } else if (byte === 91 || byte === 123) {
          if (inArray || ++containers > (header ? 9 : 8) || stack.length >= 3) invalid();
          stack.push(byte);
          inArray = byte === 91;
        } else if (byte === 93 || byte === 125) {
          if (stack.pop() !== (byte === 93 ? 91 : 123)) invalid();
          inArray = stack.at(-1) === 91;
        } else if (byte === 58) {
          if (inArray || ++keys > 40) invalid();
        } else if (byte !== 32 && byte !== 9 && byte !== 13 && byte !== 44) {
          if (inArray || ++scalar > 512) invalid();
        }
      }
    };
  }

  async function* records(file) {
    if (!(file instanceof Blob) || !file.size) invalid();
    if (file.size > maxBytes) throw new RangeError("backupTooLarge");
    const reader = file.stream().getReader();
    const decoder = new TextDecoder("utf-8", {fatal: true});
    let pieces = [], length = 0, header = true, check = recordGuard(header);
    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        let start = 0;
        while (start < value.length) {
          const end = value.indexOf(10, start);
          const piece = value.subarray(start, end === -1 ? value.length : end);
          length += piece.byteLength;
          if (length > (header ? 1024 * 1024 : maxRecord)) throw new RangeError("backupTooLarge");
          check(piece);
          pieces.push(decoder.decode(piece, {stream: end === -1}));
          if (end === -1) break;
          yield JSON.parse(pieces.join(""));
          header = false;
          check = recordGuard(header);
          pieces = [];
          length = 0;
          start = end + 1;
        }
      }
      if (length) yield JSON.parse(pieces.join("") + decoder.decode());
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  async function decode(file, feedCapacity) {
    let header, capacity;
    const sources = [], names = new Set(), occupied = new Set();
    for await (const row of records(file)) {
      if (!header) {
        if (!hasKeys(row, ["format", "version", "settings", "sources"]) || row.format !== format ||
            !Number.isInteger(row.version) || row.version < 1 || row.version >= settingsKeys.length ||
            !Number.isSafeInteger(row.sources) || row.sources < 0 || row.sources > maxSources ||
            !hasKeys(row.settings, settingsKeys[row.version]) ||
            !NetwardenPolicy.validPatch(row.settings)) invalid();
        if (row.version >= 5) {
          const sites = row.settings.pausedSites;
          if ((row.version === 5 && !sites.length) || new Set(sites).size !== sites.length ||
              sites.some(host => NetwardenPolicy.normalizeHost(host) !== host)) invalid();
        }
        if (row.version === 7 && !row.settings.siteLevels.length) invalid();
        if (row.version >= 6) {
          const canonical = NetwardenPolicy.normalizeSettings(row.settings);
          const profiles = ["protectedDomains", "scriptProfiles"];
          if (row.version >= 9) profiles.push("outboundProfiles");
          for (const key of profiles) {
            if (row.settings[key].some((value, i) => canonical[key][i] !== value)) invalid();
          }
        }
        header = row;
        capacity = feedCapacity(row.settings);
        continue;
      }
      const fields = ["name", "domains", "exceptions", "urls", "counts"];
      if (header.version >= 2) fields.push("subscription");
      if (sources.length >= header.sources || !hasKeys(row, fields) ||
          !validName(row.name) || names.has(row.name) || ![row.domains, row.exceptions, row.urls].every(Array.isArray) ||
          row.domains.length + row.exceptions.length + row.urls.length > 1_000_000) invalid();
      const counts = row.counts;
      if (!hasKeys(counts, ["blocked", "exceptions", "urls", "skipped"]) ||
          !Object.values(counts).every(n => Number.isSafeInteger(n) && n >= 0) ||
          counts.blocked + counts.exceptions + counts.urls > 1_000_000 || counts.skipped > 32 * 1024 * 1024 ||
          counts.blocked < row.domains.length || counts.exceptions < row.exceptions.length || counts.urls < row.urls.length) invalid();
      // Earlier releases accepted raw URLs within 16 KiB whose serialization grew.
      // Keep those effective exact rules restorable within their original expansion bound.
      for (const [values, normalize, limit] of [[row.domains, NetwardenListParser.importableHost, 253],
        [row.exceptions, NetwardenListParser.importableHost, 253], [row.urls, NetwardenListParser.exactURL, 16384 * 9]]) {
        if (values.some(value => typeof value !== "string" || value.length > limit || normalize(value, limit) !== value) ||
            new Set(values).size !== values.length) invalid();
      }
      const rules = NetwardenImportRules.compile(row, occupied, capacity - occupied.size);
      for (const rule of rules) occupied.add(rule.id);
      const summary = NetwardenImportRules.summary(row.name, rules, counts.skipped);
      const entry = {summary, ids: rules.map(rule => rule.id)};
      if (header.version >= 2) {
        const sub = row.subscription;
        if (sub === null) {
          entry.source = {type: "snapshot", status: "needsReconnect"};
        } else if (header.version >= 8 && hasKeys(sub, ["type", "id", "url"]) && sub.type === "preset" &&
            !/[?#]/.test(row.name) && NetwardenListSources.isDefault(sub.url, sub.id)) {
          entry.source = {type: "https", url: sub.url, preset: sub.id, status: "current"};
        } else if (hasKeys(sub, ["type", "url"]) && sub.type === "https" && !/[?#]/.test(row.name)) {
          if (typeof sub.url === "string" && sub.url.length > 16384 && sub.url.length <= 16384 * 9) {
            // Recover only valid legacy addresses without scheduling an oversized subscription.
            if (NetwardenListSources.normalizeUrl(sub.url, 16384 * 9) !== sub.url) invalid();
            entry.source = {type: "snapshot", status: "needsReconnect"};
          } else {
            const url = NetwardenListSources.normalizeUrl(sub.url);
            entry.source = {type: "https", url, status: "current"};
          }
        } else if (hasKeys(sub, ["type", "filename"]) && sub.type === "file" && validFileName(sub.filename)) {
          entry.source = {type: "file", filename: sub.filename, status: "needsReconnect"};
        } else invalid();
        Object.assign(entry.source, {id: crypto.randomUUID(), lastChecked: null, lastUpdated: null});
      }
      sources.push({entry, rules});
      names.add(row.name);
    }
    if (!header || sources.length !== header.sources) invalid();
    return {settings: NetwardenPolicy.normalizeSettings(header.settings), sources};
  }

  function offline(entry) {
    entry.source = {type: "snapshot", id: entry.source.id, restored: true, status: "needsReconnect", lastChecked: null, lastUpdated: null};
  }

  function newSubscriptions(sources, installed) {
    const known = new Map();
    for (const {source} of installed) {
      if (source?.type !== "https") continue;
      // Backups do not confer switch ownership. Review an existing URL again
      // if Firefox will treat the restored source as a custom subscription.
      if (source.category && !NetwardenListSources.needsDataConsent(source.url, source.category) &&
          NetwardenListSources.needsDataConsent(source.url)) continue;
      known.set(source.url, source.preset);
    }
    const pending = new Map(), seen = new Set();
    for (const {entry, rules} of sources) {
      NetwardenFeedRefresh.migrate(entry);
      entry.source.restored = true;
      if (entry.source.type !== "https") continue;
      if (!rules.length || seen.has(entry.source.url)) offline(entry);
      else if (!known.has(entry.source.url) || known.get(entry.source.url) !== entry.source.preset) {
        const address = entry.source.url;
        if (!pending.has(address)) pending.set(address, []);
        pending.get(address).push(entry);
      }
      if (entry.source.type === "https") seen.add(entry.source.url);
    }
    return pending;
  }

  return Object.freeze({create, decode, validName, validFileName, maxBytes, maxSources, newSubscriptions, offline});
})();
