"use strict";

// Cross-references describe the purpose of the evidence. None is a pass/fail verdict.
globalThis.NetwardenAudit = (() => {
  const stages = Object.freeze({
    initial: ["auditInitial", "auditNeedInitial"],
    surveillance: ["auditSurveillance", "auditNeedSurveillance"],
    renewal: ["auditRenewal", "auditNeedRenewal"]
  });

  // Accept only the documented aggregate schema, including nested fields.
  // Never export additional values that a future worker might return.
  function validSnapshot(data) {
    const exact = (obj, keys) => obj && typeof obj === "object" && !Array.isArray(obj) &&
      Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key));
    const counter = value => Number.isSafeInteger(value) && value >= 0;
    const counters = (obj, keys) => keys.every(key => counter(obj[key]));
    const flags = ["blockResources", "blockDeceptive", "cosmeticFiltering", "blockUnsafePasswords",
      "blockWebSockets", "restrictBaseUri", "protectDomains", "guardPasswordDestination", "restrictScriptSources", "restrictOutbound"];
    const settings = ["allowlist", "blocklist", "pausedSites", "protectedDomains", "scriptProfiles", "outboundProfiles"];
    const totals = ["total", "categories", "files", "snapshots", "rules", "capacity"];
    const entries = ["domains", "urls", "exclusions", "skipped"];
    const sources = ["windowMs", "total", "recent", "overdue", "failed", "unknown", "rules", "recentRules"];
    if (!exact(data, ["schema", "scope", "capturedAt", "enabled", "mode", "protections", "counts", "lists", "sample"])) return false;
    const {protections, counts, lists, sample} = data;
    if (!exact(lists, [...totals, ...entries, "https"])) return false;
    const {https} = lists;
    return data.schema === 2 && data.scope === "local-configuration" && counter(data.capturedAt) &&
      typeof data.enabled === "boolean" && ["listed", "external", "all"].includes(data.mode) &&
      exact(protections, flags) && flags.every(key => typeof protections[key] === "boolean") &&
      exact(counts, settings) && counters(counts, settings) && counters(lists, totals) && lists.capacity > 0 &&
      entries.every(key => lists[key] === null || counter(lists[key])) &&
      exact(https, sources) && counters(https, sources) && https.windowMs === 7200000 &&
      https.total === https.recent + https.overdue + https.failed + https.unknown &&
      https.recentRules <= https.rules && https.rules <= lists.rules &&
      exact(sample, ["expected", "found"]) && sample.expected === (data.enabled ? Math.min(lists.rules, 3) : 0) &&
      (sample.found === null || (sample.expected > 0 && counter(sample.found) && sample.found <= sample.expected)) &&
      lists.categories <= https.total && lists.total === https.total + lists.files + lists.snapshots;
  }

  function noSites({protections, counts}, key) {
    return protections[key] && ((key === "restrictOutbound" && !counts.outboundProfiles) ||
      (key === "restrictScriptSources" && !counts.scriptProfiles));
  }

  function references(t) {
    const annex = t("auditAnnex");
    return [
      ["auditWeb", ["dashSelected", "auditCategory"], "6.1.3, 8.1 · " + annex + " A · A.8.23",
        "NIS2 Art. 21(1), 21(2)(a)", "auditNeedWeb"],
      ["auditConfig", ["dashBudget", "auditInstalled"], "8.1 · " + annex + " A · A.8.9",
        "NIS2 Art. 21(2)(e) · (EU) 2024/2690 " + annex + " § 6.3", "auditNeedConfig"],
      ["auditReview", ["dashHttps", "auditCurrent"], "9.1",
        "NIS2 Art. 21(2)(f) · (EU) 2024/2690 " + annex + " § 7.1 - 7.3", "auditNeedReview"],
      ["auditDocument", ["auditHash"], "7.5", "", "auditNeedDocument"]
    ].map(([name, keys, iso, nis, evidence]) => ({
      name: t(name), measures: keys.map(t).join(" · "), iso: "ISO/IEC 27001:2022 § " + iso, nis, evidence: t(evidence)
    }));
  }

  return Object.freeze({stages, references, validSnapshot, noSites});
})();
