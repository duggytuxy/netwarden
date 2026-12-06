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

  return Object.freeze({isLookalike: hostname => Boolean(misleadingBrand(hostname)), misleadingBrand, rules});
})();
