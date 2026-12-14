"use strict";

globalThis.NetwardenImportRules = (() => {
  const chunkSize = 4096;
  const firstId = 100;
  const maxRules = 5000;
  const methods = Object.freeze(["connect", "delete", "get", "head", "options", "patch", "post", "put", "other"]);
  const domainKeys = new Set(["resourceTypes", "requestDomains", "excludedRequestDomains", "requestMethods"]);

  function coversDomain(condition) {
    return condition.resourceTypes?.length === 1 && condition.resourceTypes[0] === "main_frame" &&
      Array.isArray(condition.requestDomains) && Object.keys(condition).every(key => domainKeys.has(key)) &&
      (!condition.requestMethods || methods.every(method => condition.requestMethods.includes(method)));
  }

  function* suffixes(host) {
    while (host) {
      yield host;
      const dot = host.indexOf(".");
      if (dot === -1) return;
      host = host.slice(dot + 1);
    }
  }

  function compile(parsed, occupied, limit) {
    const exceptions = new Set(parsed.exceptions);
    function excepted(host) {
      while (true) {
        if (exceptions.has(host)) return true;
        const dot = host.indexOf(".");
        if (dot === -1) return false;
        host = host.slice(dot + 1);
      }
    }
    const chunks = [];
    const positions = exceptions.size ? new Map() : null;
    // A small exception list can reference only a few of the blocked hosts.
    // Limit the prospective suffix index before allocating it. Otherwise
    // keep the dense path for exception-heavy feeds.
    let budget = parsed.domains.length / 2;
    for (const host of exceptions) {
      budget -= host.length;
      if (budget < 0) break;
    }
    const sparse = positions && budget >= 0;
    if (sparse) {
      for (const host of exceptions) {
        for (const suffix of suffixes(host)) positions.set(suffix, undefined);
      }
    }
    let count = 0;
    for (const host of parsed.domains) {
      if (exceptions.size && excepted(host)) continue;
      const index = Math.floor(count++ / chunkSize);
      if (!chunks[index]) chunks.push({ domains: [], exclusions: new Set() });
      if (positions && (!sparse || positions.has(host))) positions.set(host, index);
      chunks[index].domains.push(host);
    }
    // A feed's exceptions belong only to chunks with a matching blocked ancestor.
    let exclusionCount = 0, exclusionBytes = 0;
    for (const host of exceptions) {
      for (const suffix of suffixes(host)) {
        const index = positions.get(suffix);
        if (index === undefined || chunks[index].exclusions.has(host)) continue;
        exclusionCount++;
        exclusionBytes += host.length + 3;
        if (exclusionCount > 1_000_000 || exclusionBytes > 32 * 1024 * 1024) throw new Error("ruleLimit");
        chunks[index].exclusions.add(host);
      }
    }
    const rules = [];
    let id = firstId;
    function add(condition) {
      if (rules.length >= limit) throw new Error("ruleLimit");
      while (occupied.has(id)) id++;
      rules.push({ id: id++, priority: 2, action: { type: "block" },
        condition: { ...condition, resourceTypes: ["main_frame"] } });
    }
    for (const { domains, exclusions } of chunks) {
      const condition = { requestDomains: domains, requestMethods: methods };
      if (exclusions.size) condition.excludedRequestDomains = [...exclusions];
      add(condition);
    }
    for (const url of parsed.urls) {
      if (excepted(new URL(url).hostname.replace(/\.+$/, ""))) continue;
      add({ urlFilter: "|" + url + "|", isUrlFilterCaseSensitive: true });
    }
    return rules;
  }

  function summary(name, rules, skipped) {
    let blocked = 0, urls = 0;
    const exclusions = new Set();
    for (const {condition} of rules) {
      if (condition.urlFilter) urls++;
      else {
        blocked += condition.requestDomains.length;
        for (const host of condition.excludedRequestDomains || []) exclusions.add(host);
      }
    }
    return {name, blocked, exceptions: exclusions.size, urls, skipped};
  }

  return Object.freeze({ compile, coversDomain, methods, summary, chunkSize, firstId, maxRules });
})();
