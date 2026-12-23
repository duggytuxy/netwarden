(() => {
  "use strict";

  // The popup must query the same engine that owns this document's sheet.
  // Static injection and update recovery can overlap in one isolated world.
  if (globalThis[Symbol.for("NETwarden.content")]) return;

  // Only an exact ad endpoint or its query is a frame signature. An article
  // with an ad URL in a parameter, a lookalike hostname or a player must stay.
  const adFrames = ["securepubads.g.doubleclick.net/gampad/ads", "googleads.g.doubleclick.net/pagead/ads"]
    .flatMap(path => ["https://", "//"].flatMap(prefix => {
      const url = prefix + path;
      return ['iframe[src="' + url + '"]', 'iframe[src^="' + url + '?"]'];
    }));
  // A srcdoc document takes precedence over the frame URL.
  const frameEndpoint = ":is(" + adFrames.join(", ") + "):not([srcdoc])";
  const adFrame = 'iframe:is([id^="google_ads_iframe_"], [name^="google_ads_iframe_"], [id^="aswift_"]):not([srcdoc])';
  const providerSlots = [
    'ins[data-ad-client^="ca-pub-"][data-ad-status="unfilled"]',
    "ins[data-revive-zoneid][data-revive-id]", 'div[id^="yandex_rtb_R-A-"]',
    'div[data-ea-publisher]:is([data-ea-type="text"], [data-ea-type="image"], [data-ea-type="logo-large-v1"])',
    'amp-embed[type="adskeeper"][data-widget]:is([data-website], [data-publisher])'
  ].join(", ");
  // Match explicit ad inventory, including Ezoic's separate marker and space
  // reservation. Either node can arrive first or appear without its sibling.
  const inventory = [
    adFrame, "ins.adsbygoogle", 'ins[data-ad-client^="ca-pub-"][data-ad-slot]',
    "amp-ad", 'amp-embed:is([type="doubleclick"], [type="adsense"])',
    "div[data-google-query-id]", 'div[id^="div-gpt-ad-"]',
    'div[id^="google_ads_iframe_"][id$="__container__"]',
    ':is(span, div)[data-ez-ph-id]',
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
  const slots = inventory + ", " + providerSlots;
  const slot = ":is(" + slots + ")";
  // Reserved space must not take a recycled control or privacy prompt with it.
  // Keep relational guards outside "slots", which is also used inside :has().
  const interactive = ':is(button, input, select, textarea, form, video, audio, dialog, article, main, nav, ' +
    '[contenteditable], [role="alert"], [role="status"], [role="button"], [role="dialog"], [role="alertdialog"], [role="toolbar"], [aria-live])';
  function preserveContent(link = "a[href]", fastEmpty = false, grouped = false) {
    const targets = interactive + ", " + link + ", iframe:not(" + adFrame + ")";
    // Gecko can check one descendant query instead of three relative paths.
    const descendants = ":not(:has(" + (grouped ? ":is(" + targets + ")" : targets) + "))";
    // Empty slots have no descendants. Always check the role of the slot
    // itself and let the browser re-evaluate the guard on content changes.
    return ":not(" + interactive + ")" + (fastEmpty ? ":is(:empty," + descendants + ")" : descendants);
  }
  const noControls = preserveContent();
  const reserved = ":is(div[data-ad-slot], div[data-ad-unit], aside.ad-slot-container[data-ad-slot])";
  const guarded = ":is(" + providerSlots + ", " + reserved + ")";
  const neutral = ":not([role], [tabindex], [aria-label], [aria-labelledby], [aria-live], [hidden], [contenteditable])";
  const shell = ":is(div, span, amp-sticky-ad)" + wrappers + neutral;
  const adShell = shell + ":not(:empty):not(:has(> :not(" + slots + ", " + reserved + ", script, style, template)))";
  const placementClasses = ".ad-placeholder, .ad-placement, .google-auto-placed";
  const placement = "div:is(" + placementClasses + ")" + neutral;
  // Flatten at most one neutral wrapper around a confirmed placement.
  // Keep the text, original controls and any sibling link in the page flow.
  const inner = "div:only-child" + neutral;
  const singleSlot = ":is(" + placement + ", " + placement + " > " + inner + "):has(> " + slot + ":only-child)";
  const nested = placement + ":has(> " + inner + " > " + slot + ":only-child)";
  // Keep the large selector fragments shared until the browser parses the sheet.
  const flatten = ":is(" + adShell + ", " + singleSlot + ", " + nested + "):not(" + slot + ", " + reserved + ")";
  function wrapperRule(guard) {
    return flatten + guard + " { display: contents !important; }";
  }
  function slotRules(guard) {
    return frameEndpoint + ", " + inventory + ", " + shell + ":empty, " + guarded + guard + collapseSlot;
  }
  const commonSlots = slotRules(globalThis.NetwardenFirefox ? preserveContent(undefined, true, true) : noControls);
  // Avoid tracking :empty on unrelated divs and spans in live feeds.
  // Keep the full checks for placements and their direct inner wrapper.
  const wrapperTags = ":where(div,span,amp-sticky-ad)";
  const css = (globalThis.NetwardenFirefox ?
    wrapperTags + ":where(" + wrappers + ", " + placementClasses + ", :is(" + placementClasses + ") > div)" +
    wrapperRule(preserveContent(undefined, false, true)) : wrapperRule(noControls)) + commonSlots;
  let sheet;
  let sheetIndex = -1;
  let firstRule;
  let ruleCount = 0;
  let activeCss;
  let enhanced = false;
  let summaryIndex;
  let stopWatchingFrame;
  let stopWatchingSheet;
  let updatePending = globalThis[Symbol.for("NETwarden.update")] === true;
  let updateChecked = false;
  let awaitingPolicy = true;
  let policyReceived = false;
  let previewTimer;
  let stopWatchingCreatives;
  const videoSite = /(^|\.)you-?porn\.com$/;
  const youtubeSite = /^(?:(?:www|m)\.)?youtube\.com$/;
  const streamingSite = /^(?:(?:www\.)?(?:dailymotion\.com|vimeo\.com|twitch\.tv)|geo\.dailymotion\.com|player\.(?:vimeo\.com|twitch\.tv))$/;
  const dailymotionPlayerPath = /^\/player(?:\/[a-z\d]+)?\.html$/;
  const withoutPlayer = ':not(:has(video, audio, [data-a-target="video-player"], ' +
    'iframe:not([title="advertisement" i], [title="publicité" i], [id^="google_ads_iframe_"], [name^="google_ads_iframe_"])))';
  const inlineAd = "data-netwarden-inline-ad";

  const linkedInOrigin = /^https?:\/\/(?:[a-z0-9-]+\.)*linkedin\.com(?::[0-9]+)?$/i;
  const creative = '#ads-container[data-creative^="urn:li:sponsoredCreative:"]';
  const card = ".da-card-creative";
  const spotlightMeta = 'meta[name="adType"][content="spotlight-right-rail"]';
  const workRoot = 'main:is(#wwu-container, [data-testid="wwu-profile-and-company-container"])';
  const frameMarker = 'template[data-netwarden-profile-ad=""]';
  const webHint = "data-netwarden-web-slot";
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
    const spotlightCard = creative + ":has(" + card + ")";
    // A foreign document needs only its own passive rules. Keep the
    // profile selectors and observation state in the embedding document.
    if (!linkedIn) return {embedded: ":root:has(> head > " + spotlightMeta + ") " +
      spotlightCard + ", " + workCard + collapseSlot};
    const explicitFrame = 'iframe:is([title="advertisement" i], [title="publicité" i], [componentkey$="_ad"])';
    const blankFrame = 'iframe[src="about:blank" i]:only-of-type';
    const adFeedback = 'dialog input[type="radio"][name="reason"][value^="MemberDisinterestReason_"]';
    const feedbackFrame = explicitFrame + '[src="about:blank" i]:not([srcdoc], [sandbox]):only-of-type';
    const pairedFrame = feedbackFrame + ":has(~ " + adFeedback + ")";
    const frameWithFeedback = "div:not(:has(> :not(iframe, dialog))) > " + blankFrame + ":has(~ " + adFeedback + ")";
    // A foreign document cannot mark its iframe. Require both exact reasons
    // in the parent and leave labeled previews, mixed boxes and open dialogs alone.
    const webSource = ':is([src^="https://" i], [src^="http://" i])';
    const labeledWebFrame = explicitFrame + webSource + ":not([srcdoc], [sandbox]):only-of-type:has(~ " + adFeedback + ")";
    const webBase = "iframe:first-child:only-of-type:nth-last-child(-n+3)" + webSource + ":not([srcdoc], [sandbox])";
    const webFrame = webBase + ":not([title], [aria-label], [aria-labelledby])";
    const reason = 'input[type="radio"][name="reason"][value="MemberDisinterestReason_';
    const first = reason + 'ANNOYING_OR_NOT_INTERESTING"]';
    const second = reason + 'SEEN_TOO_OFTEN"]';
    // Keep sibling checks on the iframe. A separate set of relational
    // rules on every div makes unrelated edits in a busy feed expensive.
    const both = ":has(~ dialog " + first + "):has(~ dialog " + second + ")";
    const webSlot = "div > " + webFrame + ":not(:has(~ :not(dialog:not([open]))))" + both;
    const candidate = "div > " + webBase + ":not(:has(~ :not(dialog)))";
    const componentLabel = ':not([aria-label], [aria-labelledby])' +
      ':is(:not([title]), [title="advertisement" i], [title="publicité" i])';
    const componentFrame = webBase + componentLabel;
    const componentSlot = "div > " + componentFrame + ":not(:has(~ :not(dialog:not([open]))))" + both;
    const rail = ":is(.ad-banner, .ad-banner-container, .right-rail-ad-banner, [data-ad-banner])";
    const ad = ":is(" + trackedLink + ", " + explicitFrame + ")";
    // Neither a shared ad link nor a label alone identifies a paid post.
    // Recycled cards, quoted posts and open editors must remain usable.
    const post = ':is(div.feed-shared-update-v2, div[data-view-name="feed-full-update"])';
    const editors = ':is(form, textarea, [contenteditable], [role="textbox"], dialog[open], [role="dialog"])';
    const paidPost = ":is(" + post + ":has(" + badge + "):has(" + trackedLink + "), " +
      'main li[data-is-sponsored="true"], main div[componentkey*="urn:li:sponsoredContentV2:"])' +
      ":not(" + editors + ", " + editors + " *):not(:has(" + post + ", article, " + editors + "))";
    const markedFrame = "iframe:has(> " + frameMarker + ")";
    // Flatten only the reservation around an identified ad. Text siblings stay in flow.
    const shell = guard => ":is(div, aside, section)" + guard + ":has(> iframe:only-child > " + frameMarker + ", > " +
      explicitFrame + ":only-child, > " + creative + ":only-child " + card + ", > " +
      workRoot + ":only-child " + evidence + ")";
    // Both rail slots reserve space around an iframe and its closed feedback
    // dialogs. The lower slot adds a component and a spacing wrapper. Follow
    // only single-child paths so neighboring profile cards keep their layout.
    const component = 'div[componentkey^="auto-component-"]';
    const onlyDiv = "div:only-child > ";
    const paths = [
      ["div", "> "],
      ["div", "> " + onlyDiv],
      [component, "> " + onlyDiv + onlyDiv],
      ["div", "> " + component + ":only-child > " + onlyDiv + onlyDiv]
    ];
    // Share the ancestor traversal. Only a blank frame accepts the general
    // feedback prefix. A web reservation also needs the exact first option.
    const feedbackPath = ":is(" + blankFrame + ", " + webFrame + "[" + webHint +
      "]) ~ dialog :is(" + blankFrame + " ~ " + adFeedback + ", " + first + ")";
    const paidRail = rail + ":has(> " + ad + ":only-child)";
    const placements = spotlightCard + ", " + workCard + ", " + markedFrame + ", " + frameWithFeedback;
    function reservations(web, grouped = false, previous = false) {
      // On Gecko the frame must be the first and last non-dialog element.
      // Test [open] directly so opening feedback always triggers a restyle.
      // Keep other elements in flow even if a foreign tag is named iframe.
      const conflict = grouped && !previous ?
        ":is(dialog[open], iframe:not(:nth-child(1 of :where(:not(dialog))):where(:nth-last-child(1 of :not(dialog)))))" :
        ":not(iframe, dialog:not([open]))";
      // Build directly in cascade order without an intermediate array of rules.
      const feedback = web ? feedbackPath : blankFrame + " ~ " + adFeedback;
      let wrappers = "";
      for (const [wrapper, path] of paths) {
        if (wrappers) wrappers += ", ";
        wrappers += wrapper + ":has(" + path + explicitFrame + ":only-of-type, " + path +
          feedback + "):not(:has(" + path + conflict + "))";
      }
      if (!grouped) return shell("") + ", " + wrappers;
      // On Gecko, rule out unrelated feed edits before testing the four
      // reservation paths. Each guard is implied by every branch it gates.
      const guard = ":where(:has(> :only-child:is(iframe,[data-creative],main)))";
      return shell(guard) + ", :where(:has(iframe)):is(" + wrappers + ")";
    }
    const flatten = " { display: contents !important; }";
    const current = trackedLink + hide + paidPost + ", " + paidRail + ", " + explicitFrame + ", " + placements;
    let componentCss;
    function webShadow() {
      if (!componentCss) {
        // Keep the repeated selector fragments shared across the four paths.
        let text = componentSlot + collapseSlot, separator = "";
        for (const [wrapper, path] of paths) {
          text += separator + wrapper + ":has(" + path + componentFrame + " ~ dialog " + first + "):has(" + path + "dialog " + second +
            "):not(:has(" + path + ":not(iframe, dialog:not([open]))))";
          separator = ", ";
        }
        componentCss = text + flatten;
      }
      return componentCss;
    }
    profileAds = {
      workCard, paidPost, placement: paidRail + ", " + explicitFrame + ", " + placements + ", " + webSlot,
      webSlot, candidate,
      componentSlot, componentLabel,
      // Only a confirmed component gets these rules. Do not rely on an
      // attribute or the frame's contents to release a web reservation.
      webShadow,
      get hasComponentRules() { return componentCss !== undefined; },
      monitoredFrame: explicitFrame + ", " + webSlot, pairedFrame, feedbackFrame,
      nestedFrame: pairedFrame + ", " + labeledWebFrame + ", " + webSlot,
      shadow: () => pairedFrame + collapseSlot +
        ["", onlyDiv].map(path => "div:has(> " + path + feedbackFrame + " ~ " + adFeedback + ")" +
          ":not(:has(> " + path + ":not(iframe, dialog:not([open]))))").join(", ") +
        " { display: contents !important; }",
      // Discard the first mask after use. Recovery can rebuild it on demand.
      get preview() { return [paidPost, paidRail, spotlightCard, explicitFrame, commonSlots].join(", "); },
      // An inline display declaration can win the cascade. Collapse only
      // confirmed placements, keeping standalone links on the lighter rule.
      local: current + ", " + webSlot + collapseSlot + reservations(true, globalThis.NetwardenFirefox) + flatten,
      legacy: version => version === "ungrouped" || version === "0.2.11" ?
        current + ", " + webSlot + collapseSlot + reservations(true, version === "0.2.11", true) + flatten :
        ((version === "0.2.10" ? current :
        (version === "feed" ? paidPost + ", " : "") + ad + ", " + paidRail + hide +
        placements) + collapseSlot + reservations(false) + flatten)
        .replaceAll(frameMarker, "template[data-netwarden-profile-ad]")
    };
    return profileAds;
  }

  function soleContentElement(parent) {
    let element = null;
    for (const node of parent?.childNodes ?? []) {
      if (node instanceof Text && node.textContent.trim()) return null;
      if (!(node instanceof Element) ||
          Element.prototype.matches.call(node, "script, style, link, template")) continue;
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

  // Start at our own same-origin iframe. Its root can be open or closed.
  // No host lookup, page hook or component tree walk is needed.
  function watchShadowSlot(frame, ads, isLive) {
    if (window.parent !== window.top || frame.contentDocument !== document) return;
    const root = Node.prototype.getRootNode.call(frame);
    if (root === frame.ownerDocument || !(root instanceof window.parent.ShadowRoot)) return;
    return watchComponent(frame, root, window.parent, ads.pairedFrame, ads.shadow,
      "div > " + ads.feedbackFrame + ":first-child:nth-last-child(-n+3)",
      () => isLive?.() && frame.contentDocument === document);
  }

  function watchComponent(frame, root, owner, selector, rules, candidate, currentSlot, label) {
    let local, sizes, pending, stopped = false, repairedAt = -Infinity;
    let waiting, observedBox, home;
    function current() {
      return !stopped && currentSlot() && Node.prototype.getRootNode.call(frame) === root;
    }
    function install() {
      pending = undefined;
      if (!current() || !Element.prototype.matches.call(frame, selector)) return false;
      try {
        // A constructed sheet must belong to the root's document. Never
        // reuse a removed sheet or copy an unbounded page-controlled list.
        const current = root.adoptedStyleSheets;
        if (current.length >= 8 || current.includes(local)) return;
        const next = new owner.CSSStyleSheet();
        next.replaceSync(rules());
        root.adoptedStyleSheets = [...current, next];
        // A theme may later restore an earlier list, even after a site pause.
        const previous = local;
        local = next;
        if (previous) previous.disabled = true;
        // A second replacement can happen before the browser delivers
        // the zero size. Forget the last visible size after each repair.
        if (sizes) {
          sizes.disconnect();
          sizes.observe(frame);
        }
      } catch { /* The owner can navigate while the child is active. */ }
    }
    function repair() {
      if (stopped || pending !== undefined || root.adoptedStyleSheets.length >= 8 ||
          root.adoptedStyleSheets.includes(local)) return;
      pending = owner.setTimeout(() => {
        repairedAt = performance.now();
        install();
      }, Math.max(0, repairedAt + 250 - performance.now()));
    }
    function releaseBox() {
      waiting?.disconnect();
      observedBox = undefined;
    }
    function followFrame(box) {
      waiting ??= new MutationObserver(activate);
      releaseBox();
      if (box) {
        // A navigation or a move back to the slot need not change its size.
        waiting.observe(frame, {attributeFilter: ["title", "aria-label", "aria-labelledby",
          "src", "srcdoc", "sandbox", "componentkey"]});
        waiting.observe(box, {childList: true});
      } else {
        waiting.observe(frame, {attributeFilter: ["title", "aria-label", "aria-labelledby"]});
      }
    }
    function waitForEvidence() {
      const box = frame.parentElement;
      if (!current()) return false;
      if (!box) {
        // A same-origin frame can be a direct child of the shadow root.
        // Check the frame itself without observing the whole component.
        followFrame(root);
        return Element.prototype.matches.call(frame, selector);
      }
      if (home.deref() !== box) {
        // A state-preserving move may keep both the document and its size.
        // Never subscribe to the subtree of an unrelated destination.
        if (!Element.prototype.matches.call(frame, candidate) && !Element.prototype.matches.call(frame, selector)) {
          followFrame(box);
          return false;
        }
        home = new WeakRef(box);
      }
      if (box === observedBox) return true;
      waiting ??= new MutationObserver(activate);
      waiting.disconnect();
      observedBox = box;
      waiting.observe(observedBox, {subtree: true, childList: true, attributes: true,
        attributeFilter: ["type", "name", "value", "title", "componentkey", "aria-label", "aria-labelledby",
          "src", "srcdoc", "sandbox", "open"]});
      return true;
    }
    function activate() {
      if (stopped) return;
      if (!local && label && !Element.prototype.matches.call(frame, label)) {
        // A pending frame can move again while it is still a preview.
        // Drop the former box even when there is no resize or load event.
        followFrame();
        return;
      }
      if (!observedBox || observedBox !== frame.parentElement) {
        releaseBox();
        if (!waitForEvidence()) return;
      }
      if (local) return repair();
      if (install() !== false) {
        releaseBox();
        if (local) watchSize();
      }
    }
    function watchSize() {
      // Theme changes can also replace a component's adopted sheets. Only
      // wake when this exact slot reappears. Stay out of the resize loop.
      sizes = new owner.ResizeObserver(([entry]) => {
        if (stopped) return;
        if (!entry.contentRect.height) {
          releaseBox();
          return;
        }
        // A theme swap during a visible preview need not resize it. Watch
        // that box only while visible, then retire the observer on collapse.
        if (waitForEvidence()) repair();
      });
      sizes.observe(frame);
    }
    // A label alone can disqualify an ordinary preview. Follow its frame
    // through moves and inspect the current box only if the label changes.
    const preview = label && !Element.prototype.matches.call(frame, label);
    if (preview || install() === false) {
      if (!Element.prototype.matches.call(frame, candidate)) return;
      home = new WeakRef(frame.parentNode);
      if (preview) followFrame();
      else waitForEvidence();
    } else if (local) {
      home = new WeakRef(frame.parentNode);
      watchSize();
    }
    return () => {
      stopped = true;
      releaseBox();
      sizes?.disconnect();
      if (!local) return;
      try {
        if (pending !== undefined) owner.clearTimeout(pending);
        // A theme can repeat the same sheet or grow after installation.
        // Disable all references, then remove ours from a bounded list.
        local.disabled = true;
        const current = root.adoptedStyleSheets;
        if (current.length <= 8 && current.includes(local)) {
          root.adoptedStyleSheets = current.filter(item => item !== local);
        }
      } catch { /* The parent may already have navigated. */ }
    };
  }

  // A cross-origin child has no frameElement and its load event cannot
  // cross a shadow boundary. Inspect only the embedding page's side rails.
  function watchRailComponents(ads, live, signal) {
    const active = new WeakMap();
    const roots = new Set();
    const changes = new MutationObserver(queue);
    let loads, timer, due = Infinity, last = -Infinity, lastLoad = -Infinity;
    function prune() {
      for (const ref of roots) {
        const root = ref.deref();
        const slot = active.get(root);
        if (!signal.aborted && slot?.current()) continue;
        slot?.stop();
        active.delete(root);
        roots.delete(ref);
      }
    }
    const descendants = Element.prototype.getElementsByTagName;
    function findFrame(root, previous) {
      // Let the browser skip non-frame controls in small components.
      // Four branches of at most 16 elements fit the same discovery cap.
      const branches = root.children;
      let small = !branches[4];
      for (let i = 0; small && branches[i]; i++) small = !descendants.call(branches[i], "*")[15];
      const frames = small && root.querySelectorAll("iframe");
      // With a single HTML frame there is no sibling to rank. The watcher
      // checks its eligibility before observing or applying any styles.
      if (small && frames.length === 1 && frames[0] instanceof HTMLIFrameElement) return frames[0];
      if (small && !frames.length) return;
      return rankFrames(root, frames, previous);
    }
    function rankFrames(root, frames, previous) {
      if (previous && Element.prototype.matches.call(previous.frame, ads.componentSlot)) return previous.frame;
      const nodes = !frames && Document.prototype.createTreeWalker.call(document, root, NodeFilter.SHOW_ELEMENT);
      let frame, pending;
      for (let i = 0; i < 64; i++) {
        const node = frames ? frames[i] : nodes.nextNode();
        if (!node) break;
        if (!(node instanceof HTMLIFrameElement) || !Element.prototype.matches.call(node, ads.candidate)) continue;
        // A preview can precede a paid placement in the same component.
        if (Element.prototype.matches.call(node, ads.componentLabel)) {
          if (Element.prototype.matches.call(node, ads.componentSlot)) return node;
          pending ??= node;
        }
        frame ??= node;
      }
      return pending || frame;
    }
    function inspect(rail, host) {
      if (!(host instanceof HTMLElement) || host instanceof HTMLFormElement || !(host.localName.includes("-") ||
          Element.prototype.matches.call(host, "div:empty, section:empty, span:empty, aside:empty, div[componentkey]"))) return;
      let root;
      try { root = NetwardenBrowser.shadowRoot(host); } catch { return; }
      if (!root || !(root instanceof ShadowRoot) || root.host !== host || root.ownerDocument !== document) return;
      const previous = active.get(root);
      const frame = findFrame(root, previous);
      if (!frame || frame === previous?.frame) return;
      if (previous) {
        previous.stop();
        active.delete(root);
        roots.delete(previous.ref);
      }
      const current = () => Node.prototype.contains.call(document, rail) && Node.prototype.contains.call(rail, host) &&
        Node.prototype.getRootNode.call(frame) === root;
      const stop = watchComponent(frame, root, window, ads.componentSlot, ads.webShadow, ads.candidate,
        () => !signal.aborted && sheet && current(), ads.componentLabel);
      if (stop) {
        const ref = new WeakRef(root);
        active.set(root, {stop, current, frame, ref});
        roots.add(ref);
      }
    }
    function scan(resource) {
      timer = undefined;
      due = Infinity;
      prune();
      if (!live()) return;
      const body = Object.getOwnPropertyDescriptor(Document.prototype, "body").get.call(document);
      if (!body) return;
      lastLoad = performance.now();
      if (!resource) last = lastLoad;
      changes.disconnect();
      changes.observe(body, {childList: true});
      const rails = Document.prototype.getElementsByTagName.call(document, "aside");
      for (let i = 0; i < 3; i++) {
        const rail = rails[i] || (!i && Document.prototype.querySelector.call(document,
          '[role="complementary"], .scaffold-layout__aside, .right-rail-ad-banner'));
        if (!rail) break;
        changes.observe(rail, {childList: true, subtree: true});
        if (roots.size >= 8) continue;
        inspect(rail, rail);
        // Avoid creating JS wrappers for unrelated controls. Keep the
        // bounded traversal on larger rails, without asking for their size.
        const nodes = descendants.call(rail, "*");
        const hosts = nodes[63] ? nodes : Element.prototype.querySelectorAll.call(rail,
          ":not(a, input, button, label, form, iframe, img, h1, h2, h3, h4, h5, h6, dialog, fieldset)");
        for (let j = 0; j < 63 && roots.size < 8 && hosts[j]; j++) inspect(rail, hosts[j]);
      }
    }
    function queue(source) {
      // Rail changes take priority over a pending load check. A duplicate
      // load must not postpone the first mask of a newly inserted slot.
      const resource = source === true;
      const next = (resource ? lastLoad : last) + 100;
      if (next >= due || !live()) return;
      if (timer !== undefined) clearTimeout(timer);
      due = next;
      const wait = next - performance.now();
      if (wait > 0) timer = setTimeout(scan, wait, resource);
      else scan(resource);
    }
    // A component may attach late without resizing its host. Use only the
    // initiator type as a wake-up signal. Never read or retain resource URLs.
    if (typeof PerformanceObserver === "function") {
      loads = new PerformanceObserver(entries => {
        if (timer === undefined && entries.getEntries().some(entry => entry.initiatorType === "iframe")) queue(true);
      });
      loads.observe({type: "resource"});
    }
    signal.addEventListener("abort", () => {
      loads?.disconnect();
      changes.disconnect();
      if (timer !== undefined) clearTimeout(timer);
      prune();
    }, {once: true});
    return queue;
  }

  function watchProfileFrame(frame, ads, isLive) {
    // Each child owns its marker in the iframe's inert fallback content.
    const marker = Document.prototype.createElement.call(frame.ownerDocument, "template");
    marker.setAttribute("data-netwarden-profile-ad", "");
    let watched = [], stopShadow;
    // A blank wrapper may reserve an entire rail for one ad and its closed
    // feedback dialogs. A single unrelated element or text keeps it visible.
    function dedicatedSlot(box) {
      const inner = box.firstElementChild;
      if (!Element.prototype.matches.call(inner, ads.nestedFrame) ||
          box.children[1].open || box.children[2]?.open) return false;
      for (const node of box.childNodes) {
        if (node instanceof Text && node.textContent.trim()) return false;
      }
      return true;
    }
    const observer = new MutationObserver(sync);
    function sync() {
      const { head, documentElement, body } = document;
      const spotlight = Boolean(head?.querySelector(spotlightMeta));
      const outer = soleContentElement(body);
      const shell = outer?.localName === "div" ? outer : null;
      const main = shell ? soleContentElement(shell) : outer;
      const candidate = main?.localName === "main" && (main.matches(workRoot) || shell?.id === "react-root");
      const deep = spotlight || candidate;
      // Keep observing a text node that changes between empty and visible.
      // Only a single blank wrapper with two divs can take this path.
      const wrapper = window.parent === window.top && location.href === "about:blank" &&
        body?.childElementCount === 1 && body.firstElementChild.localName === "div" ? body.firstElementChild : null;
      const box = wrapper && wrapper.childElementCount === 1 &&
        wrapper.firstElementChild.localName === "div" ? wrapper.firstElementChild : null;
      // Check native types, since named form fields can mask DOM properties.
      // Never observe a mixed frame's ordinary content recursively.
      const nested = box?.firstElementChild instanceof HTMLIFrameElement && box.childElementCount <= 3 &&
        box.children[1] instanceof HTMLDialogElement &&
        (!box.children[2] || box.children[2] instanceof HTMLDialogElement);
      const targets = [documentElement, head, body, shell, main, deep, wrapper, box, nested];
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
          if (shell || wrapper) observer.observe(shell || wrapper, { childList: true, attributes: true, attributeFilter: ["id"] });
          if (main?.localName === "main") observer.observe(main, { attributes: true, attributeFilter: ["id", "data-testid"] });
          if (box && !nested) observer.observe(box, shallow);
        }
        if (nested) observer.observe(body, {
          childList: true, subtree: true, characterData: true, attributes: true,
          attributeFilter: ["src", "srcdoc", "sandbox", "title", "aria-label", "aria-labelledby",
            "componentkey", "open", "type", "name", "value"]
        });
        watched = targets;
      }
      const classic = spotlight && document.getElementById("ads-container");
      const confirmed = (classic && classic.matches(creative) && classic.querySelector(card) && ownsFrame(classic)) ||
        (candidate && main.matches(ads.workCard)) || (nested && main === box && dedicatedSlot(box));
      if (confirmed && frame.contentDocument === document) {
        if (marker.parentNode !== frame) frame.append(marker);
      } else {
        marker.remove();
      }
    }
    function start() {
      watched = [];
      stopShadow = watchShadowSlot(frame, ads, isLive);
      sync();
    }
    function pause() {
      observer.disconnect();
      marker.remove();
      stopShadow?.();
      stopShadow = undefined;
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

  // The renderer rotates the name of its nonstandard host. Never treat a
  // native media, form or layout element as a creative host.
  function creativeHost(host) {
    return host instanceof HTMLUnknownElement && /^[a-z][a-z0-9]{3,15}$/.test(host.localName);
  }

  // Image and video surfaces share a class made from the slot ID and timestamp.
  function inlineSurface(host) {
    const wrapper = host.firstElementChild;
    const style = wrapper?.firstElementChild;
    const surface = style?.nextElementSibling;
    const slot = host.parentElement;
    if (wrapper?.localName !== "div" || style?.localName !== "style" ||
        surface?.localName !== "div" || !slot?.id || !creativeHost(host)) return null;
    for (const name of surface.classList) {
      if (name.length === slot.id.length + 13 && name.startsWith(slot.id) &&
          /^\d{13}$/.test(name.slice(-13))) return surface;
    }
    return null;
  }

  // A previous isolated world may have disappeared while its sheet still
  // belongs to the page. The old context may have been retired before
  // its settings reply. Require a unique exact match across both templates.
  function previousSheet(installed, expected) {
    if (!installed.length || installed.length > 8) return;
    if (expected && (!expected.length || expected.length > 128)) return;
    // Most open documents already have the current sheet. Parse older
    // templates only when a plausible alternative actually needs comparison.
    // Keep these caches local to this one recovery in this one document.
    let match, previews, previous, prefixed, priorProfile;
    function parse(text) {
      const template = new CSSStyleSheet();
      template.replaceSync(text);
      return template.cssRules;
    }
    function suffix(version) {
      const tail = activeCss.slice(css.length);
      return (profileAds ? tail.replace(profileAds.local, () => profileAds.legacy(version)) : tail) +
        (enhanced ? enhancedRules() : "");
    }
    function legacy(full) {
      if (!globalThis.NetwardenFirefox) return [];
      const tail = full ? suffix() : "";
      return [noControls, preserveContent(undefined, true)].map(guard =>
        parse((full ? wrapperRule(noControls) : "") + slotRules(guard) + tail));
    }
    function matches(rules) {
      // Only serialize the first rule once, even on a large unrelated sheet.
      if (rules.length !== 1 && rules.length !== expected?.length) return false;
      if (rules[0].type !== 1) return false;
      const firstText = rules[0].cssText;
      function same(template) {
        if (rules.length !== template.length) return false;
        for (let i = 0; i < rules.length; i++) {
          if (rules[i].type !== template[i].type || (i ? rules[i].cssText : firstText) !== template[i].cssText) return false;
        }
        return true;
      }
      if (expected && same(expected)) return true;
      // Recognize the exact 0.2.10 layout and both earlier display-only
      // templates so that updates cannot leave a stale filter on a paused site.
      if (expected && profileAds && rules.length === expected.length && activeCss.includes(profileAds.local) &&
          (priorProfile ??= [...(globalThis.NetwardenFirefox ? [parse(css + suffix("0.2.11"))] : []),
            parse(css + suffix("ungrouped")), parse(css + suffix("0.2.10")), parse(css + suffix("feed")),
            parse(css + suffix())]).some(same)) return true;
      // The preceding Firefox build used a different wrapper prefix.
      // Compare the entire private template, including any site rules.
      if (globalThis.NetwardenFirefox && expected && rules.length === expected.length && firstText.startsWith(":where(")) {
        return same(prefixed ??= parse(wrapperTags + ":where(:not(:empty))" + wrapperRule(noControls) + commonSlots + suffix()));
      }
      // All previews and older unprefixed wrappers start with :is().
      if (!firstText.startsWith(":is(")) return false;
      if (rules.length === 1 && (previews ??= [parse(commonSlots), ...legacy(false),
        ...(linkedInOrigin.test(globalThis.origin) && window.top === window ? [parse(linkedInAds(true, false).preview)] : [])
      ]).some(same)) return true;
      return expected && rules.length === expected.length && (previous ??= legacy(true)).some(same);
    }
    try {
      for (const candidate of installed) {
        if (candidate === sheet || candidate.disabled || candidate.ownerNode || candidate.ownerRule ||
            candidate.href || candidate.title || candidate.media?.mediaText) continue;
        const rules = candidate.cssRules;
        if (!rules.length || rules.length > 128 || !matches(rules)) continue;
        if (match) return;
        match = candidate;
      }
    } catch { return; }
    return match;
  }

  // Only passive layout rules can run before the first settings reply.
  // Never start site observers, change event handling or trust a page marker.
  function preview() {
    if (!awaitingPolicy || updatePending || sheet || document.readyState !== "loading") return;
    try {
      sheet = new CSSStyleSheet();
      activeCss = linkedInOrigin.test(globalThis.origin) && window.top === window ?
        linkedInAds(true, false).preview : commonSlots;
      previewTimer = setTimeout(cancelPreview, 150);
      restoreSheet();
    } catch { cancelPreview(); }
  }

  function finishPreview() {
    awaitingPolicy = false;
    if (previewTimer === undefined) return false;
    clearTimeout(previewTimer);
    previewTimer = undefined;
    return true;
  }

  function cancelPreview() {
    if (!finishPreview()) return;
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(item => item !== sheet);
    sheet = undefined;
    firstRule = undefined;
    activeCss = undefined;
    profileAds = undefined;
    summaryIndex = undefined;
  }

  function recoverUpdate() {
    if (updateChecked) return;
    cancelPreview();
    if (!sheet) {
      updatePending = true;
      if (!policyReceived) return;
      updateChecked = true;
      // Even if cosmetics are now off, retire a stranded preview.
      const installed = document.adoptedStyleSheets;
      const previous = previousSheet(installed);
      if (previous) document.adoptedStyleSheets = installed.filter(item => item !== previous);
      return;
    }
    updateChecked = true;
    const installed = document.adoptedStyleSheets;
    if (installed.length < 2 || installed.length > 8 || !installed.includes(sheet)) return;
    // The page can already see the current sheet. Compare against a fresh,
    // private template so edits to a live sheet cannot select other styles.
    const reference = new CSSStyleSheet();
    reference.replaceSync(enhanced ? activeCss + enhancedRules() : activeCss);
    const previous = previousSheet(installed, reference.cssRules);
    if (previous) document.adoptedStyleSheets = installed.filter(item => item !== previous);
  }

  function sheetIntact() {
    const rules = sheet.cssRules;
    return !sheet.disabled && !sheet.media?.length && rules?.length === ruleCount && rules?.[0] === firstRule;
  }

  function restoreSheet(force = false) {
    if (!sheet) return;
    const installed = document.adoptedStyleSheets;
    // We normally append our sheet. Check its current slot in constant
    // time before searching a site that has reordered its adopted sheets.
    // Always rebuild detached sheets from the private rules before reuse.
    const last = installed.length - 1;
    if (last < 0) sheetIndex = -1;
    else if (installed[last] === sheet) sheetIndex = last;
    else if (sheetIndex < 0 || installed[sheetIndex] !== sheet) sheetIndex = installed.indexOf(sheet);
    const missing = sheetIndex < 0;
    // A framework may reuse our sheet with a nonempty replacement. Check
    // identity and size without serializing any page-controlled CSS.
    if (force || missing || !sheetIntact()) {
      if (sheet.media?.length) sheet.media.mediaText = "";
      sheet.replaceSync(enhanced ? activeCss + enhancedRules() : activeCss);
      ruleCount = sheet.cssRules?.length;
      firstRule = sheet.cssRules?.[0];
      sheet.disabled = false;
      if (missing) {
        const previous = updatePending && !updateChecked && previousSheet(installed, sheet.cssRules);
        if (updatePending) updateChecked = true;
        sheetIndex = previous ? installed.indexOf(previous) : installed.length;
        document.adoptedStyleSheets = previous ?
          installed.map(item => item === previous ? sheet : item) : [...installed, sheet];
      }
    }
  }

  function watchInlineCreatives(isLive) {
    const marked = "[" + inlineAd + "]";
    const slots = new WeakSet();
    const reservation = "ins.adsbytrafficjunky, ins[data-spot-id][data-site-id]";
    const notice = "div#adblock_tooltip, div.warning_block";
    const targets = new Map();
    const parent = Object.getOwnPropertyDescriptor(Node.prototype, "parentElement").get;
    let frame, repairFrame;
    // Changes to adoptedStyleSheets do not produce DOM mutations. Watch
    // known boxes for a return to layout, even before playback or scrolling.
    const sizes = typeof ResizeObserver !== "function" ? undefined : new ResizeObserver(entries => {
      if (document.hidden || repairFrame !== undefined || !isLive()) return;
      if (!entries.some(entry => targets.has(entry.target) && entry.contentRect.height > 0)) return;
      // Do not change box sizes in the resize delivery loop.
      repairFrame = requestAnimationFrame(() => {
        repairFrame = undefined;
        if (!document.hidden && isLive()) restoreSheet();
      });
    });
    function track(node, anchor = node) {
      // Reserve two places for the notice even when a rail has many ads.
      if (!sizes || targets.has(node) || targets.size >= (node === anchor ? 32 : 30)) return;
      targets.set(node, anchor);
      sizes.observe(node);
    }
    function prune() {
      for (const [node, anchor] of targets) {
        // A connected slot can outlive its reservation.
        if (node.isConnected && node.ownerDocument === document &&
            (node === anchor ? node.matches(notice) : anchor.localName === "ins" ?
              anchor.parentElement === node && anchor.matches(reservation) : inlineSurface(anchor) === node)) continue;
        sizes.unobserve(node);
        targets.delete(node);
      }
    }
    function transition(event) {
      if (!event.isTrusted || frame !== undefined || (event.type === "pageshow" && !event.persisted)) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        discoverSlots();
      });
    }
    function check(host) {
      if (!creativeHost(host) || host.ownerDocument !== document) return;
      const surface = host.isConnected ? inlineSurface(host) : null;
      if (surface) track(surface, host);
      host.toggleAttribute(inlineAd, Boolean(surface));
      const video = surface?.firstElementChild;
      if (video?.localName === "video" && !video.paused) video.pause();
    }
    const observer = new MutationObserver(records => {
      if (!isLive()) return;
      const renamedSlots = new Set();
      const changedHosts = new Set();
      for (const {target, type, addedNodes, removedNodes} of records) {
        if (slots.has(target)) {
          // All sibling signatures depend on the slot ID. Inserting or removing
          // a sibling only changes the ancestry of that sibling.
          if (type === "attributes") renamedSlots.add(target);
          for (const node of addedNodes) {
            if (creativeHost(node) && node.parentElement === target) {
              observeHost(node);
              changedHosts.add(node);
            }
          }
          for (const node of removedNodes) {
            if (creativeHost(node) && node.hasAttribute(inlineAd)) changedHosts.add(node);
          }
        } else {
          // Only the host, wrapper and surface affect the signature.
          // Named form controls must not redirect the parent walk.
          let host = target;
          for (let depth = 0; host && depth < 3; depth++) {
            const container = parent.call(host);
            if (slots.has(container)) {
              changedHosts.add(host);
              break;
            }
            host = container;
          }
        }
      }
      for (const slot of renamedSlots) for (const host of slot.children) changedHosts.add(host);
      if (changedHosts.size) restoreSheet();
      for (const host of changedHosts) check(host);
    });
    function observeSlot(slot) {
      if (!slot || slot instanceof HTMLFormElement || slots.has(slot)) return;
      slots.add(slot);
      observer.observe(slot, {childList: true, attributes: true, attributeFilter: ["id"]});
    }
    function observeHost(host) {
      observer.observe(host, {subtree: true, childList: true, attributes: true, attributeFilter: ["class"]});
    }
    function discover(style) {
      if (style.localName !== "style" || !style.isConnected || style.ownerDocument !== document) return;
      const wrapper = style.parentElement;
      const host = wrapper?.parentElement;
      const slot = host?.parentElement;
      if (!slot || slot instanceof HTMLFormElement || !creativeHost(host) ||
          wrapper.localName !== "div" || wrapper.firstElementChild !== style || host.firstElementChild !== wrapper) return;
      // The slot ID and creative class may be assigned after the sheet loads.
      // Watch only this host and the slot's immediate children and ID.
      observeSlot(slot);
      observeHost(host);
      check(host);
    }
    function inspect(node) {
      if (node.localName === "style") return discover(node);
      if (node.localName === "ins" && node.matches(reservation)) {
        const slot = node.parentElement;
        if (slot?.localName === "div" || slot?.localName === "aside") {
          observeSlot(slot);
          track(slot, node);
        }
      } else if (node.localName === "div" && node.matches(notice)) {
        track(node);
      }
    }
    // A late route render can introduce an entire new rail without any
    // stylesheet load event. Restrict work to added elements on this site.
    const additions = new MutationObserver(records => {
      if (!isLive()) return;
      let checked = false;
      const limit = 192;
      // Retire old anchors before inspecting the newest batch of replacements.
      if (records.length > limit || records.some(record => record.removedNodes.length)) prune();
      let budget = limit;
      for (let i = records.length - 1; i >= 0 && budget > 0; i--) {
        const nodes = records[i].addedNodes;
        if (!nodes.length) budget--;
        for (let j = nodes.length - 1; j >= 0 && budget > 0; j--) {
          const root = nodes[j];
          budget--;
          if (root.nodeType !== Node.ELEMENT_NODE || !root.isConnected || root.ownerDocument !== document) continue;
          if (!checked) {
            restoreSheet();
            checked = true;
          }
          inspect(root);
          if (!root.childElementCount) continue;
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
          for (let node; budget > 0 && (node = walker.nextNode()); budget--) inspect(node);
        }
      }
    });
    function discoverSlots() {
      if (!isLive()) return;
      restoreSheet();
      prune();
      // Some engines omit the inline sheet event. Observe only known
      // reservations so an asynchronous replacement can still be recognized.
      for (const marker of document.querySelectorAll(reservation + ", " + notice)) inspect(marker);
      for (const style of document.querySelectorAll("div > style:first-child")) discover(style);
      if (document.readyState !== "loading") additions.observe(document, {subtree: true, childList: true});
    }
    function styleEvent(event) {
      if (event.target.localName === "style" && isLive()) discover(event.target);
    }
    function stopPlayback(event) {
      const video = event.target;
      if (video.localName !== "video" || !isLive()) return;
      if (event.isTrusted) restoreSheet();
      const surface = video.parentElement;
      const host = surface?.parentElement?.parentElement;
      if (host && inlineSurface(host) === surface) {
        discover(surface.previousElementSibling);
        if (!video.paused) video.pause();
      }
    }
    // Chromium reports inline sheets in newly connected subtrees, including
    // an error event for a sheet rejected by the page's content security policy.
    document.addEventListener("load", styleEvent, true);
    document.addEventListener("error", styleEvent, true);
    document.addEventListener("play", stopPlayback, true);
    const navigation = window.navigation;
    if (navigation) navigation.addEventListener("navigatesuccess", transition);
    else window.addEventListener("popstate", transition);
    window.addEventListener("pageshow", transition);
    discoverSlots();
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", discoverSlots, {once: true});
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (repairFrame !== undefined) cancelAnimationFrame(repairFrame);
      sizes?.disconnect();
      targets.clear();
      additions.disconnect();
      navigation?.removeEventListener("navigatesuccess", transition);
      window.removeEventListener("popstate", transition);
      window.removeEventListener("pageshow", transition);
      document.removeEventListener("DOMContentLoaded", discoverSlots);
      observer.disconnect();
      document.removeEventListener("load", styleEvent, true);
      document.removeEventListener("error", styleEvent, true);
      document.removeEventListener("play", stopPlayback, true);
      for (const host of document.querySelectorAll(marked)) Element.prototype.removeAttribute.call(host, inlineAd);
    };
  }

  function clockSeconds(text) {
    const match = /^(?:(\d+):)?(\d{1,2}):([0-5]\d)$/.exec(text?.trim());
    return match ? Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) : NaN;
  }

  function watchId(link) {
    return link.origin === location.origin && link.pathname === "/watch" && new URLSearchParams(link.search).get("v");
  }

  const sponsorLabel = /^(?:sponsors?|sponsorship|sponsored segment|sponsored message|paid promotion|paid partnership|publicité|segment sponsorisé|partenariat rémunéré|partenariat commercial|pubblicità|segmento sponsorizzato|publicidad|segmento patrocinado)$/i;
  const sponsorCredit = /^(?:sponsored by|sponsorisée? par|sponsorizzat[oa] da|patrocinad[oa] por) \S/i;

  function isSponsorChapter(title) {
    if (typeof title !== "string") return false;
    const label = title.normalize("NFC").split(/[:|]|\s+-\s+/, 1)[0].trim().replace(/\s+/g, " ");
    return sponsorLabel.test(label) || sponsorCredit.test(label);
  }

  function recordedVideoRoute(host) {
    const path = location.pathname;
    if (host === "player.vimeo.com") return /^\/video\/\d+\/?$/.test(path);
    if (host.endsWith("vimeo.com")) return /^\/\d+(?:\/[a-z\d]+)?\/?$/i.test(path);
    if (host === "player.twitch.tv") {
      const params = new URLSearchParams(location.search);
      return !params.has("channel") && /^v?\d+$/.test(params.get("video"));
    }
    if (host.endsWith("twitch.tv")) return /^\/videos\/\d+\/?$/.test(path);
    if (host === "geo.dailymotion.com") {
      return dailymotionPlayerPath.test(path) && /^[a-z\d]+$/i.test(new URLSearchParams(location.search).get("video") || "");
    }
    return /^\/(?:embed\/)?video\/[a-z\d]+(?:_[^/]*)?\/?$/i.test(path);
  }

  function watchNativeChapters(host) {
    const skipped = new WeakSet();
    function check({isTrusted, target: video}) {
      if (!isTrusted || !(video instanceof HTMLVideoElement) || !video.textTracks.length ||
          video.paused || video.seeking || video.ended || !Number.isFinite(video.duration)) return;
      let cue;
      for (const track of video.textTracks) {
        if (track.kind !== "chapters" || !track.activeCues?.length) continue;
        if (cue || track.activeCues.length !== 1) return;
        cue = track.activeCues[0];
      }
      if (!cue || skipped.has(cue) || typeof cue.text !== "string" || cue.text.length > 512 ||
          !isSponsorChapter(cue.text) || !recordedVideoRoute(host)) return;
      // Only a bounded chapter in an available recording can move its playhead.
      // Live DVR windows slide and may report a finite duration.
      const now = video.currentTime;
      const end = cue.endTime;
      const ranges = video.seekable;
      if (!(cue.startTime >= 0 && cue.startTime <= now && now < end && end < video.duration) ||
          !ranges.length || ranges.start(0) > 0.1) return;
      const chapters = cue.track.cues;
      if (!chapters || chapters.length > 512) return;
      const index = Array.prototype.indexOf.call(chapters, cue);
      const next = index >= 0 && chapters[index + 1];
      if (!next || Math.abs(next.startTime - end) > 0.05 || !(next.endTime > next.startTime)) return;
      for (let i = 0; i < ranges.length; i++) {
        if (ranges.start(i) <= now && ranges.end(i) >= end) {
          skipped.add(cue);
          video.currentTime = end;
          break;
        }
      }
    }
    // Native media events cover newly attached tracks and replacement players.
    // No page observer, polling, track activation or additional requests are needed.
    document.addEventListener("timeupdate", check, true);
    return () => document.removeEventListener("timeupdate", check, true);
  }

  // A page can reuse a player class on a form control, link or command button.
  function directSkipButton(button) {
    return button instanceof HTMLButtonElement && button.ownerDocument === document &&
      !button.form && !button.closest("a, form, [role=link i]") &&
      !button.matches("[form], [formaction], [href], [data-href], [data-url], [command], [commandfor], [popovertarget]");
  }

  function visibleSkipButton(button) {
    if (button.matches(":disabled") || button.closest("[hidden], [inert], [aria-hidden=true i], [aria-disabled=true i]") ||
        !button.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) return false;
    const rect = button.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 &&
      button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }

  function watchDailymotionSkip() {
    const selector = 'button.ad_button.ad_button_skip[data-testid="ad-button"]:enabled';
    const clicked = new WeakSet();
    const pending = new Set();
    let player, frame;
    function trySkip() {
      frame = undefined;
      // Prune replaced controls even while a single-page route retains an inactive player.
      const active = dailymotionPlayerPath.test(location.pathname) && player?.isConnected &&
        player.matches("main > .player") && player.querySelector(":scope > .video_view > video#video");
      for (const button of pending) {
        if (!player.contains(button) || !button.matches(selector) || !directSkipButton(button)) {
          pending.delete(button);
          continue;
        }
        if (!active || !visibleSkipButton(button)) continue;
        pending.delete(button);
        clicked.add(button);
        button.click();
        break;
      }
    }
    function schedule() {
      if (pending.size && frame === undefined) frame = requestAnimationFrame(trySkip);
    }
    function discover(node) {
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.matches(selector) && !clicked.has(node)) pending.add(node);
      for (const button of node.querySelectorAll(selector)) {
        if (!clicked.has(button)) pending.add(button);
      }
    }
    const observer = new MutationObserver(records => {
      for (const {type, target, addedNodes} of records) {
        if (type === "attributes") {
          if (target.localName === "button") discover(target);
        } else for (const node of addedNodes) discover(node);
      }
      schedule();
    });
    function bind() {
      const next = document.querySelector("main > .player");
      if (player === next) return;
      player?.removeEventListener("timeupdate", schedule, true);
      observer.disconnect();
      pending.clear();
      player = next;
      if (!player) return;
      observer.observe(player, {childList: true, subtree: true, attributes: true,
        attributeFilter: ["class", "data-testid", "disabled"]});
      player.addEventListener("timeupdate", schedule, true);
      discover(player);
      schedule();
    }
    // The embed mounts after document_start and may replace the player for a new video.
    document.addEventListener("DOMContentLoaded", bind);
    document.addEventListener("loadstart", bind, true);
    bind();
    return () => {
      observer.disconnect();
      player?.removeEventListener("timeupdate", schedule, true);
      document.removeEventListener("DOMContentLoaded", bind);
      document.removeEventListener("loadstart", bind, true);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }

  // Use only chapters the creator explicitly timestamped in this episode's description.
  function watchSponsorChapters(player) {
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
        if (isSponsorChapter(chapter.title)) {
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
        if (!directSkipButton(button) || !visibleSkipButton(button)) continue;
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

  function readerAds() {
    // Reader controls and recommendations also use sticky wrappers. Only a
    // dedicated ad header or a promoted inter-page card identifies a placement.
    const header = '[data-e2e^="dismissible-ad-header-"]';
    const controls = ':is(.outer_page, video, audio, form, input, dialog, [role="dialog"], [role="alertdialog"], ' +
      '[role="toolbar"], [data-e2e="doc-reader-toolbar"], [data-e2e="recommender-list"])';
    const keepControls = ":not(" + controls + "):not(:has(" + controls +
      ', :is(button, [role="button"]):not(' + header + ' *)))';
    const portal = "#document_container .outer_page_container > .between_page_portal_root";
    const promotion = 'a[data-google-interstitial][data-google-vignette][href*="/oauth/signup"]';
    const between = portal + keepControls + ":has(" + header + ", " + slot + ", " + promotion + ")";
    // Do not collapse a sticky wrapper shared with document links or a consent dialog.
    const adOnly = keepControls + ":not(:has(a[href]:not(" + header + " a), main, nav, article))";
    // Check the direct child before walking the candidate's descendants.
    const bottom = 'div[class]:has(> [data-e2e="dismissible-ad-header-scribd_adhesion"])' + adOnly;
    const rail = "#sidebar > div" + adOnly + ":has(> div:only-child > " + header + ")";
    const inline = "#sidebar > div > div" + adOnly + ":has(> " + header + ")";
    return [between, bottom, rail, inline].join(", ") + collapseSlot;
  }

  function detectionNotice(host) {
    // Hide only dismissible notices. Never click a control, unlock the page
    // or change an access, consent or security prompt.
    const boundary = ':is(form, dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"], ' +
      '[role="alert"], [role="status"], [role="toolbar"], [aria-live], [inert], [data-consent], ' +
      '[data-paywall], [data-netwarden-notice], [contenteditable])';
    const guard = ":not(" + boundary + ", " + boundary + " *):not(:has(" + boundary +
      ', input, select, textarea, iframe, video, audio, main, nav, article, summary, [role="link"]))';
    const message = "#adblock_detected_message:first-child";
    const offer = 'a[href$="?type=AdBlock" i]';
    const support = 'a[href$="/support/tickets/new"]';
    const available = ':not([hidden], :disabled, [aria-disabled="true"], [aria-hidden="true"])';
    const notice = (container, path) => container + ":has(> " + path + message + " > .detected-message-header)" +
      ":has(> " + path + message + " + #adblock_close_button:last-child" + available + ")" + guard +
      ':not(:has(:is(button, [role="button"]):not(#adblock_close_button), a[href]:not(' + offer + ', ' + support + ')))' +
      (videoSite.test(host) ? "" : ":has(> " + path + message + " > " + offer + " + " + support + ")");
    const close = ':is(.adblock-close, [data-dismiss="adblock"])' + available;
    const banner = ':is(div, aside):is(#adblock-notice, .adblock-banner, [data-adblock-notice])' +
      ':has(> :is(.adblock-message, [data-adblock-message])):has(> ' + close + ")" + guard +
      ':not(:has(a[href], :is(button, [role="button"]):not(' + close + ")))";
    const standard = [notice("div.warning_block", ""), notice("div#adblock_tooltip", "div.warning_block:only-child > "), banner]
      .join(", ") + collapseSlot;
    if (!videoSite.test(host)) return standard;

    // A rebuilt header may add inert siblings and force both boxes open.
    // Match the repaired link pair and a usable close control. Keep the
    // enclosing header, player and any unrelated or interactive siblings.
    const tooltip = "header.site-header > div#adblock_tooltip";
    const box = "div.warning_block";
    const children = ":is(#adblock_detected_message, #adblock_close_button)";
    const specific = path => ":has(> " + path + "#adblock_detected_message > .detected-message-header)" +
      ":has(> " + path + "#adblock_detected_message > " + offer + " + " + support + ")" +
      ":has(> " + path + "#adblock_close_button" + available + ")" + guard +
      ":not(:has(> " + path + ":not(" + children + ", script, template, style)))" +
      ':not(:has(:is(button, [role="button"]):not(#adblock_close_button), a[href]:not(' + offer + ', ' + support + ')))';
    const inner = tooltip + " > " + box + specific("");
    const outer = tooltip + specific(box + ":only-child > ");
    return standard + [outer, inner, inner + " > " + children].join(", ") + collapseSlot +
      [outer, inner].join(", ") + " { max-height: 0 !important; max-width: 0 !important; }";
  }

  // Publisher reservations use separate labels and empty containers even
  // when the network request was blocked. Do not select by "sticky" or size.
  function publisherSlots(host) {
    switch (host) {
      case "www.lemonde.fr":
        return ".ds-ad-slot-ctn:has(> .dfp-slot.ds-ad-slot[data-format])";
      case "www.lefigaro.fr":
        return ".fig-ad-content[data-format]:has(> .fig-ad-content__ad-placeholder-content, > [data-figtag])";
      case "www.7sur7.be":
        return ".advertising-container-top:has(> div:only-child > .dfp-space > .dfp[data-advert-orig-id])";
      case "www.clubic.com":
        return ".ad-container:has(> .ad-content[data-slot]:only-child > [data-optidigital-slot])";
      case "www.theverge.com":
        return ".m-ad.m-ad__dynamic_ad_unit[data-concert-ads-name]";
      case "www.theguardian.com":
        return ":is(.top-banner-ad-container, .top-fronts-banner-ad-container):has(> aside.ad-slot-container[data-ad-slot]:only-child)";
      case "www.marmiton.org":
        return ".adslot__container:has(> .adslot__content[data-ad])";
      case "www.allocine.fr":
        return ":is(#dfp-masthead.ad-masthead.ad-item:empty, .main-banner:has(> #dfp-masthead.ad-masthead.ad-item:only-child:empty))";
      case "global.techradar.com":
      case "www.techradar.com":
        return ".widget-ads[data-widget-type]:has(> [data-ads-type])";
      default:
        return "";
    }
  }

  // A theme or route change can replace the adopted sheet list. Repair
  // only our own sheet at transition boundaries, without scanning the DOM.
  function watchSheetTransitions(isLive) {
    const controller = new AbortController();
    const options = {signal: controller.signal};
    let settleRoute;
    function check(event) {
      if (!event.isTrusted || document.hidden || !isLive()) return;
      restoreSheet();
      if (event.type === "navigatesuccess" || event.type === "popstate" || event.type === "visibilitychange") {
        settleRoute?.();
      }
    }
    window.addEventListener("load", check, options);
    document.addEventListener("visibilitychange", check, options);
    // A delayed placement can arrive well after load. Avoid per-frame work.
    document.addEventListener("scrollend", check, options);
    if (window.navigation) window.navigation.addEventListener("navigatesuccess", check, options);
    else window.addEventListener("popstate", check, options);
    // A late LinkedIn theme swap can drop the sheet without any DOM event.
    // Observe layout changes, including a known placement inside a fixed
    // height feed. Never watch the entire subtree or poll the document.
    let sizes, parents, frame, pending, settled;
    if (linkedInOrigin.test(globalThis.origin) && typeof ResizeObserver === "function") {
      let repairedAt = -Infinity;
      let tracked = [], rebind = false, pendingFrame, lastFrame;
      // Form controls may be named after DOM properties.
      const parentOf = Object.getOwnPropertyDescriptor(Node.prototype, "parentElement").get;
      const live = () => !controller.signal.aborted && !document.hidden && sheet && isLive();
      const checkComponents = watchRailComponents(profileAds, live, controller.signal);
      const connected = node => Node.prototype.contains.call(document, node);
      const placement = node => Element.prototype.matches.call(node, profileAds.monitoredFrame);
      // A hint only releases reserved space. The iframe itself always
      // requires both feedback values in CSS, even for a forged hint.
      const slots = new WeakMap();
      const targets = new Set();
      function pruneSlots(all = false) {
        for (const ref of targets) {
          const node = ref.deref();
          const slot = slots.get(node);
          if (!all && slot && connected(node) && parentOf.call(node) === slot.box) continue;
          if (slot) {
            slot.observer.disconnect();
            slot.release();
            slots.delete(node);
          }
          targets.delete(ref);
        }
      }
      controller.signal.addEventListener("abort", () => pruneSlots(true), {once: true});
      function watchSlot(target) {
        if (slots.has(target) || !Element.prototype.matches.call(target, profileAds.candidate)) return;
        if (targets.size >= 16) pruneSlots();
        if (targets.size >= 16) return;
        const box = parentOf.call(target);
        let owned = false;
        function release() {
          if (owned && target.getAttribute(webHint) === "") target.removeAttribute(webHint);
          owned = false;
        }
        const observer = new MutationObserver(sync);
        function sync() {
          if (parentOf.call(target) !== box || !connected(target)) {
            pruneSlots();
            return;
          }
          if (!isLive() || !Element.prototype.matches.call(target, profileAds.webSlot)) release();
          else if (!target.hasAttribute(webHint)) {
            target.setAttribute(webHint, "");
            owned = true;
          }
        }
        slots.set(target, {box, observer, release});
        targets.add(new WeakRef(target));
        observer.observe(box, {subtree: true, childList: true, attributes: true,
          attributeFilter: ["src", "srcdoc", "sandbox", "title", "aria-label", "aria-labelledby",
            "open", "type", "name", "value"]});
        sync();
      }
      function schedule() {
        pending = undefined;
        if (!live()) return;
        frame = requestAnimationFrame(now => {
          frame = undefined;
          if (!live()) return;
          repairedAt = now;
          if (rebind || pendingFrame) observe(rebind);
          restoreSheet();
        });
      }
      function queueRepair() {
        if (pending !== undefined || frame !== undefined || !live()) return;
        if (!rebind && !pendingFrame && document.adoptedStyleSheets[sheetIndex] === sheet && sheetIntact()) return;
        // A second theme replacement inside the cooldown still needs repair.
        const wait = repairedAt + 250 - performance.now();
        if (wait > 0) pending = setTimeout(schedule, wait);
        else schedule();
      }
      sizes = new ResizeObserver(queueRepair);
      // A late slot in a fixed-height feed can load after the settling pass.
      // Keep just the latest candidate until the next bounded layout check.
      document.addEventListener("load", event => {
        const target = event.target;
        if (!event.isTrusted || !(target instanceof HTMLIFrameElement)) return;
        watchSlot(target);
        if (!placement(target)) return;
        if (!tracked.includes(target)) pendingFrame = new WeakRef(target);
        queueRepair();
      }, {...options, capture: true});
      // A collapsed target can be detached without changing its size.
      // Watch direct child changes on at most three bounded ancestor paths.
      parents = new MutationObserver(() => {
        if (!tracked.some(node => node && !connected(node))) return;
        // A hidden tab may stay suspended for hours. Release a detached
        // feed immediately and let visibilitychange rebind it on return.
        tracked = [];
        parents.disconnect();
        sizes.disconnect();
        rebind = true;
        if (!live()) return;
        queueRepair();
        settle();
      });
      function observe(rescan = true) {
        const candidate = pendingFrame?.deref();
        // A transient frame must not displace a slot still on the page.
        const valid = candidate && connected(candidate) && placement(candidate);
        if (valid) lastFrame = pendingFrame;
        pendingFrame = undefined;
        if (!rescan && !valid) return;
        rebind = false;
        sizes.disconnect();
        parents.disconnect();
        if (document.documentElement) sizes.observe(document.documentElement);
        // An iframe load does not require querying the entire feed again.
        if (rescan) {
          checkComponents();
          pruneSlots();
          const frames = Document.prototype.getElementsByTagName.call(document, "iframe");
          for (let i = 0; i < 32 && frames[i]; i++) watchSlot(frames[i]);
          tracked = [
            Document.prototype.querySelector.call(document, profileAds.placement),
            Document.prototype.querySelector.call(document, profileAds.paidPost)
          ];
        }
        // A post can be recycled while the late frame remains in place.
        // Revalidate the weak reference after releasing detached targets.
        const latest = lastFrame?.deref();
        if (latest && latest !== tracked[0] && connected(latest) && placement(latest)) tracked[2] = latest;
        else lastFrame = undefined;
        for (const target of tracked) {
          if (!target) continue;
          sizes.observe(target);
          let parent = parentOf.call(target);
          for (let depth = 0; parent && depth < 12; depth++, parent = parentOf.call(parent)) {
            parents.observe(parent, {childList: true});
          }
        }
      }
      function settle() {
        if (settled !== undefined) return;
        // A fixed-height feed can recycle both placements during hydration.
        // Rebind once, even if no layout change reached the observer.
        settled = setTimeout(() => {
          settled = undefined;
          if (!live()) return;
          observe();
          restoreSheet();
        }, 1000);
      }
      function start() {
        observe();
        settle();
      }
      settleRoute = settle;
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start, {...options, once: true});
      } else start();
    }
    return () => {
      controller.abort();
      sizes?.disconnect();
      parents?.disconnect();
      if (settled !== undefined) clearTimeout(settled);
      if (pending !== undefined) clearTimeout(pending);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }

  function tvGuideAds() {
    // The editorial video player also carries data-ads-core. Require a
    // placement inside a dedicated box and keep recycled controls visible.
    const marker = ":is(.ads-placeholder > .ads-text, .ads-core-placer[data-ads-core], " +
      ".ads-lazyload[data-ads-core], .OUTBRAIN[data-widget-id])";
    const box = "div.containerAds";
    // Only ignore sponsored links placed directly inside a known ad unit.
    // Other links, editorial content, privacy controls and players win.
    const link = 'a[href]:not(div.containerAds :is(.ads-core-placer, .ads-lazyload)[data-ads-core] > a[rel~="sponsored" i])';
    const content = ":is(" + interactive + ", " + link + ", iframe:not(" + adFrame +
      '), .prisma-player, p, h1, h2, h3, [role="link"])';
    const keep = ":not(" + content + "):not(:has(" + content + "))";
    const emptyBox = box + '[id^="ads-"]:is(.ads-banniereHaute, .ads-paveHaut, .ads-paveHaut2, ' +
      ".ads-paveBas, .ads-paveBas2, .ads-native, .ads-outbrain)" + neutral + ":empty";
    const placement = ":is(" + box + " " + marker + ", " + emptyBox + ")";
    const wrapper = ":is(.ads-content.coreads-skin-wrapper, .gridRow-ad, .epgSidebar, .homeSidebar-ad, " +
      ".newsSelection-itemList:is(.newsSelection-outbrain1, .newsSelection-outbrain2, .newsSelection-outbrain3), " +
      ".newsSidebar-ad, .newsArticle-ads, .articleDefault-ads, .newsArticle-outbrain, .ads-expandHeight, " +
      ".bouquet-outbrain, .bouquet-sidebarPaveBas2, .bouquet-paveBas2Mobile, .draftContent > :is(.ads-mobile, .ads-tabletDesktop))";
    const overlay = 'body > div.ads-core-placer[data-ads-core]:is([id^="Out-Of-Banner_"], [id^="Postitiel_"], [id^="Footer-web_"])';
    const rail = "+ .epgSidebar:not(" + content + ") ";
    const rows = ".grid > .grid-rows:has(" + rail + placement + "):not(:has(+ .epgSidebar " + content + "))";
    // The final TNT rail may contain only whitespace. Expand the listings
    // without hiding the sibling or any text that might be added to it.
    const end = ".grid > .grid-rows:has(+ div.epgSidebar:last-child" + neutral + "):not(:has(+ .epgSidebar > *))";
    // Hide the delayed invitation only while a separate search entry is
    // available. Keep the panel opened by the reader and any recycled host.
    const unavailable = ':is([hidden], [inert], [aria-hidden="true" i], [aria-disabled="true" i])';
    const search = 'a.headerTopbar-searchButton[data-lemrock-search][href]:not([href=""], ' +
      unavailable + ", " + unavailable + " *)";
    const invitation = "body > header:has(" + search + ") ~ " +
      'div#lemrock-edito-launcher-bubble[data-lemrock-component="edito-launcher-bubble"]:empty' + neutral;
    // Parse the shared content and control guards only once per document.
    const targets = [box + ":has(" + marker + ")", emptyBox, wrapper + ":has(" + placement + ")", overlay];
    return ":is(" + targets.join(", ") + ")" + keep + collapseSlot +
      invitation + collapseSlot + rows + ", " + end + " { grid-column: 1 / -1 !important; }";
  }

  function ipLookupAds() {
    // The provider class can disappear after load. The slot and its label
    // remain siblings. Leave a standalone label or a repurposed tool alone.
    const label = "div.ad-label:first-child";
    const slot = "div.wmi-ad-slot[data-ad-unit][data-ad-format]:last-child";
    const pair = label + " + " + slot;
    const region = "aside.ad-region";
    const wrapper = ":is(.home-top-ad, .home-tools-ad, .hero-inline-ad)";
    const ads = [region + ":has(> " + pair + ")", wrapper + ":has(> " + region + ":only-child > " + pair + ")"];
    // Recenter only while every rail is ad-only. Flattening the shells
    // leaves any direct text in flow and preserves the site's width limit.
    const rail = "> .ad-rail";
    const layout = ".page-layout.with-ads:has(" + rail + " > " + region + " > " + pair + "):not(:has(" +
      rail + interactive + ", " + rail + " :is(" + interactive + ", a[href], iframe:not(" + adFrame + ")), " +
      rail + " > :not(" + region + "), " + rail + " > " + region + " > :not(" + label + ":not(:only-child), " + pair + ")))";
    return ads.map(selector => selector + noControls).join(", ") + collapseSlot +
      layout + " > .ad-rail { display: contents !important; }" +
      layout + " > main.container { grid-column: 1 / -1 !important; justify-self: center !important; width: 100% !important; }";
  }

  function siteRules(host) {
    const placement = publisherSlots(host);
    if (placement) {
      // The ad vendor adds its own logo link even to an unfilled slot.
      const keep = host === "www.clubic.com" ? preserveContent("a[href]:not(.optidigital-brand-logo-link)") : noControls;
      return placement + keep + collapseSlot;
    }
    if (host === "scribd.com" || host.endsWith(".scribd.com")) return readerAds();
    switch (videoSite.test(host) ? "youporn.com" : host) {
      case "www.programme-tv.net":
        return tvGuideAds();
      case "whatsmyip.com":
      case "www.whatsmyip.com":
        return ipLookupAds();
      case "dailymotion.com":
      case "www.dailymotion.com":
        return ':is(div[class^="AdBanner"], div[class^="DisplayAd"], div[class^="NewWatchingDiscovery__adSection"], ' +
          'div[class^="VideoInfo__videoInfoAdContainer"])' + withoutPlayer + collapseSlot;
      case "twitch.tv":
      case "www.twitch.tv":
      case "player.twitch.tv":
        return ':is(.stream-display-ad__wrapper, [data-test-selector="sda-wrapper"])' + withoutPlayer + collapseSlot;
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
        const paidAnchor = 'a[data-event="header_paid_tabs"]';
        const paidTab = ':is(li.js_paidTab:has(> a.js_tracking-link), li:has(> ' + paidAnchor + '))';
        const paidLink = 'a:is(.js_tracking-link, .tabs_addon, [data-event="header_paid_tabs"])';
        const paidShell = paidTab + ":not(:has(> :not(" + paidLink + ", script, template)))";
        const upgrade = '.upgradeButtonContainer > span > a#upgradeButton[href*="/_xa/ads?zone_id="]';
        const adWrapper = wrappers + ":has(> " + ad + ":only-child)";
        const rollPanel = "#videoWrapper > #pb_template:has(> #pb_block > #pb_content)";
        const rollBlock = rollPanel + " > #pb_block";
        // The player opens this layer on pause or at the end of playback.
        // Leave its visibility and resume handler under the player's control.
        return [inventory, inner + " > style:first-child + div", inner + " > .tj-inban-container",
          adPanel + " > a.ad-remove", paidTab + " > " + paidLink, upgrade, upgrade + " + a.tabs_addon",
          rollBlock + " > #pb_content"].join(", ") + collapseSlot +
          [embedded, inner, shell, nestedShell, adPanel, paidShell, adWrapper].join(", ") + " { display: contents !important; }" +
          [rollPanel, rollBlock, rollBlock + " > #pb_top"].join(", ") +
          " { pointer-events: none !important; background: none !important; box-shadow: none !important; border-color: transparent !important; }" +
          rollBlock + " :is(#pb_close_button, .resume_button) { pointer-events: auto !important; }";
      }
      default:
        return "";
    }
  }

  // Let the browser track changes to the attributes and children. No DOM scan,
  // persistent element references or observer is needed to maintain these rules.
  function enhancedRules() {
    const identity = ":is([data-ad-unit-id], [data-adunit], [data-adunit-path], [data-ad-slot-id], [data-gpt-slot], [data-ad-position])";
    const format = ":is([data-ad-size], [data-ad-sizes], [data-ad-format], [data-ad-width][data-ad-height])";
    const container = ":is(.ad-banner, .ad-unit, .ad-slot-wrapper, .ad-placement, .ad-placeholder, .ad-leaderboard, .ad-space)";
    // A name alone is ambiguous. Even two signals only identify empty space.
    // Text, a new control or a replacement player stops this match immediately.
    const blank = "div" + neutral + identity + ":is(" + format + ", " + container + "):empty";
    const responsive = 'ins[data-ad-client^="ca-pub-"][data-ad-format]' + neutral + ":empty";
    const frames = 'iframe:not([srcdoc]):is([src^="https://securepubads.g.doubleclick.net/gampad/ad?"], ' +
      '[src^="//securepubads.g.doubleclick.net/gampad/ad?"], [src^="https://securepubads.g.doubleclick.net/gampad/adx?"], ' +
      '[src^="//securepubads.g.doubleclick.net/gampad/adx?"], [data-google-container-id]' +
      ':is([title="3rd party ad content" i], [aria-label="Advertisement" i]):is(:not([src]), [src=""], [src="about:blank" i]))';
    // Only flatten a neutral shell while its sole child is confirmed inventory.
    // Direct text stays in flow and a sibling control restores the original box.
    const frame = ":is(" + [frames, frameEndpoint, adFrame].join(", ") + ")";
    const holder = "div" + neutral + ":is(" + [container, wrappers, reserved, identity].join(", ") + ")";
    const compact = holder + ":has(> " + frame + ":only-child)";
    const placements = [blank, responsive, frames];
    return compact + " { display: contents !important; }" + placements.join(", ") + collapseSlot;
  }

  // Index only the hide rules in our own packaged CSS, including this site's
  // selectors. A page may edit an adopted sheet, so never parse its CSSOM.
  function hiddenSelectors(source) {
    const selectors = [];
    for (const rule of source.split("}")) {
      const start = rule.indexOf("{ display: none !important;");
      if (start > 0) selectors.push(rule.slice(0, start).trim());
    }
    return selectors.join(", ");
  }

  function summary() {
    const result = {hidden: 0, enhanced: 0, limited: false};
    if (awaitingPolicy || !sheet || !document.body || !document.adoptedStyleSheets.includes(sheet)) return result;
    // This bounded, one-off sample never materializes a page-wide node list.
    // Skip nested placements, boxes hidden by the page and layout-only shells.
    const deadline = performance.now() + 10;
    summaryIndex ??= {balanced: hiddenSelectors(activeCss), extra: enhanced && hiddenSelectors(enhancedRules())};
    const cursor = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    // A named control can shadow methods on its form. Call the isolated DOM
    // prototypes directly rather than looking them up on page-supplied nodes.
    const {matches, closest} = Element.prototype;
    let visited = 0, candidates = 0, previous;
    for (let node = cursor.nextNode(); node; node = cursor.nextNode()) {
      if (++visited > 4096 || result.hidden >= 100 || (visited % 16 === 0 && performance.now() >= deadline)) {
        result.limited = true;
        break;
      }
      if (previous && Node.prototype.contains.call(previous, node)) continue;
      const extra = !matches.call(node, summaryIndex.balanced);
      if (extra && (!summaryIndex.extra || !matches.call(node, summaryIndex.extra))) continue;
      if (++candidates > 160 || performance.now() >= deadline) {
        result.limited = true;
        break;
      }
      if (node.style?.display === "none" || closest.call(node, "[hidden]")) continue;
      const style = getComputedStyle(node);
      if (style.display !== "none" && !(style.visibility === "hidden" && style.opacity === "0" && style.position === "fixed")) continue;
      previous = node;
      result.hidden++;
      if (extra) result.enhanced++;
    }
    return result;
  }

  function apply(settings, sourceURL, hostRules, replaced = false, isLive) {
    policyReceived = true;
    const previewed = finishPreview();
    const parentOrigin = location.ancestorOrigins?.[0];
    const linkedInParent = linkedInOrigin.test(parentOrigin);
    const policy = globalThis.NetwardenPolicy;
    const streaming = streamingSite.test(location.hostname);
    const active = settings.enabled && settings.cosmeticFiltering && settings.filterLevel !== "essential" &&
      policy.evaluate(settings, sourceURL, sourceURL.href ?? sourceURL, hostRules).reason !== "allowlist";
    if (!active && updatePending && !updateChecked) recoverUpdate();
    if (!active && !sheet) {
      profileAds = undefined;
      return;
    }
    if (active) {
      // Only browser-supplied origins can select LinkedIn's rules, including in srcdoc.
      const linkedIn = linkedInOrigin.test(globalThis.origin);
      const filterEmbedded = !linkedIn && linkedInParent;
      if (!sheet || previewed) {
        sheet ??= new CSSStyleSheet();
        let extra = siteRules(location.hostname) + detectionNotice(location.hostname);
        // Keep passive layout rules available in opaque frames and on other ports.
        const securePlayer = location.protocol === "https:" && !location.port && globalThis.origin === location.origin;
        if (securePlayer && youtubeSite.test(location.hostname) && window.top === window) stopWatchingCreatives = watchYouTubePlayer();
        if (streaming) {
          // A paid-link image is a separate placement. Text links and labels stay visible.
          extra += 'a[href][rel~="sponsored" i] > :is(img, picture):only-child' + collapseSlot;
          const stopChapters = watchNativeChapters(location.hostname);
          stopWatchingCreatives = stopChapters;
          if (location.hostname === "geo.dailymotion.com" && dailymotionPlayerPath.test(location.pathname)) {
            extra += 'main > .player .companion_ad_slot .np_CompanionAdContainer:not(:has(button))' + withoutPlayer + collapseSlot;
            if (securePlayer) {
              const stopSkip = watchDailymotionSkip();
              stopWatchingCreatives = () => { stopChapters(); stopSkip(); };
            }
          }
        }
        if (linkedIn || filterEmbedded) {
          const ads = linkedInAds(linkedIn, linkedInParent);
          extra += linkedIn ? ads.local : ads.embedded;
        }
        activeCss = css + extra;
      }
      if (linkedIn && window.frameElement?.localName === "iframe" && (!stopWatchingFrame || replaced)) {
        stopWatchingFrame?.();
        stopWatchingFrame = watchProfileFrame(window.frameElement, profileAds, isLive);
      }
      const next = settings.filterLevel === "enhanced";
      const changed = enhanced !== next;
      if (changed) summaryIndex = undefined;
      enhanced = next;
      restoreSheet(changed || previewed);
      // document.open() clears listeners even if this isolated world survives.
      if (videoSite.test(location.hostname)) {
        if (!stopWatchingCreatives || replaced) {
          stopWatchingCreatives?.();
          stopWatchingCreatives = watchInlineCreatives(isLive);
        }
      }
      if (isLive && window === window.top && (!stopWatchingSheet || replaced)) {
        stopWatchingSheet?.();
        stopWatchingSheet = watchSheetTransitions(isLive);
      }
    } else {
      stopWatchingSheet?.();
      stopWatchingSheet = undefined;
      stopWatchingFrame?.();
      stopWatchingFrame = undefined;
      stopWatchingCreatives?.();
      stopWatchingCreatives = undefined;
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(item => item !== sheet);
      sheet = undefined;
      firstRule = undefined;
      activeCss = undefined;
      summaryIndex = undefined;
      // Reuse only extension-authored selectors in a Chromium document that
      // already styled a paid component. Never cache a sheet, frame or observer.
      if (globalThis.NetwardenFirefox || replaced || !profileAds?.hasComponentRules) profileAds = undefined;
      enhanced = false;
    }
  }

  globalThis.NetwardenCosmetic = Object.freeze({ apply, summary, recoverUpdate, preview, cancelPreview });
  if (globalThis[Symbol.for("NETwarden.firstMask")]) preview();
})();
