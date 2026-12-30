// packages/viewer-core/src/local-recovery-store.js
// Reusable, product-agnostic IndexedDB local recovery store + debounced/periodic scheduler.
// - Matches backups by (moduleId, workspaceId, projectId, contentFingerprint).
// - Uses real IndexedDB transactions and monotonic writeSeq to prevent stale writes.
// - Never stores credentials and never makes network requests.
// - Surfaces storage errors gracefully so export stays available even when storage fails.

export const DEFAULT_RECOVERY_DB_NAME = 'covillaf-local-recovery';
export const DEFAULT_RECOVERY_STORE_NAME = 'draft_backups_v1';
const DB_VERSION = 1;

/**
 * Computes a deterministic content fingerprint for an original IFC byte buffer.
 * Uses SHA-256 via Web Crypto when available, falling back to a 64-bit FNV-1a + length hash.
 *
 * @param {Uint8Array|ArrayBuffer|string} input
 * @returns {Promise<string>}
 */
export async function computeContentFingerprint(input) {
  let bytes;
  if (typeof input === 'string') {
    bytes = new TextEncoder().encode(input);
  } else if (input instanceof Uint8Array) {
    bytes = input;
  } else if (input instanceof ArrayBuffer) {
    bytes = new Uint8Array(input);
  } else {
    return 'empty:0';
  }

  if (bytes.byteLength === 0) return 'empty:0';

  if (globalThis.crypto?.subtle?.digest) {
    try {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
      return `sha256:${hex}:${bytes.byteLength}`;
    } catch {
      /* fall through to deterministic FNV-1a */
    }
  }

  let h1 = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    h1 ^= BigInt(bytes[i]);
    h1 = (h1 * prime) & mask;
  }
  return `fnv64:${h1.toString(16).padStart(16, '0')}:${bytes.byteLength}`;
}

/**
 * Builds the scoped composite recovery key. Never includes credentials.
 */
export function buildRecoveryKey({
  moduleId = 'default',
  workspaceId = 'local-workspace',
  projectId = 'local',
  contentFingerprint = '',
} = {}) {
  const m = String(moduleId || 'default').trim().toLowerCase();
  const w = String(workspaceId || 'local-workspace').trim();
  const p = String(projectId || 'local').trim();
  const fp = String(contentFingerprint || '').trim();
  if (!fp) return '';
  return `${m}::${w}::${p}::${fp}`;
}

/**
 * Creates a generic, transactional IndexedDB local recovery store with stale-write protection.
 */
export function createLocalRecoveryStore({
  dbName = DEFAULT_RECOVERY_DB_NAME,
  storeName = DEFAULT_RECOVERY_STORE_NAME,
  indexedDBImpl = null,
} = {}) {
  const idb = indexedDBImpl || (typeof globalThis !== 'undefined' ? globalThis.indexedDB : null);
  let dbPromise = null;
  const seqByKey = new Map();

  function openDb() {
    if (!idb) {
      return Promise.reject(new Error('IndexedDB is unavailable in this browser context.'));
    }
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      let req;
      try {
        req = idb.open(dbName, DB_VERSION);
      } catch (err) {
        dbPromise = null;
        reject(err);
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(storeName)) {
          const store = db.createObjectStore(storeName, { keyPath: 'recoveryKey' });
          store.createIndex('byModule', 'moduleId', { unique: false });
          store.createIndex('byUpdatedAt', 'updatedAt', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error || new Error('Failed to open local recovery IndexedDB.'));
      };
    });
    return dbPromise;
  }

  return {
    isAvailable() {
      return Boolean(idb);
    },

    /**
     * Transactionally writes a recovery backup record, guarding against stale writes
     * via monotonic `writeSeq`. Returns `{ ok, stale, writeSeq, updatedAt }`.
     */
    async save(record) {
      if (!record?.recoveryKey) {
        throw new Error('recoveryKey is required to save a local backup.');
      }
      const key = String(record.recoveryKey);
      const nextSeq = Number.isFinite(record.writeSeq)
        ? Number(record.writeSeq)
        : (seqByKey.get(key) || 0) + 1;
      seqByKey.set(key, Math.max(seqByKey.get(key) || 0, nextSeq));

      const db = await openDb();
      return new Promise((resolve, reject) => {
        let tx;
        try {
          tx = db.transaction(storeName, 'readwrite');
        } catch (err) {
          reject(err);
          return;
        }
        const store = tx.objectStore(storeName);
        const getReq = store.get(key);
        let stale = false;
        const updatedAt = Number(record.updatedAt || Date.now());

        getReq.onsuccess = () => {
          const existing = getReq.result;
          if (existing && Number(existing.writeSeq || 0) > nextSeq) {
            stale = true;
            return;
          }
          const toStore = {
            recoveryKey: key,
            schemaVersion: 1,
            moduleId: String(record.moduleId || 'default'),
            workspaceId: String(record.workspaceId || 'local-workspace'),
            projectId: String(record.projectId || 'local'),
            contentFingerprint: String(record.contentFingerprint || ''),
            modelName: String(record.modelName || ''),
            writeSeq: nextSeq,
            updatedAt,
            payload: record.payload ?? {},
          };
          store.put(toStore);
        };
        getReq.onerror = () => reject(getReq.error || new Error('Failed to check existing backup.'));
        tx.oncomplete = () => resolve({ ok: !stale, stale, writeSeq: nextSeq, updatedAt });
        tx.onerror = () => reject(tx.error || new Error('Local recovery write transaction failed.'));
        tx.onabort = () => reject(tx.error || new Error('Local recovery write transaction aborted.'));
      });
    },

    async load(recoveryKey) {
      if (!recoveryKey) return null;
      const db = await openDb();
      return new Promise((resolve, reject) => {
        let tx;
        try {
          tx = db.transaction(storeName, 'readonly');
        } catch (err) {
          reject(err);
          return;
        }
        const req = tx.objectStore(storeName).get(String(recoveryKey));
        req.onsuccess = () => {
          const rec = req.result || null;
          if (rec && Number.isFinite(rec.writeSeq)) {
            seqByKey.set(String(recoveryKey), Math.max(seqByKey.get(String(recoveryKey)) || 0, Number(rec.writeSeq)));
          }
          resolve(rec);
        };
        req.onerror = () => reject(req.error || new Error('Failed to read local recovery backup.'));
      });
    },

    async remove(recoveryKey) {
      if (!recoveryKey) return false;
      const db = await openDb();
      return new Promise((resolve, reject) => {
        let tx;
        try {
          tx = db.transaction(storeName, 'readwrite');
        } catch (err) {
          reject(err);
          return;
        }
        tx.objectStore(storeName).delete(String(recoveryKey));
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error || new Error('Failed to delete local recovery backup.'));
        tx.onabort = () => reject(tx.error || new Error('Local recovery delete transaction aborted.'));
      });
    },
  };
}

