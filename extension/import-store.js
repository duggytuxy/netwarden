"use strict";

globalThis.NetwardenImportStore = (() => {
  let connection;
  function open() {
    if (!connection) {
      const pending = new Promise((resolve, reject) => {
        const request = indexedDB.open("netwarden-lists", 1);
        request.onupgradeneeded = () => {
          for (const name of ["meta", "catalog", "rules"]) request.result.createObjectStore(name);
        };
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

  function result(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  // Overlap opening the catalog with Firefox event-page startup.
  // Never prefetch a settings snapshot or materialize list payloads.
  if (globalThis.NetwardenFirefox && globalThis.location?.pathname === "/_generated_background_page.html") {
    void open().catch(() => {});
  }

  async function snapshot() {
    const db = await open();
    const tx = db.transaction(["meta", "catalog"]);
    const [version, entries, rollback] = await Promise.all([
      result(tx.objectStore("meta").get("version")), result(tx.objectStore("catalog").getAll()),
      result(tx.objectStore("meta").get("restorePreviousSettings"))
    ]);
    return { version: version || 0, entries, rollback };
  }

  async function read(name) {
    const db = await open();
    const store = db.transaction("rules").objectStore("rules");
    return name === undefined ? (await result(store.getAll())).flat() : await result(store.get(name)) || [];
  }

  // Only restore boundaries request a disk flush. Ordinary list updates
  // and temporary file transfers keep the browser's default durability.
  const restoreCommit = {durability: "strict"};

  async function commit(stores, action, options) {
    const db = await open();
    const tx = db.transaction(stores, "readwrite", options);
    const complete = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error("List transaction aborted"));
    });
    try {
      action(tx);
    } catch (error) {
      tx.abort();
      await complete.catch(() => {});
      throw error;
    }
    await complete;
  }

  function write(name, entry, rules, version) {
    return commit(["meta", "catalog", "rules"], tx => {
      tx.objectStore("meta").put(version, "version");
      if (entry) {
        tx.objectStore("catalog").put(entry, name);
        tx.objectStore("rules").put(rules, name);
      } else {
        tx.objectStore("catalog").delete(name);
        tx.objectStore("rules").delete(name);
      }
    });
  }

  function updateEntries(entries) {
    return commit(["catalog"], tx => {
      const catalog = tx.objectStore("catalog");
      for (const entry of entries) catalog.put(entry, entry.summary.name);
    });
  }

  function updateEntry(entry) { return updateEntries([entry]); }

  function prepareRestore(settings) {
    return commit(["meta"], tx => tx.objectStore("meta").put(settings, "restorePreviousSettings"), restoreCommit);
  }

  function finishRollback() {
    return commit(["meta"], tx => tx.objectStore("meta").delete("restorePreviousSettings"), restoreCommit);
  }

  function replaceAll(sources, version) {
    return commit(["meta", "catalog", "rules"], tx => {
      const catalog = tx.objectStore("catalog"), rules = tx.objectStore("rules"), meta = tx.objectStore("meta");
      catalog.clear();
      rules.clear();
      for (const source of sources) {
        catalog.put(source.entry, source.entry.summary.name);
        rules.put(source.rules, source.entry.summary.name);
      }
      meta.put(version, "version");
      meta.delete("restorePreviousSettings");
    }, restoreCommit);
  }

  const transferLifetime = 60 * 60 * 1000;

  function currentTransfer(record, now) {
    const created = record?.created;
    return Number.isSafeInteger(created) && created >= 0 && created <= now && now - created < transferLifetime;
  }

  function stageTransfer(token, blob) {
    return commit(["meta"], tx => tx.objectStore("meta").put({blob, created: Date.now()}, "transfer:" + token));
  }

  async function takeTransfer(token) {
    let blob;
    await commit(["meta"], tx => {
      const meta = tx.objectStore("meta");
      const key = "transfer:" + token;
      const request = meta.get(key);
      request.onsuccess = () => {
        // A sleeping browser can delay cleanup. Validate and consume in one transaction.
        if (currentTransfer(request.result, Date.now())) blob = request.result.blob;
        meta.delete(key);
      };
    });
    return blob;
  }

  function clearTransfer() {
    return commit(["meta"], tx => {
      const now = Date.now();
      const request = tx.objectStore("meta").openCursor(IDBKeyRange.bound("transfer:", "transfer:\uffff"));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (!currentTransfer(cursor.value, now)) cursor.delete();
        cursor.continue();
      };
    });
  }

  return Object.freeze({ snapshot, read, write, updateEntry, updateEntries, prepareRestore, finishRollback, replaceAll, stageTransfer, takeTransfer, clearTransfer });
})();
