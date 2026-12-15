(() => {
  "use strict";

  const maxBytes = 32 * 1024 * 1024;
  const maxEntries = 1_000_000;
  const sinkholes = new Set(["0.0.0.0", "127.0.0.1", "::", "::1", "0:0:0:0:0:0:0:0", "0:0:0:0:0:0:0:1"]);
  const localAliases = new Set([
    "localhost", "localhost.localdomain", "localhost4", "localhost4.localdomain4",
    "localhost6", "localhost6.localdomain6", "broadcasthost", "local", "ip6-localhost",
    "ip6-loopback", "ip6-localnet", "ip6-mcastprefix", "ip6-allnodes", "ip6-allrouters",
    "ip6-allhosts", "0.0.0.0", "[::]", "[::1]"
  ]);
  const domainRule = /^(@@)?\|\|([^\s|^$]+)\^$/;
  const dnsDomainRule = /^(@@)?\|\|([^\s|^$]+)\^\|?$/;
  const allCancellation = /^((?:@@)?\|\|[^\s|^$]+\^)\$(?:all,badfilter|badfilter,all)$/;

  function exceedsSizeLimit(text) {
    if (text.length > maxBytes) return true;
    if (text.length <= maxBytes / 3 || !/[^\x00-\x7f]/.test(text)) return false;
    // Count UTF-8 bytes without allocating a second copy of a large subscription.
    let bytes = 0;
    for (const char of text) {
      const code = char.codePointAt(0);
      bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
      if (bytes > maxBytes) return true;
    }
    return false;
  }

  function importableHost(input) {
    const host = globalThis.NetwardenPolicy.normalizeHost(input);
    if (!host || localAliases.has(host) || host.endsWith(".localhost") || /^127(?:\.[0-9]+){3}$/.test(host)) return null;
    // A standalone label in a file can be a heading or a whole top-level domain.
    return host.includes(".") || host.startsWith("[") ? host : null;
  }

  function exactURL(line, limit = 16384) {
    if (!/^https?:\/\/[^/]/i.test(line) || /[\s\u0000-\u001f\u007f\\|^*$#]/u.test(line)) return null;
    try {
      const url = new URL(line);
      if (url.username || url.password || !importableHost(url.hostname)) return null;
      return url.href.length <= limit ? url.href : null;
    } catch {
      return null;
    }
  }

  function* rules(text, result) {
    let depth = 0;
    let safariBlock = false;
    let hinted = false;
    let continued = false;
    let physical = 0;
    for (const match of text.matchAll(/[^\r\n]+/g)) {
      if (++physical > 2_000_000) throw new RangeError("Filter list exceeds the physical line budget");
      if (physical % 2048 === 0) yield null;
      const line = match[0].trim();
      if (/^!#if\b/i.test(line)) { depth++; continue; }
      if (/^!#endif\b/i.test(line)) { depth = Math.max(0, depth - 1); continue; }
      if (/^!#else\b/i.test(line)) { depth = Math.max(1, depth); continue; }
      if (/^!#safari_cb_affinity\b/i.test(line)) {
        safariBlock = line.toLowerCase() !== "!#safari_cb_affinity";
        continue;
      }
      if (line.startsWith("!+")) {
        hinted = true;
        continue;
      }
      if (!line || /^[!#;]/.test(line) || /^\[(?:adblock|adguard)\b/i.test(line)) continue;
      const continuation = line.endsWith("\\");
      if (depth || safariBlock || hinted || continued || continuation || line.length > 16384) {
        hinted = false;
        continued = continuation;
        result.skipped++;
        continue;
      }
      yield line;
    }
  }

  function* parseSteps(text, {dnsEndAnchors = false, adblockOnly = false, ublockAll = false} = {}) {
    if (typeof text !== "string") throw new TypeError("Expected filter list text");
    if (exceedsSizeLimit(text)) throw new RangeError("Filter list exceeds 32 MiB");
    // Both ^ and a trailing | mark the end of an AdGuard DNS hostname mask.
    // A leading single | is exact-host syntax and stays distinct.
    const wholeHost = dnsEndAnchors && !adblockOnly ? dnsDomainRule : domainRule;
    const domains = new Set();
    const exceptions = new Set();
    const urls = new Set();
    const disabled = new Set();
    const tally = { skipped: 0 };
    let tokens = 0;
    function add(set, value) {
      set.add(value);
      if (domains.size + exceptions.size + urls.size + disabled.size > maxEntries) {
        throw new RangeError("Filter list exceeds one million entries");
      }
    }

    // badfilter cancels the matching rule text, regardless of its position. A hosts-file
    // mapping for the same name is a separate rule and stays effective.
    function disabledTarget(line) {
      if (ublockAll === true) {
        const cancel = allCancellation.exec(line);
        if (cancel) return cancel[1] + "$all";
      }
      if (/\$badfilter$/i.test(line) && !/\s/.test(line)) {
        const target = line.slice(0, -"$badfilter".length);
        if (ublockAll !== true || !target.includes("$")) return target;
      }
    }
    if (/\$badfilter/i.test(text) || (ublockAll === true && text.includes("$all,badfilter"))) {
      for (const line of rules(text, { skipped: 0 })) {
        if (line === null) { yield; continue; }
        const target = disabledTarget(line);
        if (target !== undefined) add(disabled, target);
      }
    }

    for (const line of rules(text, tally)) {
      if (line === null) { yield; continue; }
      if (disabled.size && (disabled.has(line) || disabledTarget(line) !== undefined)) continue;
      // Only a complete host with this one modifier can use the normal network scope.
      // Never promote a path, a document-only filter or a contextual rule to a host.
      const adblock = (line[0] === "|" || line[0] === "@") && (ublockAll === true && line.endsWith("^$all") ?
        domainRule.exec(line.slice(0, -"$all".length)) : wholeHost.exec(line));
      if (adblock) {
        const host = importableHost(adblock[2]);
        if (host) add(adblock[1] ? exceptions : domains, host);
        else tally.skipped++;
        continue;
      }
      // Bare patterns in browser filter lists can be filenames or partial selectors.
      if (adblockOnly === true) {
        tally.skipped++;
        continue;
      }
      if (/^https?:\/\//i.test(line)) {
        const url = exactURL(line);
        if (url) add(urls, url);
        else tally.skipped++;
        continue;
      }
      // Only domain and hosts formats permit a trailing comment. Keep cosmetic markers
      // intact so that malformed or unsupported selectors cannot become a host rule.
      // Avoid allocating an array of fields for each bare hostname.
      if (!/[ \t]/.test(line)) {
        if (++tokens > 2_000_000) throw new RangeError("Filter list exceeds the hostname token budget");
        if (tokens % 2048 === 0) yield;
        const host = importableHost(line);
        if (host) add(domains, host);
        else tally.skipped++;
        continue;
      }
      const comment = line.search(/[ \t]#(?![#@%$?])/);
      const row = comment < 0 ? line : line.slice(0, comment).trimEnd();
      const fields = row.split(/[ \t]+/);
      if (fields.length > 1 && !sinkholes.has(fields[0])) {
        tally.skipped++;
        continue;
      }
      const names = fields.length === 1 ? fields : fields.slice(1);
      let accepted = false;
      for (const name of names) {
        if (++tokens > 2_000_000) throw new RangeError("Filter list exceeds the hostname token budget");
        if (tokens % 2048 === 0) yield;
        const host = importableHost(name);
        if (host) {
          add(domains, host);
          accepted = true;
        }
      }
      if (!accepted) tally.skipped++;
    }
    return { domains: [...domains], exceptions: [...exceptions], urls: [...urls], skipped: tally.skipped };
  }

  function parse(text, options) {
    const steps = parseSteps(text, options);
    let step;
    do { step = steps.next(); } while (!step.done);
    return step.value;
  }

  async function parseAsync(text, options) {
    const steps = parseSteps(text, options);
    let deadline = Date.now() + 10;
    for (let step = steps.next(); ; step = steps.next()) {
      if (step.done) return step.value;
      if (Date.now() >= deadline) {
        await new Promise(resolve => setTimeout(resolve, 0));
        deadline = Date.now() + 10;
      }
    }
  }

  globalThis.NetwardenListParser = Object.freeze({ parse, parseAsync, maxBytes, exceedsSizeLimit, importableHost, exactURL });
})();
