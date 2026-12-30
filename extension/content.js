(() => {
  "use strict";

  // Static injection and update recovery can reach the same isolated world.
  const installed = Symbol.for("NETwarden.content");
  if (globalThis[installed]) return;

  const policy = globalThis.NetwardenPolicy;
  const i18n = globalThis.NetwardenI18n;
  const cosmetic = globalThis.NetwardenCosmetic;
  const attribute = Function.prototype.call.bind(Element.prototype.getAttribute);
  const descendants = Function.prototype.call.bind(Element.prototype.querySelectorAll);
  const firstChildElement = Object.getOwnPropertyDescriptor(Element.prototype, "firstElementChild").get;
  const formElements = Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, "elements").get;
  const observedRoots = new WeakSet();
  const submitting = new WeakMap();
  let recipients = new WeakMap();
  let shadowDiscovery;
  let scannedRoots;
  let observedDocumentRoot = document.documentElement;
  let rootChanges;
  const activationByEvent = new WeakMap();
  const activationEvents = ["click", "auxclick", "keydown", "contextmenu", "dragstart", "submit"];
  const bases = document.getElementsByTagName("base");
  // Same-document navigation on HTTP(S) preserves the origin. Inherited frames can acquire one later.
  const networkOrigin = ["http:", "https:"].includes(location.protocol) ? location.origin : undefined;
  const lifetime = new AbortController();
  const capture = { capture: true, signal: lifetime.signal };
  let settings = policy.defaults();
  let hostRules;
  let revision = 0;
  let ready = false;
  let mailDismissed = false;
  let notice = null;
  let noticeCard = null;
  let noticeTimer;
  let noticeSheet;
  let latestActivation;
  let interactions;
  let summaryRevision = -1;

  // Overlap the first request with synchronous listener setup. The awaited
  // response can only apply after this script has installed its guards.
  // Only an overlapping, isolated Chromium update can consume this one
  // recovery opportunity. A settings notification or a refusal closes it.
  globalThis[installed] = globalThis.NetwardenFirefox ? true : () => {
    globalThis[installed] = true;
    if (ready || revision !== 0 || !hasLiveContext()) return;
    revision++;
    void loadSettings();
  };
  void loadSettings();
  if (lifetime.signal.aborted) return;

  // Keep the breakdown in this document's isolated world. The tab badge has a
  // separate lifetime and its message never carries a reason or a destination.
  const canSummarize = window === window.top && networkOrigin && globalThis.origin === networkOrigin &&
    chrome.extension?.inIncognitoContext === false;

  function emptySummary() {
    return {counts: {siteAd: 0, deceptive: 0, unsafePassword: 0, domainBlocked: 0,
      passwordDestination: 0, blocklist: 0, mode: 0, other: 0}, limited: false};
  }

  if (canSummarize) {
    globalThis.NetwardenInteractionSummary = () => {
      // An invalidation can precede a delayed or failed site-specific settings read.
      if (summaryRevision !== revision) return;
      return interactions ? {counts: {...interactions.counts}, limited: interactions.limited} : emptySummary();
    };
  }

  function policyChanged(previous, next) {
    for (const key of ["enabled", "mode", "filterLevel", "blockResources", "blockDeceptive", "cosmeticFiltering",
      "blockUnsafePasswords", "blockWebSockets", "restrictBaseUri", "protectDomains",
      "guardPasswordDestination", "restrictScriptSources", "restrictOutbound"]) {
      if (previous[key] !== next[key]) return true;
    }
    return ["allowlist", "blocklist", "protectedDomains"].some(key =>
      previous[key].length !== next[key].length || previous[key].some((host, i) => host !== next[key][i]));
  }

  function sourceURL() {
    if (location.protocol === "http:" || location.protocol === "https:") return location;
    // For inherited frames, a page-controlled <base> must never determine the source origin.
    return globalThis.origin === "null" ? location.href : globalThis.origin;
  }

  function retireDocument() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    rootChanges?.disconnect();
    shadowDiscovery?.disconnect();
    revision++;
    latestActivation = undefined;
    interactions = undefined;
    closeNotice();
    cosmetic.apply({ enabled: false }, sourceURL());
  }

  function hasLiveContext() {
    if (lifetime.signal.aborted) return false;
    try {
      if (chrome.runtime?.id) return true;
    } catch { /* Chromium can invalidate the bindings while the document stays open. */ }
    retireDocument();
    return false;
  }

  function isSameTabLink(node, event, url) {
    const followsLink = (event.type === "click" && event.button === 0) ||
      (event.type === "keydown" && event.key === "Enter" && !event.repeat);
    if (!followsLink || !event.isTrusted || event.defaultPrevented ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        attribute(node, "download") !== null) return false;
    const path = event.composedPath();
    for (const child of path) {
      if (child === node) break;
      if (child instanceof Element && (["button", "input", "select", "textarea"].includes(child.localName) ||
          attribute(child, "role") === "button")) return false;
    }
    const target = attribute(node, "target") || document.querySelector("base[target]")?.getAttribute("target");
    if (target && target.toLowerCase() !== "_self") return false;
    return url.origin !== location.origin || url.pathname !== location.pathname || url.search !== location.search;
  }

  function sendsPassword(form) {
    // The native collection includes controls associated by form=, even if a field is named "elements".
    for (const control of formElements.call(form)) {
      if (control instanceof HTMLInputElement && control.type === "password" && attribute(control, "name") &&
          !control.matches(":disabled") && !control.closest("datalist")) return true;
    }
    return false;
  }

  function destination(raw, base) {
    try { return new URL(raw, base); } catch { /* Leave invalid destinations to the policy. */ }
  }

  function webOrigin(target) {
    if (!target || target.hostname.length > 254) return null;
    return target.protocol === "http:" || target.protocol === "https:" ? target.origin : null;
  }

  function formAction(form, submitter) {
    // HTML submits an absent or empty action to the document URL, even with a <base> element.
    return ((submitter && attribute(submitter, "formaction")) ?? attribute(form, "action")) || location.href;
  }

  function rememberRecipient(event) {
    if (!settings.enabled || !settings.guardPasswordDestination || !event.isTrusted || !hasLiveContext()) return;
    const path = event.composedPath();
    const field = path[0];
    // Observe only roots reached by focus. A closed root retargets the outer event to its host.
    for (const node of path) if (node instanceof ShadowRoot) observeShadow(node);
    if (!(field instanceof HTMLInputElement)) {
      if (field instanceof HTMLElement) observeShadow(NetwardenBrowser.shadowRoot(field) || field.shadowRoot);
      return;
    }
    const form = field.form;
    if (field.type !== "password" || !(form instanceof HTMLFormElement) || recipients.has(form)) return;

    const base = document.baseURI;
    const origin = webOrigin(destination(formAction(form), base));
    const overrides = new WeakMap();
    // Native form.elements omits image buttons. Those, later additions and controls
    // beyond the bounded snapshot use the form origin as a conservative fallback.
    let remaining = 128;
    for (const control of formElements.call(form)) {
      if (!remaining--) break;
      if (control.type !== "submit") continue;
      const action = attribute(control, "formaction");
      if (action !== null) overrides.set(control, webOrigin(destination(action || location.href, base)));
    }
    recipients.set(form, {origin, overrides});
  }

  function displayedHost(link) {
    // Read a short, plain URL label only. Avoid layout and unbounded subtree text collection.
    let node = link;
    for (let depth = 0; node && depth < 4; depth++) {
      if (node.firstChild !== node.lastChild) return;
      node = node.firstChild;
      if (node?.nodeType !== 3) continue;
      if (node.length > 512) return;
      const label = node.data.trim();
      if (!label.includes(".") || /[\s\\@]/u.test(label)) return;
      const url = destination(/^https?:\/\//i.test(label) ? label : "https://" + label);
      if (url && !url.username && !url.password) return url.hostname;
    }
  }

  function blockedDestination(raw, base, {link, form, submitter, method, checkDomains, late} = {}) {
    const target = destination(raw, base);
    const decision = policy.evaluate(settings, sourceURL(), target ?? raw, hostRules);
    if (decision.reason === "allowlist") return;
    if (decision.blocked && !late) return decision;
    if (method) {
      const initial = recipients.get(form);
      if (initial) {
        const before = initial.overrides.has(submitter) ? initial.overrides.get(submitter) : initial.origin;
        const after = webOrigin(target);
        if (before !== after && sendsPassword(form)) {
          return {reason: "passwordDestination", evidence: {reference: before, target: after}};
        }
      }
      if (settings.blockUnsafePasswords &&
          (target?.protocol === "http:" || (target?.protocol === "https:" && method !== "post")) &&
          sendsPassword(form)) return {reason: "unsafePassword"};
    }
    if (!checkDomains || !settings.protectDomains || !webOrigin(target)) return;
    const risk = NetwardenThreats.domainRisk(target.hostname, settings.protectedDomains, displayedHost(link));
    if (!risk) return;
    const evidence = {kind: risk.kind, reference: risk.reference, target: target.hostname};
    if (risk.block) return {reason: "domainBlocked", evidence};
    if (!late) showNotice("domainAdvice", evidence);
  }

  function previewDomain(event) {
    // Limit early advice to a real press. Layout changes alone can trigger pointerover.
    if (!settings.enabled || !settings.protectDomains || !event.isTrusted ||
        (event.button !== 0 && event.button !== 1) || !hasLiveContext()) return;
    const link = event.composedPath().find(node => node instanceof HTMLAnchorElement);
    if (!link) return;
    const href = attribute(link, "href");
    if (href !== null) blockedDestination(href, link.baseURI, {link, checkDomains: true});
  }

  function blocksForm(form, submitter, {submission, programmatic, late} = {}) {
    const method = ((submitter && attribute(submitter, "formmethod")) ?? attribute(form, "method"))?.toLowerCase();
    if (method === "dialog") return false;
    const href = formAction(form, submitter);
    if (programmatic && !late && !recipients.has(form) && (!settings.blockUnsafePasswords || !sendsPassword(form)) &&
        nativeSyntheticTarget(form, href, true, submitter && attribute(submitter, "formtarget"))) return false;
    return blockedDestination(href, document.baseURI, {
      form, submitter, method: submission ? method || "get" : undefined, checkDomains: !programmatic, late
    });
  }

  function nativeSyntheticTarget(node, href, native, targetOverride) {
    let target;
    // Native links expose their live, resolved URL components, including changes to the document base.
    if (native && (node instanceof HTMLAnchorElement || node instanceof HTMLAreaElement)) {
      target = node;
    } else {
      try { target = new URL(href, node instanceof HTMLFormElement ? document.baseURI : node.baseURI); } catch { return false; }
    }
    if ((target.protocol !== "http:" && target.protocol !== "https:") || target.username || target.password ||
        target.hostname.endsWith(".")) return false;
    const sameOrigin = target.origin === (networkOrigin ?? location.origin);
    if (sameOrigin && target.pathname === location.pathname && target.search === location.search) return false;
    // Link modes that require a transient initiator rule stay in the DOM guard.
    // The target may be a new tab or an older registration may have expired.
    if (settings.mode !== "listed" && !(settings.mode === "external" && sameOrigin)) return false;
    // In this mode manual domain rules cover all HTTP request types, including
    // frame navigations initiated by a custom button. Deceptive links have a
    // narrower native scope, so their actual browsing context still matters.
    if (settings.mode === "listed" && settings.blockResources &&
        (!settings.blockDeceptive || !NetwardenThreats.isLookalike(target.hostname))) return true;
    if (!native || attribute(node, "download") !== null) return false;
    let frame = targetOverride ?? attribute(node, "target");
    if (!frame) {
      for (const base of bases) {
        frame = attribute(base, "target");
        if (frame !== null) break;
      }
    }
    frame = (frame || "_self").toLowerCase();
    const top = window === window.top;
    return frame === "_top" || frame === "_blank" || (frame === "_self" && top) || (frame === "_parent" && window.parent === window.top);
  }

  function blocksElement(node, event) {
    if (!(node instanceof Element)) return false;
    const tag = node.localName;
    const role = attribute(node, "role");
    const link = tag === "a" || tag === "area";
    const formControl = tag === "button" || tag === "input";
    if (!link && !formControl && role !== "button" && role !== "link") return false;
    const button = tag === "button" || role === "button" ||
      (tag === "input" && ["button", "submit", "image"].includes(node.type));
    if (event.type === "keydown" && event.key === " " && !button) return false;

    if (link) {
      const htmlHref = attribute(node, "href");
      const href = htmlHref ?? node.getAttributeNS("http://www.w3.org/1999/xlink", "href");
      if (!event.isTrusted && href !== null && nativeSyntheticTarget(node, href, true)) return false;
      const native = node.namespaceURI === "http://www.w3.org/1999/xhtml" &&
        htmlHref !== null && attribute(node, "download") === null;
      const block = href !== null && blockedDestination(href, node.baseURI, {link: node, checkDomains: event.isTrusted});
      if (block) {
        if (native && window === window.top && block.reason === "deceptive") {
          try {
            const target = new URL(href, node.baseURI);
            if ((target.protocol === "http:" || target.protocol === "https:") && isSameTabLink(node, event, target)) {
              // Credentialed addresses cannot be replayed or imported as exact URL rules.
              block.warningTarget = target.username || target.password
                ? target.protocol + "//redacted@" + target.host + "/" : target.href;
            }
          } catch { /* Invalid addresses retain the ordinary blocked-link notice. */ }
        }
        return block;
      }
    }
    if (event.isTrusted && (button || role === "link")) {
      for (const name of ["href", "data-href", "data-url"]) {
        const href = attribute(node, name);
        if (href === null) continue;
        const block = blockedDestination(href, node.baseURI, {checkDomains: true});
        if (block) return block;
      }
    }
    // A programmatic submit-button click produces a genuine submit event.
    if (!event.isTrusted || (event.type !== "click" && event.type !== "keydown")) return false;
    const submit = formControl && (node.type === "submit" || node.type === "image");
    return submit && node.form && !node.disabled && blocksForm(node.form, node);
  }

  function observeShadow(root) {
    if (!(root instanceof ShadowRoot) || observedRoots.has(root)) return;
    observedRoots.add(root);
    root.addEventListener("focus", rememberRecipient, capture);
    root.addEventListener("formdata", protectFormData, capture);
    root.addEventListener("formdata", protectFormData, {signal: lifetime.signal});
    root.addEventListener("netwarden:form-root", newShadowRoot, capture);
    shadowDiscovery?.observe(root, {childList: true, subtree: true});
    // Non-composed submissions stay inside a shadow root. A closed root also hides its inner
    // path until event dispatch reaches that root's own capturing listener.
    for (const type of root.mode === "open" ? ["submit"] : activationEvents) {
      root.addEventListener(type, guard, capture);
    }
  }

  function discoverTrees(pending) {
    // Visit overlapping mutation records once. A nested shadow tree must
    // never grow the call stack or dispatch through a form's named fields.
    // A single light tree contains each element once. Shadow trees are
    // disjoint and discoverRoot already tracks their roots separately.
    const seen = pending.length > 1 ? new WeakSet() : undefined;
    while (pending.length) {
      const node = pending.pop();
      if (!(node instanceof Element) || seen?.has(node)) continue;
      seen?.add(node);
      discoverRoot(node, pending);
      // Check the host itself even when it has no light-DOM children.
      if (!firstChildElement.call(node)) continue;
      for (const child of descendants(node, "*")) {
        if (seen?.has(child)) continue;
        seen?.add(child);
        discoverRoot(child, pending);
      }
    }
  }

  function discoverRoot(host, pending) {
    const root = NetwardenBrowser.shadowRoot(host) || host.shadowRoot;
    if (!(root instanceof ShadowRoot) || scannedRoots.has(root)) return;
    scannedRoots.add(root);
    // A previous click or an earlier settings cycle can leave listeners
    // installed. Only those roots need the observer reattached here.
    if (observedRoots.has(root)) shadowDiscovery.observe(root, {childList: true, subtree: true});
    else observeShadow(root);
    for (const child of root.children) pending.push(child);
  }

  function newShadowRoot(event) {
    if (!shadowDiscovery) return;
    const host = event.target instanceof Element ? event.target : event.relatedTarget;
    if (host instanceof Element && host.ownerDocument === document) {
      const pending = [];
      discoverRoot(host, pending);
      if (pending.length) discoverTrees(pending);
    }
  }

  function watchPasswordRoots() {
    if (!settings.enabled || !settings.blockUnsafePasswords) {
      shadowDiscovery?.disconnect();
      shadowDiscovery = undefined;
      scannedRoots = undefined;
      return;
    }
    if (shadowDiscovery || typeof MutationObserver === "undefined") return;
    scannedRoots = new WeakSet();
    shadowDiscovery = new MutationObserver(records => {
      if (!shadowDiscovery) return;
      const pending = [];
      for (const record of records) for (const node of record.addedNodes) {
        if (node instanceof Element) pending.push(node);
      }
      if (pending.length) discoverTrees(pending.reverse());
    });
    shadowDiscovery.observe(document, {childList: true, subtree: true});
    discoverTrees([document.documentElement]);
  }

  function protectFormData(event) {
    const form = event.target;
    const pending = submitting.get(form);
    if (!pending || !settings.enabled || !event.isTrusted || !hasLiveContext()) return;
    // Browsers can capture the action at different times. Check before and after page listeners.
    const block = blocksForm(form, pending.submitter, {submission: true, programmatic: !pending.activation, late: true});
    if (!block) return;
    for (const control of formElements.call(form)) {
      if (control instanceof HTMLInputElement && control.type === "password") {
        const name = attribute(control, "name");
        if (name) event.formData.delete(name);
      }
    }
    if (block.reason === "passwordDestination" && pending.activation && !pending.notified) {
      pending.notified = true;
      showNotice("passwordRemoved", block.evidence);
    }
  }

  function userActivation(event, path) {
    if (!event.isTrusted || event.repeat) return;
    const recent = latestActivation && event.timeStamp >= latestActivation.at &&
      event.timeStamp - latestActivation.at < 1000;
    if (event.type === "submit") {
      // requestSubmit() also creates a trusted event. Attribute at most one
      // submission to an actual input or submit control in the same form.
      if (!recent || latestActivation.submitted || !latestActivation.forms.has(event.target)) return;
      latestActivation.submitted = true;
      return latestActivation;
    }
    if (event.type !== "keydown" && !(event.type === "click" && event.button === 0) &&
        !(event.type === "auxclick" && event.button === 1)) return;
    const control = path.find(node => node instanceof Element &&
      (node.localName === "button" || node.localName === "input"));
    const form = control?.form;
    let activation = activationByEvent.get(event);
    if (!activation) {
      // A keyboard default action can emit a zero-detail click, sometimes on
      // the form's default button rather than the input that received Enter.
      const keyClick = event.type === "click" && event.detail === 0 && recent && latestActivation.key &&
        (latestActivation.targets.has(path[0]) || (form && latestActivation.forms.has(form)));
      if (keyClick) {
        activation = latestActivation;
        activation.key = null;
      } else {
        activation = { key: event.key, at: event.timeStamp, targets: new WeakSet(), forms: new WeakSet() };
      }
      activationByEvent.set(event, activation);
      latestActivation = activation;
    }
    if (path[0] instanceof Element) activation.targets.add(path[0]);
    if (form instanceof HTMLFormElement && !control.disabled &&
        (["submit", "image"].includes(control.type) || (event.type === "keydown" && event.key === "Enter"))) {
      activation.forms.add(form);
    }
    return activation;
  }

  async function reportBlock(activation, reason) {
    if (!activation || activation.counted) return;
    activation.counted = true;
    if (canSummarize) {
      interactions ??= emptySummary();
      const {counts} = interactions;
      const key = reason === "all" || reason === "external" ? "mode" : Object.hasOwn(counts, reason) ? reason : "other";
      if (counts[key] < 10000) counts[key]++;
      else interactions.limited = true;
    }
    try {
      await chrome.runtime.sendMessage({type: "blockedInteraction"});
    } catch { /* A tab may outlive its extension context. */ }
  }

  function guard(event) {
    if (!settings.enabled || !event.cancelable) return;
    // Only a primary mouse click can perform native link activation when
    // dispatched by page code. Other synthetic events never need a DOM verdict.
    if (!event.isTrusted && (event.type !== "click" || !(event instanceof MouseEvent) ||
        event.button !== 0 || event.defaultPrevented)) return;
    if (event.type === "keydown" && (event.isComposing || !["Enter", " "].includes(event.key))) return;
    if (event.type === "auxclick" && event.button !== 1) return;
    if (!hasLiveContext()) return;
    const path = event.composedPath();
    if (path[0] === notice) return;

    if (path[0] instanceof HTMLElement) {
      let root;
      try {
        root = NetwardenBrowser.shadowRoot(path[0]);
      } catch (error) {
        if (error?.message?.includes("Extension context invalidated")) {
          retireDocument();
          return;
        }
        // A live document can still check its visible event path and open root.
      }
      observeShadow(root ?? path[0].shadowRoot);
    }
    const activation = userActivation(event, path);
    const submission = event.type === "submit";
    // A recorded recipient already warrants a late check. Inspect participating fields
    // only if the destination changes or another guard needs them.
    if (submission && event.target instanceof HTMLFormElement &&
        ((settings.guardPasswordDestination && recipients.has(event.target)) ||
         ((settings.blockUnsafePasswords || (activation && settings.protectDomains)) && sendsPassword(event.target)))) {
      const form = event.target;
      if (!submitting.has(form)) setTimeout(() => submitting.delete(form), 0);
      submitting.set(form, {submitter: event.submitter, activation});
    }
    let blocked = submission && event.target instanceof HTMLFormElement &&
      blocksForm(event.target, event.submitter, {submission: true, programmatic: !activation});
    for (const node of path) {
      if (node instanceof ShadowRoot) observeShadow(node);
      else if (!submission && !blocked) blocked = blocksElement(node, event);
    }
    if (blocked) {
      const alreadyCanceled = event.defaultPrevented;
      event.preventDefault();
      // Cancel the native transfer during capture even if a page stops propagation.
      // JavaScript sign-in handlers can still process the submit event themselves.
      const password = blocked.reason === "unsafePassword" || blocked.reason === "passwordDestination";
      if (!password) event.stopImmediatePropagation();
      if (!alreadyCanceled && event.defaultPrevented) void reportBlock(activation, blocked.reason);
      if (!alreadyCanceled && event.defaultPrevented && blocked.warningTarget) {
        // The worker checks its own rules before replacing this top-level document.
        chrome.runtime.sendMessage({type: "openLinkWarning", target: blocked.warningTarget}).catch(() => {});
      }
      if (event.isTrusted && (!submission || activation) && (!password || !alreadyCanceled)) {
        showNotice(password || blocked.evidence ? blocked.reason : "blocked", blocked.evidence);
      }
    }
  }

  function closeNotice() {
    clearTimeout(noticeTimer);
    notice?.remove();
    notice = null;
    noticeCard = null;
  }

  const darkColors = `
    color-scheme: dark; --paper: #182521; --ink: #e0f0e7; --line: #60766a;
    --accent: #92d7af; --button-text: #14332a; --focus: #9eeac0; --shadow: #0006;
  `;

  const noticeCSS = `
    :host {
      all: initial !important; position: fixed !important;
      bottom: 14px !important; right: 14px !important; z-index: 2147483647 !important;
      display: block !important; direction: ltr !important;
      max-width: calc(100vw - 28px) !important;
    }
    section { box-sizing: border-box; width: 310px; max-width: 100%; padding: 16px;
      color-scheme: light; --paper: #fffefa; --ink: #153d38; --line: #94a797;
      --accent: #25684f; --button-text: #fffefa; --focus: #277656; --shadow: #1a33252e;
      background: var(--paper); color: var(--ink); border: 1px solid var(--line); border-radius: 16px;
      box-shadow: 0 6px 26px var(--shadow); font: 14px/1.45 system-ui, sans-serif; text-align: start; }
    section[data-theme="dark"] { ${darkColors} }
    @media (prefers-color-scheme: dark) { section[data-theme="auto"] { ${darkColors} } }
    strong { display: block; font-size: 15px; }
    p { margin: 4px 0 12px; overflow-wrap: anywhere; }
    button { font: 600 13px/1.4 system-ui, sans-serif; color: var(--accent); background: transparent;
      border: 1px solid var(--line); border-radius: 8px; padding: 6px 10px; cursor: pointer; }
    button + button { margin-inline-start: 7px; }
    button.primary { background: var(--accent); border-color: var(--accent); color: var(--button-text); }
    button:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
    button:disabled { opacity: .7; }
  `;

  function showNotice(kind, evidence) {
    if (!document.documentElement) return;
    closeNotice();
    const host = document.createElement("div");
    host.setAttribute("data-netwarden-notice", kind);
    const root = host.attachShadow({ mode: "closed" });
    if (!noticeSheet) {
      noticeSheet = new CSSStyleSheet();
      noticeSheet.replaceSync(noticeCSS);
    }
    root.adoptedStyleSheets = [noticeSheet];
    const card = document.createElement("section");
    card.setAttribute("data-theme", settings.theme);
    card.lang = i18n.resolveLanguage(settings.language);
    const message = document.createElement("div");
    message.setAttribute("role", kind === "webmail" ? "status" : "alert");
    const title = document.createElement("strong");
    const body = document.createElement("p");
    const t = (key, values) => i18n.t(settings.language, key, values);
    title.textContent = t(kind + "Title");
    body.textContent = evidence ? t((evidence.kind || "passwordDestination") + "Message", {
      reference: evidence.reference || t("nonWebAddress"), target: evidence.target || t("nonWebAddress")
    }) : t(kind + "Message");
    message.append(title, body);
    card.append(message);
    if (kind === "webmail") {
      const enable = document.createElement("button");
      enable.type = "button";
      enable.className = "primary";
      enable.textContent = t("enable");
      enable.addEventListener("click", async (event) => {
        event.stopPropagation();
        if (!event.isTrusted || enable.disabled || notice !== host || !hasLiveContext()) return;
        enable.disabled = true;
        const before = revision;
        try {
          const response = await chrome.runtime.sendMessage({ type: "openProtectionControls" });
          if (!response?.ok) throw new Error("Activation failed");
          if (revision === before && hasLiveContext()) closeNotice();
        } catch {
          if (hasLiveContext()) body.textContent = t("updateError");
        } finally {
          enable.disabled = false;
        }
      });
      card.append(enable);
    }
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.textContent = t("dismiss");
    dismiss.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!event.isTrusted) return;
      if (kind === "webmail") mailDismissed = true;
      closeNotice();
    });
    card.append(dismiss);
    root.append(card);
    notice = host;
    noticeCard = card;
    document.documentElement.append(host);
    if (kind !== "webmail") {
      noticeTimer = setTimeout(() => {
        if (notice === host && !host.matches(":hover, :focus-within")) closeNotice();
      }, 8000);
    }
  }

  function refreshMailNotice() {
    if (!hasLiveContext()) return;
    const shouldShow = ready && !settings.enabled && settings.webmailPrompt && !mailDismissed
      && window === window.top && policy.isWebmail(location.href);
    if (shouldShow && !notice) showNotice("webmail");
    if (!shouldShow && notice?.getAttribute("data-netwarden-notice") === "webmail") closeNotice();
  }

  function applySettings(value) {
    globalThis[installed] = true;
    const previous = settings;
    settings = policy.normalizeSettings(value);
    if (value?.filterLevel === "essential" || value?.filterLevel === "enhanced") settings.filterLevel = value.filterLevel;
    if (interactions && policyChanged(previous, settings)) interactions = undefined;
    summaryRevision = revision;
    hostRules = settings.enabled ? policy.compileHostRules(settings) : undefined;
    ready = true;
    if (!settings.enabled || !settings.guardPasswordDestination) recipients = new WeakMap();
    watchPasswordRoots();
    cosmetic.apply(settings, sourceURL(), hostRules, false, hasLiveContext);
    if (settings.language !== previous.language || settings.enabled !== previous.enabled) closeNotice();
    if (!settings.enabled) {
      latestActivation = undefined;
    }
    if (settings.theme !== previous.theme) noticeCard?.setAttribute("data-theme", settings.theme);
    refreshMailNotice();
  }

  function settingsMessage(options) {
    // Opaque sandboxed frames can read preferences, but have no authenticated network initiator.
    return {type: globalThis.origin === "null" ? "getOpaqueSettings" : "getSettings", ...options};
  }

  async function loadSettings(attempt = 0) {
    if (!hasLiveContext()) return;
    const before = revision;
    let response;
    try {
      response = await chrome.runtime.sendMessage(settingsMessage({hadPasswordGuard: settings.enabled && settings.blockUnsafePasswords}));
      if (response?.ok && revision === before && hasLiveContext()) applySettings(response.settings);
    } catch { /* The document or the extension context may have gone away. */ }
    if (!ready && revision === before) cosmetic.cancelPreview();
    if (revision !== before || response?.ok) return;
    if (response && response.error !== "storageError") {
      globalThis[installed] = true;
      return;
    }
    // A cold Chromium worker may outlast the first retry. Bound the extra
    // attempts to initial registration. Never revive a superseded policy.
    const delays = !ready && !globalThis.NetwardenFirefox ? [150, 500, 1250] : [150];
    if (attempt < delays.length) setTimeout(() => {
      if (revision === before) void loadSettings(attempt + 1);
    }, delays[attempt]);
  }

  function finishKey(event) {
    if (event.isTrusted && latestActivation?.key === event.key && latestActivation.targets.has(event.target)) {
      // Space activates buttons on release, including after a long key press.
      latestActivation.at = event.timeStamp;
    }
  }
  function resumeDocument(event) {
    if (event.isTrusted && event.persisted) {
      cosmetic.cancelPreview();
      revision++;
      interactions = undefined;
      latestActivation = undefined;
      void loadSettings();
    }
  }

  function resumePlayer(event) {
    if (event.isTrusted && hasLiveContext()) {
      void chrome.runtime.sendMessage({type: "restoreYouTubePlayer"}).catch(() => {});
    }
  }

  function attachDocumentGuards() {
    for (const type of activationEvents) window.addEventListener(type, guard, capture);
    window.addEventListener("focus", rememberRecipient, capture);
    window.addEventListener("pointerdown", previewDomain, {...capture, passive: true});
    window.addEventListener("formdata", protectFormData, capture);
    window.addEventListener("formdata", protectFormData, {signal: lifetime.signal});
    document.addEventListener("netwarden:form-root", newShadowRoot, capture);
    window.addEventListener("keyup", finishKey, capture);
    window.addEventListener("pageshow", resumeDocument, {signal: lifetime.signal});
    if (window === window.top) {
      document.addEventListener("DOMContentLoaded", refreshMailNotice, {once: true, signal: lifetime.signal});
      window.navigation?.addEventListener("navigatesuccess", refreshMailNotice, {signal: lifetime.signal});
      if (location.protocol === "https:" && !location.port &&
          ["www.youtube.com", "m.youtube.com", "youtube.com"].includes(location.hostname)) {
        document.addEventListener("resume", resumePlayer, {signal: lifetime.signal});
      }
    }
  }
  attachDocumentGuards();
  if (typeof MutationObserver !== "undefined") {
    // document.open() clears DOM event listeners while the isolated world survives.
    rootChanges = new MutationObserver(records => {
      if (observedDocumentRoot === document.documentElement &&
          !records.some(record => Array.from(record.removedNodes).includes(observedDocumentRoot))) return;
      if (observedDocumentRoot) cosmetic.cancelPreview();
      observedDocumentRoot = document.documentElement;
      if (!hasLiveContext()) return;
      interactions = undefined;
      latestActivation = undefined;
      attachDocumentGuards();
      if (settings.enabled && settings.blockUnsafePasswords) {
        void chrome.runtime.sendMessage(settingsMessage({includeSettings: false})).catch(() => {});
      }
      if (ready) cosmetic.apply(settings, sourceURL(), hostRules, true, hasLiveContext);
    });
    rootChanges.observe(document, {childList: true});
  }
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.id !== chrome.runtime.id || sender.tab || message?.type !== "refreshDocumentSettings") return;
    cosmetic.cancelPreview();
    const previous = settings;
    revision++;
    if (!message.settings) {
      void loadSettings();
      return;
    }
    applySettings(message.settings);
    if ((settings.enabled && (!previous.enabled || previous.mode !== settings.mode)) ||
        (settings.blockUnsafePasswords && settings.enabled) !== (previous.blockUnsafePasswords && previous.enabled)) {
      void chrome.runtime.sendMessage(settingsMessage({includeSettings: false,
        hadPasswordGuard: previous.enabled && previous.blockUnsafePasswords})).catch(() => {});
    }
  });
})();
