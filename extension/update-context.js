"use strict";

// Only the update path injects this file in the extension's isolated world.
// Firefox can register the new manifest before dispatching onInstalled.
if (globalThis.NetwardenCosmetic) globalThis.NetwardenCosmetic.recoverUpdate();
else globalThis[Symbol.for("NETwarden.update")] = true;
