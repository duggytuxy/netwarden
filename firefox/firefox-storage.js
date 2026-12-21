"use strict";

// Firefox storage.local is also available to content scripts. Keep settings and
// blocked hostname records in extension-origin IndexedDB, like the list catalog.
(() => {
  let connection;
  const listeners = new Set();
  const channel = new BroadcastChannel("netwarden-private-storage");

  function open() {
    if (!connection) {
      const pending = new Promise((resolve, reject) => {
        const request = indexedDB.open("netwarden-private-settings", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("records");
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { discard(); db.close(); };
          db.onclose = discard;
          resolve(db);
        };
        request.onerror = () => reject(request.error);
      });
      // A synchronous open failure also rejects this promise. Free only its own
      // slot for a later caller. Never retry a transaction or mask its error.
      function discard() {
        if (connection === pending) connection = undefined;
      }
      connection = pending;
      void pending.catch(discard);
    }
    return connection;
  }

  function read(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  // The event page can open its private connection while Gecko loads
  // the remaining modules. Only the serialized load reads the policy.
  if (location.pathname === "/_generated_background_page.html") void open().catch(() => {});

  async function get(keys) {
    const records = (await open()).transaction("records").objectStore("records");
    if (keys === null) {
      const [names, values] = await Promise.all([read(records.getAllKeys()), read(records.getAll())]);
      return Object.fromEntries(names.map((name, i) => [name, values[i]]));
    }
    const names = typeof keys === "string" ? [keys] : keys;
    const entries = await Promise.all(names.map(async name => [name, await read(records.get(name))]));
    return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
  }

  function notify(changes) {
    for (const listener of listeners) {
      try { listener(changes, "local"); } catch (error) { reportError(error); }
    }
  }

  // The background page is the only settings writer and notifies its own
  // listeners directly. A delayed invalidation must never expose preferences
  // staged by a later restore. Editors read through the serialized policy.
  let settingsRead = 0;
  channel.onmessage = async ({data: keys}) => {
    if (!listeners.size || !Array.isArray(keys)) return;
    const changes = {};
    for (const key of ["settings", "autoBlocks", "listRefreshRevision"]) {
      if (keys.includes(key)) changes[key] = {};
    }
    if (changes.settings && location.pathname === "/options.html") {
      const current = ++settingsRead;
      try {
        const reply = await browser.runtime.sendMessage({type: "getSettings"});
        // A recovery snapshot is read-only. Signal an invalidation without
        // letting a previously open editor display it as an active policy.
        if (current !== settingsRead || !reply?.ok) delete changes.settings;
        else if (!reply.recovery) changes.settings.newValue = reply.settings;
      } catch { delete changes.settings; }
    } else if (location.pathname !== "/popup.html") {
      delete changes.settings;
    }
    notify(changes);
  };

  async function write(values, options) {
    const db = await open();
    await new Promise((resolve, reject) => {
      const tx = db.transaction("records", "readwrite", options);
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error("Settings transaction aborted"));
      try {
        const store = tx.objectStore("records");
        for (const [key, value] of Object.entries(values)) store.put(value, key);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  }

  function publish(values) {
    const keys = ["settings", "autoBlocks", "listRefreshRevision"].filter(key => Object.hasOwn(values, key));
    if (keys.length) {
      // A closing channel cannot undo an already committed transaction.
      let sent = false;
      try {
        channel.postMessage(keys);
        sent = true;
      } catch { /* Local listeners still run. */ }
      notify(Object.fromEntries(keys.map(key => [key, {newValue: values[key]}])));
      return sent;
    }
  }

  async function set(values) {
    await write(values);
    publish(values);
  }

  // The list transaction decides whether the restored preferences survive.
  // Never send an intermediate policy to open settings pages or documents.
  async function stageRestore(settings) {
    await write({settings, restorePending: true}, {durability: "strict"});
    return () => publishRestore(settings);
  }

  async function publishRestore(settings) {
    // The serialized writer waits for this acknowledgement before staging
    // another restore. A failed acknowledgement only repeats an invalidation.
    if (publish({settings, listRefreshRevision: true})) {
      await write({restorePending: false}).catch(() => {});
    }
  }

  globalThis.NetwardenPrivateStorage = Object.freeze({get, set, stageRestore, publishRestore});
  globalThis.NetwardenStorageChanges = Object.freeze({addListener: listener => listeners.add(listener)});
})();
