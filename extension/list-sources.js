"use strict";

globalThis.NetwardenListSources = (() => {
  const maxBytes = 32 * 1024 * 1024;
  const presets = Object.freeze({
    hagezi: "https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/pro-onlydomains.txt",
    adguard: "https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt",
    threats: "https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/tif.mini-onlydomains.txt",
    oisd: "https://big.oisd.nl/",
    stevenblack: "https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts"
  });

  // Standalone lists exclude the unified base. Only exact URLs identify categories.
  const categories = Object.freeze({
    gambling: "https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/gambling-only/hosts",
    adult: "https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/porn-only/hosts",
    social: "https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/social-only/hosts"
  });
  const categoryIds = new Map(Object.entries(categories).map(([id, url]) => [url, id]));

  function categoryFor(url) {
    return categoryIds.get(url);
  }

  async function readText(stream, length, signal) {
    if (Number(length) > maxBytes) {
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
        if (size > maxBytes) throw new Error("tooLarge");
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

  function needsDataConsent(address) {
    // Custom paths and queries can contain access tokens. Compare the entire
    // normalized URL so only the exact bundled preset endpoints are exempt.
    return globalThis.NetwardenFirefox === true && !categoryFor(address) && !Object.values(presets).includes(address);
  }

  function requestDataConsent() {
    // Call directly from the user's click or submit event to preserve activation.
    return browser.permissions.request({data_collection: ["authenticationInfo"]});
  }

  async function fetchUpdate(input, validators = {}) {
    const address = normalizeUrl(input);
    const previous = safeValidators(validators?.etag, validators?.lastModified);
    const headers = {};
    if (previous.etag) headers["If-None-Match"] = previous.etag;
    if (previous.lastModified) headers["If-Modified-Since"] = previous.lastModified;
    let response;
    if (needsDataConsent(address)) {
      // Check every download, including restored and scheduled subscriptions.
      const permissions = await browser.permissions.getAll();
      if (!permissions.data_collection?.includes("authenticationInfo")) throw new Error("customSubscriptionConsent");
    }
    try {
      response = await fetch(address, {
        credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", mode: "cors",
        cache: "no-store", headers, signal: AbortSignal.timeout(25000)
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
    const text = await readText(response.body, response.headers.get("content-length"));
    return { notModified: false, text, validators: updated };
  }

  async function readUrl(input) {
    return (await fetchUpdate(input)).text;
  }

  function readFile(file, signal) {
    return readText(file.stream(), file.size, signal);
  }

  return Object.freeze({ presets, categories, categoryFor, normalizeUrl, needsDataConsent, requestDataConsent, fetchUpdate, readUrl, readFile });
})();
