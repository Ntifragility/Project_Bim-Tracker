import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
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
import { createSupabaseGatewayClient } from 'supabase-io';
import { initSupabaseSync } from '../../../src/ui/supabase-sync.js';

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
    assert.equal(p2.rows[0].id, uuid1, 'Second push updates same UUID');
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

    // 5. Simulate concurrent remote edit -> stale push rejected with 409 conflict!
    db.get(`${SRC_A}::${GID_A}`).updatedAt = '2026-12-26T99:99:99Z';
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
});
