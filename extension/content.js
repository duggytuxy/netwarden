(() => {
  "use strict";

  // Static injection and update recovery can reach the same isolated world.
  const installed = Symbol.for("NETwarden.content");
  if (globalThis[installed]) return;

  const policy = globalThis.NetwardenPolicy;
  const i18n = globalThis.NetwardenI18n;
  const cosmetic = globalThis.NetwardenCosmetic;
  const attribute = Function.prototype.call.bind(Element.prototype.getAttribute);
  const formElements = Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, "elements").get;
  const observedRoots = new WeakSet();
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
  let registered = false;
  let registrationEpoch = 0;
  let projectionVersion = -1;
  let importedHosts = new Map();
  let catalogVersion = 0;

  function sourceURL() {
    if (location.protocol === "http:" || location.protocol === "https:") return location;
    // For inherited frames, a page-controlled <base> must never determine the source origin.
    return globalThis.origin === "null" ? location.href : globalThis.origin;
  }

  function retireDocument() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    revision++;
    clearProjection();
    latestActivation = undefined;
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

  function canReceiveProjection() {
    return window === window.top && !chrome.extension?.inIncognitoContext &&
      globalThis.origin === location.origin && ["http:", "https:"].includes(location.protocol);
  }

  function isSameTabLink(node, event, url, forWarning = false) {
    const followsLink = (event.type === "click" && event.button === 0) ||
      (forWarning && event.type === "keydown" && event.key === "Enter" && !event.repeat);
    if (!followsLink || !event.isTrusted || event.defaultPrevented ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        attribute(node, "download") !== null || (!forWarning && url.hash)) return false;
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

  function blockedDestination(raw, base, nativeControl, event, submittedMethod) {
    if (raw === null) return;
    let target;
    try {
      target = new URL(raw, base);
    } catch { /* Let the policy handle an invalid destination. */ }
    const decision = policy.evaluate(settings, sourceURL(), target ?? raw, hostRules);
    if (decision.blocked) {
      if (decision.reason === "siteAd" && target && !chrome.extension?.inIncognitoContext) {
        decision.adHost = target.hostname;
      }
      if (decision.reason === "deceptive" && nativeControl && target && !chrome.extension?.inIncognitoContext) {
        decision.deceptiveHost = policy.normalizeHost(target.hostname);
      }
      return decision;
    }
    if (submittedMethod) {
      if (settings.blockUnsafePasswords && decision.reason !== "allowlist" &&
          (target?.protocol === "http:" || (target?.protocol === "https:" && submittedMethod !== "post")) &&
          sendsPassword(nativeControl)) return { reason: "unsafePassword" };
      return;
    }
    if (!importedHosts.size || !registered || !nativeControl || !event || !target || decision.reason === "allowlist" ||
        !["http:", "https:"].includes(target.protocol)) return;
    const expiresAt = importedHosts.get(target.hostname.replace(/\.$/, ""));
    if (expiresAt > Date.now() && isSameTabLink(nativeControl, event, target)) return { reason: "imported" };
  }

  function blocksForm(form, submitter, submitting = false, programmatic = false) {
    const method = ((submitter && attribute(submitter, "formmethod")) ?? attribute(form, "method"))?.toLowerCase();
    if (method === "dialog") return false;
    const action = (submitter && attribute(submitter, "formaction")) ?? attribute(form, "action");
    // HTML submits an absent or empty action to the document URL, even with a <base> element.
    const href = action || location.href;
    if (programmatic && (!settings.blockUnsafePasswords || !sendsPassword(form)) &&
        nativeSyntheticTarget(form, href, true, submitter && attribute(submitter, "formtarget"))) return false;
    return blockedDestination(href, document.baseURI, form, null, submitting ? method || "get" : undefined);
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
      const block = href !== null && blockedDestination(href, node.baseURI, native ? node : null, event);
      if (block) {
        const checkLists = catalogVersion > 0 && (block.reason === "external" || block.reason === "all");
        if (native && window === window.top && !chrome.extension?.inIncognitoContext &&
            (block.reason === "deceptive" || block.reason === "imported" || checkLists)) {
          try {
            const target = new URL(href, node.baseURI);
            if ((target.protocol === "http:" || target.protocol === "https:") && isSameTabLink(node, event, target, true)) {
              // Credentialed addresses cannot be replayed or imported as exact URL rules.
              block.warningTarget = target.username || target.password
                ? target.protocol + "//redacted@" + target.host + "/" : target.href;
            }
          } catch { /* Invalid addresses retain the ordinary blocked-link notice. */ }
        }
        return block;
      }
    }
    if (button || role === "link") {
      for (const name of ["href", "data-href", "data-url"]) {
        const href = attribute(node, name);
        if (href === null) continue;
        if (!event.isTrusted && nativeSyntheticTarget(node, href, false)) continue;
        const block = blockedDestination(href, node.baseURI);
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
    // Non-composed submissions stay inside a shadow root. A closed root also hides its inner
    // path until event dispatch reaches that root's own capturing listener.
    for (const type of root.mode === "open" ? ["submit"] : activationEvents) {
      root.addEventListener(type, guard, capture);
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

  async function reportBlock(activation, block) {
    if (!activation || activation.counted) return;
    activation.counted = true;
    try {
      const message = { type: "blockedInteraction" };
      if (block.deceptiveHost) message.deceptiveHost = block.deceptiveHost;
      if (block.adHost) message.adHost = block.adHost;
      await chrome.runtime.sendMessage(message);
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
        root = chrome.dom?.openOrClosedShadowRoot?.(path[0]);
      } catch (error) {
        if (error?.message?.includes("Extension context invalidated")) {
          retireDocument();
          return;
        }
        // A live document can still check its visible event path and open root.
      }
      observeShadow(root === undefined ? path[0].shadowRoot : root);
    }
    const activation = userActivation(event, path);
    const submission = event.type === "submit";
    let blocked = submission && event.target instanceof HTMLFormElement && blocksForm(event.target, event.submitter, true, !activation);
    for (const node of path) {
      if (node instanceof ShadowRoot) observeShadow(node);
      else if (!submission && !blocked) blocked = blocksElement(node, event);
    }
    if (blocked) {
      const alreadyCanceled = event.defaultPrevented;
      event.preventDefault();
      // Cancel the native transfer during capture even if a page stops propagation.
      // JavaScript sign-in handlers can still process the submit event themselves.
      const password = blocked.reason === "unsafePassword";
      if (!password) event.stopImmediatePropagation();
      if (!alreadyCanceled && event.defaultPrevented) void reportBlock(activation, blocked);
      if (!alreadyCanceled && event.defaultPrevented && blocked.warningTarget) {
        // The worker checks its own rules before replacing this top-level document.
        chrome.runtime.sendMessage({type: "openLinkWarning", target: blocked.warningTarget}).catch(() => {});
      }
      if (event.isTrusted && (!submission || activation) && (!password || !alreadyCanceled)) showNotice(password ? "unsafePassword" : "blocked");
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
    p { margin: 4px 0 12px; }
    button { font: 600 13px/1.4 system-ui, sans-serif; color: var(--accent); background: transparent;
      border: 1px solid var(--line); border-radius: 8px; padding: 6px 10px; cursor: pointer; }
    button + button { margin-inline-start: 7px; }
    button.primary { background: var(--accent); border-color: var(--accent); color: var(--button-text); }
    button:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
    button:disabled { opacity: .7; }
  `;

  function showNotice(kind) {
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
    const t = (key) => i18n.t(settings.language, key);
    title.textContent = t(kind + "Title");
    body.textContent = t(kind + "Message");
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
          const response = await chrome.runtime.sendMessage({ type: "enableProtection" });
          if (!response?.ok) throw new Error("Activation failed");
          if (revision === before && hasLiveContext()) applySettings(response.settings);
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

  function clearProjection() {
    registered = false;
    registrationEpoch++;
    importedHosts.clear();
    catalogVersion = 0;
  }

  function acceptProjection(value) {
    if (!value || !Number.isSafeInteger(value.version) || value.version < 0 ||
        !Array.isArray(value.hosts) || value.hosts.length > 256) return false;
    if (value.version >= projectionVersion) {
      const current = new Map();
      const now = Date.now();
      for (const entry of value.hosts) {
        if (typeof entry?.host === "string" && entry.host === policy.normalizeHost(entry.host) &&
            Number.isSafeInteger(entry.expiresAt) && entry.expiresAt > now &&
            entry.expiresAt <= now + 24 * 60 * 60 * 1000) {
          current.set(entry.host, entry.expiresAt);
        }
      }
      importedHosts = current;
      projectionVersion = value.version;
      catalogVersion = value.catalogVersion || 0;
    }
    return true;
  }

  function applySettings(value) {
    const previous = settings;
    settings = policy.normalizeSettings(value);
    hostRules = settings.enabled ? policy.compileHostRules(settings) : undefined;
    ready = true;
    cosmetic.apply(settings, sourceURL(), hostRules);
    if (settings.language !== previous.language || settings.enabled !== previous.enabled) closeNotice();
    if (!settings.enabled) {
      latestActivation = undefined;
      if (previous.enabled) clearProjection();
    }
    if (settings.theme !== previous.theme) noticeCard?.setAttribute("data-theme", settings.theme);
    refreshMailNotice();
  }

  async function registerDocument(recoverSettings = false) {
    if (!hasLiveContext()) return;
    const before = revision;
    const epoch = registrationEpoch;
    // Register the frame's browser-authenticated initiator with the native navigation rules.
    try {
      const response = await chrome.runtime.sendMessage({ type: "getSettings", includeSettings: recoverSettings });
      if (!hasLiveContext()) return;
      if (recoverSettings && response?.ok && revision === before) applySettings(response.settings);
      if (response?.ok && settings.enabled && epoch === registrationEpoch && canReceiveProjection()) {
        registered = acceptProjection(response.autoNavigation);
        if (registered && response.autoNavigation.version < projectionVersion) {
          // A storage update raced registration. Read its snapshot only after the
          // worker confirmed this document can participate in native filtering.
          const current = await chrome.storage.local.get("autoNavigation");
          if (registered && epoch === registrationEpoch) acceptProjection(current.autoNavigation);
        }
      }
    } catch { /* The worker or the extension may have stopped. */ }
  }

  async function loadSettings() {
    if (!hasLiveContext()) return;
    const before = revision;
    try {
      const { settings: value } = await chrome.storage.local.get("settings");
      if (revision !== before || !hasLiveContext()) return;
      applySettings(value);
      if (settings.enabled) registerDocument();
    } catch {
      if (revision === before) registerDocument(true);
    }
  }

  globalThis[installed] = true;
  for (const type of activationEvents) window.addEventListener(type, guard, capture);
  window.addEventListener("keyup", event => {
    if (event.isTrusted && latestActivation?.key === event.key && latestActivation.targets.has(event.target)) {
      // Space activates buttons on release, including after a long key press.
      latestActivation.at = event.timeStamp;
    }
  }, capture);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !hasLiveContext()) return;
    if (Object.hasOwn(changes, "settings")) {
      const previous = settings;
      revision++;
      applySettings(changes.settings.newValue);
      if (settings.enabled && (!previous.enabled || (previous.mode === "listed" && settings.mode !== "listed"))) {
        registrationEpoch++;
        registerDocument();
      }
    }
    if (Object.hasOwn(changes, "autoNavigation") && settings.enabled && canReceiveProjection()) {
      const value = changes.autoNavigation.newValue;
      if (registered) {
        if (!acceptProjection(value)) clearProjection();
      } else if (Number.isSafeInteger(value?.version)) {
        projectionVersion = Math.max(projectionVersion, value.version);
      }
    }
  });
  window.addEventListener("pageshow", (event) => {
    if (event.isTrusted && event.persisted) {
      revision++;
      clearProjection();
      loadSettings();
    }
  }, { signal: lifetime.signal });
  if (window === window.top && location.protocol === "https:" && !location.port &&
      ["www.youtube.com", "m.youtube.com", "youtube.com"].includes(location.hostname)) {
    // Chromium resumes both frozen background tabs and documents restored from its back/forward cache.
    document.addEventListener("resume", event => {
      if (event.isTrusted && hasLiveContext()) {
        void chrome.runtime.sendMessage({ type: "restoreYouTubePlayer" }).catch(() => {});
      }
    }, { signal: lifetime.signal });
  }
  if (window === window.top) {
    document.addEventListener("DOMContentLoaded", refreshMailNotice, { once: true, signal: lifetime.signal });
    window.navigation?.addEventListener("navigatesuccess", refreshMailNotice, { signal: lifetime.signal });
  }
  loadSettings();
})();
