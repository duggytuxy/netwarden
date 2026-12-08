"use strict";

globalThis.NetwardenProtectionRules = (() => {
  const resourceTypes = [
    "sub_frame", "stylesheet", "script", "image", "font", "object", "xmlhttprequest",
    "ping", "csp_report", "media", "webtransport", "webbundle", "other"
  ];
  // Dedicated advertising delivery, measurement, and analytics endpoints.
  // Lists imported by the user supplement this small, offline starting set.
  const resourceHosts = [
    "adnxs.com", "adsrvr.org", "ads-twitter.com", "amazon-adsystem.com", "ads.trafficjunky.net",
    "ads.exoclick.com", "syndication.exosrv.com", "ads.juicyads.com",
    "analytics.google.com", "bat.bing.com", "clarity.ms", "connect.hotjar.com",
    "criteo.net", "doubleclick.net", "google-analytics.com", "googleadservices.com",
    "googlesyndication.com", "googletagservices.com", "pixel.rubiconproject.com",
    "script.hotjar.com", "snap.licdn.com", "static.hotjar.com"
  ];
  const videoSites = ["youporn.com", "you-porn.com"];
  const linkedInRoute = "(www[.])?linkedin[.]com(:[0-9]+)?/li/tscp/sct/?([?]|$)";
  const deliveryPath = "/_xa/ads(_batch)?/?([?]|$)";

  function build(settings) {
    const rules = [];
    if (!settings.enabled) return rules;
    if (settings.blockResources) {
      rules.push({
        id: 50, priority: 2, action: { type: "block" },
        condition: { regexFilter: "^https?://", resourceTypes, requestDomains: resourceHosts }
      }, {
        id: 51, priority: 2, action: { type: "block" },
        condition: { urlFilter: "||facebook.com/tr^", resourceTypes: ["image", "xmlhttprequest", "ping"] }
      }, {
        id: 53, priority: 2, action: { type: "block" },
        condition: { requestDomains: ["linkedin.com"], resourceTypes: ["main_frame", ...resourceTypes],
          regexFilter: "^https?://" + linkedInRoute, isUrlFilterCaseSensitive: true }
      }, {
        id: 54, priority: 2, action: { type: "block" },
        condition: { requestDomains: ["youtube.com", "youtube-nocookie.com", "youtubei.googleapis.com"],
          resourceTypes: ["main_frame", ...resourceTypes], isUrlFilterCaseSensitive: true,
          regexFilter: "^https?://[^/?#]+/(pagead/|get_midroll_info/?([?]|$)|api/stats/ads([/?]|$)|youtubei/v1/player/ad_break([/?]|$))" }
      }, {
        id: 55, priority: 2, action: { type: "block" },
        condition: { initiatorDomains: videoSites, resourceTypes,
          requestDomains: ["trafficjunky.net", "trafficjunky.com", "adtng.com", "exoclick.com", "exosrv.com", "juicyads.com"],
          regexFilter: "^https?://" }
      }, {
        id: 58, priority: 2, action: { type: "block" },
        condition: { requestDomains: videoSites, resourceTypes: ["main_frame", ...resourceTypes],
          regexFilter: "^https?://[^/?#]+" + deliveryPath, isUrlFilterCaseSensitive: true }
      }, {
        // Embedded creatives and popunders can navigate without fetching an ad manifest.
        id: 59, priority: 2, action: { type: "block" },
        condition: { initiatorDomains: videoSites, requestDomains: ["flffetre.net"],
          resourceTypes: ["main_frame", ...resourceTypes], regexFilter: "^https?://[^/?#]+/_[xz]/", isUrlFilterCaseSensitive: true }
      }, {
        // Conversion tags also send events directly, without their loader script.
        id: 60, priority: 2, action: { type: "block" },
        condition: { requestDomains: ["px.ads.linkedin.com", "dc.ads.linkedin.com", "ct.pinterest.com", "s.pinimg.com"],
          resourceTypes: ["image", "ping", "script", "xmlhttprequest"],
          regexFilter: "^https?://((px|dc)[.]ads[.]linkedin[.]com(:[0-9]+)?/collect/?|ct[.]pinterest[.]com(:[0-9]+)?/v3/?|" +
            "s[.]pinimg[.]com(:[0-9]+)?/ct/core[.]js)([?]|$)", isUrlFilterCaseSensitive: true }
      }, {
        // Quality reports share a path with other player calls. Match the named streaming statistics event.
        id: 61, priority: 2, action: { type: "block" },
        condition: { requestDomains: ["youtube.com", "youtube-nocookie.com"], resourceTypes: ["image", "ping", "xmlhttprequest"],
          regexFilter: "^https?://[^/?#]+/((ytcs/(adview|adinteraction)|pcs/activeview|ptracking)/?([?]|$)|" +
            "api/stats/qoe[?]([^#]*&)?event=streamingstats(&|$))",
          isUrlFilterCaseSensitive: true }
      }, {
        // This legacy player route also returns ordinary video metadata to Music and TV.
        id: 62, priority: 2, action: { type: "block" },
        condition: { requestDomains: ["youtube.com"], initiatorDomains: ["youtube.com"],
          excludedInitiatorDomains: ["music.youtube.com", "tv.youtube.com"], resourceTypes: ["xmlhttprequest"],
          regexFilter: "^https?://[^/?#]+/get_video_info[?]([^#]*&)?el=adunit(&|$)", isUrlFilterCaseSensitive: true }
      }, {
        // The TV player identifies ad initialization separately from its content stream.
        id: 63, priority: 2, action: { type: "block" },
        condition: { requestDomains: ["googlevideo.com"], initiatorDomains: ["youtube.com"], resourceTypes: ["xmlhttprequest"],
          // Stop at the first c= parameter so the local error matcher scans long queries once.
          regexFilter: "^https?://[^/?#]+/initplayback[?]source=youtube&([^c&#][^&#]*&|c[^=&#][^&#]*&)*" +
            "c=(TVHTML5|tvhtml5)&([^#]*&)?oad=",
          isUrlFilterCaseSensitive: true }
      });
    }
    if (settings.blockDeceptive) {
      rules.push({
        id: 52, priority: 2, action: { type: "block" },
        condition: { regexFilter: "^https?://[^/?#]*@", resourceTypes: ["main_frame"] }
      }, ...NetwardenThreats.rules(settings.allowlist, 2));
    }
    return rules;
  }

  // These two rules share the same action, priority, case sensitivity and resource
  // types. Keep their hostname/path pairs intact when sharing one legacy quota slot.
  function combineAdRoutes(rules) {
    const linkedIn = rules.find(rule => rule.id === 53);
    const delivery = rules.findIndex(rule => rule.id === 58);
    if (!linkedIn || delivery < 0) return;
    const authority = "([^/?#]*[.@])?you-?porn[.]com[.]*(:[0-9]+)?";
    linkedIn.condition.requestDomains = ["linkedin.com", ...videoSites];
    linkedIn.condition.regexFilter = "^https?://(" + linkedInRoute + "|" + authority + deliveryPath + ")";
    rules.splice(delivery, 1);
  }

  return Object.freeze({ build, combineAdRoutes, resourceTypes: Object.freeze(resourceTypes) });
})();
