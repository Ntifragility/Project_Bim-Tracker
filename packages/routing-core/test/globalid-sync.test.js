import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isValidIfcGlobalId,
  isEligibleTrayElement,
  validateSyncSourceElements,
  extractGlobalIdUpsertRows,
  computeGlobalIdSyncPlan,
} from '../../../src/tagging/tag-sync.js';
import {
  extractTraySystemAssignmentsFromIfc,
  addTraySystemAssignmentsToIfc,
} from '../../../src/ifc/ifc-tag-exporter.js';
import {
  normalizeCcpTrayPropertyName,
  normalizeCcpTraySystemBag,
  buildCustomFieldCatalog,
  normalizeFieldRef,
  resolveFieldValuesForRecord,
  matchesQuickSearchRecord,
} from 'viewer-core';
import {
  SupabaseIoError,
  createSupabaseGatewayClient,
  createSupabaseRegistryClient,
} from 'supabase-io';
import { validateTrayTags } from '../../../src/tagging/tag-integrity.js';
import { validateTagIntegrity } from '../../../src/ifc/tag-validator.js';
import { initSupabaseSync } from '../../../src/ui/supabase-sync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

const GID_A = '1fLomI4lnAzhimhd8JyB$v'; // Real P22114 #37102 GlobalId
const GID_B = '2aBCdE4lnAzhimhd8JyB_w';
const GID_C = '3zXYwV4lnAzhimhd8JyB01';

