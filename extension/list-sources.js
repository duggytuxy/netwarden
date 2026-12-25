"use strict";

globalThis.NetwardenListSources = (() => {
  const maxBytes = 32 * 1024 * 1024;
  const uassets = "https://ublockorigin.github.io/uAssets/filters/";
  // The five public files form one subscription. Never follow remote includes.
  const ublockParts = Object.freeze(["quick-fixes.min.txt", "unbreak.min.txt", "filters.min.txt",
    "privacy.min.txt", "ubol-filters.txt"].map(file => uassets + file));
  const defaults = Object.freeze({
    easylist: "https://easylist.to/easylist/easylist.txt",
    easyprivacy: "https://easylist.to/easylist/easyprivacy.txt",
    peterlowe: "https://pgl.yoyo.org/adservers/serverlist.php?hostformat=hosts&showintro=0&mimetype=plaintext",
    ublockads: ublockParts[2],
    ublockbadware: uassets + "badware.min.txt",
    urlhaus: "https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-hosts.txt",
    adguardfr: "https://raw.githubusercontent.com/AdguardTeam/FiltersRegistry/master/filters/filter_16_French/filter.txt"
  });
  const presets = Object.freeze({
    ...defaults,
    hagezi: "https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/pro-onlydomains.txt",
    adguard: "https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt",
    threats: "https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/tif.mini-onlydomains.txt",
    oisd: "https://big.oisd.nl/",
    stevenblack: "https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts"
  });

  function isDefault(address, id) {
    return typeof id === "string" && Object.hasOwn(defaults, id) && defaults[id] === address;
  }

  // Only packaged, exact HTTPS endpoints can be used by a category switch.
  const steven = "https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/";
  const ut1 = "https://raw.githubusercontent.com/olbat/ut1-blacklists/master/blacklists/";
  const shadow = "https://raw.githubusercontent.com/ShadowWhisperer/BlockLists/master/Lists/";
  const hagezi = "https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/";

  function category(group, publisher, list, url) {
    return Object.freeze({group, publisher, name: publisher + " " + list, url});
  }

  const catalog = Object.freeze({
    gambling: category("content", "StevenBlack", "Gambling", steven + "gambling-only/hosts"),
    adult: category("content", "StevenBlack", "Porn", steven + "porn-only/hosts"),
    social: category("content", "StevenBlack", "Social", steven + "social-only/hosts"),
    gaming: category("content", "UT1", "Games", ut1 + "games/domains"),
    streaming: category("content", "UT1", "Audio-video", ut1 + "audio-video/domains"),
    dating: category("content", "UT1", "Dating", ut1 + "dating/domains"),

    phishing: category("threats", "CERT Polska", "Warning List", "https://hole.cert.pl/domains/v2/domains.txt"),
    malware: category("threats", "ShadowWhisperer", "Malware", shadow + "Malware"),
    scams: category("threats", "HaGeZi", "Fake", hagezi + "fake-onlydomains.txt"),
    mining: category("threats", "UT1", "Cryptojacking", ut1 + "cryptojacking/domains"),
    stalkerware: category("threats", "UT1", "Stalkerware", ut1 + "stalkerware/domains"),
    popups: category("threats", "HaGeZi", "Popup Ads", hagezi + "popupads-onlydomains.txt"),

    vpn: category("services", "ShadowWhisperer", "Tunnels", shadow + "Tunnels"),
    remote: category("services", "UT1", "Remote control", ut1 + "remote-control/domains"),
    files: category("services", "UT1", "File hosting", ut1 + "filehosting/domains"),
    ai: category("services", "ShadowWhisperer", "AI", shadow + "AI"),
    shorteners: category("services", "HaGeZi", "URL Shortener", hagezi + "urlshortener-onlydomains.txt"),
    piracy: category("services", "HaGeZi", "Anti Piracy", hagezi + "anti.piracy-onlydomains.txt")
  });
  const categories = Object.freeze(Object.fromEntries(Object.entries(catalog).map(([id, entry]) => [id, entry.url])));
  const categoryIds = new Map(Object.entries(categories).map(([id, url]) => [url, id]));

  function categoryFor(url) {
    return categoryIds.get(url);
  }

  async function readText(stream, length, signal, limit = maxBytes) {
    if (Number(length) > limit) {
      await stream?.cancel();
      throw new Error("tooLarge");
    }
    if (!stream) throw new Error("downloadFailed");
    const reader = stream.getReader();
    const stop = () => { void reader.cancel().catch(() => {}); };
    signal?.addEventListener("abort", stop, {once: true});
    if (signal?.aborted) stop();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const parts = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (signal?.aborted) throw new Error("downloadFailed");
        if (done) break;
        size += value.byteLength;
        if (size > limit) throw new Error("tooLarge");
        const part = decoder.decode(value, { stream: true });
        if (part.includes("\0")) throw new Error("downloadFailed");
        parts.push(part);
      }
      parts.push(decoder.decode());
      const text = parts.join("");
      if (/^\s*</u.test(text)) throw new Error("downloadFailed");
      return text;
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw new Error(error.message === "tooLarge" ? "tooLarge" : "downloadFailed");
    } finally {
      signal?.removeEventListener("abort", stop);
      reader.releaseLock();
    }
  }

  // A direct-navigation preview never needs credentials. Check the original
  // authority before URL can silently repair separators or numeric hostnames.
  function previewAddress(input) {
    if (typeof input !== "string" || !input || input.length > 2048 || /[\s\p{C}\\]/u.test(input)) return null;
    const absolute = /^https?:\/\//i.test(input);
    const authority = absolute ? input.split("/")[2].split(/[?#]/, 1)[0] : input;
    const host = NetwardenPolicy.normalizeHost(absolute ? authority.replace(/:[0-9]+$/, "") : authority);
    if (!host) return null;
    try {
      const url = new URL(absolute ? input : "https://" + input);
      return url.hostname === host && !url.username && !url.password && url.href.length <= 2048 ? url : null;
    } catch { return null; }
  }

  // Inspect one explicit cross-host URL, without rewriting the original query.
  // A null result means the parameter could not be interpreted unambiguously.
  function includedAddress(url) {
    if (!url.search) return;
    let target;
    for (const field of url.search.slice(1).split("&")) {
      const start = field.indexOf("=");
      let name;
      try {
        name = decodeURIComponent(start < 0 ? field : field.slice(0, start));
      } catch { continue; }
      if (!/^(?:url|target|dest|destination|redirect|redirect_url|redirect_uri|next|continue|return_url|return_to)$/i.test(name)) continue;
      if (target || start < 0) return null;
      try {
        const value = decodeURIComponent(field.slice(start + 1).replace(/\+/g, " "));
        if (!/^https?:\/\//i.test(value)) return null;
        target = previewAddress(value);
        if (!target) return null;
      } catch { return null; }
    }
    if (target && target.hostname !== url.hostname) return target;
  }

  function normalizeUrl(input, limit = 16384) {
    // URL can silently repair missing slashes, controls and backslashes.
    // A recurring download must keep the address the user actually selected.
    if (typeof input !== "string" || input.length > limit || !/^https:\/\/[^/?#]/i.test(input) ||
        /[\s\u0000-\u001f\u007f\\#]/u.test(input) || /^https:\/\/[^/?#]*@/i.test(input)) {
      throw new Error("invalidUrl");
    }
    let url;
    try { url = new URL(input); } catch { throw new Error("invalidUrl"); }
    if (url.href.length > limit || url.protocol !== "https:" || url.username || url.password || url.hash) {
      throw new Error("invalidUrl");
    }
    return url.href;
  }

  function safeValidators(etag, lastModified) {
    const result = {};
    if (typeof etag === "string" && etag.length <= 1024 && /^(?:W\/)?"[\x21\x23-\x7e]*"$/.test(etag)) result.etag = etag;
    if (typeof lastModified === "string" && lastModified.length <= 128 &&
        /^[\x20-\x7e]+$/.test(lastModified) && Number.isFinite(Date.parse(lastModified))) {
      result.lastModified = lastModified;
    }
    return result;
  }

  function needsDataConsent(address, categoryId, preset) {
    if (globalThis.NetwardenFirefox !== true || isDefault(address, preset)) return false;
    if (Object.values(presets).includes(address) && !Object.values(defaults).includes(address)) return false;
    const id = categoryFor(address);
    // Preserve the three original public endpoints. A newly listed URL that
    // was subscribed to manually must still honor withdrawn Firefox consent.
    return !id || (categoryId !== id && !["gambling", "adult", "social"].includes(id));
  }

  function requestDataConsent() {
    // Call directly from the user's click or submit event to preserve activation.
    return browser.permissions.request({data_collection: ["authenticationInfo"]});
  }

  async function fetchUpdate(input, validators = {}, categoryId, preset) {
    const address = normalizeUrl(input);
    if (preset !== undefined && (!isDefault(address, preset) || categoryId !== undefined)) throw new Error("invalidList");
    if (needsDataConsent(address, categoryId, preset)) {
      // Check every download, including restored and scheduled subscriptions.
      const permissions = await browser.permissions.getAll();
      if (!permissions.data_collection?.includes("authenticationInfo")) throw new Error("customSubscriptionConsent");
    }
    const signal = AbortSignal.timeout(25000);
    if (preset !== "ublockads") return fetchFile(address, validators, signal, maxBytes);
    // A validator on the main file cannot vouch for the other four. Bound
    // the whole group to one timeout and one byte budget, then commit once.
    const previous = Array.isArray(validators?.parts) && validators.parts.length === ublockParts.length ?
      validators.parts : [];
    const parts = [], checks = [], unchanged = [];
    let remaining = maxBytes - (ublockParts.length - 1);
    async function readPart(index, prior) {
      const result = await fetchFile(ublockParts[index], prior, signal, remaining);
      checks[index] = result.validators;
      if (result.notModified) {
        unchanged.push(index);
        return;
      }
      if (!result.text.trim()) throw new Error("downloadFailed");
      remaining -= new TextEncoder().encode(result.text).length;
      parts[index] = result.text;
    }
    for (let i = 0; i < ublockParts.length; i++) await readPart(i, previous[i]);
    if (unchanged.length === ublockParts.length) return {notModified: true, validators: {parts: checks}};
    // We store compiled rules only. If any file changed, retrieve the bodies
    // of unchanged siblings too so that cross-file exceptions still apply.
    for (const i of unchanged) await readPart(i);
    const updated = checks.some(part => part.etag || part.lastModified) ? {parts: checks} : {};
    return {notModified: false, text: parts.join("\n"), validators: updated};
  }

  async function fetchFile(address, validators, signal, limit) {
    const previous = safeValidators(validators?.etag, validators?.lastModified);
    const headers = {};
    if (previous.etag) headers["If-None-Match"] = previous.etag;
    if (previous.lastModified) headers["If-Modified-Since"] = previous.lastModified;
    let response;
    try {
      response = await fetch(address, {
        credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", mode: "cors",
        cache: "no-store", headers, signal
      });
    } catch {
      throw new Error("downloadFailed");
    }
    const updated = safeValidators(response.headers.get("etag"), response.headers.get("last-modified"));
    if (response.status === 304 && (previous.etag || previous.lastModified)) {
      return { notModified: true, validators: { ...previous, ...updated } };
    }
    if (response.status !== 200 || response.headers.has("content-range") ||
        /(?:html|json|xml)/i.test(response.headers.get("content-type") || "")) {
      await response.body?.cancel();
      throw new Error("downloadFailed");
    }
    const text = await readText(response.body, response.headers.get("content-length"), signal, limit);
    return { notModified: false, text, validators: updated };
  }

  async function readUrl(input) {
    return (await fetchUpdate(input)).text;
  }

  function readFile(file, signal) {
    return readText(file.stream(), file.size, signal);
  }

  return Object.freeze({ defaults, isDefault, ublockParts, presets, categories, catalog, categoryFor, previewAddress, includedAddress,
    normalizeUrl, needsDataConsent, requestDataConsent, fetchUpdate, readUrl, readFile });
})();
