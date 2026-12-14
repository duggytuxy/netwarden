(() => {
  "use strict";

  // Both browsers serialize this function to update documents already open when
  // the user changes protection. Keep all page-world logic inside the function.
  function configurePlayer(active) {
    if (window !== window.top || location.protocol !== "https:" || location.port ||
        !["www.youtube.com", "m.youtube.com", "youtube.com"].includes(location.hostname)) return;
    const stop = "netwarden:stop-youtube-player-data";
    window.dispatchEvent(new Event(stop));
    if (active === false) return;
    const restore = [];
    let enabled = true;
    function resetBeforeCache(event) {
      if (event.isTrusted && event.persisted) window.dispatchEvent(new Event(stop));
    }
    window.addEventListener("pagehide", resetBeforeCache);
    window.addEventListener(stop, () => {
      enabled = false;
      window.removeEventListener("pagehide", resetBeforeCache);
      for (const reset of restore) reset();
    }, { once: true });

    function clearPlacements(player) {
      let changed = false;
      try {
        if (!enabled || player?.playabilityStatus?.status !== "OK" ||
            typeof player.videoDetails?.videoId !== "string" || !player.videoDetails.videoId) return false;
        for (const key of ["adPlacements", "adSlots", "playerAds"]) {
          const field = Object.getOwnPropertyDescriptor(player, key);
          if (field?.writable && Array.isArray(field.value) && field.value.length) {
            player[key] = [];
            changed = true;
          }
        }
      } catch { /* An accessor or a read-only proxy can reject an inspection. */ }
      return changed;
    }

    // The watch page can assign its initial player response before making an API request.
    const key = "ytInitialPlayerResponse";
    const initial = Object.getOwnPropertyDescriptor(window, key);
    if (!initial || (initial.configurable && initial.writable)) {
      let value = initial?.value;
      let assigned = !!initial;
      clearPlacements(value);
      const get = () => value;
      Object.defineProperty(window, key, {
        configurable: true, enumerable: initial?.enumerable ?? true, get,
        set(next) { assigned = true; value = next; clearPlacements(next); }
      });
      restore.push(() => {
        if (Object.getOwnPropertyDescriptor(window, key)?.get !== get) return;
        if (!assigned) delete window[key];
        else Object.defineProperty(window, key, { configurable: true, enumerable: initial?.enumerable ?? true, writable: true, value });
      });
    } else if (initial.writable) {
      clearPlacements(initial.value);
    }

    const playerEndpoint = location.origin + "/youtubei/v1/player";
    const watchEndpoint = location.origin + "/youtubei/v1/get_watch";

    // Locate the original JSON spans so opaque numeric tokens, formatting and nested
    // recommendation data are preserved exactly. Only a verified player is eligible.
    function filterObject(text, watch) {
      if (!/"(?:adPlacements|adSlots|playerAds)"/.test(text)) return null;
      const parsed = JSON.parse(text);
      if (!clearPlacements(watch ? parsed?.playerResponse : parsed)) return null;
      const tokens = /"(?:[^"\\]|\\.)*"|[[\]{}]/g;
      const property = /\s*:\s*([[{])/y;
      const fragments = [];
      let depth = 0, playerDepth = watch ? -1 : 1, playerStart = -1;
      let arrayStart = -1, arrayDepth = -1, cursor = 0;
      for (let token; (token = tokens.exec(text));) {
        const value = token[0];
        if (value === "{" || value === "[") {
          depth++;
          if (token.index === playerStart) playerDepth = depth;
          if (token.index === arrayStart) arrayDepth = depth;
        } else if (value === "}" || value === "]") {
          if (depth === arrayDepth) {
            fragments.push(text.slice(cursor, arrayStart + 1));
            cursor = token.index;
            arrayDepth = -1;
          }
          if (depth === playerDepth) playerDepth = -1;
          depth--;
        } else if ((watch && depth === 1 && value === '"playerResponse"') ||
                   (depth === playerDepth && ['"adPlacements"', '"adSlots"', '"playerAds"'].includes(value))) {
          property.lastIndex = tokens.lastIndex;
          const opening = property.exec(text)?.[1];
          if (value === '"playerResponse"' && opening === "{") playerStart = property.lastIndex - 1;
          else if (opening === "[") arrayStart = property.lastIndex - 1;
        }
      }
      return fragments.length ? fragments.join("") + text.slice(cursor) : null;
    }

    // Only the first get_watch row describes the selected player. Release subsequent
    // rows as they arrive, even when YouTube streams recommendations much later.
    function playerStream(source, watch) {
      const reader = source.getReader();
      const parts = [];
      let total = 0, started = -1, depth = 0, quoted = false, escaped = false, array = false;
      let prefix = "", deadline = 0, pending, pass = false, canceled = false;
      const timeout = Symbol();
      function flush(controller) {
        pass = true;
        for (const part of parts) controller.enqueue(part);
        parts.length = 0;
      }
      return new ReadableStream({
        type: "bytes",
        async pull(controller) {
          for (;;) {
            pending ??= reader.read();
            let timer;
            const packet = !pass && deadline ? await Promise.race([pending, new Promise(resolve => {
              timer = setTimeout(() => resolve(timeout), Math.max(0, deadline - performance.now()));
            })]).finally(() => clearTimeout(timer)) : await pending;
            if (canceled) return;
            if (packet === timeout) { flush(controller); return; }
            pending = null;
            if (packet.done) {
              if (parts.length) flush(controller);
              const request = controller.byobRequest;
              controller.close();
              request?.respond(0);
              return;
            }
            const bytes = packet.value;
            if (!bytes.length) continue;
            if (pass) { controller.enqueue(bytes); return; }
            parts.push(bytes);
            deadline ||= performance.now() + 350;
            for (let i = 0; i < bytes.length; i++) {
              const c = bytes[i];
              if (!enabled || total + i >= 2 * 1024 * 1024) { flush(controller); return; }
              if (started === -1) {
                if (prefix || c === 41) {
                  prefix += String.fromCharCode(c);
                  if (prefix === ")]}'\n" || prefix === ")]}'\r\n") { prefix = ""; continue; }
                  if (")]}'\n".startsWith(prefix) || ")]}'\r\n".startsWith(prefix)) continue;
                  flush(controller); return;
                }
                if (c === 32 || c === 10 || c === 13 || c === 9) continue;
                if (watch && !array && c === 91) { array = true; continue; }
                if (c !== 123 || (watch && !array)) { flush(controller); return; }
                started = total + i;
              }
              if (quoted) {
                if (escaped) escaped = false;
                else if (c === 92) escaped = true;
                else if (c === 34) quoted = false;
              } else if (c === 34) quoted = true;
              else if (c === 123 || c === 91) depth++;
              else if ((c === 125 || c === 93) && --depth === 0) {
                const end = total + i + 1;
                const head = new Uint8Array(end);
                let offset = 0;
                for (const part of parts) {
                  const size = Math.min(part.length, end - offset);
                  head.set(part.subarray(0, size), offset);
                  offset += size;
                }
                let replacement;
                try {
                  const text = new TextDecoder("utf-8", {fatal: true}).decode(head.subarray(started));
                  replacement = filterObject(text, watch);
                } catch { /* Preserve unknown encodings and player formats. */ }
                if (replacement === null || replacement === undefined) { flush(controller); return; }
                pass = true;
                parts.length = 0;
                if (started) controller.enqueue(head.subarray(0, started));
                controller.enqueue(new TextEncoder().encode(replacement));
                if (i + 1 < bytes.length) controller.enqueue(bytes.subarray(i + 1));
                return;
              }
            }
            total += bytes.length;
          }
        },
        cancel(reason) { canceled = true; parts.length = 0; return reader.cancel(reason); }
      });
    }

    const originalFetch = window.fetch;
    function fetchPlayer(input, ...rest) {
      const result = originalFetch.call(this, input, ...rest);
      if (!enabled) return result;
      const raw = typeof input === "string" ? input : input instanceof Request ? input.url : input instanceof URL ? input.href : "";
      if (!/\/youtubei\/v1\/(?:player|get_watch)(?:[?#]|$)/.test(raw)) return result;
      return result.then(response => {
        const path = response.url.split("?", 1)[0];
        if (!enabled || !response.ok || (path !== watchEndpoint && path !== playerEndpoint) ||
            !response.headers.get("content-type")?.toLowerCase().includes("application/json") ||
            !response.body || response.body.locked) return response;
        const wrapped = new Response(playerStream(response.body, path === watchEndpoint), response);
        function metadata(target) {
          Object.defineProperties(target, {
            url: {configurable: true, value: response.url}, redirected: {configurable: true, value: response.redirected},
            type: {configurable: true, value: response.type}, headers: {configurable: true, value: response.headers},
            clone: {configurable: true, writable: true, value() { return metadata(Response.prototype.clone.call(this)); }}
          });
          return target;
        }
        return metadata(wrapped);
      });
    }
    window.fetch = fetchPlayer;
    restore.push(() => { if (window.fetch === fetchPlayer) window.fetch = originalFetch; });
  }

  // Firefox runs the background scripts in an extension page with a window.
  if (typeof window === "undefined" || location.protocol === "moz-extension:") {
    globalThis.NetwardenConfigureYouTubePlayer = configurePlayer;
  } else configurePlayer();
})();