const SAMPLE_LEGACY_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('legacy.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#100=IFCCABLECARRIERFITTING('${GID_A}',$,'BANDEJA - Horizontal_Bend_90',$,$,$,$,'6522219');
#201=IFCPROPERTYSINGLEVALUE('SystemTag',$,IFCLABEL('LY-009-PT4'),$);
#202=IFCPROPERTYSINGLEVALUE('ElementTag',$,IFCLABEL('PT4.02.04'),$);
#203=IFCPROPERTYSINGLEVALUE('ComponentId',$,IFCLABEL('COMP-OLD'),$);
#204=IFCPROPERTYSINGLEVALUE('SequenceNumber',$,IFCLABEL('04'),$);
#205=IFCPROPERTYSINGLEVALUE('OriginalIfcTag',$,IFCLABEL('6522219'),$);
#206=IFCPROPERTYSINGLEVALUE('SubTipo',$,IFCLABEL('900'),$);
#210=IFCPROPERTYSET('0aBCdE4lnAzhimhd8JyB00',$,'CCP_TRAY_SYSTEM',$,(#201,#202,#203,#204,#205,#206));
#211=IFCRELDEFINESBYPROPERTIES('0aBCdE4lnAzhimhd8JyB01',$,$,$,(#100),#210);
ENDSEC;
END-ISO-10303-21;
`;

const SAMPLE_CONFLICT_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('conflict.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#100=IFCCABLECARRIERFITTING('${GID_A}',$,'BANDEJA - Horizontal_Bend_90',$,$,$,$,'6522219');
#201=IFCPROPERTYSINGLEVALUE('CCP_Tag_Unico',$,IFCLABEL('PT4.02.04'),$);
#202=IFCPROPERTYSINGLEVALUE('ElementTag',$,IFCLABEL('PT4.02.99'),$);
#210=IFCPROPERTYSET('0aBCdE4lnAzhimhd8JyB00',$,'CCP_TRAY_SYSTEM',$,(#201,#202));
#211=IFCRELDEFINESBYPROPERTIES('0aBCdE4lnAzhimhd8JyB01',$,$,$,(#100),#210);
ENDSEC;
END-ISO-10303-21;
`;

describe('GlobalId identity & CCP_Tag_Unico alias contract', () => {
  it('validates exact 22-char case-sensitive IFC GlobalIds', () => {
    assert.equal(isValidIfcGlobalId(GID_A), true);
    assert.equal(isValidIfcGlobalId('0000000000000000000000'), true);
    assert.equal(isValidIfcGlobalId('4aBCdE4lnAzhimhd8JyB$v'), false, 'leading char must be 0-3');
    assert.equal(isValidIfcGlobalId('1fLomI4lnAzhimhd8JyB$'), false, 'must be 22 chars');
    assert.equal(isValidIfcGlobalId('1fLomI4lnAzhimhd8JyB!v'), false, 'invalid char !');
    assert.equal(isValidIfcGlobalId(''), false);
  });

  it('round-trips legacy ElementTag -> canonical CCP_Tag_Unico while preserving SequenceNumber leading zeros, GlobalId, OriginalIfcTag, and ComponentId', () => {
    const parsed = extractTraySystemAssignmentsFromIfc(SAMPLE_LEGACY_IFC);
    const rec = parsed.get(100);
    assert.ok(rec);
    assert.equal(rec.elementTag, 'PT4.02.04');
    assert.equal(rec.sequenceNumber, '04');
    assert.equal(rec.originalIfcTag, '6522219');
    assert.equal(rec.componentId, 'COMP-OLD');
    assert.equal(rec.aliasConflict, false);

    // Export updated SubTipo -> writes CCP_Tag_Unico (not legacy ElementTag) and preserves GlobalId & leading zero
    const exported = addTraySystemAssignmentsToIfc(SAMPLE_LEGACY_IFC, [
      { localId: 100, elementTag: 'PT4.02.04', subTipo: '600', sequenceNumber: '04' },
    ]);
    assert.match(exported.text, /IFCPROPERTYSINGLEVALUE\('CCP_Tag_Unico',\$,IFCLABEL\('PT4\.02\.04'\),\$\);/);
    assert.doesNotMatch(exported.text, /IFCPROPERTYSINGLEVALUE\('ElementTag'/);
    assert.match(exported.text, new RegExp(`#100=IFCCABLECARRIERFITTING\\('${GID_A.replace('$', '\\$')}'`));
    assert.match(exported.text, /IFCPROPERTYSINGLEVALUE\('SequenceNumber',\$,IFCLABEL\('04'\),\$\);/);

    // Explicit clear -> sets CCP_Tag_Unico to '' and does NOT revive ComponentId fallback on re-read!
    const cleared = addTraySystemAssignmentsToIfc(exported.text, [
      { localId: 100, elementTag: '', subTipo: '600' },
    ]);
    const reread = extractTraySystemAssignmentsFromIfc(cleared.text, { includeEmpty: true }).get(100);
    assert.equal(reread.elementTag, '');
    assert.equal(reread.subTipo, '600');
    assert.equal(reread.componentId, 'COMP-OLD', 'ComponentId remains distinct from cleared CCP_Tag_Unico');
  });

  it('flags conflicting CCP_Tag_Unico and ElementTag aliases and blocks writing until resolved', () => {
    const parsed = extractTraySystemAssignmentsFromIfc(SAMPLE_CONFLICT_IFC);
    const rec = parsed.get(100);
    assert.equal(rec.aliasConflict, true);
    assert.equal(rec.ccpTagUnico, 'PT4.02.04');
    assert.equal(rec.legacyElementTag, 'PT4.02.99');

    assert.throws(
      () => addTraySystemAssignmentsToIfc(SAMPLE_CONFLICT_IFC, [{ localId: 100, subTipo: '600' }]),
      /conflict/i,
    );
  });

  it('enumerates untagged trays, excludes metadata, and rejects missing, malformed, or repeated GlobalIds', () => {
    const elements = [
      { modelId: 'm1', localId: 10, globalId: GID_A, ifcClass: 'IfcCableCarrierFitting', elementTag: '' }, // untagged OK
      { modelId: 'm1', localId: 11, globalId: GID_B, ifcClass: 'IfcBuildingElementPart', elementTag: 'PT1.01.01' },
      { modelId: 'm1', localId: 12, globalId: '', ifcClass: 'IfcPropertySet', elementTag: '' }, // metadata excluded!
      { modelId: 'm1', localId: 13, globalId: '', ifcClass: 'IfcCableCarrierSegment', elementTag: 'PT1.01.02' }, // missing GUID!
      { modelId: 'm1', localId: 14, globalId: 'BAD-GUID', ifcClass: 'IfcCableCarrierSegment', elementTag: '' }, // malformed!
      { modelId: 'm1', localId: 15, globalId: GID_A, ifcClass: 'IfcCableCarrierFitting', elementTag: '' }, // duplicate GUID!
    ];

    const check = validateSyncSourceElements(elements, { sourceModelId: 'src-1' });
    assert.equal(check.ok, false);
    assert.equal(check.excludedMetadataCount, 1);
    assert.equal(check.errors.length, 3);
    assert.ok(check.errors.some((e) => e.localId === 13 && e.reason === 'missing-global-id'));
    assert.ok(check.errors.some((e) => e.localId === 14 && e.reason === 'malformed-global-id'));
    assert.ok(check.errors.some((e) => e.localId === 15 && e.reason === 'duplicate-global-id'));
  });

  it('pushes untagged trays with NULL uniqueTag, rejects normalized duplicate tags, and keeps independent sources isolated', () => {
    const sourceA = '11111111-1111-4111-8111-111111111111';
    const sourceB = '22222222-2222-4222-8222-222222222222';

    const out = extractGlobalIdUpsertRows(
      [
        { modelId: 'm1', localId: 37102, globalId: GID_A, ifcClass: 'IfcCableCarrierFitting', elementTag: '   ', subTipo: '900', tension: '480V', escAcc: '' },
        { modelId: 'm1', localId: 37103, globalId: GID_B, ifcClass: 'IfcCableCarrierFitting', elementTag: 'PT4.02.04', subTipo: '600', tension: '', escAcc: '' },
      ],
      { sourceModelId: sourceA, deriveEscAccWhenBlank: true },
    );
    assert.equal(out.ok, true);
    assert.equal(out.rows.length, 2);
    const untaggedRow = out.rows.find((r) => r.ifcGlobalId === GID_A);
    assert.equal(untaggedRow.uniqueTag, null, 'Blank tag trimmed to NULL');
    assert.equal(untaggedRow.escAcc, '', 'Do not derive ESC/ACC for untagged element');
    const taggedRow = out.rows.find((r) => r.ifcGlobalId === GID_B);
    assert.equal(taggedRow.uniqueTag, 'PT4.02.04');
    assert.equal(taggedRow.escAcc, 'Accesorio');

    // Duplicate normalized tag (case/whitespace variant) must be rejected
    const dup = extractGlobalIdUpsertRows(
      [
        { modelId: 'm1', localId: 1, globalId: GID_A, ifcClass: 'IfcCableCarrierFitting', elementTag: 'PT4.02.04' },
        { modelId: 'm1', localId: 2, globalId: GID_B, ifcClass: 'IfcCableCarrierFitting', elementTag: '  pt4.02.04 ' },
      ],
      { sourceModelId: sourceA },
    );
    assert.equal(dup.ok, false);
    assert.equal(dup.errors[0].reason, 'duplicate-unique-tag');

    // Pull engineering fields onto untagged tray WITHOUT altering its tag, and isolate sourceB from sourceA
    const plan = computeGlobalIdSyncPlan(
      [{ modelId: 'm1', localId: 37102, globalId: GID_A, ifcClass: 'IfcCableCarrierFitting', elementTag: '', subTipo: '', tension: '', escAcc: '' }],
      [
        { id: 'row-1', sourceModelId: sourceA, ifcGlobalId: GID_A, uniqueTag: null, subTipo: '900', tension: '480V', escAcc: 'Accesorio', updatedAt: '2026-12-26T00:00:00Z' },
        { id: 'row-2', sourceModelId: sourceB, ifcGlobalId: GID_A, uniqueTag: 'WRONG-MODEL', subTipo: '300', tension: '120V', escAcc: 'Bandeja', updatedAt: '2026-12-26T00:00:00Z' },
      ],
      { sourceModelId: sourceA, conflictMode: 'prefer-remote' },
    );
    assert.equal(plan.updates.length, 1);
    assert.equal(plan.updates[0].after.subTipo, '900');
    assert.equal(plan.updates[0].after.tension, '480V');
    assert.equal(plan.tagChanges.length, 0, 'Untagged row with NULL remote tag produces zero tag changes');

    // Remote tag assignment on untagged element goes into tagChanges for explicit confirmation
    const planWithTag = computeGlobalIdSyncPlan(
      [{ modelId: 'm1', localId: 37102, globalId: GID_A, ifcClass: 'IfcCableCarrierFitting', elementTag: '', subTipo: '900', tension: '', escAcc: '' }],
      [{ id: 'row-1', sourceModelId: sourceA, ifcGlobalId: GID_A, uniqueTag: 'PT4.02.04', subTipo: '900', tension: '', escAcc: '', updatedAt: '2026-12-26T00:00:00Z' }],
      { sourceModelId: sourceA },
    );
    assert.equal(planWithTag.tagChanges.length, 1);
    assert.equal(planWithTag.tagChanges[0].kind, 'assign');
    assert.equal(planWithTag.tagChanges[0].afterTag, 'PT4.02.04');
  });

  it('preserves the original legacy STEP property across clear, retag and delete', () => {
    const original = SAMPLE_LEGACY_IFC.match(/#203=IFCPROPERTYSINGLEVALUE[^;]+;/)[0];
    let source = SAMPLE_LEGACY_IFC;
    for (const patch of [{elementTag:''}, {elementTag:'AT8.01.03'}, {delete:true}]) {
      source = addTraySystemAssignmentsToIfc(source, [
        {localId:100, componentId:'SHOULD-NOT-WRITE', ...patch},
      ]).text;
      assert.ok(source.includes(original));
      assert.doesNotMatch(source, /SHOULD-NOT-WRITE/);
      const row = extractTraySystemAssignmentsFromIfc(source, {includeEmpty:true}).get(100);
      assert.equal(row.elementTag, patch.elementTag ?? '');
    }
  });

  it('limits recovery of unmarked parts to exact source membership, including duplicate GlobalId checks', () => {
    const part = {modelId:'a',localId:963,ifcClass:'IfcBuildingElementPart',globalId:GID_A};
    const remote = {sourceModelId:'s',ifcGlobalId:GID_A,uniqueTag:'AT8.01.03'};
    const pull = (elements, row) => computeGlobalIdSyncPlan(elements,[row],{sourceModelId:'s'});
    assert.equal(pull([part],remote).tagChanges.length,1);
    assert.equal(pull([part],{...remote,sourceModelId:'other'}).tagChanges.length,0);
    assert.equal(pull([part],{...remote,ifcGlobalId:GID_B}).tagChanges.length,0);
    assert.equal(pull([{...part,ifcClass:'IfcWall'}],remote).tagChanges.length,0);
    assert.equal(pull([part,{...part,localId:964}],remote).ok,false);
    assert.equal(validateSyncSourceElements([part]).eligibleElements.length,0);
  });

  it('validates the visible tag per IFC without manufacturing a ComponentId', () => {
    const a = Object.freeze({modelId:'a',localId:963,elementTag:'AT8.01.03',componentId:''});
    const b = {...a,localId:2,componentId:'legacy',elementTag:'at8.01.03'};
    assert.equal(validateTrayTags(validateTagIntegrity,[a,{...b,modelId:'b'}],[]).valid,true);
    assert.equal(validateTrayTags(validateTagIntegrity,[a,b],[]).errors[0].code,'duplicate-unique-tag');
    assert.equal(validateTrayTags(validateTagIntegrity,[a],[{tag:''}]).valid,false);
    assert.equal(a.componentId,'');
  });

  it('never counts incomplete or mismatched gateway replies as committed', async () => {
    const row = {ifcGlobalId:GID_A, uniqueTag:'AT8.01.03', insertOnly:true};
    const saved = {...row, sourceModelId:'s', updatedAt:'2026-12-26T01:00:00Z'};
    for (const rows of [[], [saved,saved], [{...saved,uniqueTag:null}], [{...saved,sourceModelId:'other'}]]) {
      const gw = createSupabaseGatewayClient(
        {centralUrl:'https://example.supabase.co',publishableKey:'pk-test'},
        {connectionId:'c',getAccessToken:async ()=>'jwt',fetchImpl:async ()=>
          new Response(JSON.stringify({rows,upsertedCount:1}),{status:200})});
      await assert.rejects(gw.upsertByGlobalId({sourceModelId:'s',rows:[row]}),
        e=>e.code==='UNVERIFIED_WRITE' && e.partial.unknownOutcome && !e.partial.confirmedCount);
    }
  });

  it('gateway client supports source model listing/creation, GlobalId pull, and GlobalId upsert with optimistic updatedAt', async () => {
    const calls = [];
    const fakeFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      if (body.operation === 'list_sources') {
        return new Response(JSON.stringify({ sources: [{ id: 'src-uuid-1', project_code: 'P22114', label: 'Area Humeda' }] }), { status: 200 });
      }
      if (body.operation === 'create_source') {
        return new Response(JSON.stringify({ source: { id: 'src-uuid-2', project_code: 'P22114', label: body.label } }), { status: 200 });
      }
      if (body.operation === 'pull_by_global_ids') {
        return new Response(JSON.stringify({
          rows: [{ id: 'row-uuid-1', source_model_id: body.sourceModelId, ifc_global_id: GID_A, unique_tag: null, sub_tipo: '900', tension: '480V', esc_acc: '', updated_at: '2026-12-26T01:00:00Z' }],
          complete: true,
        }), { status: 200 });
      }
      if (body.operation === 'push_by_global_id') {
        return new Response(JSON.stringify({
          rows: [{ id: 'row-uuid-1', source_model_id: body.sourceModelId, ifc_global_id: GID_A, unique_tag: 'PT4.02.04', sub_tipo: '900', tension: '480V', esc_acc: 'Accesorio', updated_at: '2026-12-26T02:00:00Z' }],
          upsertedCount: 1,
        }), { status: 200 });
      }
      return new Response('{}', { status: 400 });
    };

    const gw = createSupabaseGatewayClient(
      { centralUrl: 'https://example.supabase.co', publishableKey: 'pk-test' },
      { connectionId: 'conn-1', getAccessToken: async () => 'jwt-1', fetchImpl: fakeFetch },
    );

    const sources = await gw.listSourceModels();
    assert.equal(sources.length, 1);
    assert.equal(sources[0].id, 'src-uuid-1');

    const created = await gw.createSourceModel('Area Humeda Copy');
    assert.equal(created.id, 'src-uuid-2');

    const pulled = await gw.fetchByGlobalIds({ sourceModelId: 'src-uuid-1', globalIds: [GID_A] });
    assert.equal(pulled.length, 1);
    assert.equal(pulled[0].id, 'row-uuid-1');
    assert.equal(pulled[0].ifcGlobalId, GID_A);
    assert.equal(pulled[0].uniqueTag, null);

    const pushed = await gw.upsertByGlobalId({
      sourceModelId: 'src-uuid-1',
      rows: [{ ifcGlobalId: GID_A, uniqueTag: 'PT4.02.04', subTipo: '900', tension: '480V', escAcc: 'Accesorio', expectedUpdatedAt: '2026-12-26T01:00:00Z' }],
    });
    assert.equal(pushed.upsertedCount, 1);
    assert.equal(pushed.rows[0].id, 'row-uuid-1');
    assert.equal(calls.every((c) => !('projectCode' in c.body)), true, 'Never send client projectCode override');
  });

  it('end-to-end initSupabaseSync: push untagged twice -> assign -> rename -> clear keeps same UUID & GlobalId, stale 409 & mid-flight project switch discarded', async () => {
    // In-memory simulated registry DB keyed by (sourceModelId, ifcGlobalId) with stable UUIDs and updatedAt version guard
    const db = new Map();
    let seq = 1;
    const SRC_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    const mockClient = {
      async listSourceModels() {
        return [{ id: SRC_A, projectCode: 'P22114', label: 'Area Humeda' }];
      },
      async fetchByGlobalIds({ sourceModelId, globalIds }) {
        const out = [];
        for (const r of db.values()) {
          if (r.sourceModelId !== sourceModelId) continue;
          if (Array.isArray(globalIds) && !globalIds.includes(r.ifcGlobalId)) continue;
          out.push({ ...r });
        }
        return out;
      },
      async upsertByGlobalId({ sourceModelId, rows }) {
        const saved = [];
        for (const r of rows) {
          const key = `${sourceModelId}::${r.ifcGlobalId}`;
          const existing = db.get(key);
          if (r.expectedUpdatedAt && existing && existing.updatedAt !== r.expectedUpdatedAt) {
            const err = new Error('Stale edit conflict');
            err.status = 409;
            throw err;
          }
          const next = {
            id: existing?.id || `uuid-row-${seq++}`,
            sourceModelId,
            ifcGlobalId: r.ifcGlobalId,
            uniqueTag: r.uniqueTag ?? null,
            subTipo: r.subTipo || '',
            tension: r.tension || '',
            escAcc: r.escAcc || '',
            updatedAt: `2026-12-26T00:00:0${seq++}Z`,
          };
          db.set(key, next);
          saved.push({ ...next });
        }
        return { rows: saved, upsertedCount: saved.length };
      },
    };

    const elementState = { modelId: 'm1', localId: 37102, globalId: GID_A, ifcClass: 'IfcCableCarrierFitting', elementTag: '', subTipo: '900', tension: '480V', escAcc: '' };
    const appliedCalls = [];
    const ctx = {
      loadedModels: [{ name: 'P22114.ifc', model: { modelId: 'm1' } }],
      tagAssignments: new Map(),
      engine: {
        modelIndex: {
          getRecords: () => [{ key: 'm1:37102', modelId: 'm1', localId: 37102, globalId: GID_A, ifcClass: 'IfcCableCarrierFitting' }],
        },
      },
    };
    const api = {
      getEffectiveElementRecord: () => ({ ...elementState }),
      getEffectiveTaggedElements: () => (elementState.elementTag ? [{ ...elementState }] : []),
      applySyncedElementProperties: (updates, opts) => {
        appliedCalls.push({ updates, tagChanges: opts?.tagChanges || [] });
        return { appliedCount: updates.length };
      },
    };

    const sync = initSupabaseSync(ctx, api, { createClientImpl: () => mockClient });
    sync.selectSourceModel(SRC_A);

    // 1. Push untagged tray twice -> ONE row with uniqueTag === null and same UUID
    const p1 = await sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(p1.ok, true);
    const uuid1 = p1.rows[0].id;
    assert.equal(p1.rows[0].uniqueTag, null);
    assert.equal(db.size, 1);

    const p2 = await sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(p2.ok, true);
    assert.equal(p2.upsertedCount, 0, 'Repeat push of unchanged untagged row skips write');
    assert.equal(db.get(`${SRC_A}::${GID_A}`).id, uuid1, 'Same UUID preserved in DB');
    assert.equal(db.size, 1);

    // 2. Assign tag -> same UUID & GlobalId
    elementState.elementTag = 'PT4.02.04';
    const p3 = await sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(p3.ok, true);
    assert.equal(p3.rows[0].id, uuid1);
    assert.equal(p3.rows[0].uniqueTag, 'PT4.02.04');

    // 3. Rename tag -> same UUID & GlobalId
    elementState.elementTag = 'PT4.02.05';
    const p4 = await sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(p4.ok, true);
    assert.equal(p4.rows[0].id, uuid1);
    assert.equal(p4.rows[0].uniqueTag, 'PT4.02.05');

    // 4. Clear tag -> same UUID & GlobalId, uniqueTag becomes NULL
    elementState.elementTag = '';
    const p5 = await sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(p5.ok, true);
    assert.equal(p5.rows[0].id, uuid1);
    assert.equal(p5.rows[0].uniqueTag, null);

    // 5. Simulate concurrent remote edit -> stale push rejected with conflict!
    db.get(`${SRC_A}::${GID_A}`).subTipo = 'REMOTE-CONCURRENT';
    db.get(`${SRC_A}::${GID_A}`).updatedAt = '2026-12-26T23:59:59Z';
    const pStale = await sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(pStale.ok, false);
    assert.equal(pStale.reason, 'conflict');

    // 6. Pull engineering fields onto untagged tray -> updates subTipo without altering tag
    elementState.subTipo = '';
    db.get(`${SRC_A}::${GID_A}`).subTipo = '1200';
    const pullRes = await sync.synchronize({ openSettingsIfMissing: false });
    assert.equal(pullRes.ok, true);
    assert.equal(appliedCalls.at(-1).updates[0].after.subTipo, '1200');
    assert.equal(appliedCalls.at(-1).tagChanges.length, 0);
    // Reload the generic IFC part without the pending tag that qualified it for upload.
    ctx.engine.modelIndex.getRecords = () => [
      {modelId:'m1', localId:963, globalId:GID_A, ifcClass:'IfcBuildingElementPart'},
      {modelId:'m1', localId:964, globalId:GID_B, ifcClass:'IfcBuildingElementPart'},
      {modelId:'m2', localId:963, globalId:GID_A, ifcClass:'IfcBuildingElementPart'},
    ];
    Object.assign(elementState, {elementTag:'AT8.01.03', componentId:'', subTipo:'900'});
    const lookup = (_, id) => id === 963 ? elementState : null;
    api.getEffectiveElementRecord = lookup;
    assert.equal((await sync.pushToRegistry({openSettingsIfMissing:false})).ok, true);
    api.getEffectiveElementRecord = () => null;
    assert.equal(sync.getEligibleSyncElements().length, 0);
    const declined = await sync.synchronize({confirmTagChanges: () => false});
    assert.match(declined.summaryText, /declined/);
    const restored = await sync.synchronize({confirmTagChanges: () => true});
    assert.equal(restored.ok, true);
    const call = appliedCalls.at(-1);
    assert.deepEqual(call.tagChanges.map(x=>[x.modelId,x.localId,x.afterTag]), [['m1',963,'AT8.01.03']]);
    assert.equal(call.updates[0].after.subTipo, '900');
    assert.match(restored.summaryText, /1 element updated/);
    assert.equal(sync.getEligibleSyncElements().length, 0);
    const stale = await sync.synchronize({confirmTagChanges: () => {
      api.getEffectiveElementRecord = lookup;
      return true;
    }});
    assert.equal(stale.reason, 'stale');
    assert.equal(appliedCalls.at(-1), call);
  });

  it('centralized CCP_TRAY_SYSTEM registry: deduplicates catalog aliases, resolves legacy saved filters, and keeps ComponentId independent', () => {
    assert.equal(normalizeCcpTrayPropertyName('ElementTag'), 'CCP_Tag_Unico');
    assert.equal(normalizeCcpTrayPropertyName('UNIQUE TAG'), 'CCP_Tag_Unico');
    assert.equal(normalizeCcpTrayPropertyName('Unique Tag'), 'CCP_Tag_Unico');
    assert.equal(normalizeCcpTrayPropertyName('SYSTEM TAG'), 'SystemTag');
    assert.equal(normalizeCcpTrayPropertyName('PLANO'), 'Plano');
    assert.equal(normalizeCcpTrayPropertyName('REV'), 'Rev');
    assert.equal(normalizeCcpTrayPropertyName('Revision'), 'Rev');
    assert.equal(normalizeCcpTrayPropertyName('SUB_TIPO'), 'SubTipo');
    assert.equal(normalizeCcpTrayPropertyName('ESC/ACC'), 'EscAcc');
    assert.equal(normalizeCcpTrayPropertyName('ESC_ACC'), 'EscAcc');
    assert.equal(normalizeCcpTrayPropertyName('TENSION'), 'Tension');
    assert.equal(normalizeCcpTrayPropertyName('TIPO DE MATERIAL'), 'TipoMaterial');
    assert.equal(normalizeCcpTrayPropertyName('TIPO_MATERIAL'), 'TipoMaterial');
    assert.equal(normalizeCcpTrayPropertyName('ComponentId'), 'ComponentId');

    // Old duplicate catalog reproduction: record containing both legacy and canonical keys -> ONE entry per alias family
    const rec = {
      key: 'm1:1',
      modelId: 'm1',
      localId: 1,
      properties: {
        Identity: { Name: 'BANDEJA' },
        CCP_TRAY_SYSTEM: {
          CCP_Tag_Unico: 'PT2.01.03',
          'UNIQUE TAG': 'PT2.01.03',
          ElementTag: 'PT2.01.03',
          Plano: 'LY-009',
          PLANO: 'LY-009',
          SubTipo: '1200',
          SUB_TIPO: '1200',
          EscAcc: 'ACC',
          'ESC/ACC': 'ACC',
        },
      },
      nativeProperties: [],
    };

    const catalog = buildCustomFieldCatalog([rec]).filter((f) => f.namespace === 'engineering');
    const propNames = catalog.map((f) => f.property).sort();
    assert.deepEqual(propNames, ['CCP_Tag_Unico', 'EscAcc', 'Plano', 'SubTipo'], 'Zero duplicate alias fields in catalog');

    // Legacy saved filters normalize and resolve to the canonical field
    assert.equal(normalizeFieldRef({ category: 'CCP_TRAY_SYSTEM', property: 'UNIQUE TAG' }).property, 'CCP_Tag_Unico');
    assert.equal(normalizeFieldRef({ category: 'CCP_TRAY_SYSTEM', property: 'SUB_TIPO' }).property, 'SubTipo');
    assert.equal(normalizeFieldRef({ category: 'CCP_TRAY_SYSTEM', property: 'ESC/ACC' }).property, 'EscAcc');
    const resolved = resolveFieldValuesForRecord(rec, { category: 'CCP_TRAY_SYSTEM', property: 'SUB_TIPO' });
    assert.equal(resolved.items[0]?.label, '1200');
    assert.equal(matchesQuickSearchRecord(rec, 'PT2.01.03'), true, 'Quick search matches canonical CCP_Tag_Unico');
    assert.equal(matchesQuickSearchRecord(rec, '1200 ACC'), true, 'Quick search matches canonical SubTipo and EscAcc');

    // Explicit clear wins over legacy value, and ComponentId never revives cleared CCP_Tag_Unico
    const bag = normalizeCcpTraySystemBag({ CCP_Tag_Unico: '', ElementTag: 'OLD', ComponentId: 'COMP-1' });
    assert.equal(bag.values.CCP_Tag_Unico, '', 'Explicit empty canonical stays empty');
  });

  it('safe source scope: positive tray eligibility, rejects IfcWall/unrelated parts/mixed batches/unindexed/empty scope, and isolates bound model A from B', async () => {
    assert.equal(isEligibleTrayElement({ ifcClass: 'IfcCableCarrierFitting', name: 'Bend' }), true);
    assert.equal(isEligibleTrayElement({ ifcClass: 'IfcBuildingElementPart', name: 'BANDEJA - Horizontal_Bend_90', family: 'BANDEJA' }), true);
    assert.equal(isEligibleTrayElement({ ifcClass: 'IfcWall', name: 'Wall-1' }), false);
    assert.equal(isEligibleTrayElement({ ifcClass: 'IfcBuildingElementPart', name: 'Concrete Slab Part', family: 'Floor' }), false);

    // Mixed-model batch rejected
    const mixed = validateSyncSourceElements(
      [
        { modelId: 'model-A', localId: 1, globalId: GID_A, ifcClass: 'IfcCableCarrierFitting' },
        { modelId: 'model-B', localId: 2, globalId: GID_B, ifcClass: 'IfcCableCarrierFitting' },
      ],
      { sourceModelId: 'src-A', boundModelId: 'model-A' },
    );
    assert.equal(mixed.ok, false);
    assert.ok(mixed.errors.some((e) => e.reason === 'mixed-model-batch'));

    // Two loaded IFCs sharing #37102 (GID_A) + distinct elements: bind ONLY A -> only A written, B untouched; empty scope makes 0 requests
    let networkCalls = 0;
    const pushedPayloads = [];
    const mockClient = {
      async listSourceModels() {
        return [{ id: 'src-A', projectCode: 'P22114', label: 'Source A' }];
      },
      async fetchByGlobalIds({ sourceModelId, globalIds }) {
        networkCalls += 1;
        return [];
      },
      async upsertByGlobalId({ sourceModelId, rows }) {
        networkCalls += 1;
        pushedPayloads.push({ sourceModelId, rows });
        return { rows: rows.map((r, i) => ({ ...r, id: `u-${i}`, updatedAt: '2026-12-26T00:00:00Z' })), upsertedCount: rows.length };
      },
    };

    let indexing = true;
    const ctx = {
      loadedModels: [
        { name: 'A.ifc', visible: true, model: { modelId: 'model-A' } },
        { name: 'B.ifc', visible: false, model: { modelId: 'model-B' } },
      ],
      tagAssignments: new Map(),
      engine: {
        modelIndex: {
          getStatus: () => ({ indexing, indexedCount: 4 }),
          getRecords: () => [
            { key: 'model-A:37102', modelId: 'model-A', localId: 37102, globalId: GID_A, ifcClass: 'IfcBuildingElementPart', name: 'BANDEJA - Horizontal_Bend_90', family: 'BANDEJA' },
            { key: 'model-A:500', modelId: 'model-A', localId: 500, globalId: GID_B, ifcClass: 'IfcWall', name: 'Wall' }, // excluded!
            { key: 'model-B:37102', modelId: 'model-B', localId: 37102, globalId: GID_A, ifcClass: 'IfcBuildingElementPart', name: 'BANDEJA - Horizontal_Bend_90', family: 'BANDEJA' },
            { key: 'model-B:999', modelId: 'model-B', localId: 999, globalId: GID_C, ifcClass: 'IfcCableCarrierSegment', name: 'Tray B' },
          ],
        },
      },
    };
    const api = {
      getEffectiveElementRecord: () => null,
      getEffectiveTaggedElements: () => [],
      applySyncedElementProperties: () => ({ appliedCount: 0 }),
    };

    const sync = initSupabaseSync(ctx, api, { createClientImpl: () => mockClient });

    // 1. Missing binding -> blocked, 0 network calls (never silently falls back to tag-only!)
    const noBind = await sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(noBind.ok, false);
    assert.equal(noBind.reason, 'binding-required');
    assert.equal(networkCalls, 0);

    // 2. Bind model-A -> src-A, but indexing still incomplete -> blocked, 0 network calls!
    sync.selectSourceModel('src-A', { modelId: 'model-A' });
    const whileIndexing = await sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(whileIndexing.ok, false);
    assert.equal(whileIndexing.reason, 'indexing-incomplete');
    assert.equal(networkCalls, 0);

    // 3. Indexing finishes -> push sends ONLY eligible model-A element (#37102, NOT Wall #500, NOT model-B!) with insertOnly: true
    indexing = false;
    const pushed = await sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(pushed.ok, true);
    assert.equal(pushedPayloads.length, 1);
    assert.equal(pushedPayloads[0].rows.length, 1);
    assert.equal(pushedPayloads[0].rows[0].ifcGlobalId, GID_A);
    assert.equal(pushedPayloads[0].rows[0].insertOnly, true, 'Unseen rows use insertOnly creation');
  });

  it('closes concurrency bypass: validates full batch before writing, preserves microsecond timestamps, retires legacy upsertRows, and reports partial savedRows/failedRows', async () => {
    let networkCalls = 0;
    const sentPayloads = [];
    const MICRO_TS = '2026-12-26T14:22:33.123456+00:00';
    const MICRO_TS_NEXT = '2026-12-26T14:22:33.123457+00:00';

    const gw = createSupabaseGatewayClient(
      { centralUrl: 'https://example.supabase.co', publishableKey: 'pk-test' },
      {
        connectionId: 'conn-1',
        batchSize: 1,
        getAccessToken: async () => 'jwt-1',
        fetchImpl: async (_url, init) => {
          networkCalls += 1;
          const body = JSON.parse(init.body);
          sentPayloads.push(body);
          if (body.rows[0].ifcGlobalId === GID_B) {
            return new Response(JSON.stringify({ error: 'Stale edit conflict', code: 'STALE_CONFLICT' }), { status: 409 });
          }
          return new Response(
            JSON.stringify({
              rows: [
                {
                  id: 'uuid-a',
                  source_model_id: body.sourceModelId,
                  ifc_global_id: body.rows[0].ifcGlobalId,
                  unique_tag: body.rows[0].uniqueTag,
                  sub_tipo: body.rows[0].subTipo,
                  tension: body.rows[0].tension,
                  esc_acc: body.rows[0].escAcc,
                  updated_at: MICRO_TS_NEXT,
                },
              ],
              upsertedCount: 1,
            }),
            { status: 200 },
          );
        },
      },
    );

    // 1. Legacy upsertRows is retired on BOTH gateway and direct registry clients (410)
    await assert.rejects(
      () => gw.upsertRows('P22114', [{ uniqueTag: 'PT1.01.01' }]),
      (err) => err instanceof SupabaseIoError && err.status === 410 && err.code === 'RETIRED_LEGACY_WRITE',
    );
    const directClient = createSupabaseRegistryClient(
      { url: 'https://example.supabase.co', anonKey: 'anon-test', projectCode: 'P22114' },
      { fetchImpl: async () => new Response('[]', { status: 200 }) },
    );
    await assert.rejects(
      () => directClient.upsertRows('P22114', [{ uniqueTag: 'PT1.01.01' }]),
      (err) => err instanceof SupabaseIoError && err.status === 410 && err.code === 'RETIRED_LEGACY_WRITE',
    );
    assert.equal(networkCalls, 0);

    // 2. Missing mode (neither insertOnly nor expectedUpdatedAt) -> rejected with 0 network calls
    await assert.rejects(
      () => gw.upsertByGlobalId({ sourceModelId: 'src-1', rows: [{ ifcGlobalId: GID_A, uniqueTag: null }] }),
      (err) => err instanceof SupabaseIoError && err.code === 'INVALID_BATCH_MODE',
    );

    // 3. Conflicting mode (BOTH insertOnly: true AND expectedUpdatedAt) -> rejected with 0 network calls
    await assert.rejects(
      () =>
        gw.upsertByGlobalId({
          sourceModelId: 'src-1',
          rows: [{ ifcGlobalId: GID_A, uniqueTag: null, insertOnly: true, expectedUpdatedAt: MICRO_TS }],
        }),
      (err) => err instanceof SupabaseIoError && err.code === 'INVALID_BATCH_MODE',
    );

    // 4. Malformed expectedUpdatedAt -> rejected with 0 network calls
    await assert.rejects(
      () =>
        gw.upsertByGlobalId({
          sourceModelId: 'src-1',
          rows: [{ ifcGlobalId: GID_A, uniqueTag: null, expectedUpdatedAt: 'not-a-timestamp' }],
        }),
      (err) => err instanceof SupabaseIoError && err.code === 'INVALID_BATCH_MODE',
    );

    // 5. Invalid mixed batch (row 0 valid, row 1 missing mode) -> writes NOTHING (0 network calls)
    await assert.rejects(
      () =>
        gw.upsertByGlobalId({
          sourceModelId: 'src-1',
          rows: [
            { ifcGlobalId: GID_A, uniqueTag: null, insertOnly: true },
            { ifcGlobalId: GID_B, uniqueTag: null },
          ],
        }),
      (err) => err instanceof SupabaseIoError && err.code === 'INVALID_BATCH_MODE',
    );
    assert.equal(networkCalls, 0, 'Invalid mixed batch must send zero requests');

    // 6. Microsecond precision preserved verbatim + partial chunk failure reports exact savedRows & failedRows
    await assert.rejects(
      () =>
        gw.upsertByGlobalId({
          sourceModelId: 'src-1',
          rows: [
            { ifcGlobalId: GID_A, uniqueTag: 'PT1.01.01', subTipo: '900', expectedUpdatedAt: MICRO_TS },
            { ifcGlobalId: GID_B, uniqueTag: 'PT1.01.02', subTipo: '600', expectedUpdatedAt: MICRO_TS },
          ],
        }),
      (err) =>
        err instanceof SupabaseIoError &&
        err.status === 409 &&
        err.partial?.confirmedChunks === 1 &&
        err.partial?.savedRows?.length === 1 &&
        err.partial.savedRows[0].id === 'uuid-a' &&
        err.partial.savedRows[0].updatedAt === MICRO_TS_NEXT &&
        err.partial?.failedRows?.length === 1 &&
        err.partial.failedRows[0].ifcGlobalId === GID_B,
    );
    assert.equal(sentPayloads[0].rows[0].expectedUpdatedAt, MICRO_TS, 'Exact microsecond timestamp preserved');
  });

  it('two-client concurrency: first edit succeeds, second gets 409 without overwriting, and concurrent insert yields one row', async () => {
    const db = new Map();
    let microSeq = 100000;
    const SRC = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    const makeStrictClient = () => ({
      async listSourceModels() {
        return [{ id: SRC, projectCode: 'P22114', label: 'Area Humeda' }];
      },
      async fetchByGlobalIds({ sourceModelId }) {
        return Array.from(db.values())
          .filter((r) => r.sourceModelId === sourceModelId)
          .map((r) => ({ ...r }));
      },
      async upsertByGlobalId({ sourceModelId, rows }) {
        // Atomic all-or-nothing batch transaction simulation
        const staged = new Map(db);
        const saved = [];
        for (const r of rows) {
          const hasInsert = r.insertOnly === true;
          const hasExpected = Boolean(r.expectedUpdatedAt);
          if (hasInsert === hasExpected) {
            throw new SupabaseIoError('Exactly one concurrency mode required', { status: 400, code: 'INVALID_BATCH_MODE' });
          }
          const key = `${sourceModelId}::${r.ifcGlobalId}`;
          const existing = staged.get(key);
          if (hasInsert) {
            if (existing) {
              throw new SupabaseIoError('Concurrent insert conflict', { status: 409, code: 'CONFLICT' });
            }
            const next = {
              id: `uuid-${microSeq}`,
              sourceModelId,
              ifcGlobalId: r.ifcGlobalId,
              uniqueTag: r.uniqueTag ?? null,
              subTipo: r.subTipo || '',
              tension: r.tension || '',
              escAcc: r.escAcc || '',
              updatedAt: `2026-12-26T10:00:00.${microSeq++}+00:00`,
            };
            staged.set(key, next);
            saved.push({ ...next });
          } else {
            if (!existing || existing.updatedAt !== r.expectedUpdatedAt) {
              throw new SupabaseIoError(`Stale edit conflict on ${r.ifcGlobalId}`, { status: 409, code: 'STALE_CONFLICT' });
            }
            const next = {
              ...existing,
              uniqueTag: r.uniqueTag ?? null,
              subTipo: r.subTipo || '',
              tension: r.tension || '',
              escAcc: r.escAcc || '',
              updatedAt: `2026-12-26T10:00:00.${microSeq++}+00:00`,
            };
            staged.set(key, next);
            saved.push({ ...next });
          }
        }
        db.clear();
        for (const [k, v] of staged.entries()) db.set(k, v);
        return { rows: saved, upsertedCount: saved.length };
      },
    });

    const makePeer = (initialSubTipo) => {
      const state = { modelId: 'm1', localId: 37102, globalId: GID_A, ifcClass: 'IfcCableCarrierFitting', elementTag: '', subTipo: initialSubTipo, tension: '', escAcc: '' };
      const ctx = {
        loadedModels: [{ name: 'P22114.ifc', model: { modelId: 'm1' } }],
        tagAssignments: new Map(),
        engine: {
          modelIndex: {
            getRecords: () => [{ key: 'm1:37102', modelId: 'm1', localId: 37102, globalId: GID_A, ifcClass: 'IfcCableCarrierFitting' }],
          },
        },
      };
      const api = {
        getEffectiveElementRecord: () => ({ ...state }),
        getEffectiveTaggedElements: () => [],
        applySyncedElementProperties: (updates) => {
          for (const u of updates) state.subTipo = u.after.subTipo;
          return { appliedCount: updates.length };
        },
      };
      const sync = initSupabaseSync(ctx, api, { createClientImpl: makeStrictClient });
      sync.selectSourceModel(SRC, { modelId: 'm1' });
      return { state, sync };
    };

    const clientA = makePeer('900');
    const clientB = makePeer('600');

    // Concurrent insert race: both A and B preview while DB is empty; A commits (1 row), B commits -> 409 conflict!
    let releaseBPreview;
    const bPreviewReady = new Promise((resolve) => { releaseBPreview = resolve; });
    const bPromise = clientB.sync.pushToRegistry({
      openSettingsIfMissing: false,
      confirmPush: async (plan) => {
        assert.equal(plan.counts.newCount, 1);
        await bPreviewReady;
        return { approved: true, approveUnbaselined: false };
      },
    });
    // Wait a tick for B's preview read to complete while DB is empty, then let A insert first
    await new Promise((r) => setTimeout(r, 10));
    const insA = await clientA.sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(insA.ok, true);
    assert.equal(db.size, 1);

    releaseBPreview();
    const insB = await bPromise;
    assert.equal(insB.ok, false);
    assert.equal(insB.reason, 'conflict');
    assert.equal(db.size, 1);
    assert.equal(db.get(`${SRC}::${GID_A}`).subTipo, '900', 'Concurrent insert from B must not overwrite A');

    // Fresh unbaselined push after A inserted requires explicit approval (never silently overwrites A)
    const unbaselinedB = await clientB.sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(unbaselinedB.ok, false);
    assert.equal(unbaselinedB.reason, 'approval-required');
    assert.equal(db.get(`${SRC}::${GID_A}`).subTipo, '900');

    // Both A and B pull the same version
    await clientA.sync.synchronize({ openSettingsIfMissing: false });
    await clientB.sync.synchronize({ openSettingsIfMissing: false });
    assert.equal(clientB.state.subTipo, '900');

    // A edits and pushes -> succeeds
    clientA.state.subTipo = '1200';
    const updA = await clientA.sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(updA.ok, true);
    assert.equal(db.get(`${SRC}::${GID_A}`).subTipo, '1200');

    // B edits stale version and pushes -> 409, cannot overwrite A, local edit preserved
    clientB.state.subTipo = '300';
    const updB = await clientB.sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(updB.ok, false);
    assert.equal(updB.reason, 'conflict');
    assert.equal(db.get(`${SRC}::${GID_A}`).subTipo, '1200', 'Stale update must not overwrite A');
    assert.equal(clientB.state.subTipo, '300', 'Unsaved local edit retained after 409');
  });

  it('gateway, migration SQL, and read-only preflight SQL enforce concurrency and zero bypasses', () => {
    const gatewaySrc = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase', 'functions', 'tray-registry-gateway', 'index.ts'),
      'utf8',
    );
    assert.deepEqual([...gatewaySrc.matchAll(/Deno[.]env[.]get[(]([^)]+)[)]/g)].map(m => m[1]),
      ["'SUPABASE_URL'", "'SUPABASE_ANON_KEY'"]);
    assert.match(gatewaySrc, /tray_local_access[?]select=id,project_code,can_read,can_write/);
    assert.match(gatewaySrc, /apikey: anonKey, Authorization: authHeader/);
    assert.doesNotMatch(gatewaySrc, /resolution=merge-duplicates/, 'Gateway must have zero merge-duplicates paths');
    assert.match(gatewaySrc, /tray_registry_apply_batch/, 'Gateway must invoke atomic batch RPC');
    assert.doesNotMatch(gatewaySrc, /method:\s*['"]DELETE['"]/, 'Gateway must not perform unsafe tag-based DELETE');
    assert.match(gatewaySrc, /!membership\.can_read \|\| \(needWrite && !membership\.can_write\)/, 'Gateway requires can_read for all ops and can_read && can_write for writes');

    const migrationSql = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase', 'migrations', '202612260002_globalid_sync_optional_unique_tag.sql'),
      'utf8',
    );
    assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.tray_registry_apply_batch/, 'Migration defines atomic batch RPC');
    const sql = migrationSql.replace(/--.*$/gm, '');
    assert.match(sql, /AND t\.updated_at = v_expected_ts\s+RETURNING \* INTO v_saved;\s+IF NOT FOUND THEN\s+RAISE EXCEPTION[^;]+40001/s,
      'Check the update result before resetting the session setting changes FOUND');
    const guard = sql.match(/CREATE TRIGGER (\w+)\s+BEFORE INSERT OR UPDATE ON public\.tray_tag_registry/i);
    assert.ok(guard && guard[1] > 'trg_tray_tag_registry_updated_at', 'Version guard must fire after the legacy timestamp trigger');
    assert.match(migrationSql, /GREATEST\(clock_timestamp\(\),\s*OLD\.updated_at \+ interval '1 microsecond'\)/, 'DB strictly advances updated_at');
    assert.match(migrationSql, /app\.expected_updated_at/, 'DB boundary trigger enforces optimistic concurrency for authenticated clients');
    assert.doesNotMatch(migrationSql, /GRANT[^;]*DELETE[^;]*ON TABLE public\.tray_tag_registry TO authenticated/i, 'Direct DELETE revoked from authenticated');
    // Caller-scoped view authorization (no direct public.connections queries in RLS!)
    assert.match(migrationSql, /FROM public\.tray_local_access tla/, 'RLS policies use caller-scoped public.tray_local_access view');
    assert.doesNotMatch(migrationSql, /FROM public\.connections\b/i, 'Migration must not require direct SELECT on public.connections');
    assert.match(migrationSql, /tla\.can_read = true\s+AND tla\.can_write = true/, 'Write policies require both can_read and can_write on the same tray_local_access row');
    for (const legacyPol of ['tray_member_read', 'tray_member_write', 'tray_member_update', 'tray_member_delete']) {
      assert.match(migrationSql, new RegExp(`DROP POLICY IF EXISTS "${legacyPol}" ON public\\.tray_tag_registry;`), `Explicitly drops legacy policy ${legacyPol}`);
    }
    assert.match(migrationSql, /tray_registry_migration_202612260002_snapshot/, 'Migration snapshots prior policies and grants for rollback');
    assert.match(migrationSql, /unexpected RLS policy/i, 'Migration fails closed on unexpected policies');

    const rollbackSql = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase', 'rollbacks', '202612260002_globalid_sync_optional_unique_tag.down.sql'),
      'utf8',
    );
    assert.match(rollbackSql, /tray_registry_migration_202612260002_snapshot/, 'Rollback restores captured prior policies and grants');
    assert.doesNotMatch(rollbackSql, /DELETE\s+FROM\s+public\.tray_tag_registry/i, 'Rollback never deletes rows from tray_tag_registry');

    const preflightPath = path.join(REPO_ROOT, 'supabase', 'preflight', '202612260002_preflight_audit.sql');
    assert.equal(fs.existsSync(preflightPath), true, 'Standalone read-only preflight SQL file must exist');
    const preflightSql = fs.readFileSync(preflightPath, 'utf8');
    assert.match(preflightSql, /tray_local_access/, 'Preflight verifies public.tray_local_access view, grants, and columns');
    assert.match(preflightSql, /pg_get_viewdef/, 'Preflight inspects tray_local_access view definition for caller isolation');
    // Strip SQL line comments before checking read-only invariant
    const stripped = preflightSql.replace(/--.*$/gm, '');
    assert.doesNotMatch(stripped, /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE)\b/i, 'Preflight SQL must be strictly read-only');
  });
});
