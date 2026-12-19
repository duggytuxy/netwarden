"use strict";

globalThis.NetwardenBrowser = Object.freeze({
  shadowRoot(host) {
    return chrome.dom?.openOrClosedShadowRoot?.(host);
  },
  extensionLoadedEvent() {
    return chrome.runtime.onExtensionLoaded;
  },
  disableAutomaticBadge() {
    return chrome.declarativeNetRequest.setExtensionActionOptions?.({displayActionCountAsBadgeText: false});
  }
});
