"use strict";

globalThis.NetwardenBrowser = Object.freeze({
  shadowRoot(host) {
    // Chromium rejects SVG and MathML elements during password form discovery.
    if (!(host instanceof HTMLElement)) return null;
    return chrome.dom?.openOrClosedShadowRoot?.(host);
  },
  extensionLoadedEvent() {
    return chrome.runtime.onExtensionLoaded;
  },
  disableAutomaticBadge() {
    return chrome.declarativeNetRequest.setExtensionActionOptions?.({displayActionCountAsBadgeText: false});
  }
});
