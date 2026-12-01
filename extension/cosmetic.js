(() => {
  "use strict";

  // Match explicit ad inventory, including Ezoic's separate marker and space
  // reservation. Either node can arrive first or appear without its sibling.
  const slots = [
    "ins.adsbygoogle", "amp-ad", "div[data-ad-slot]", "div[data-ad-unit]",
    "div[data-google-query-id]", 'div[id^="div-gpt-ad-"]',
    'div[id^="google_ads_iframe_"][id$="__container__"]',
    'iframe[id^="google_ads_iframe_"]', 'iframe[name^="google_ads_iframe_"]',
    'iframe[id^="aswift_"]', ':is(span, div)[data-ez-ph-id]',
    ':is(span, div)[id^="ezoic-pub-ad-placeholder-"]',
    ':is(span, div).ezoic-adpicker-ad[data-inserter="adpicker"]'
  ].join(", ");
  const wrappers = ":is(.ad-slot, .ad-container, .ad-wrapper, .advertisement, [data-ad-container])";
  const hide = " { display: none !important; }";
  // Some slots enforce inline display:block !important and large margins.
  // Take them out of flow independently, without rewriting the page's styles.
  const collapseSlot = ` { display: none !important; position: fixed !important;
    inset: 0 auto auto 0 !important; visibility: hidden !important; opacity: 0 !important;
    pointer-events: none !important; overflow: clip !important;
    min-width: 0 !important; min-height: 0 !important; width: 0 !important; height: 0 !important;
    padding: 0 !important; border: 0 !important; }`;
  const slot = ":is(" + slots + ")";
  const adShell = wrappers + ":not([hidden], " + slot + "):not(:empty):not(:has(> :not(" + slots + ", script, template)))";
  // Flatten whitespace-only and ad-only shells. Any direct text stays in flow.
  const css = slot + ", " + wrappers + ":empty" + collapseSlot + adShell + " { display: contents !important; }";
  let sheet;
  let stopWatchingFrame;
  let filterEmbeddedCreative = false;

  const linkedInOrigin = /^https?:\/\/(?:[a-z0-9-]+\.)*linkedin\.com(?::[0-9]+)?$/i;
  const creative = '#ads-container[data-creative^="urn:li:sponsoredCreative:"]';
  const card = ".da-card-creative";
  const spotlightMeta = 'meta[name="adType"][content="spotlight-right-rail"]';
  const frameMarker = "template[data-netwarden-spotlight]";
  const hideCreative = creative + ":has(" + card + ")" + collapseSlot;
  const spotlightRules = hideCreative + "iframe:has(> " + frameMarker + ")" + collapseSlot +
    ":is(div, aside, section):has(> iframe:only-child > " + frameMarker + ", > " +
    creative + ":only-child " + card + ") { display: contents !important; }";

  function watchSpotlightFrame(frame) {
    // Each document owns its marker in the iframe's inert fallback content.
    // Reusing the frame or retiring an older guard cannot remove a newer marker.
    const marker = frame.ownerDocument.createElement("template");
    marker.setAttribute("data-netwarden-spotlight", "");
    let watchedRoot, watchedHead, watchingCreative;
    const observer = new MutationObserver(sync);
    function sync() {
      const { head, documentElement } = document;
      const isAd = Boolean(head?.querySelector(spotlightMeta));
      if (watchingCreative !== isAd || watchedHead !== head || watchedRoot !== documentElement) {
        observer.disconnect();
        if (isAd) {
          observer.observe(document, { subtree: true, childList: true, attributes: true,
            attributeFilter: ["id", "class", "data-creative", "name", "content"] });
        } else {
          // Ordinary LinkedIn frames only need to detect a new or replaced ad
          // declaration in the head. Changes within their bodies do no work.
          observer.observe(document, { childList: true });
          if (documentElement) observer.observe(documentElement, { childList: true });
          if (head) observer.observe(head, { childList: true, subtree: true, attributes: true,
            attributeFilter: ["name", "content"] });
        }
        watchingCreative = isAd;
        watchedHead = head;
        watchedRoot = documentElement;
      }
      const container = isAd && document.getElementById("ads-container");
      if (frame.contentDocument === document && container && container.matches(creative) && container.querySelector(card)) {
        if (marker.parentNode !== frame) frame.append(marker);
      } else {
        marker.remove();
      }
    }
    function start() {
      watchingCreative = undefined;
      sync();
    }
    function pause() {
      observer.disconnect();
      marker.remove();
    }
    window.addEventListener("pagehide", pause);
    window.addEventListener("pageshow", start);
    start();
    return () => {
      window.removeEventListener("pagehide", pause);
      window.removeEventListener("pageshow", start);
      pause();
    };
  }

  function siteRules(host) {
    switch (host) {
      case "linkedin.com":
      case "www.linkedin.com": {
        // Match the sponsored endpoint at a path boundary, without examining its query.
        const links = [];
        for (const prefix of ["", "https://www.linkedin.com", "https://linkedin.com",
          "http://www.linkedin.com", "http://linkedin.com", "//www.linkedin.com", "//linkedin.com"]) {
          for (const path of ["/li/tscp/sct", "/li/tscp/sct/"]) {
            const href = prefix + path;
            links.push('[href="' + href + '"]', '[href^="' + href + '?"]', '[href^="' + href + '#"]');
          }
        }
        const ad = 'a:is(' + links.join(",") + '), iframe[title="advertisement" i], iframe[componentkey$="_ad"]';
        const rail = ":is(.ad-banner, .ad-banner-container, .right-rail-ad-banner, [data-ad-banner])";
        return ad + ", " + rail + ":has(> :is(" + ad + "):only-child)" + hide;
      }
      case "youtube.com":
      case "www.youtube.com":
      case "m.youtube.com": {
        const ad = ":is(ytd-ad-slot-renderer, ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-display-ad-renderer, ytm-companion-ad-renderer)";
        const card = ":is(ytd-rich-item-renderer, ytm-rich-item-renderer)";
        return ad + ", #player-ads, #masthead-ad, .ytp-ad-overlay-container, " +
          card + ":has(> " + ad + ":only-child), " +
          card + ":has(> #content:only-child > " + ad + ":only-child)" + hide;
      }
      case "youporn.com":
      case "www.youporn.com": {
        const ad = ':is(iframe[title="advertisement" i], div[id^="ts_ad_native_"], div[data-ad-zone])';
        const adPanel = "aside:has(> a.ad-remove):not(:has(> :not(a.ad-remove, " + ad + ")))";
        return ad + ", " + adPanel + ", " +
          wrappers + ":has(> " + ad + ":only-child)" + hide;
      }
      default:
        return "";
    }
  }

  function apply(settings, sourceURL, hostRules) {
    const active = settings.enabled && settings.cosmeticFiltering &&
      globalThis.NetwardenPolicy.evaluate(settings, sourceURL, sourceURL.href ?? sourceURL, hostRules).reason !== "allowlist";
    if (!active && !sheet) return;
    const installed = document.adoptedStyleSheets;
    if (active) {
      // Chromium supplies these origins even for same-origin srcdoc documents.
      // A page-controlled base URL cannot opt into LinkedIn's rules.
      const linkedIn = linkedInOrigin.test(globalThis.origin);
      const parentOrigin = location.ancestorOrigins?.[0];
      const filterEmbedded = !linkedIn && linkedInOrigin.test(parentOrigin) &&
        globalThis.NetwardenPolicy.evaluate(settings, parentOrigin, parentOrigin, hostRules).reason !== "allowlist";
      if (!sheet || filterEmbeddedCreative !== filterEmbedded) {
        sheet ??= new CSSStyleSheet();
        filterEmbeddedCreative = filterEmbedded;
        let extra = "";
        if (linkedIn) extra = spotlightRules;
        if (filterEmbedded) extra = ":root:has(> head > " + spotlightMeta + ") " + hideCreative;
        sheet.replaceSync(css + siteRules(location.hostname) + extra);
        if (linkedIn && window.frameElement?.localName === "iframe") {
          stopWatchingFrame = watchSpotlightFrame(window.frameElement);
        }
      }
      if (!installed.includes(sheet)) document.adoptedStyleSheets = [...installed, sheet];
    } else {
      stopWatchingFrame?.();
      stopWatchingFrame = undefined;
      document.adoptedStyleSheets = installed.filter(item => item !== sheet);
      sheet = undefined;
    }
  }

  globalThis.NetwardenCosmetic = Object.freeze({ apply });
})();
