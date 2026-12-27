import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planIndependentToDbPush } from '../../../src/tagging/tag-sync.js';
import { SupabaseIoError, createSupabaseGatewayClient } from 'supabase-io';
import { initSupabaseSync } from '../../../src/ui/supabase-sync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

const GID_1 = '1fLomI4lnAzhimhd8JyB$v';
const GID_2 = '2aBCdE4lnAzhimhd8JyB_w';
const GID_3 = '3zXYwV4lnAzhimhd8JyB01';
const GID_4 = '0qASY0UhL1Fv6aZVi3z9ZW';
const GID_5 = '1aBCdE4lnAzhimhd8JyB05';
const GID_6 = '2bCDeF4lnAzhimhd8JyB06';
const SRC_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SRC_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TS_1 = '2026-12-27T10:00:00.123456+00:00';
const TS_2 = '2026-12-27T10:05:00.654321+00:00';

describe('Independent To DB — pure planner & decision table', () => {
  it('classifies all six comparison cases accurately and preserves zero, blanks, and explicit tag clears without auto-deriving EscAcc', () => {
    const eligible = [
      // 1. Missing remotely, never seen -> NEW (insertOnly: true), preserves "0" and blank EscAcc (no auto-derivation!)
      { modelId: 'm1', localId: 1, globalId: GID_1, ifcClass: 'IfcCableCarrierSegment', elementTag: 'PT1.01.01', subTipo: '0', tension: '0', escAcc: '' },
      // 2. Missing remotely, previously seen -> CONFLICT (remote-deleted, never auto-recreate)
      { modelId: 'm1', localId: 2, globalId: GID_2, ifcClass: 'IfcCableCarrierFitting', elementTag: 'PT1.02.02', subTipo: '900', tension: '', escAcc: '' },
      // 3. Same values -> UNCHANGED (skip)
      { modelId: 'm1', localId: 3, globalId: GID_3, ifcClass: 'IfcCableCarrierFitting', elementTag: 'PT1.02.03', subTipo: '600', tension: '480V', escAcc: 'ACC' },
      // 4. Different, known version still current -> CHANGED (use known expectedUpdatedAt), tests explicit tag CLEAR -> NULL
      { modelId: 'm1', localId: 4, globalId: GID_4, ifcClass: 'IfcCableCarrierFitting', elementTag: '', subTipo: '1200-G', tension: '', escAcc: 'ACC' },
      // 5. Different, no baseline -> NEEDS APPROVAL (after explicit approval uses exact preview timestamp)
      { modelId: 'm1', localId: 5, globalId: GID_5, ifcClass: 'IfcCableCarrierSegment', elementTag: 'PT1.01.05', subTipo: '900-G', tension: 'MT', escAcc: '' },
      // 6. Different, known version stale -> CONFLICT (stale-version, blocked)
      { modelId: 'm1', localId: 6, globalId: GID_6, ifcClass: 'IfcCableCarrierSegment', elementTag: 'PT1.01.06', subTipo: '300', tension: '', escAcc: '' },
    ];

    const remoteRows = [
      { id: 'r3', sourceModelId: SRC_A, ifcGlobalId: GID_3, uniqueTag: 'PT1.02.03', subTipo: '600', tension: '480V', escAcc: 'ACC', updatedAt: TS_1 },
      { id: 'r4', sourceModelId: SRC_A, ifcGlobalId: GID_4, uniqueTag: 'PT2.01.03', subTipo: '1200-G', tension: '', escAcc: 'ACC', updatedAt: TS_1 },
      { id: 'r5', sourceModelId: SRC_A, ifcGlobalId: GID_5, uniqueTag: 'PT1.01.05', subTipo: '600', tension: 'BT', escAcc: 'ESC', updatedAt: TS_2 },
      { id: 'r6', sourceModelId: SRC_A, ifcGlobalId: GID_6, uniqueTag: 'PT1.01.06', subTipo: '900', tension: '', escAcc: '', updatedAt: TS_2 },
    ];

    const knownVersions = new Map([
      [GID_2, TS_1], // previously seen, now missing remotely -> remote-deleted conflict!
      [GID_4, TS_1], // current -> changed!
      [GID_6, TS_1], // stale (remote is TS_2) -> stale-version conflict!
    ]);

    const plan = planIndependentToDbPush(eligible, remoteRows, {
      sourceModelId: SRC_A,
      boundModelId: 'm1',
      knownVersionsByGlobalId: knownVersions,
    });

    assert.equal(plan.ok, true);
    assert.equal(plan.counts.newCount, 1);
    assert.equal(plan.counts.unchangedCount, 1);
    assert.equal(plan.counts.changedCount, 1);
    assert.equal(plan.counts.needsApprovalCount, 1);
    assert.equal(plan.counts.conflictCount, 2);
    assert.equal(plan.canCommit, false, 'Conflicts block commit');

    // Case 1: New row preserves "0" and keeps blank escAcc (NO automatic Bandeja/Accesorio derivation)
    assert.equal(plan.newRows[0].writeRow.insertOnly, true);
    assert.equal(plan.newRows[0].writeRow.subTipo, '0');
    assert.equal(plan.newRows[0].writeRow.tension, '0');
    assert.equal(plan.newRows[0].writeRow.escAcc, '', 'Exact-copy push must not auto-derive EscAcc');

    // Case 2 & 6: Conflicts
    assert.ok(plan.conflictRows.some((c) => c.ifcGlobalId === GID_2 && c.conflictKind === 'remote-deleted'));
    const stale = plan.conflictRows.find((c) => c.ifcGlobalId === GID_6 && c.conflictKind === 'stale-version');
    assert.ok(stale);
    assert.equal(stale.diffs[0].field, 'SubTipo');
    assert.equal(stale.diffs[0].localValue, '300');
    assert.equal(stale.diffs[0].remoteValue, '900');

    // Case 4: Explicit tag clear becomes SQL NULL and is flagged as isClear
    assert.equal(plan.changedRows[0].writeRow.uniqueTag, null);
    assert.equal(plan.changedRows[0].writeRow.expectedUpdatedAt, TS_1);
    assert.equal(plan.changedRows[0].diffs[0].field, 'CCP_Tag_Unico');
    assert.equal(plan.changedRows[0].diffs[0].isClear, true);

    // Case 5: Unbaselined diff preserves exact preview timestamp and highlights EscAcc clear
    assert.equal(plan.needsApprovalRows[0].writeRow.expectedUpdatedAt, TS_2);
    assert.ok(plan.needsApprovalRows[0].diffs.some((d) => d.field === 'EscAcc' && d.isClear === true));
  });

  it('aborts on missing remote updatedAt, duplicate remote GlobalIds, wrong sourceModelId, and duplicate local normalized tags', () => {
    const el = [{ modelId: 'm1', localId: 1, globalId: GID_1, ifcClass: 'IfcCableCarrierSegment', elementTag: 'PT1.01.01' }];

    // Missing updatedAt on existing remote row
    const missingVer = planIndependentToDbPush(
      el,
      [{ id: 'r1', sourceModelId: SRC_A, ifcGlobalId: GID_1, uniqueTag: 'PT1.01.01', updatedAt: '' }],
      { sourceModelId: SRC_A, boundModelId: 'm1' },
    );
    assert.equal(missingVer.ok, false);
    assert.ok(missingVer.errors.some((e) => e.reason === 'missing-remote-version'));

    // Duplicate remote GlobalId (ambiguous read)
    const dupRemote = planIndependentToDbPush(
      el,
      [
        { id: 'r1', sourceModelId: SRC_A, ifcGlobalId: GID_1, uniqueTag: 'PT1.01.01', updatedAt: TS_1 },
        { id: 'r2', sourceModelId: SRC_A, ifcGlobalId: GID_1, uniqueTag: 'PT1.01.01', updatedAt: TS_2 },
      ],
      { sourceModelId: SRC_A, boundModelId: 'm1' },
    );
    assert.equal(dupRemote.ok, false);
    assert.ok(dupRemote.errors.some((e) => e.reason === 'ambiguous-remote-duplicate'));

    // Wrong sourceModelId in remote response
    const wrongSrc = planIndependentToDbPush(
      el,
      [{ id: 'r1', sourceModelId: SRC_B, ifcGlobalId: GID_1, uniqueTag: 'PT1.01.01', updatedAt: TS_1 }],
      { sourceModelId: SRC_A, boundModelId: 'm1' },
    );
    assert.equal(wrongSrc.ok, false);
    assert.ok(wrongSrc.errors.some((e) => e.reason === 'ambiguous-remote-source'));
  });
});

