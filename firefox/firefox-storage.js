"use strict";

// Firefox storage.local is also available to content scripts. Keep settings and
// blocked hostname records in extension-origin IndexedDB, like the list catalog.
(() => {
  let connection;
  const listeners = new Set();
  const channel = new BroadcastChannel("netwarden-private-storage");

  function open() {
    if (!connection) {
      connection = new Promise((resolve, reject) => {
        const request = indexedDB.open("netwarden-private-settings", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("records");
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { db.close(); connection = undefined; };
          resolve(db);
        };
        request.onerror = () => { connection = undefined; reject(request.error); };
      });
    }
    return connection;
  }

  function read(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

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

  // Only invalidations cross contexts. Data is read from the extension database.
  channel.onmessage = async ({data: keys}) => {
    if (!listeners.size || !Array.isArray(keys)) return;
    const changes = {};
    for (const key of ["settings", "autoBlocks", "listRefreshRevision"]) {
      if (keys.includes(key)) changes[key] = {};
    }
    if (changes.settings) changes.settings.newValue = (await get("settings")).settings;
    notify(changes);
  };

  async function set(values) {
    const db = await open();
    await new Promise((resolve, reject) => {
      const tx = db.transaction("records", "readwrite");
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
    const keys = ["settings", "autoBlocks", "listRefreshRevision"].filter(key => Object.hasOwn(values, key));
    if (keys.length) {
      channel.postMessage(keys);
      notify(Object.fromEntries(keys.map(key => [key, {newValue: values[key]}])));
    }
  }

  globalThis.NetwardenPrivateStorage = Object.freeze({get, set});
  globalThis.NetwardenStorageChanges = Object.freeze({addListener: listener => listeners.add(listener)});
})();
