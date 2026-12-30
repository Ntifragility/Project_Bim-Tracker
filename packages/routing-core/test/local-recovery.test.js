import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeContentFingerprint,
  buildRecoveryKey,
  createLocalRecoveryStore,
  createRecoveryScheduler,
} from 'viewer-core';
import { initSessionAutosave } from '../../../src/ui/session-autosave.js';
import { exportUnifiedIfcAsync } from '../../../src/ui/unified-export.js';
import { extractTraySystemAssignmentsFromIfc } from '../../../src/ifc/ifc-tag-exporter.js';

// Lightweight in-memory IndexedDB fake implementing real transaction semantics
function createMemoryIndexedDB({ failOnWrite = false, failOnRead = false } = {}) {
  const tables = new Map();
  const getTable = (name) => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name);
  };
  return {
    open(_dbName, _ver) {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: (n) => tables.has(n) },
          createObjectStore(n) {
            getTable(n);
            return { createIndex() {} };
          },
          close() {},
          transaction(storeName, mode) {
            const table = getTable(storeName);
            let writePending = false;
            const tx = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              error: null,
              objectStore() {
                return {
                  get(key) {
                    const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                    queueMicrotask(() => {
                      if (failOnRead && mode === 'readonly') {
                        r.error = new Error('IndexedDB read blocked');
                        r.onerror?.();
                        return;
                      }
                      r.result = table.has(key) ? structuredClone(table.get(key)) : undefined;
                      r.onsuccess?.();
                      queueMicrotask(() => {
                        if (!writePending) tx.oncomplete?.();
                      });
                    });
                    return r;
                  },
                  put(val) {
                    writePending = true;
                    queueMicrotask(() => {
                      if (failOnWrite) {
                        tx.error = new Error('QuotaExceededError');
                        tx.onerror?.();
                        return;
                      }
                      table.set(val.recoveryKey, structuredClone(val));
                      tx.oncomplete?.();
                    });
                  },
                  delete(key) {
                    queueMicrotask(() => {
                      table.delete(key);
                      tx.oncomplete?.();
                    });
                  },
                };
              },
            };
            return tx;
          },
        };
        req.result = db;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
    _dump(storeName) {
      return getTable(storeName);
    },
  };
}