/**
 * Debounced + periodic autosave scheduler:
 * - Saves after `debounceMs` (~500 ms) of inactivity.
 * - Also saves periodically every `maxIntervalMs` during continuous editing.
 * - Serializes flushes and prevents overlapping stale writes via monotonic generation numbers.
 */
export function createRecoveryScheduler({
  saveFn,
  debounceMs = 500,
  maxIntervalMs = 5000,
  onStatus = null,
} = {}) {
  let debounceTimer = null;
  let periodicTimer = null;
  let dirtyGeneration = 0;
  let flushedGeneration = 0;
  let inFlight = false;
  let disposed = false;

  const clearTimers = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (periodicTimer !== null) {
      clearTimeout(periodicTimer);
      periodicTimer = null;
    }
  };

  async function flushNow() {
    if (disposed || typeof saveFn !== 'function') return { ok: false, skipped: true };
    clearTimers();
    if (inFlight) return { ok: true, deferred: true };
    if (dirtyGeneration === 0 || dirtyGeneration <= flushedGeneration) {
      return { ok: true, noop: true };
    }

    const targetGen = dirtyGeneration;
    inFlight = true;
    onStatus?.({ state: 'saving', generation: targetGen });

    try {
      await saveFn({ writeSeq: targetGen });
      flushedGeneration = Math.max(flushedGeneration, targetGen);
      onStatus?.({ state: 'saved', generation: targetGen, savedAt: Date.now() });
      return { ok: true, generation: targetGen };
    } catch (err) {
      onStatus?.({
        state: 'failed',
        generation: targetGen,
        error: err?.message || String(err),
      });
      return { ok: false, error: err?.message || String(err) };
    } finally {
      inFlight = false;
      // If more edits arrived while saving, schedule another debounced flush
      if (!disposed && dirtyGeneration > flushedGeneration) {
        scheduleTimers();
      }
    }
  }

  function scheduleTimers() {
    if (disposed) return;
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void flushNow();
    }, debounceMs);

    // Periodic ceiling during continuous editing
    if (periodicTimer === null && maxIntervalMs > 0) {
      periodicTimer = setTimeout(() => {
        periodicTimer = null;
        void flushNow();
      }, maxIntervalMs);
    }
  }

  function markDirty() {
    if (disposed) return 0;
    dirtyGeneration += 1;
    scheduleTimers();
    return dirtyGeneration;
  }

  function dispose() {
    disposed = true;
    clearTimers();
  }

  return {
    markDirty,
    flushNow,
    dispose,
    getGeneration: () => dirtyGeneration,
    getFlushedGeneration: () => flushedGeneration,
  };
}
