"use strict";

globalThis.NetwardenProtectionRules = (() => {
  // Gecko reports responsive images, beacons and several other HTTP
  // subresources under their own DNR types.
  const imageTypes = globalThis.NetwardenFirefox ? ["image", "imageset"] : ["image"];
  const pingTypes = globalThis.NetwardenFirefox ? ["ping", "beacon"] : ["ping"];
  const otherTypes = globalThis.NetwardenFirefox ?
    ["other", "xslt", "xml_dtd", "web_manifest", "speculative", "json"] : ["webtransport", "webbundle", "other"];
  const resourceTypes = [
    "sub_frame", "stylesheet", "script", ...imageTypes, "font", "object", "xmlhttprequest",
    ...pingTypes, "csp_report", "media", ...otherTypes
  ];
  // Dedicated advertising delivery, measurement, and analytics endpoints.
  // Lists imported by the user supplement this small, offline starting set.
  const trackerHosts = Object.freeze([
    "analytics.google.com", "bat.bing.com", "clarity.ms", "connect.hotjar.com",
    "google-analytics.com", "script.hotjar.com", "snap.licdn.com", "static.hotjar.com",
    "pebed.dm-event.net", "secure-gl.imrworldwide.com",
    "ep1.adtrafficquality.google", "ep2.adtrafficquality.google",
    "fresnel.vimeocdn.com", "fresnel-events.vimeocdn.com", "player-telemetry.vimeo.com",
    "analytics.m7g.twitch.tv", "spade.twitch.tv", "wa.scribd.com",
    "analytics.tiktok.com", "tr.snapchat.com", "pixel.wp.com", "pixel.quantserve.com",
    "logx.optimizely.com", "collector.github.com", "sb.scorecardresearch.com", "static.cloudflareinsights.com",
    // Advertising ID matching pixels and frames. Keep consent and opt-out services separate.
    "idsync.rlcdn.com", "ssp-sync.criteo.com", "ssbsync-global.smartadserver.com",
    "ssum.casalemedia.com", "ssum-sec.casalemedia.com", "prebid-match.dotomi.com",
    "match.sharethrough.com", "sync.1rx.io"
  ]);
  const resourceHosts = [
    ...trackerHosts,
    "adnxs.com", "adsrvr.org", "ads-twitter.com", "amazon-adsystem.com", "ads.trafficjunky.net",
    "ads.exoclick.com", "syndication.exosrv.com", "ads.juicyads.com",
    "bidr.io", "criteo.net", "doubleclick.net", "edge.ads.twitch.tv", "googleadservices.com",
    "googlesyndication.com", "googletagservices.com", "pixel.rubiconproject.com",
    // Dedicated auction endpoints. Parent domains can also host privacy controls.
    "fastlane.rubiconproject.com", "prebid-server.rubiconproject.com", "hbopenbid.pubmatic.com",
    "grid-bidder.criteo.com", "rtb.openx.net", "htlb.casalemedia.com", "tlx.3lift.com"
  ];
  const dedicatedHosts = new Set(resourceHosts);
  function dedicatedHost(host) {
    for (;;) {
      if (dedicatedHosts.has(host)) return true;
      const dot = host.indexOf(".");
      if (dot === -1) return false;
      host = host.slice(dot + 1);
    }
  }
  const videoSites = ["youporn.com", "you-porn.com"];
  const linkedInRoute = "(www[.])?linkedin[.]com(:[0-9]+)?/li/tscp/sct/?([?]|$)";
  const deliveryRoute = "([a-z0-9._-]+[.])?(" + videoSites.map(site => site.replace(".", "[.]")).join("|") +
    ")(:[0-9]+)?/_xa/(ads(_batch)?|deep-ssp)/?([?]|$)";

  const trackerPattern = "^https?://[a-z]+[.](dv[.]tech/dvtag/|(ads[.][a-z]+[.][a-z0-9:]+/collect/?|" +
    "[a-z]+(t[.][a-z0-9:]+/v3/?|g[.][a-z0-9:]+/ct/core[.]js)|" +
    "facebook[.][a-z0-9:]+/([a-z]{2}_[A-Z]{2}/)?fbevents[.]js)([?]|$))";

  function build(settings) {
    const rules = [];
    if (!settings.enabled) return rules;
    if (settings.blockResources) {
      rules.push({
        id: 50, priority: 2, action: { type: "block" },
        condition: { regexFilter: "^https?://", resourceTypes, requestDomains: resourceHosts }
      }, {
        // On regular YouTube, playback and watchtime can save history and resume
        // position. Block those routes only on the privacy-enhanced embed host.
        // requestDomains restricts the host suffixes to three .com domains.
        // Only Facebook ends in k before .com and contains an a. Only the
        // privacy-enhanced host ends in ie. The final [a-z0-9:]+ matches com
        // and any port in a canonical URL. Sharing these pieces fits Chromium's
        // compiled regex budget without using another dynamic rule.
        id: 51, priority: 2, action: { type: "block" },
        condition: { requestDomains: ["facebook.com", "youtube.com", "youtube-nocookie.com"],
          resourceTypes: ["sub_frame", ...imageTypes, "xmlhttprequest", ...pingTypes], isUrlFilterCaseSensitive: true,
          excludedRequestDomains: ["m.youtube-nocookie.com"],
          regexFilter: "^https?://([^/]*k[.][a-z]+/[tT][rR]([^a-zA-Z0-9_.%-]|$)|" +
            "((www|m)[.])?[b-z-]+([.][a-z0-9:]+/youtubei/v1/log_event|" +
            "ie[.][a-z0-9:]+/api/stats/(watchtime|playback))/?([?]|$))" }
      }, {
        id: 53, priority: 2, action: { type: "block" },
        // Keep both host and path in each branch. Sharing this slot preserves the import quota.
        condition: { requestDomains: ["linkedin.com", ...videoSites], resourceTypes: ["main_frame", ...resourceTypes],
          regexFilter: "^https?://(" + linkedInRoute + "|" + deliveryRoute + ")", isUrlFilterCaseSensitive: true }
      }, {
        id: 54, priority: 2, action: { type: "block" },
        condition: { requestDomains: ["youtube.com", "youtube-nocookie.com", "youtubei.googleapis.com"],
          resourceTypes: ["main_frame", ...resourceTypes], isUrlFilterCaseSensitive: true,
          regexFilter: "^https?://[^/?#]+/(pagead/|get_midroll_info/?([?]|$)|api/stats/ads([/?]|$)|youtubei/v1/player/ad_break([/?]|$))" }
      }, {
        id: 55, priority: 2, action: { type: "block" },
        // The player calls its first-party statistics endpoints using sendBeacon or
        // fetch. Other paths on these Vimeo hosts can still serve ordinary resources.
        // All dedicated ad servers in this domain condition end in g, k, s, v or y
        // before .com or .net. The shared slot retains Chrome 119's import capacity.
        condition: { initiatorDomains: [...videoSites, "vimeo.com"], resourceTypes,
          requestDomains: ["trafficjunky.net", "trafficjunky.com", "adtng.com", "exoclick.com", "exosrv.com", "juicyads.com",
            "arclight.vimeo.com", "lensflare.vimeo.com"],
          regexFilter: "^https?://([^/]*[a-np-z][.](com|net)[:.0-9]*/|" +
            "arclight[.]vimeo[.]com/(add/player-stats/?([?]|$)|player-events([/?]|$))|lensflare[.]vimeo[.]com/add/)",
          isUrlFilterCaseSensitive: true }
      }, {
        id: 58, priority: 2, action: { type: "block" },
        // The ad loader reports failed placements and the page URL back to the publisher.
        condition: { requestDomains: videoSites, initiatorDomains: videoSites, resourceTypes: ["xmlhttprequest"],
          requestMethods: ["post"], regexFilter: "^https?://[^/?#]+/load/fail([?]|$)", isUrlFilterCaseSensitive: true }
      }, {
        // Embedded creatives and popunders can navigate without fetching an ad manifest.
        id: 59, priority: 2, action: { type: "block" },
        condition: { initiatorDomains: videoSites, requestDomains: ["flffetre.net", "trafficjunky.net", "www.googletagmanager.com"],
          resourceTypes: ["main_frame", ...resourceTypes], isUrlFilterCaseSensitive: true,
          // The three request domains end in e, y and r before their last dot.
          // Match only the final label and port to fit Chromium's regex budget.
          regexFilter: "^https?://[^/]*(e[.][a-z0-9:]+/_[xz]/|y[.][a-z0-9:]+/(ads|deep-ssp)[?]" +
            "zone_id=[0-9]+&redirect=1&format=popunder(&|$)|r[.][a-z0-9:]+/(gtm[.]js|ns[.]html)[?]id=GTM-)" }
      }, {
        // The domain list and anchored label count work together. Only
        // LinkedIn has four labels. Among the three-label hosts, Pinterest
        // and Pinimg end their middle label in t and g. The last label may
        // include a port. Sharing this slot keeps Chromium's regex and list
        // budgets intact. Check the cross-host tests before adding a host.
        id: 60, priority: 2, action: { type: "block" },
        condition: { requestDomains: ["px.ads.linkedin.com", "dc.ads.linkedin.com", "ct.pinterest.com", "s.pinimg.com",
          "pub.dv.tech", "connect.facebook.net"],
          resourceTypes: ["sub_frame", ...imageTypes, ...pingTypes, "script", "xmlhttprequest"],
          regexFilter: trackerPattern,
          isUrlFilterCaseSensitive: true }
      }, {
        // Quality reports share a path with other player calls. Match the named streaming statistics event.
        id: 61, priority: 2, action: { type: "block" },
        condition: { requestDomains: ["youtube.com", "youtube-nocookie.com"], resourceTypes: ["sub_frame", ...imageTypes, ...pingTypes, "xmlhttprequest"],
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
      }, {
        // The TV guide serves its ad loader next to the consent and editorial bundles.
        // Limit the partner scripts to requests initiated by this publisher.
        id: 64, priority: 2, action: { type: "block" },
        condition: { initiatorDomains: ["www.programme-tv.net"], resourceTypes: ["script"],
          requestDomains: ["www.programme-tv.net"],
          regexFilter: "^https?://www[.]programme-tv[.]net(:[0-9]+)?/scds/advertising-core/[0-9.]+/core-ads[.]js([?]|$)",
          isUrlFilterCaseSensitive: true }
      }, {
        id: 65, priority: 2, action: { type: "block" },
        condition: { initiatorDomains: ["www.programme-tv.net"], resourceTypes: ["script"],
          requestDomains: ["www.wysistat.com", "www.googletagmanager.com"],
          regexFilter: "^https?://www[.](wysistat[.]com/ws[.]jsa|googletagmanager[.]com/(gtm[.]js|gtag/js))([?]|$)",
          isUrlFilterCaseSensitive: true }
      }, {
        id: 66, priority: 2, action: { type: "block" },
        condition: { initiatorDomains: ["www.programme-tv.net"], resourceTypes: ["script"],
          requestDomains: ["www.datadoghq-browser-agent.com"],
          regexFilter: "^https?://www[.]datadoghq-browser-agent[.]com/eu1/v[0-9]+/datadog-rum[.]js([?]|$)",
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

  return Object.freeze({ build, dedicatedHost, trackerHosts, trackerPattern,
    outboundTypes: Object.freeze(["xmlhttprequest", ...pingTypes]), resourceTypes: Object.freeze(resourceTypes) });
})();