const SAMPLE_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('area.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#100=IFCCABLECARRIERFITTING('1fLomI4lnAzhimhd8JyB$v',$,'BANDEJA - Bend',$,$,$,$,'ORIG');
#101=IFCCABLECARRIERSEGMENT('2aBCdE4lnAzhimhd8JyB_w',$,'BANDEJA - Straight',$,$,$,$,'ORIG2');
ENDSEC;
END-ISO-10303-21;
`;

const DIFFERENT_IFC = SAMPLE_IFC.replace('BANDEJA - Bend', 'BANDEJA - Different Model');

describe('Phase 2 — Generic IndexedDB local recovery store & Cable Tray adapter', () => {
  it('prevents stale writes via monotonic writeSeq and matches strictly by module + workspace + project + contentFingerprint', async () => {
    const memIdb = createMemoryIndexedDB();
    const store = createLocalRecoveryStore({ indexedDBImpl: memIdb });
    const fpA = await computeContentFingerprint(SAMPLE_IFC);
    const fpB = await computeContentFingerprint(DIFFERENT_IFC);
    assert.notEqual(fpA, fpB, 'Different IFC content must produce different fingerprints');

    const key = buildRecoveryKey({ moduleId: 'cable-tray', workspaceId: 'user-1', projectId: 'P22114', contentFingerprint: fpA });
    const r2 = await store.save({ recoveryKey: key, moduleId: 'cable-tray', workspaceId: 'user-1', projectId: 'P22114', contentFingerprint: fpA, writeSeq: 5, payload: { v: 'newer' } });
    assert.equal(r2.ok, true);

    // Out-of-order stale write (writeSeq 3 < 5) must be ignored!
    const rStale = await store.save({ recoveryKey: key, moduleId: 'cable-tray', workspaceId: 'user-1', projectId: 'P22114', contentFingerprint: fpA, writeSeq: 3, payload: { v: 'stale' } });
    assert.equal(rStale.stale, true);

    const loaded = await store.load(key);
    assert.equal(loaded.payload.v, 'newer');

    // Different project or different IFC content does not match
    const wrongProjKey = buildRecoveryKey({ moduleId: 'cable-tray', workspaceId: 'user-1', projectId: 'OTHER', contentFingerprint: fpA });
    const wrongFileKey = buildRecoveryKey({ moduleId: 'cable-tray', workspaceId: 'user-1', projectId: 'P22114', contentFingerprint: fpB });
    assert.equal(await store.load(wrongProjKey), null);
    assert.equal(await store.load(wrongFileKey), null);
  });

  it('refresh recovery: restores tag, property, and appearance edits (incl. clears), preserves backup after export, and exports offline after restoration', async () => {
    const memIdb = createMemoryIndexedDB();
    const store = createLocalRecoveryStore({ indexedDBImpl: memIdb });
    const srcBytes = new TextEncoder().encode(SAMPLE_IFC);

    // Session 1: edit tag, explicit clear, property edit, and color edit -> save
    const ctx1 = {
      loadedModels: [{ name: 'P22114.ifc', uuid: 'm1', sourceIfcBytes: srcBytes }],
      tagAssignments: new Map([
        ['m1:100', { modelId: 'm1', localId: 100, elementTag: 'PT4.02.04', systemTag: 'LY-009-PT4', plano: 'LY-009', subTipo: '1200-G' }],
        ['m1:101', { modelId: 'm1', localId: 101, elementTag: '', delete: true, plano: 'LY-009' }], // explicit clear!
      ]),
      pendingIfcPropertyEdits: new Map([
        ['m1:100::BIM_TRACKER_EDIT::WBS', { modelId: 'm1', localId: 100, propertySet: 'BIM_TRACKER_EDIT', property: 'WBS', valueType: 'IFCIDENTIFIER', value: 'WBS-99' }],
      ]),
      pendingIfcColorEdits: new Map([
        ['m1:100', { modelId: 'm1', localId: 100, color: '#22c55e', transparency: 0.25 }],
      ]),
    };
    const api1 = {};
    const auto1 = initSessionAutosave(ctx1, {}, api1, {
      storeImpl: store,
      debounceMs: 20,
      maxIntervalMs: 100,
      getScopeContext: () => ({ workspaceId: 'local-workspace', projectId: 'P22114' }),
    });
    auto1.scheduleSave();
    await auto1.flushSaveNow();
    assert.equal(auto1.getStatus().state, 'saved');
    auto1.dispose();

    // Session 2 (after browser refresh, even with renamed file!):
    // First test "Continue without restoring" -> backup preserved, ctx stays clean!
    const ctx2 = {
      loadedModels: [{ name: 'P22114_renamed.ifc', uuid: 'm2', sourceIfcBytes: srcBytes }],
      tagAssignments: new Map(),
      pendingIfcPropertyEdits: new Map(),
      pendingIfcColorEdits: new Map(),
    };
    const auto2Continue = initSessionAutosave(ctx2, {}, {}, {
      storeImpl: store,
      getScopeContext: () => ({ workspaceId: 'local-workspace', projectId: 'P22114' }),
      promptRestore: async () => 'continue',
    });
    const contRes = await auto2Continue.restoreForModelEntry(ctx2.loadedModels[0]);
    assert.equal(contRes.found, true);
    assert.equal(contRes.action, 'continued');
    assert.equal(ctx2.tagAssignments.size, 0, 'Continue without restoring leaves session clean');
    auto2Continue.dispose();

    // Now test "Restore" -> rehydrates tags (incl. clear), properties, and colors, then offline IFC export succeeds!
    const auto2Restore = initSessionAutosave(ctx2, {}, {}, {
      storeImpl: store,
      getScopeContext: () => ({ workspaceId: 'local-workspace', projectId: 'P22114' }),
      promptRestore: async () => 'restore',
    });
    const restRes = await auto2Restore.restoreForModelEntry(ctx2.loadedModels[0]);
    assert.equal(restRes.found, true);
    assert.equal(restRes.action, 'restored');
    assert.equal(ctx2.tagAssignments.get('m2:100').elementTag, 'PT4.02.04');
    assert.equal(ctx2.tagAssignments.get('m2:101').delete, true, 'Explicit clear preserved across recovery');
    assert.equal(ctx2.pendingIfcPropertyEdits.size, 1);
    assert.equal(ctx2.pendingIfcColorEdits.size, 1);

    // Offline export after restoration produces valid IFC with restored edits AND preserves backup!
    const downloads = [];
    const exp = await exportUnifiedIfcAsync({
      loadedModels: ctx2.loadedModels,
      pendingIfcPropertyEdits: ctx2.pendingIfcPropertyEdits,
      pendingIfcColorEdits: ctx2.pendingIfcColorEdits,
      tagAssignments: ctx2.tagAssignments,
      preferWorker: false,
      triggerDownload: (b, n) => downloads.push({ b, n }),
    });
    assert.equal(exp.ok, true);
    assert.equal(downloads.length, 1);
    const reread = extractTraySystemAssignmentsFromIfc(downloads[0].b, { includeEmpty: true });
    assert.equal(reread.get(100).elementTag, 'PT4.02.04');
    assert.equal(reread.get(100).subTipo, '1200-G');

    // Backup MUST still exist after export until explicitly discarded!
    const stillThere = await auto2Restore.restoreForModelEntry(ctx2.loadedModels[0]);
    assert.equal(stillThere.found, true, 'Backup preserved after export until explicitly discarded');

    // Explicit discard removes backup
    await auto2Restore.discardBackupForModel(ctx2.loadedModels[0]);
    const afterDiscard = await auto2Restore.restoreForModelEntry(ctx2.loadedModels[0]);
    assert.equal(afterDiscard.found, false);
    auto2Restore.dispose();
  });

  it('storage failure sets status=failed without throwing and keeps offline IFC export available', async () => {
    const failingIdb = createMemoryIndexedDB({ failOnWrite: true });
    const store = createLocalRecoveryStore({ indexedDBImpl: failingIdb });
    const srcBytes = new TextEncoder().encode(SAMPLE_IFC);

    const ctx = {
      loadedModels: [{ name: 'P22114.ifc', uuid: 'm1', sourceIfcBytes: srcBytes }],
      tagAssignments: new Map([
        ['m1:100', { modelId: 'm1', localId: 100, elementTag: 'PT4.02.04', plano: 'LY-009' }],
      ]),
      pendingIfcPropertyEdits: new Map(),
      pendingIfcColorEdits: new Map(),
    };
    const auto = initSessionAutosave(ctx, {}, {}, { storeImpl: store });
    auto.scheduleSave();
    const res = await auto.flushSaveNow();
    assert.equal(res.ok, false);
    assert.equal(auto.getStatus().state, 'failed');
    auto.dispose();

    // Export remains 100% functional even after storage failure
    const downloads = [];
    const exp = await exportUnifiedIfcAsync({
      loadedModels: ctx.loadedModels,
      tagAssignments: ctx.tagAssignments,
      preferWorker: false,
      triggerDownload: (b, n) => downloads.push({ b, n }),
    });
    assert.equal(exp.ok, true);
    assert.equal(downloads.length, 1);
  });

  it('scheduler saves after ~500 ms inactivity and periodically during continuous editing', async () => {
    const saves = [];
    const sched = createRecoveryScheduler({
      debounceMs: 40,
      maxIntervalMs: 90,
      saveFn: async ({ writeSeq }) => { saves.push(writeSeq); },
    });
    // Continuous editing every 25ms for 120ms -> periodic timer MUST trigger even though debounce keeps resetting!
    for (let i = 0; i < 5; i += 1) {
      sched.markDirty();
      await new Promise((r) => setTimeout(r, 25));
    }
    await new Promise((r) => setTimeout(r, 60));
    sched.dispose();
    assert.ok(saves.length >= 2, `Expected periodic + final debounced save, got ${saves.length}`);
  });
});
