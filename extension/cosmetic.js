(() => {
  "use strict";

  // Match explicit ad inventory, including Ezoic's separate marker and space
  // reservation. Either node can arrive first or appear without its sibling.
  const slots = [
    "ins.adsbygoogle", 'ins[data-ad-client^="ca-pub-"][data-ad-slot]',
    "amp-ad", 'amp-embed:is([type="doubleclick"], [type="adsense"])', "div[data-ad-slot]", "div[data-ad-unit]",
    "div[data-google-query-id]", 'div[id^="div-gpt-ad-"]',
    'div[id^="google_ads_iframe_"][id$="__container__"]',
    'iframe[id^="google_ads_iframe_"]', 'iframe[name^="google_ads_iframe_"]',
    'iframe[id^="aswift_"]', ':is(span, div)[data-ez-ph-id]',
    ':is(span, div)[id^="ezoic-pub-ad-placeholder-"]',
    ':is(span, div).ezoic-adpicker-ad[data-inserter="adpicker"]'
  ].join(", ");
  const wrappers = ":is(.ad-slot, .ad-container, .ad-wrapper, .advertisement, [data-ad-container], amp-sticky-ad)";
  const hide = " { display: none !important; }";
  // Some slots enforce inline display:block !important and large margins.
  // Take them out of flow independently, without rewriting the page's styles.
  const collapseSlot = ` { display: none !important; position: fixed !important;
    inset: 0 auto auto 0 !important; visibility: hidden !important; opacity: 0 !important;
    pointer-events: none !important; overflow: clip !important;
    min-width: 0 !important; min-height: 0 !important; width: 0 !important; height: 0 !important;
    padding: 0 !important; border: 0 !important; }`;
  const slot = ":is(" + slots + ")";
  const adShell = wrappers + ":not([hidden], " + slot + "):not(:empty):not(:has(> :not(" + slots + ", script, style, template)))";
  // Flatten whitespace-only and ad-only shells. Any direct text stays in flow.
  const css = slot + ", " + wrappers + ":empty" + collapseSlot + adShell + " { display: contents !important; }";
  let sheet;
  let stopWatchingFrame;
  let stopWatchingCreatives;
  const videoSite = /(^|\.)you-?porn\.com$/;
  const youtubeSite = /^(?:(?:www|m)\.)?youtube\.com$/;
  const inlineAd = "data-netwarden-inline-ad";

  const linkedInOrigin = /^https?:\/\/(?:[a-z0-9-]+\.)*linkedin\.com(?::[0-9]+)?$/i;
  const creative = '#ads-container[data-creative^="urn:li:sponsoredCreative:"]';
  const card = ".da-card-creative";
  const spotlightMeta = 'meta[name="adType"][content="spotlight-right-rail"]';
  const workRoot = 'main:is(#wwu-container, [data-testid="wwu-profile-and-company-container"])';
  const frameMarker = "template[data-netwarden-profile-ad]";
  let profileAds;

  function linkedInAds(linkedIn, linkedInParent) {
    if (profileAds) return profileAds;
    // Match the tracking endpoint at a path boundary without reading its query.
    const links = [];
    const prefixes = ["https://www.linkedin.com", "https://linkedin.com",
      "http://www.linkedin.com", "http://linkedin.com", "//www.linkedin.com", "//linkedin.com"];
    if (linkedIn) prefixes.push("");
    for (const prefix of prefixes) {
      for (const path of ["/li/tscp/sct", "/li/tscp/sct/"]) {
        const href = prefix + path;
        links.push('[href="' + href + '"]', '[href^="' + href + '?"]', '[href^="' + href + '#"]');
      }
    }
    const trackedLink = 'a:is(' + links.join(",") + ')';
    const badge = '[data-testid="promoted-badge"]';
    const evidence = ':is(' + badge + ', ' + trackedLink + ')';
    let workCard = workRoot + ":has(" + evidence + ")";
    if (linkedInParent) {
      // Some creatives change both container hooks. A dedicated frame still
      // exposes its own promoted badge, paid CTA and exclusively sponsored links.
      workCard += ', body > #react-root > main:has(> ' + badge + '):has(' + trackedLink +
        '[data-testid$="__cta"]):not(:has(a[href]:not(' + trackedLink + ')))';
    }
    const explicitFrame = 'iframe:is([title="advertisement" i], [title="publicité" i], [componentkey$="_ad"])';
    const blankFrame = 'iframe[src="about:blank" i]:only-of-type';
    const adFeedback = 'dialog input[type="radio"][name="reason"][value^="MemberDisinterestReason_"]';
    const frameWithFeedback = "div:not(:has(> :not(iframe, dialog))) > " + blankFrame + ":has(~ " + adFeedback + ")";
    const rail = ":is(.ad-banner, .ad-banner-container, .right-rail-ad-banner, [data-ad-banner])";
    const ad = ":is(" + trackedLink + ", " + explicitFrame + ")";
    const spotlightCard = creative + ":has(" + card + ")";
    const markedFrame = "iframe:has(> " + frameMarker + ")";
    // Flatten only the reservation around an identified ad. Text siblings stay in flow.
    const shell = ":is(div, aside, section):has(> iframe:only-child > " + frameMarker + ", > " +
      explicitFrame + ":only-child, > " + creative + ":only-child " + card + ", > " +
      workRoot + ":only-child " + evidence + ")";
    // Both rail slots reserve space around an iframe and its closed feedback
    // dialogs. The lower slot adds a component and a spacing wrapper. Follow
    // only single-child paths so neighboring profile cards keep their layout.
    const component = 'div[componentkey^="auto-component-"]';
    const onlyDiv = "div:only-child > ";
    const profileShells = [
      ["div", "> "],
      ["div", "> " + onlyDiv],
      [component, "> " + onlyDiv + onlyDiv],
      ["div", "> " + component + ":only-child > " + onlyDiv + onlyDiv]
    ].map(([wrapper, path]) =>
      wrapper + ":has(" + path + explicitFrame + ":only-of-type, " + path + blankFrame + " ~ " + adFeedback + ")" +
      ":not(:has(" + path + ":not(iframe, dialog:not([open]))))"
    );
    profileAds = {
      workCard,
      local: ad + ", " + rail + ":has(> " + ad + ":only-child)" + hide +
        [spotlightCard, workCard, markedFrame, frameWithFeedback].join(", ") + collapseSlot +
        [shell, ...profileShells].join(", ") + " { display: contents !important; }",
      embedded: ":root:has(> head > " + spotlightMeta + ") " + spotlightCard + ", " + workCard + collapseSlot
    };
    return profileAds;
  }

  function soleContentElement(parent) {
    let element = null;
    for (const node of parent?.childNodes ?? []) {
      if (node.nodeType === Node.TEXT_NODE && node.textContent.trim()) return null;
      if (node.nodeType !== Node.ELEMENT_NODE || node.matches("script, style, link, template")) continue;
      if (element) return null;
      element = node;
    }
    return element;
  }

  function ownsFrame(element) {
    while (element !== document.body) {
      const parent = element.parentElement;
      if (!parent || soleContentElement(parent) !== element) return false;
      element = parent;
    }
    return true;
  }

  function watchProfileFrame(frame, workCard) {
    // Each child owns its marker in the iframe's inert fallback content.
    const marker = frame.ownerDocument.createElement("template");
    marker.setAttribute("data-netwarden-profile-ad", "");
    let watched = [];
    const observer = new MutationObserver(sync);
    function sync() {
      const { head, documentElement, body } = document;
      const spotlight = Boolean(head?.querySelector(spotlightMeta));
      const outer = soleContentElement(body);
      const shell = outer?.localName === "div" ? outer : null;
      const main = shell ? soleContentElement(shell) : outer;
      const candidate = main?.localName === "main" && (main.matches(workRoot) || shell?.id === "react-root");
      const deep = spotlight || candidate;
      const targets = [documentElement, head, body, shell, main, deep];
      if (targets.some((target, i) => target !== watched[i])) {
        observer.disconnect();
        if (deep) {
          observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true,
            attributeFilter: ["id", "class", "data-creative", "name", "content", "data-testid", "href"] });
        } else {
          // Look for a dedicated frame as its document is assembled. Ordinary
          // frame bodies only need shallow observation, including the React mount.
          const shallow = { childList: true };
          observer.observe(document, shallow);
          if (documentElement) observer.observe(documentElement, shallow);
          if (head) observer.observe(head, { childList: true, subtree: true, attributes: true,
            attributeFilter: ["name", "content"] });
          if (body) observer.observe(body, shallow);
          if (shell) observer.observe(shell, { childList: true, attributes: true, attributeFilter: ["id"] });
          if (main?.localName === "main") observer.observe(main, { attributes: true, attributeFilter: ["id", "data-testid"] });
        }
        watched = targets;
      }
      const classic = spotlight && document.getElementById("ads-container");
      const confirmed = (classic && classic.matches(creative) && classic.querySelector(card) && ownsFrame(classic)) ||
        (candidate && main.matches(workCard));
      if (confirmed && frame.contentDocument === document) {
        if (marker.parentNode !== frame) frame.append(marker);
      } else {
        marker.remove();
      }
    }
    function start() {
      watched = [];
      sync();
    }
    function pause() {
      observer.disconnect();
      marker.remove();
    }
    function onPageHide(event) {
      if (event.isTrusted) pause();
    }
    function onPageShow(event) {
      if (event.isTrusted && event.persisted) start();
    }
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    start();
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      pause();
    };
  }

  // The embedded renderer replaces its original ad marker. Both its image and
  // video surfaces have a class made from the enclosing slot ID and timestamp.
  function inlineSurface(host) {
    const wrapper = host.firstElementChild;
    const style = wrapper?.firstElementChild;
    const surface = style?.nextElementSibling;
    const slot = host.parentElement;
    if (wrapper?.localName !== "div" || style?.localName !== "style" ||
        surface?.localName !== "div" || !slot?.id || !/^[a-z]{5}$/.test(host.localName)) return null;
    const name = surface.className;
    return name.length === slot.id.length + 13 && name.startsWith(slot.id) &&
      /^\d{13}$/.test(name.slice(-13)) ? surface : null;
  }

  function watchInlineCreatives() {
    const marked = "[" + inlineAd + "]";
    const slots = new WeakSet();
    function check(host) {
      if (host.localName.length !== 5) return;
      const surface = inlineSurface(host);
      host.toggleAttribute(inlineAd, Boolean(surface));
      const video = surface?.firstElementChild;
      if (video?.localName === "video" && !video.paused) video.pause();
    }
    const observer = new MutationObserver(records => {
      const renamedSlots = new Set();
      const changedHosts = new Set();
      for (const {target, type, addedNodes, removedNodes} of records) {
        if (slots.has(target)) {
          // All sibling signatures depend on the slot ID. Inserting or removing
          // a sibling only changes the ancestry of that sibling.
          if (type === "attributes") renamedSlots.add(target);
          for (const node of addedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE && node.parentElement === target) changedHosts.add(node);
          }
          for (const node of removedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE && node.hasAttribute(inlineAd)) changedHosts.add(node);
          }
        } else {
          let host = target;
          while (host && !slots.has(host.parentElement)) host = host.parentElement;
          if (host) changedHosts.add(host);
        }
      }
      for (const slot of renamedSlots) for (const host of slot.children) changedHosts.add(host);
      for (const host of changedHosts) check(host);
    });
    function discover(style) {
      if (style.localName !== "style") return;
      const wrapper = style.parentElement;
      const host = wrapper?.parentElement;
      const slot = host?.parentElement;
      if (!slot || wrapper.localName !== "div" || wrapper.firstElementChild !== style ||
          host.firstElementChild !== wrapper || !/^[a-z]{5}$/.test(host.localName)) return;
      // The slot ID and creative class may be assigned after the sheet loads.
      // Watch only this host and the slot's immediate children and ID.
      slots.add(slot);
      observer.observe(slot, {childList: true, attributes: true, attributeFilter: ["id"]});
      observer.observe(host, {subtree: true, childList: true, attributes: true, attributeFilter: ["class"]});
      check(host);
    }
    function styleEvent(event) {
      discover(event.target);
    }
    function stopPlayback(event) {
      const video = event.target;
      if (video.localName !== "video") return;
      const surface = video.parentElement;
      const host = surface?.parentElement?.parentElement;
      if (host && inlineSurface(host) === surface) video.pause();
    }
    // Chromium reports inline sheets in newly connected subtrees, including
    // an error event for a sheet rejected by the page's content security policy.
    document.addEventListener("load", styleEvent, true);
    document.addEventListener("error", styleEvent, true);
    document.addEventListener("play", stopPlayback, true);
    for (const style of document.querySelectorAll("div > style:first-child")) discover(style);
    return () => {
      observer.disconnect();
      document.removeEventListener("load", styleEvent, true);
      document.removeEventListener("error", styleEvent, true);
      document.removeEventListener("play", stopPlayback, true);
      for (const host of document.querySelectorAll(marked)) host.removeAttribute(inlineAd);
    };
  }

  function clockSeconds(text) {
    const match = /^(?:(\d+):)?(\d{1,2}):([0-5]\d)$/.exec(text?.trim());
    return match ? Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) : NaN;
  }

  function watchId(link) {
    return link.origin === location.origin && link.pathname === "/watch" && new URLSearchParams(link.search).get("v");
  }

  // Use only chapters the creator explicitly timestamped in this episode's description.
  function watchSponsorChapters(player) {
    const sponsorLabels = new Set([
      "sponsor", "sponsors", "sponsorship", "sponsored segment", "sponsored message", "paid promotion", "paid partnership",
      "publicité", "segment sponsorisé", "partenariat rémunéré", "partenariat commercial",
      "pubblicità", "segmento sponsorizzato", "publicidad", "segmento patrocinado"
    ]);
    let episode;
    let spans = [];
    const skipped = new Set();
    const descriptionChanges = new MutationObserver(refresh);
    let expander;

    function chapterTitle(text) {
      // The description can localize spacing around punctuation independently of the player.
      return text?.trim().normalize("NFC").replace(/\s+/g, " ").replace(/\s*([:|])\s*/g, "$1");
    }

    function duringChapter({target: video}) {
      if (!(video instanceof HTMLVideoElement) || video.paused || video.seeking || video.ended ||
          !Number.isFinite(video.duration) || !video.matches("video.html5-main-video") ||
          player.classList.contains("ad-showing")) return;
      const span = spans.find(item => video.currentTime >= item.start && video.currentTime < item.end &&
        !skipped.has(item.start));
      if (!span || span.end >= video.duration || episode !== watchId(location) ||
          player.closest("ytd-watch-flexy")?.getAttribute("video-id") !== episode ||
          chapterTitle(player.querySelector(".ytp-chapter-title-content")?.textContent) !== span.title) return;
      for (let i = 0; i < video.seekable.length; i++) {
        if (video.seekable.start(i) <= video.currentTime && video.seekable.end(i) >= span.end) {
          skipped.add(span.start);
          video.currentTime = span.end;
          break;
        }
      }
    }

    function refresh() {
      player.removeEventListener("timeupdate", duringChapter, true);
      spans = [];
      const id = watchId(location);
      if (id !== episode) skipped.clear();
      episode = id;
      const owner = player.closest("ytd-watch-flexy[video-id]");
      const current = id && owner?.getAttribute("video-id") === id ? owner.querySelector("#description-inline-expander") : null;
      if (expander !== current) {
        descriptionChanges.disconnect();
        expander = current;
        // The full timestamp list can arrive only after the description is expanded.
        if (expander) descriptionChanges.observe(expander, {
          childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["href"]
        });
      }
      const description = expander?.querySelector("#expanded yt-attributed-string") ||
        expander?.querySelector("#attributed-description-text");
      const links = description?.querySelectorAll("a[href]");
      if (!links?.length) return;
      const verified = new Set();
      for (const link of links) {
        const seconds = clockSeconds(link.textContent);
        if (!Number.isFinite(seconds) || watchId(link) !== id) continue;
        const time = new URLSearchParams(link.search).get("t");
        // YouTube's zero timestamp can link to the episode without a time parameter.
        if ((time === null && seconds === 0) || (/^\d+s?$/.test(time) && parseInt(time, 10) === seconds)) {
          verified.add(seconds);
        }
      }
      // Require a contiguous list starting at zero, with the next chapter providing the actual end.
      const chapters = [];
      for (const line of description.textContent.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const row = /^(\d+(?::\d\d){1,2})\s+(?:[-:|]\s+)?(.+)$/.exec(line.trim());
        const start = row && clockSeconds(row[1]);
        if (!row || !verified.has(start)) {
          if (chapters.length) break;
          continue;
        }
        if (!chapters.length && start !== 0) continue;
        if (chapters.length && start < chapters[chapters.length - 1].start + 10) return;
        chapters.push({start, title: chapterTitle(row[2])});
      }
      if (chapters.length < 3) return;
      for (let i = 0; i < chapters.length - 1; i++) {
        const chapter = chapters[i];
        const label = chapter.title.split(/[:|]|\s+-\s+/, 1)[0].trim().toLowerCase();
        if (sponsorLabels.has(label) || /^(?:sponsored by|sponsorisée? par|sponsorizzat[oa] da|patrocinad[oa] por) \S/.test(label)) {
          spans.push({...chapter, end: chapters[i + 1].start});
        }
      }
      if (spans.length) player.addEventListener("timeupdate", duringChapter, true);
    }

    player.addEventListener("playing", refresh, true);
    document.addEventListener("yt-navigate-finish", refresh);
    document.addEventListener("yt-page-data-updated", refresh);
    refresh();
    function stop() {
      descriptionChanges.disconnect();
      player.removeEventListener("playing", refresh, true);
      player.removeEventListener("timeupdate", duringChapter, true);
      document.removeEventListener("yt-navigate-finish", refresh);
      document.removeEventListener("yt-page-data-updated", refresh);
    }
    return {refresh, stop};
  }

  function watchYouTubePlayer() {
    const skipControls = "button:is(.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern)";
    const thumbnailClock = ":is(ytd-thumbnail-overlay-time-status-renderer, yt-thumbnail-overlay-badge-view-model) " +
      ":is(.ytBadgeShapeText, .yt-badge-shape__text, #text)";
    const discovery = new MutationObserver(records => findPlayer(records));
    const controls = new MutationObserver(sync);
    const playerPath = new Set();
    let player;
    let showingAd;
    let lastButton;
    let clickedAt;
    let completedMedia;
    let selectedVideo;
    let chapters;
    let mediaWatch;
    let frame;

    function rememberSelection(event) {
      if (!event.isTrusted || event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const path = event.composedPath();
      // A late watch-page render may replace the whole expander before this interaction.
      if (chapters && path.some(node => node.id === "description-inline-expander")) chapters.refresh();
      const link = path.find(node => node instanceof HTMLAnchorElement);
      const id = link && watchId(link);
      if (!id) return;
      selectedVideo = undefined;
      const card = link.closest("yt-lockup-view-model, ytd-video-renderer, ytd-compact-video-renderer, " +
        "ytd-rich-item-renderer, ytd-playlist-panel-video-renderer, ytd-playlist-video-renderer");
      for (const clock of (card || link).querySelectorAll(thumbnailClock)) {
        const anchor = clock.closest("a[href]");
        const duration = clockSeconds(clock.textContent);
        if (anchor && watchId(anchor) === id && duration) {
          selectedVideo = {id, duration};
          return;
        }
      }
    }

    function programDuration() {
      const id = watchId(location);
      if (!id) return 0;
      const owner = player.closest("ytd-watch-flexy[video-id]");
      if (owner && owner.getAttribute("video-id") !== id) return 0;
      const info = document.getElementById("watch7-content");
      if (info?.querySelector('meta[itemprop="identifier"]')?.content === id) {
        const duration = info.querySelector('meta[itemprop="duration"]')?.content;
        const iso = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(duration);
        if (iso) return Number(iso[1] || 0) * 3600 + Number(iso[2] || 0) * 60 + Number(iso[3] || 0);
      }
      // Client-side navigation can omit the watch page's structured metadata.
      return selectedVideo?.id === id ? selectedVideo.duration : 0;
    }

    function finishSeparateAd(button) {
      if (!button.closest(".video-ads.ytp-ad-module")) return;
      const videos = player.querySelectorAll("video");
      const video = videos[0];
      if (videos.length !== 1 || !video.classList.contains("html5-main-video") || video === completedMedia ||
          video.paused || video.ended || video.seeking || !video.currentTime || !Number.isFinite(video.duration)) return;
      const clock = clockSeconds(player.querySelector(".ytp-time-duration")?.textContent);
      // Require independent durations for the selected program and the playing ad.
      // A stream containing both, or metadata left behind during navigation, must keep its playhead.
      if (!clock || Math.abs(clock - video.duration) >= 1 || programDuration() <= video.duration + 2) return;
      const ranges = video.seekable;
      if (!ranges.length || ranges.end(ranges.length - 1) < video.duration - 0.1) return;
      completedMedia = video;
      video.currentTime = video.duration;
    }

    function skip() {
      frame = undefined;
      if (!player?.isConnected || !player.matches("#movie_player.html5-video-player.ad-showing")) return;
      for (const button of player.querySelectorAll(skipControls)) {
        if (button.matches(":disabled") || button.closest("a, [hidden], [inert], [aria-hidden=true i], [aria-disabled=true i]") ||
            (button.form && button.type !== "button") || !button.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) continue;
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        if (!rect.width || !rect.height || !button.contains(hit)) continue;
        if (button !== lastButton) {
          lastButton = button;
          clickedAt = performance.now();
          button.click();
        } else if (performance.now() - clickedAt >= 750) {
          // Some players ignore DOM clicks. Recheck the live media only while the same Skip control is offered.
          finishSeparateAd(button);
        }
        return;
      }
      lastButton = undefined;
    }

    function schedule() {
      if (showingAd && frame === undefined) frame = requestAnimationFrame(skip);
    }

    function mediaChanged(event) {
      if (!(event.target instanceof HTMLVideoElement)) return;
      // Initial metadata can arrive after the first click on an already visible button.
      if (event.type === "emptied" || event.target === completedMedia) {
        completedMedia = undefined;
        lastButton = undefined;
      }
      schedule();
    }

    function sync() {
      if (player.id !== "movie_player") return findPlayer();
      const active = player.matches(".html5-video-player.ad-showing");
      if (active !== showingAd) {
        showingAd = active;
        lastButton = undefined;
        completedMedia = undefined;
        controls.disconnect();
        mediaWatch?.abort();
        if (active) {
          // A transition can reveal the button between DOM mutations during an ad.
          mediaWatch = new AbortController();
          const options = {capture: true, signal: mediaWatch.signal};
          player.addEventListener("timeupdate", schedule, options);
          player.addEventListener("emptied", mediaChanged, options);
          player.addEventListener("loadedmetadata", mediaChanged, options);
          controls.observe(player, {subtree: true, childList: true, attributes: true,
            attributeFilter: ["id", "class", "style", "disabled", "hidden", "inert", "aria-disabled", "aria-hidden"]});
        } else {
          controls.observe(player, {attributes: true, attributeFilter: ["id", "class"]});
        }
      }
      schedule();
    }

    function findPlayer(records = [], routeChanged = false) {
      const next = document.getElementById("movie_player");
      if (!routeChanged && next === player && (!next || !records.some(({removedNodes}) =>
        Array.from(removedNodes).some(node => playerPath.has(node))))) return;
      discovery.disconnect();
      playerPath.clear();
      if (next) {
        // Watch the path to the player for replacement during single-page navigation.
        // Changes inside recommendations, comments or the playing video stay local.
        for (let node = next; node.parentNode; node = node.parentNode) {
          playerPath.add(node);
          discovery.observe(node.parentNode, {childList: true});
        }
      } else if (/^\/(?:watch|shorts|live|embed)(?:\/|$)/.test(location.pathname)) {
        // The home and search grids can change hundreds of times before a player is needed.
        discovery.observe(document, {subtree: true, childList: true, attributes: true, attributeFilter: ["id"]});
      }
      if (next === player) return;
      chapters?.stop();
      chapters = undefined;
      mediaWatch?.abort();
      controls.disconnect();
      player = next;
      showingAd = undefined;
      lastButton = undefined;
      if (player) {
        chapters = watchSponsorChapters(player);
        sync();
      }
    }

    function onNavigation() {
      findPlayer([], true);
    }

    function onMediaLoad(event) {
      if (!player && event.target instanceof HTMLVideoElement) findPlayer();
    }

    document.addEventListener("click", rememberSelection, {capture: true, passive: true});
    document.addEventListener("yt-navigate-finish", onNavigation);
    document.addEventListener("loadstart", onMediaLoad, true);
    findPlayer();
    return () => {
      chapters?.stop();
      document.removeEventListener("click", rememberSelection, true);
      document.removeEventListener("yt-navigate-finish", onNavigation);
      document.removeEventListener("loadstart", onMediaLoad, true);
      discovery.disconnect();
      controls.disconnect();
      mediaWatch?.abort();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }

  function siteRules(host) {
    switch (videoSite.test(host) ? "youporn.com" : host) {
      case "youtube.com":
      case "www.youtube.com":
      case "m.youtube.com": {
        const ad = ":is(ytd-ad-slot-renderer, ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-display-ad-renderer, ytd-carousel-ad-renderer, " +
          "ytd-action-companion-ad-renderer, ytm-companion-ad-renderer, ytd-promoted-sparkles-web-renderer, " +
          "ytd-promoted-sparkles-text-search-renderer, ytd-search-pyv-renderer, ytd-promoted-video-renderer, ytd-compact-promoted-video-renderer, " +
          "ytd-video-masthead-ad-v3-renderer, ytd-player-legacy-desktop-watch-ads-renderer)";
        const card = ":is(ytd-rich-item-renderer, ytm-rich-item-renderer, ytd-item-section-renderer, " +
          "ytd-companion-slot-renderer, ytm-companion-slot, #shorts-inner-container > ytd-reel-video-renderer, " +
          "#player-ads, #masthead-ad):not([hidden])";
        const content = ":is(#content, #contents, ytd-reel-video-renderer > div.ytd-reel-video-renderer):not([hidden])";
        const inert = "script, style, template, [hidden]";
        const other = ":not(" + ad + ", " + inert + ")";
        // Flatten the grid cell and its content box only while their visible elements are ads.
        // Templates can stay mounted, and direct text remains in the layout.
        const direct = card + ":has(> " + ad + "):not(:has(> " + other + "))";
        const nested = card + ":has(> " + content + " > " + ad + "):not(:has(> :not(" +
          content + ", " + inert + "), > " + content + " > " + other + "))";
        const adPanel = '#secondary-inner > #panels > ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"]';
        const shoppingSticker = ":is(#movie_player, ytd-reel-video-renderer, ytm-reel-video-renderer) yt-overlay-product-sticker";
        return [ad, "#player-ads:empty", "#masthead-ad:empty", ".ytp-ad-overlay-container", adPanel, shoppingSticker]
          .join(", ") + collapseSlot +
          [direct, nested, nested + " > " + content].join(", ") + " { display: contents !important; }";
      }
      case "youporn.com": {
        const inventory = ':is(iframe[title="advertisement" i], div[id^="ts_ad_native_"], div[data-ad-zone], ' +
          'ins.adsbytrafficjunky, ins[data-spot-id][data-site-id], a[data-embeddedadsfallback][data-spot-id])';
        const embedded = "[" + inlineAd + "]";
        const inner = embedded + " > div:first-child";
        const ad = ":is(" + inventory + ", " + embedded + ")";
        const other = ":not(" + ad + ", script, template)";
        // Native tiles, side rails and footer reservations rotate their classes.
        // Flatten only shells with explicit ad children, preserving any direct text.
        const shell = ":is(div, aside):has(> " + ad + "):not(:has(> " + other + "))";
        const nestedShell = ":is(div, aside):has(> div:only-child > " + ad + "):not(:has(> div > " + other + "))";
        const adPanel = "aside:has(> a.ad-remove):not(:has(> :not(a.ad-remove, " + ad + ", script, template)))";
        const paidTab = "li.js_paidTab:has(> a.js_tracking-link)";
        const paidLink = "a:is(.js_tracking-link, .tabs_addon)";
        const paidShell = paidTab + ":not(:has(> :not(" + paidLink + ", script, template)))";
        const adWrapper = wrappers + ":has(> " + ad + ":only-child)";
        const rollPanel = "#videoWrapper > #pb_template:has(> #pb_block > #pb_content)";
        const rollBlock = rollPanel + " > #pb_block";
        // The player opens this layer on pause or at the end of playback.
        // Leave its visibility and resume handler under the player's control.
        return [inventory, inner + " > style:first-child + div", inner + " > .tj-inban-container",
          adPanel + " > a.ad-remove", paidTab + " > " + paidLink, rollBlock + " > #pb_content"].join(", ") + collapseSlot +
          [embedded, inner, shell, nestedShell, adPanel, paidShell, adWrapper].join(", ") + " { display: contents !important; }" +
          [rollPanel, rollBlock, rollBlock + " > #pb_top"].join(", ") +
          " { pointer-events: none !important; background: none !important; box-shadow: none !important; border-color: transparent !important; }" +
          rollBlock + " :is(#pb_close_button, .resume_button) { pointer-events: auto !important; }";
      }
      default:
        return "";
    }
  }

  function apply(settings, sourceURL, hostRules) {
    const parentOrigin = location.ancestorOrigins?.[0];
    const linkedInParent = linkedInOrigin.test(parentOrigin);
    const policy = globalThis.NetwardenPolicy;
    const active = settings.enabled && settings.cosmeticFiltering &&
      policy.evaluate(settings, sourceURL, sourceURL.href ?? sourceURL, hostRules).reason !== "allowlist" &&
      !(linkedInParent && policy.evaluate(settings, parentOrigin, parentOrigin, hostRules).reason === "allowlist");
    if (!active && !sheet) return;
    const installed = document.adoptedStyleSheets;
    if (active) {
      // Only browser-supplied origins can select LinkedIn's rules, including in srcdoc.
      const linkedIn = linkedInOrigin.test(globalThis.origin);
      const filterEmbedded = !linkedIn && linkedInParent;
      if (!sheet) {
        sheet = new CSSStyleSheet();
        let extra = siteRules(location.hostname);
        if (videoSite.test(location.hostname)) stopWatchingCreatives = watchInlineCreatives();
        if (youtubeSite.test(location.hostname) && window.top === window) stopWatchingCreatives = watchYouTubePlayer();
        if (linkedIn || filterEmbedded) {
          const ads = linkedInAds(linkedIn, linkedInParent);
          extra += linkedIn ? ads.local : ads.embedded;
          if (linkedIn && window.frameElement?.localName === "iframe") {
            stopWatchingFrame = watchProfileFrame(window.frameElement, ads.workCard);
          }
        }
        sheet.replaceSync(css + extra);
      }
      if (!installed.includes(sheet)) document.adoptedStyleSheets = [...installed, sheet];
    } else {
      stopWatchingFrame?.();
      stopWatchingFrame = undefined;
      stopWatchingCreatives?.();
      stopWatchingCreatives = undefined;
      document.adoptedStyleSheets = installed.filter(item => item !== sheet);
      sheet = undefined;
    }
  }

  globalThis.NetwardenCosmetic = Object.freeze({ apply });
})();
