"use strict";

globalThis.NetwardenThreats = (() => {
  const comBrands = ["apple", "github", "google", "microsoft", "outlook", "paypal"];
  const proton = "proton.me";
  const official = [...comBrands.map(name => name + ".com"), proton];
  const suffixes = new Set(official.map(domain => domain.slice(domain.lastIndexOf(".") + 1)));
  const brand = "((" + comBrands.join("|") + ")[.]com|" + proton.replace(".", "[.]") + ")";
  const label = "[a-z0-9_-]+";
  // Two labels must follow the complete official name. Regional addresses such
  // as google.com.au have only one. Match the authority, never the path or query.
  const embedded = brand + "[.]" + label + "[.]" + label + "([.]" + label + ")*";
  const embeddedHost = new RegExp("(^|[.])" + embedded + "$");
  const embeddedUrl = "^https?://([^/?#]*[.@])?" + embedded + "[.]?(:[0-9]+)?/";
  // Selected Cyrillic and Greek lookalikes of Latin letters in the brand label.
  const confusables = {
    a: "\u0430", c: "\u0441", e: "\u0435", i: "\u0456", j: "\u0458", o: "\u043e\u03bf",
    p: "\u0440\u03c1", s: "\u0455", x: "\u0445", y: "\u0443"
  };
  let lookalikes;

  function idnDomains() {
    if (lookalikes) return lookalikes;
    lookalikes = new Map();
    function addVariants(domain, original, start, remaining) {
      for (let i = start, end = domain.indexOf("."); i < end; i++) {
        for (const alternate of confusables[domain[i]] || "") {
          const mixed = domain.slice(0, i) + alternate + domain.slice(i + 1);
          lookalikes.set(new URL("https://" + mixed).hostname, original);
          if (remaining > 1) addVariants(mixed, original, i + 1, remaining - 1);
        }
      }
    }
    for (const domain of official) addVariants(domain, domain, 0, 2);
    return lookalikes;
  }

  function misleadingBrand(hostname) {
    const host = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
    if (host.includes("xn--")) {
      // Configured brands have one label before the public suffix.
      const suffix = host.lastIndexOf(".");
      const start = host.lastIndexOf(".", suffix - 1) + 1;
      if (host.startsWith("xn--", start) && suffixes.has(host.slice(suffix + 1))) {
        const domain = idnDomains().get(host.slice(start));
        if (domain) return {kind: "lookalike", ruleId: 57, domain};
      }
    }
    const match = embeddedHost.exec(host);
    if (match && !official.some(domain => host.endsWith("." + domain))) {
      return {kind: "embeddedBrand", ruleId: 56, domain: match[2]};
    }
  }

  // The interaction guard can inspect a single destination without expanding
  // every possible spelling into network rules. Keep this table local to it.
  const visualLetters = new Map();
  for (const [ascii, variants] of Object.entries({...confusables, d: "\u0501", l: "\u04cf", v: "\u03bd"})) {
    for (const variant of variants) visualLetters.set(variant.codePointAt(0), ascii);
  }

  // RFC 3492 sections 6.1 and 6.2, limited to browser-canonicalized labels
  // (63 bytes) and the selected visual substitutions. Preserve the entire
  // A-label on any unknown character. Never use the result for navigation.
  function visualLabel(label) {
    if (!label.startsWith("xn--")) return label;
    const encoded = label.slice(4);
    const delimiter = encoded.lastIndexOf("-");
    const output = delimiter < 0 ? [] : encoded.slice(0, delimiter).split("");
    let cursor = delimiter + 1;
    let code = 128;
    let bias = 72;
    let index = 0;
    while (cursor < encoded.length) {
      const start = index;
      let weight = 1;
      for (let k = 36; ; k += 36) {
        if (cursor >= encoded.length) return label;
        const digit = "abcdefghijklmnopqrstuvwxyz0123456789".indexOf(encoded[cursor++]);
        if (digit < 0) return label;
        index += digit * weight;
        if (index >= 2 ** 26) return label; // RFC 3492 section 6.4
        const threshold = Math.min(26, Math.max(1, k - bias));
        if (digit < threshold) break;
        weight *= 36 - threshold;
      }
      const size = output.length + 1;
      code += Math.floor(index / size);
      const letter = visualLetters.get(code);
      if (!letter) return label;
      let delta = Math.floor((index - start) / (start === 0 ? 700 : 2));
      delta += Math.floor(delta / size);
      bias = 0;
      while (delta > 455) {
        delta = Math.floor(delta / 35);
        bias += 36;
      }
      bias += Math.floor(36 * delta / (delta + 38));
      index %= size;
      output.splice(index++, 0, letter);
    }
    return output.join("");
  }

  function within(host, domain) {
    return host === domain || host.endsWith("." + domain);
  }

  // Only compare the first protected label under its exact suffix. Ordinary
  // one-letter edits produce too many collisions between unrelated sites.
  function simpleTypo(host, reference) {
    const dot = reference.indexOf(".");
    const suffix = reference.slice(dot);
    if (dot < 5 || !host.endsWith(suffix)) return false;
    const expected = reference.slice(0, dot);
    const end = host.length - suffix.length;
    const actual = host.slice(host.lastIndexOf(".", end - 1) + 1, end);
    if (!/^[a-z]+$/.test(expected) || !/^[a-z0-9]+$/.test(actual) ||
        actual === expected || Math.abs(expected.length - actual.length) > 1) return false;
    if (actual.length === expected.length && /\d/.test(actual)) {
      return [...actual].every((letter, i) => letter === expected[i] ||
        (letter === "0" && expected[i] === "o") || (letter === "1" && "il".includes(expected[i])));
    }
    const shorter = actual.length < expected.length ? actual : expected;
    const longer = shorter === actual ? expected : actual;
    let i = 0;
    while (i < shorter.length && shorter[i] === longer[i]) i++;
    if (shorter.length === longer.length) {
      return shorter[i] === longer[i + 1] && shorter[i + 1] === longer[i] &&
        shorter.slice(i + 2) === longer.slice(i + 2);
    }
    return i > 0 && longer[i] === longer[i - 1] && shorter.slice(i) === longer.slice(i + 1);
  }

  // Called on interactions only, after the normal policy and manual rules.
  // Both arguments from the page must be parsed hostnames, never whole URLs.
  function domainRisk(hostname, protectedDomains, displayedHost) {
    const host = NetwardenPolicy.normalizeHost(hostname);
    if (!host) return null;
    const domains = Array.isArray(protectedDomains) && protectedDomains.length
      ? official.concat(protectedDomains.slice(0, NetwardenPolicy.maxProtectedDomains)
        .map(NetwardenPolicy.profileHost).filter(Boolean)) : official;
    // Keep the native official-site exception. User references must never
    // turn into an allowlist for imitations of a different protected name.
    const officialSite = official.some(domain => within(host, domain));
    if (!officialSite) {
      const labels = host.split(".");
      if (labels.length >= 4) {
        const prefix = "." + labels.slice(0, -2).join(".") + ".";
        const reference = domains.find(domain => prefix.includes("." + domain + ".") && !within(host, domain));
        if (reference) return {kind: "embeddedBrand", reference, block: true};
      }
      if (host.includes("xn--")) {
        // Preserve the actual top-level domain, even when it is internationalized.
        const tld = labels.pop();
        const visual = labels.map(visualLabel).join(".") + "." + tld;
        const reference = domains.find(domain => within(visual, domain) && !within(host, domain));
        if (reference) return {kind: "lookalike", reference, block: true};
      }
    }
    const displayed = NetwardenPolicy.normalizeHost(displayedHost);
    if (displayed && displayed !== host) {
      const matches = domains.filter(domain => within(displayed, domain));
      if (matches.length && !matches.some(domain => within(host, domain))) {
        return {kind: "mismatch", reference: matches[0], block: false};
      }
    }
    const typo = !officialSite && domains.find(domain => simpleTypo(host, domain));
    return typo ? {kind: "typo", reference: typo, block: false} : null;
  }

  function rules(allowlist = [], priority) {
    const base = { resourceTypes: ["main_frame"] };
    const excluded = allowlist.length ? { excludedRequestDomains: allowlist } : {};
    return [
      { id: 56, priority, action: {type: "block"}, condition: { ...base, regexFilter: embeddedUrl, isUrlFilterCaseSensitive: true,
        excludedRequestDomains: [...new Set([...official, ...allowlist])] } },
      { id: 57, priority, action: {type: "block"}, condition: { ...base, ...excluded,
        requestDomains: [...idnDomains().keys()], regexFilter: "^https?://" } }
    ];
  }

  return Object.freeze({isLookalike: hostname => Boolean(misleadingBrand(hostname)), misleadingBrand, domainRisk, rules});
})();
