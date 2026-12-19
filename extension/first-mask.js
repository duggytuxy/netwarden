// Registered only while every site permits the common cosmetic rules.
// Either script may run first in the extension's isolated world.
(() => {
  "use strict";
  if (window !== window.top || document.readyState !== "loading" ||
      chrome.extension?.inIncognitoContext !== false || !chrome.runtime?.id ||
      !["http:", "https:"].includes(location.protocol) || globalThis.origin !== location.origin) return;
  if (globalThis.NetwardenCosmetic) globalThis.NetwardenCosmetic.preview();
  else globalThis[Symbol.for("NETwarden.firstMask")] = true;
})();
