(() => {
  "use strict";

  const modes = ["external", "all", "listed"];
  const languages = ["auto", "en", "fr", "it", "es", "pl", "de", "nl", "pt"];
  const themes = ["auto", "light", "dark"];
  const maxListSize = 256;
  const maxProtectedDomains = 32;
  const maxScriptProfiles = 16;
  const maxScriptSources = 32;
  const canonicalDNS = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

  function defaults() {
    return {
      enabled: false, mode: "listed", allowlist: [], blocklist: [], pausedSites: [],
      webmailPrompt: true, language: "auto", theme: "auto",
      blockResources: true, blockDeceptive: true, cosmeticFiltering: true,
      blockUnsafePasswords: false, blockWebSockets: false, restrictBaseUri: false,
      protectDomains: false, protectedDomains: [], guardPasswordDestination: false,
      restrictScriptSources: false, scriptProfiles: [],
      restrictOutbound: false, outboundProfiles: []
    };
  }

  // Accept hostnames only. URL performs IDNA and IPv6 canonicalization.
  function normalizeHost(input) {
    if (typeof input !== "string") return null;
    const raw = input.trim();
    // Stored rules and feed entries usually already have canonical ASCII labels.
    // Leave punycode, numeric address forms and internationalized input to URL.
    if (raw.length <= 253 && !raw.includes("xn--") && canonicalDNS.test(raw)) return raw;
    if (!raw || raw.length > 1024 || /[\s\u0000-\u001f\u007f/@?#%*\\]/u.test(raw)) return null;
    if (raw.includes(":") && !/^\[[0-9a-f:.]+\]$/i.test(raw)) return null;
    try {
      const host = new URL("https://" + raw).hostname.replace(/\.$/, "");
      if (host.startsWith("[")) return host;
      if (host.length > 253 || !host.split(".").every(
        label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)
      )) return null;
      // Avoid interpreting abbreviated, octal or hex spellings as different hosts.
      if (/^[0-9.]+$/.test(host) && raw.replace(/\.$/, "") !== host) return null;
      return host;
    } catch {
      return null;
    }
  }

  function normalizeList(list) {
    if (!Array.isArray(list)) return [];
    return [...new Set(list.slice(0, maxListSize).map(normalizeHost).filter(Boolean))];
  }

  // Profile entries are DNS names, never IP literals, generic TLDs, ports or URL patterns.
  function profileHost(input) {
    if (typeof input !== "string" || input.length > 1024 || /[\p{C}]/u.test(input)) return null;
    const host = normalizeHost(input);
    return host && host.includes(".") && !host.includes(":") && !/^[0-9.]+$/.test(host) ? host : null;
  }

  function protectedHosts(list) {
    if (!Array.isArray(list) || list.length > maxProtectedDomains) return null;
    const hosts = new Set();
    for (const raw of list) {
      const host = profileHost(raw);
      if (!host || hosts.has(host)) return null;
      hosts.add(host);
    }
    return [...hosts];
  }

  // Reject ambiguous overlapping policies instead of silently combining their permissions.
  function siteProfiles(list) {
    if (!Array.isArray(list) || list.length > maxScriptProfiles) return null;
    const profiles = [], sites = [];
    for (const line of list) {
      if (typeof line !== "string" || line.length > (maxScriptSources + 1) * 254 ||
          /[\r\n]/.test(line)) return null;
      const fields = line.trim().split(/[ \t]+/, maxScriptSources + 2);
      if (fields.length > maxScriptSources + 1) return null;
      const hosts = fields.map(profileHost);
      if (hosts.includes(null) || new Set(hosts).size !== hosts.length) return null;
      const site = hosts[0];
      if (sites.some(other => other === site || site.endsWith("." + other) || other.endsWith("." + site))) return null;
      sites.push(site);
      profiles.push(hosts.join(" "));
    }
    return profiles;
  }

  // Retain only explicit deviations from the default, scoped to one canonical host.
  function validLevels(list) {
    if (!Array.isArray(list) || list.length > maxListSize) return false;
    const hosts = new Set();
    for (const line of list) {
      if (typeof line !== "string" || line.length > 263) return false;
      const [host, level] = line.split(" ");
      if (!["essential", "enhanced"].includes(level) || line !== host + " " + level ||
          normalizeHost(host) !== host || hosts.has(host)) return false;
      hosts.add(host);
    }
    return true;
  }

  function filterLevel(settings, host) {
    if (!settings.siteLevels?.length) return "balanced";
    const canonical = normalizeHost(host);
    if (!canonical) return "balanced";
    const prefix = canonical + " ";
    const entry = settings.siteLevels.find(line => line.startsWith(prefix));
    return entry ? entry.slice(prefix.length) : "balanced";
  }

  function normalizeSettings(raw = {}) {
    raw = raw || {};
    return {
      enabled: raw.enabled === true,
      // Existing profiles without a stored mode used External links through 0.1.14.
      mode: modes.includes(raw.mode) ? raw.mode : "external",
      allowlist: normalizeList(raw.allowlist),
      blocklist: normalizeList(raw.blocklist),
      pausedSites: normalizeList(raw.pausedSites),
      ...(raw.siteLevels?.length && validLevels(raw.siteLevels) ? {siteLevels: [...raw.siteLevels]} : {}),
      webmailPrompt: raw.webmailPrompt !== false,
      language: languages.includes(raw.language) ? raw.language : "auto",
      theme: themes.includes(raw.theme) ? raw.theme : "auto",
      blockResources: raw.blockResources !== false,
      blockDeceptive: raw.blockDeceptive !== false,
      cosmeticFiltering: raw.cosmeticFiltering !== false,
      blockUnsafePasswords: raw.blockUnsafePasswords === true,
      blockWebSockets: raw.blockWebSockets === true,
      restrictBaseUri: raw.restrictBaseUri === true,
      protectDomains: raw.protectDomains === true,
      protectedDomains: protectedHosts(raw.protectedDomains) ?? [],
      guardPasswordDestination: raw.guardPasswordDestination === true,
      restrictScriptSources: raw.restrictScriptSources === true,
      scriptProfiles: siteProfiles(raw.scriptProfiles) ?? [],
      restrictOutbound: raw.restrictOutbound === true,
      outboundProfiles: siteProfiles(raw.outboundProfiles) ?? []
    };
  }

  function validPatch(patch) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) return false;
    const keys = Object.keys(patch);
    return keys.length > 0 && keys.every(key => {
      const value = patch[key];
      switch (key) {
        case "enabled":
        case "blockResources":
        case "blockDeceptive":
        case "cosmeticFiltering":
        case "blockUnsafePasswords":
        case "blockWebSockets":
        case "restrictBaseUri":
        case "protectDomains":
        case "guardPasswordDestination":
        case "restrictScriptSources":
        case "restrictOutbound":
        case "webmailPrompt": return typeof value === "boolean";
        case "protectedDomains": return protectedHosts(value) !== null;
        case "siteLevels": return validLevels(value);
        case "scriptProfiles":
        case "outboundProfiles": return siteProfiles(value) !== null;
        case "mode": return modes.includes(value);
        case "language": return languages.includes(value);
        case "theme": return themes.includes(value);
        case "allowlist":
        case "blocklist":
        case "pausedSites":
          return Array.isArray(value) && value.length <= maxListSize &&
            value.every(host => normalizeHost(host) !== null);
        default: return false;
      }
    });
  }

  function compileHostRules(settings) {
    const rules = new Map();
    for (const host of settings.allowlist) rules.set(host, "allowlist");
    for (const host of settings.blocklist) rules.set(host, "blocklist");
    return rules;
  }

  // Return the outermost pause so the popup can explain the entire scope
  // of a resume action. A manual block at any level still wins.
  function pausedSite(settings, hostname) {
    if (!Array.isArray(settings.pausedSites) || !settings.pausedSites.length ||
        typeof hostname !== "string" || hostname.length > 1024) return;
    let host = normalizeHost(hostname.endsWith(".") ? hostname.replace(/\.+$/, "") : hostname);
    let matched;
    while (host) {
      if (settings.blocklist?.includes(host)) return;
      if (settings.pausedSites.includes(host)) matched = host;
      const dot = host.indexOf(".");
      if (dot === -1) break;
      host = host.slice(dot + 1);
    }
    return matched;
  }

  function manualRule(hostname, rules) {
    let host = hostname.endsWith(".") ? hostname.replace(/\.+$/, "") : hostname;
    let allowed;
    for (;;) {
      const rule = rules.get(host);
      if (rule === "blocklist") return rule;
      if (rule === "allowlist") allowed = rule;
      const dot = host.indexOf(".");
      if (dot === -1) return allowed;
      host = host.slice(dot + 1);
    }
  }

  function isLinkedInAdUrl(url) {
    return (url.protocol === "https:" || url.protocol === "http:") &&
      (url.hostname === "www.linkedin.com" || url.hostname === "linkedin.com") &&
      (url.pathname === "/li/tscp/sct" || url.pathname === "/li/tscp/sct/");
  }

  function evaluate(settings, sourceUrl, targetUrl, hostRules) {
    if (!settings.enabled) return { blocked: false, reason: "disabled" };
    let source;
    try { source = typeof sourceUrl === "string" ? new URL(sourceUrl) : sourceUrl; } catch { /* The source can be opaque. */ }
    let target;
    try {
      target = targetUrl instanceof URL ? targetUrl : new URL(targetUrl, source?.href);
    } catch {
      return { blocked: settings.mode !== "listed", reason: "invalid" };
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      return { blocked: settings.mode !== "listed", reason: "protocol" };
    }
    const rules = hostRules ?? compileHostRules(settings);
    const rule = rules.size && manualRule(target.hostname, rules);
    if (rule) return { blocked: rule === "blocklist", reason: rule };
    if (settings.blockResources && isLinkedInAdUrl(target)) return { blocked: true, reason: "siteAd" };
    if (settings.blockDeceptive && (target.username || target.password || NetwardenThreats.isLookalike(target.hostname))) {
      return { blocked: true, reason: "deceptive" };
    }
    if (settings.mode === "all") return { blocked: true, reason: "all" };
    if (settings.mode === "listed") return { blocked: false, reason: "unlisted" };
    const sameOrigin = target.origin === source?.origin;
    return { blocked: !sameOrigin, reason: sameOrigin ? "sameOrigin" : "external" };
  }

  function isWebmail(input) {
    let url;
    try { url = new URL(input); } catch { return false; }
    if (url.protocol !== "https:" || url.port || url.username || url.password) return false;
    switch (url.hostname) {
      case "mail.google.com":
      case "app.fastmail.com":
        return url.pathname === "/" || /^\/mail(?:\/|$)/i.test(url.pathname);
      case "outlook.live.com":
      case "outlook.office.com":
      case "outlook.office365.com":
      case "outlook.cloud.microsoft":
        return url.pathname === "/" || /^\/(?:mail|owa)(?:\/|$)/i.test(url.pathname);
      case "mail.yahoo.com":
      case "mail.aol.com":
      case "mail.proton.me":
      case "mail.protonmail.com":
        return true;
      default:
        return false;
    }
  }

  globalThis.NetwardenPolicy = Object.freeze({
    maxProtectedDomains, maxScriptProfiles, maxScriptSources, profileHost, siteProfiles,
    defaults, normalizeHost, normalizeSettings, validPatch, compileHostRules, pausedSite, filterLevel, evaluate, isWebmail, isLinkedInAdUrl
  });
})();
