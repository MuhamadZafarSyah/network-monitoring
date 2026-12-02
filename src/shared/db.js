/**
 * IndexedDB persistence layer for captured network entries.
 * Designed to survive Manifest V3 service worker hibernation.
 */

const DB_NAME = 'netpulse_db';
const DB_VERSION = 1;
const STORE_REQUESTS = 'requests';

let dbPromise = null;

/**
 * Open (or return cached) IndexedDB connection.
 * @returns {Promise<IDBDatabase>}
 */
export function openDb() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_REQUESTS)) {
        const store = db.createObjectStore(STORE_REQUESTS, { keyPath: 'id' });
        store.createIndex('byTabId', 'tabId', { unique: false });
        store.createIndex('byTabTime', ['tabId', 'startTime'], { unique: false });
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });

  return dbPromise;
}

/**
 * Execute an IndexedDB request inside a transaction.
 * @template T
 * @param {'readonly'|'readwrite'} mode
 * @param {(store: IDBObjectStore, tx: IDBTransaction) => IDBRequest<T> | void} fn
 * @returns {Promise<T>}
 */
async function withStore(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_REQUESTS, mode);
    const store = tx.objectStore(STORE_REQUESTS);
    let resultValue;

    const maybeReq = fn(store, tx);
    if (maybeReq && typeof maybeReq === 'object' && 'onsuccess' in maybeReq) {
      maybeReq.onsuccess = () => {
        resultValue = maybeReq.result;
      };
    }

    tx.oncomplete = () => resolve(resultValue);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Insert or replace a captured request entry.
 * @param {object} entry
 * @returns {Promise<void>}
 */
export function putRequest(entry) {
  return withStore('readwrite', (store) => store.put(entry));
}

/**
 * Insert or update multiple entries in one transaction.
 * @param {object[]} entries
 * @returns {Promise<void>}
 */
export function putRequestsBatch(entries) {
  if (!entries.length) return Promise.resolve();
  return withStore('readwrite', (store) => {
    for (const entry of entries) {
      store.put(entry);
    }
  });
}

/**
 * Read all requests for a given tab sorted ascending by startTime.
 * @param {number} tabId
 * @returns {Promise<object[]>}
 */
export async function getRequestsByTab(tabId) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_REQUESTS, 'readonly');
    const store = tx.objectStore(STORE_REQUESTS);
    const index = store.index('byTabTime');
    const range = IDBKeyRange.bound([tabId, -Infinity], [tabId, Infinity]);
    const req = index.getAll(range);

    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Remove all captured requests for a specific tab.
 * @param {number} tabId
 * @returns {Promise<void>}
 */
export async function clearTabRequests(tabId) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_REQUESTS, 'readwrite');
    const store = tx.objectStore(STORE_REQUESTS);
    const index = store.index('byTabId');
    const req = index.openKeyCursor(IDBKeyRange.only(tabId));

    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        store.delete(cursor.primaryKey);
        cursor.continue();
      }
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Enforce a per-tab ring buffer by deleting oldest entries beyond maxCount.
 * @param {number} tabId
 * @param {number} maxCount
 * @returns {Promise<number>} Number of pruned entries
 */
export async function pruneTabRequests(tabId, maxCount) {
  if (!Number.isFinite(maxCount) || maxCount <= 0) return 0;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_REQUESTS, 'readwrite');
    const store = tx.objectStore(STORE_REQUESTS);
    const index = store.index('byTabTime');
    const range = IDBKeyRange.bound([tabId, -Infinity], [tabId, Infinity]);
    const countReq = index.count(range);
    let deleted = 0;

    countReq.onsuccess = () => {
      const total = countReq.result || 0;
      const excess = total - maxCount;
      if (excess <= 0) return;

      const cursorReq = index.openKeyCursor(range, 'next');
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor && deleted < excess) {
          store.delete(cursor.primaryKey);
          deleted++;
          cursor.continue();
        }
      };
    };

    tx.oncomplete = () => resolve(deleted);
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Clear all requests across all tabs.
 * @returns {Promise<void>}
 */
export function clearAllRequests() {
  return withStore('readwrite', (store) => store.clear());
}

/**
 * Delete entries belonging to tabIds not present in the keepSet.
 * @param {Set<number>} keepTabIds
 * @returns {Promise<number>}
 */
export async function deleteTabsExcept(keepTabIds) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_REQUESTS, 'readwrite');
    const store = tx.objectStore(STORE_REQUESTS);
    const index = store.index('byTabId');
    const req = index.openKeyCursor();
    let removed = 0;

    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        if (!keepTabIds.has(cursor.key)) {
          store.delete(cursor.primaryKey);
          removed++;
        }
        cursor.continue();
      }
    };

    tx.oncomplete = () => resolve(removed);
    tx.onerror = () => reject(tx.error);
  });
}
