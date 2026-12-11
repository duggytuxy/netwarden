"use strict";

// Firefox exposes closed roots through the element and uses the extension's own badge count.
globalThis.NetwardenBrowser = Object.freeze({
  shadowRoot(host) {
    return host.openOrClosedShadowRoot;
  }
});
