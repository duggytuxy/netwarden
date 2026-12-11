"use strict";

globalThis.NetwardenBrowser = Object.freeze({
  shadowRoot(host) {
    return chrome.dom?.openOrClosedShadowRoot?.(host);
  },
  disableAutomaticBadge() {
    return chrome.declarativeNetRequest.setExtensionActionOptions?.({displayActionCountAsBadgeText: false});
  }
});