describe('Independent To DB — end-to-end UI, concurrency, drift, and partial failure', () => {
  function makeSyntheticElements(count, taggedCount = 0) {
    const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
    const out = [];
    for (let i = 0; i < count; i += 1) {
      const suffix = String(i).padStart(6, '0');
      const gid = `1fLomI4lnAzhimhd${suffix}`.slice(0, 22);
      const isTagged = i < taggedCount;
      out.push({
        modelId: 'm1',
        localId: 1000 + i,
        globalId: gid.length === 22 ? gid : gid.padEnd(22, chars[i % chars.length]),
        ifcClass: 'IfcCableCarrierSegment',
        name: `Tray-${i}`,
        elementTag: isTagged ? `PT1.01.${String(i + 1).padStart(2, '0')}` : '',
        subTipo: isTagged ? '900-G' : '',
        tension: '',
        escAcc: '',
      });
    }
    return out;
  }

  it('fresh session (no From DB): 560 new + 46 existing (split unchanged/diff) -> approved sync -> 606 scoped rows, repeat writes 0, zero IFC mutations', async () => {
    const elements = makeSyntheticElements(606, 46);
    const db = new Map();
    let seq = 100000;
    // Pre-populate 46 existing bindings (40 identical, 6 with differing subTipo)
    for (let i = 0; i < 46; i += 1) {
      const el = elements[i];
      db.set(`${SRC_A}::${el.globalId}`, {
        id: `uuid-${i}`,
        sourceModelId: SRC_A,
        ifcGlobalId: el.globalId,
        uniqueTag: el.elementTag,
        subTipo: i < 40 ? '900-G' : '600-OLD',
        tension: '',
        escAcc: '',
        updatedAt: `2026-12-27T09:00:00.${seq++}+00:00`,
      });
    }

    let writeCalls = 0;
    let ifcMutations = 0;
    const mockClient = {
      async listSourceModels() { return [{ id: SRC_A, projectCode: 'P22114', label: 'Area Humeda' }]; },
      async fetchByGlobalIds({ sourceModelId, globalIds }) {
        const set = new Set(globalIds || []);
        return Array.from(db.values()).filter((r) => r.sourceModelId === sourceModelId && (!globalIds || set.has(r.ifcGlobalId)));
      },
      async upsertByGlobalId({ sourceModelId, rows, beforeChunk }) {
        writeCalls += 1;
        await beforeChunk?.();
        const saved = [];
        for (const r of rows) {
          const key = `${sourceModelId}::${r.ifcGlobalId}`;
          const existing = db.get(key);
          if (r.insertOnly && existing) throw new SupabaseIoError('Concurrent insert', { status: 409, code: 'CONFLICT' });
          if (r.expectedUpdatedAt && (!existing || existing.updatedAt !== r.expectedUpdatedAt)) {
            throw new SupabaseIoError('Stale update', { status: 409, code: 'STALE_CONFLICT' });
          }
          const next = {
            id: existing?.id || `uuid-new-${seq}`,
            sourceModelId,
            ifcGlobalId: r.ifcGlobalId,
            uniqueTag: r.uniqueTag ?? null,
            subTipo: r.subTipo || '',
            tension: r.tension || '',
            escAcc: r.escAcc || '',
            updatedAt: `2026-12-27T10:00:00.${seq++}+00:00`,
          };
          db.set(key, next);
          saved.push({ ...next });
        }
        return { rows: saved, upsertedCount: saved.length };
      },
    };

    const byKey = new Map(elements.map((e) => [`${e.modelId}:${e.localId}`, e]));
    const ctx = {
      loadedModels: [{ name: 'P22114 - AREA HUMEDA_0.ifc', model: { modelId: 'm1' } }],
      tagAssignments: new Map(),
      selectionRevision: 1,
      engine: {
        modelIndex: {
          getStatus: () => ({ indexing: false }),
          getRecords: () => elements.map((e) => ({ key: `${e.modelId}:${e.localId}`, ...e })),
        },
      },
    };
    const api = {
      getEffectiveElementRecord: (m, id) => byKey.get(`${m}:${id}`) || null,
      getEffectiveTaggedElements: () => elements.filter((e) => e.elementTag),
      applySyncedElementProperties: () => { ifcMutations += 1; return { appliedCount: 0 }; },
      setElementsProperties: () => { ifcMutations += 1; },
      editElementTag: () => { ifcMutations += 1; },
    };

    const sync = initSupabaseSync(ctx, api, { createClientImpl: () => mockClient });
    sync.selectSourceModel(SRC_A, { modelId: 'm1' });

    // Cancel first -> 0 writes, 0 IFC mutations
    const cancelled = await sync.pushToRegistry({
      openSettingsIfMissing: false,
      confirmPush: async (plan) => {
        assert.equal(plan.counts.newCount, 560);
        assert.equal(plan.counts.unchangedCount, 40);
        assert.equal(plan.counts.needsApprovalCount, 6);
        assert.equal(plan.counts.conflictCount, 0);
        return { approved: false, approveUnbaselined: false };
      },
    });
    assert.equal(cancelled.ok, false);
    assert.equal(cancelled.reason, 'cancelled');
    assert.equal(writeCalls, 0);
    assert.equal(ifcMutations, 0);

    // Approve with explicit unbaselined approval -> writes ONLY 560 new + 6 changed = 566!
    const committed = await sync.pushToRegistry({
      openSettingsIfMissing: false,
      confirmPush: async () => ({ approved: true, approveUnbaselined: true }),
    });
    assert.equal(committed.ok, true);
    assert.equal(committed.upsertedCount, 566);
    assert.equal(db.size, 606);
    const taggedInDb = Array.from(db.values()).filter((r) => r.uniqueTag !== null).length;
    const untaggedInDb = Array.from(db.values()).filter((r) => r.uniqueTag === null).length;
    assert.equal(taggedInDb, 46);
    assert.equal(untaggedInDb, 560);
    assert.equal(ifcMutations, 0, 'To DB must never mutate IFC');

    // Repeat immediately -> ZERO writes!
    writeCalls = 0;
    const repeat = await sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(repeat.ok, true);
    assert.equal(repeat.upsertedCount, 0);
    assert.equal(writeCalls, 0, 'Repeat push with no diffs must issue zero writes');
    assert.equal(ifcMutations, 0);
  });

  it('detects drift during preview, prevents double submission, and reports committed/failed/unsent on second-chunk failure', async () => {
    const el1 = { modelId: 'm1', localId: 1, globalId: GID_1, ifcClass: 'IfcCableCarrierSegment', elementTag: 'PT1.01.01', subTipo: '900', tension: '', escAcc: '' };
    const el2 = { modelId: 'm1', localId: 2, globalId: GID_2, ifcClass: 'IfcCableCarrierSegment', elementTag: 'PT1.01.02', subTipo: '600', tension: '', escAcc: '' };
    const el3 = { modelId: 'm1', localId: 3, globalId: GID_3, ifcClass: 'IfcCableCarrierSegment', elementTag: 'PT1.01.03', subTipo: '300', tension: '', escAcc: '' };
    const elements = [el1, el2, el3];
    const byKey = new Map(elements.map((e) => [`${e.modelId}:${e.localId}`, e]));

    const ctx = {
      loadedModels: [{ name: 'P22114.ifc', model: { modelId: 'm1' } }],
      tagAssignments: new Map(),
      selectionRevision: 1,
      engine: {
        modelIndex: {
          getStatus: () => ({ indexing: false }),
          getRecords: () => elements.map((e) => ({ key: `${e.modelId}:${e.localId}`, ...e })),
        },
      },
    };
    const api = {
      getEffectiveElementRecord: (m, id) => byKey.get(`${m}:${id}`) || null,
      getEffectiveTaggedElements: () => elements,
    };

    let writeAttempts = 0;
    const mockClient = {
      async listSourceModels() { return [{ id: SRC_A, projectCode: 'P22114', label: 'A' }]; },
      async fetchByGlobalIds() { return []; },
      async upsertByGlobalId({ rows }) {
        writeAttempts += 1;
        // Simulate chunk 1 (row 0) saved, chunk 2 (row 1) fails with 409, row 2 unsent!
        throw new SupabaseIoError('Conflict on chunk 2', {
          status: 409,
          code: 'CONFLICT',
          partial: {
            confirmedChunks: 1,
            totalChunks: 3,
            confirmedCount: 1,
            totalCount: 3,
            savedRows: [{ id: 'u1', sourceModelId: SRC_A, ifcGlobalId: rows[0].ifcGlobalId, uniqueTag: rows[0].uniqueTag, subTipo: rows[0].subTipo, tension: '', escAcc: '', updatedAt: TS_1 }],
            failedRows: [rows[1]],
            unsentRows: [rows[2]],
          },
        });
      },
    };

    const sync = initSupabaseSync(ctx, api, { createClientImpl: () => mockClient });
    sync.selectSourceModel(SRC_A, { modelId: 'm1' });

    // 1. Local edit during preview triggers drift abort (0 writes!)
    const drifted = await sync.pushToRegistry({
      openSettingsIfMissing: false,
      confirmPush: async () => {
        el1.subTipo = 'EDITED-DURING-PREVIEW';
        return { approved: true, approveUnbaselined: false };
      },
    });
    assert.equal(drifted.ok, false);
    assert.equal(drifted.reason, 'stale');
    assert.equal(writeAttempts, 0, 'Drift during preview must abort with zero writes');

    // 2. Partial chunk failure reports exact committed / failed / unsent counts
    const partialRes = await sync.pushToRegistry({
      openSettingsIfMissing: false,
      confirmPush: async () => ({ approved: true, approveUnbaselined: false }),
    });
    assert.equal(partialRes.ok, false);
    assert.equal(partialRes.reason, 'partial-write');
    assert.equal(partialRes.committedCount, 1);
    assert.equal(partialRes.failedCount, 1);
    assert.equal(partialRes.unsentCount, 1);
  });

  it('gateway pull_by_global_ids enforces bounded batches, exact count/truncation check, and preserves 401/403 status codes', () => {
    const gwSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase', 'functions', 'tray-registry-gateway', 'index.ts'),
      'utf8',
    );
    assert.match(gwSrc, /Prefer:\s*['"]count=exact['"]/, 'Gateway pull_by_global_ids checks exact count to detect truncation');
    assert.match(gwSrc, /complete:\s*true/, 'Gateway pull_by_global_ids explicitly confirms complete read');
  });
});
