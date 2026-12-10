// conduit-takeoff/src/ui/session-autosave.js
// Invisible IndexedDB crash-protection autosave for in-progress Conduit Takeoff runs.
// Eliminates manual `.conduit.json` sidecar files while protecting mid-session work across tab refreshes.

const DB_NAME = 'covillaf-conduit-autosave-v1';
const STORE_NAME = 'sessions';
const SCRATCH_KEY = '__scratch__';

function buildSessionKey(sourceModel) {
  const sha = String(sourceModel?.sha256 || '').trim();
  const name = String(sourceModel?.name || '').trim();
  if (sha) return `sha:${sha}`;
  if (name) return `name:${name.toLowerCase()}`;
  return SCRATCH_KEY;
}

export function createConduitSessionAutosave({ state, els, api }) {
  let dbPromise = null;
  let saveTimer = null;

  function openDb() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'sessionKey' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return dbPromise;
  }

  async function saveNow() {
    const db = await openDb();
    if (!db) return false;
    const sessionKey = buildSessionKey(state.sourceModel);
    const runs = Array.isArray(state.network?.runs)
      ? state.network.runs
      : Object.values(state.network?.runs || {});
    const nodes = Array.isArray(state.network?.nodes)
      ? state.network.nodes
      : Object.values(state.network?.nodes || {});
    const markers = state.markerStore?.getAll?.() || [];

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        if (runs.length === 0 && markers.length === 0) {
          store.delete(sessionKey);
        } else {
          store.put({
            sessionKey,
            updatedAt: Date.now(),
            modelName: state.sourceModel?.name || '',
            network: {
              nodes: nodes.map((n) => ({ ...n })),
              runs: runs.map((r) => ({ ...r, nodeIds: [...(r.nodeIds || [])] })),
              nextId: Number(state.network?.nextId) || nodes.length + runs.length + 1,
            },
            markers: markers.map((m) => ({
              ...m,
              position: m.position ? { ...m.position } : null,
            })),
            settings: { ...state.settings },
          });
        }
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  function scheduleSave(delayMs = 450) {
    if (saveTimer != null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void saveNow();
    }, delayMs);
  }

  async function restoreForModel(sourceModel = state.sourceModel) {
    const currentRuns = Array.isArray(state.network?.runs)
      ? state.network.runs
      : Object.values(state.network?.runs || {});
    if (currentRuns.length > 0) return false;

    const db = await openDb();
    if (!db) return false;
    const sessionKey = buildSessionKey(sourceModel);

    const record = await new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(sessionKey);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });

    if (!record || !Array.isArray(record.network?.runs) || record.network.runs.length === 0) {
      return false;
    }

    state.network = state.backend.createNetwork();
    state.network.nodes = (record.network.nodes || []).map((n) => ({ ...n }));
    state.network.runs = record.network.runs.map((r) => ({ ...r, nodeIds: [...(r.nodeIds || [])] }));
    state.network.nextId =
      Number(record.network.nextId) || state.network.nodes.length + state.network.runs.length + 1;

    if (record.settings && typeof record.settings === 'object') {
      state.settings = { ...state.settings, ...record.settings };
      if (els?.wasteFactorInput && Number.isFinite(Number(state.settings.wasteFactor))) {
        els.wasteFactorInput.value = Math.round(state.settings.wasteFactor * 100);
      }
    }

    if (Array.isArray(record.markers) && state.markerStore?.add) {
      state.markerStore.clear?.();
      for (const mk of record.markers) {
        if (mk?.position) {
          state.markerStore.add({
            type: mk.type || 'pull-box',
            position: { ...mk.position },
            runId: mk.runId ?? null,
            notes: mk.notes || '',
          });
        }
      }
    }

    api.drawingTool?.renderRuns?.(state.network);
    api.renderRunsList?.(api.drawingTool);
    api.renderSummary?.();
    api.updatePropertiesPalette?.();
    api.refreshFloatingTags?.();
    api.refreshRibbon?.();

    const msg = `Restored ${state.network.runs.length} in-progress conduit run(s) from browser autosave.`;
    if (els?.statusText) els.statusText.textContent = msg;
    api.ribbonApi?.setStatus?.('status-text', msg);
    return true;
  }

  state.commandStack?.subscribe?.(() => scheduleSave());

  const autosaveApi = {
    saveNow,
    scheduleSave,
    restoreForModel,
  };
  api.sessionAutosave = autosaveApi;
  return autosaveApi;
}
