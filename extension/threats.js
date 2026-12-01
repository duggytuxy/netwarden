"use strict";

globalThis.NetwardenThreats = (() => {
  const comBrands = ["apple", "github", "google", "microsoft", "outlook", "paypal"];
  const proton = "proton.me";
  const official = [...comBrands.map(name => name + ".com"), proton];
  const brand = "((" + comBrands.join("|") + ")[.]com|" + proton.replace(".", "[.]") + ")";
  const label = "[a-z0-9_-]+";
  // Two labels must follow the complete official name. Regional addresses such
  // as google.com.au have only one. Match the authority, never the path or query.
  const embedded = brand + "[.]" + label + "[.]" + label + "([.]" + label + ")*";
  const embeddedHost = new RegExp("(^|[.])" + embedded + "$");
  const embeddedUrl = "^https?://([^/?#]*[.@])?" + embedded + "[.]?(:[0-9]+)?/";
  // Selected Cyrillic and Greek lookalikes of Latin letters. Each candidate
  // substitutes exactly one code point and keeps the remaining Latin spelling.
  const confusables = {
    a: "\u0430", c: "\u0441", e: "\u0435", i: "\u0456", j: "\u0458", o: "\u043e\u03bf",
    p: "\u0440\u03c1", s: "\u0455", x: "\u0445", y: "\u0443"
  };
  let lookalikes;

  function idnDomains() {
    if (lookalikes) return lookalikes;
    lookalikes = new Set();
    for (const domain of official) {
      for (let i = 0; i < domain.indexOf("."); i++) {
        for (const alternate of confusables[domain[i]] || "") {
          const mixed = domain.slice(0, i) + alternate + domain.slice(i + 1);
          lookalikes.add(new URL("https://" + mixed).hostname);
        }
      }
    }
    return lookalikes;
  }

  function isLookalike(hostname) {
    const host = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
    if (host.includes("xn--")) {
      // Configured brands have one label before the public suffix.
      const start = host.lastIndexOf(".", host.lastIndexOf(".") - 1) + 1;
      if (idnDomains().has(host.slice(start))) return true;
    }
    return embeddedHost.test(host) && !official.some(domain => host.endsWith("." + domain));
  }

  function rules(allowlist = [], priority) {
    const base = { resourceTypes: ["main_frame"] };
    const excluded = allowlist.length ? { excludedRequestDomains: allowlist } : {};
    return [
      { id: 56, priority, action: {type: "block"}, condition: { ...base, regexFilter: embeddedUrl, isUrlFilterCaseSensitive: true,
        excludedRequestDomains: [...new Set([...official, ...allowlist])] } },
      { id: 57, priority, action: {type: "block"}, condition: { ...base, ...excluded,
        requestDomains: [...idnDomains()], regexFilter: "^https?://" } }
    ];
  }

  return Object.freeze({isLookalike, rules});
})();
