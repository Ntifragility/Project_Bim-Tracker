import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPORT_SCOPES,
  EXPORT_TAG_FILTERS,
  resolveExcelExportSelection,
  buildTrayScheduleSnapshotRows,
} from '../../../src/tagging/excel-export-scope.js';
import {
  buildExcelExportCandidates,
  buildExcelVisibilityState,
  evaluateExcelExportState,
  executeFrozenExcelExport,
} from '../../../src/ui/excel-export-dialog.js';
import { exportTrayScheduleExcelBytes, readWorkbook } from 'excel-io';

// Fixture covering:
// - Model A (visible):
//   #101 tagged, visible, selected (PT1.01.01, Plano LY-009)
//   #102 untagged, visible, selected (blank Plano, has ComponentId/SystemTag that MUST NOT be substituted)
//   #103 tagged, hidden, selected (PT1.01.02 — retained hidden selection!)
//   #104 untagged, hidden, NOT selected (Plano LY-011)
//   #105 IfcWall — MUST be excluded as ineligible!
//   #106 IfcPropertySet — MUST be excluded as metadata!
// - Model B (hidden whole model, repeated localId #101!):
//   #101 untagged, in hidden model, NOT selected (tests modelId+localId deduplication & whole-model visibility)
const FIXTURE_RECORDS = [
  {
    modelId: 'model-A',
    modelName: 'Area_A.ifc',
    localId: 101,
    globalId: '1fLomI4lnAzhimhd8JyB$v',
    ifcClass: 'IfcCableCarrierSegment',
    name: 'BANDEJA - Straight',
    elementTag: 'PT1.01.01',
    componentId: 'COMP-101',
    systemTag: 'LY-009-PT1',
    plano: 'P22-DA-3500-07-LY-009',
    subTipo: '900-G',
    escAcc: 'Bandeja',
    tension: '480V',
    tipoMaterial: 'HDG',
  },
  // Duplicate of model-A:101 must be deduplicated cleanly
  {
    modelId: 'model-A',
    modelName: 'Area_A.ifc',
    localId: 101,
    globalId: '1fLomI4lnAzhimhd8JyB$v',
    ifcClass: 'IfcCableCarrierSegment',
    elementTag: 'PT1.01.01',
  },
  {
    modelId: 'model-A',
    modelName: 'Area_A.ifc',
    localId: 102,
    globalId: '2aBCdE4lnAzhimhd8JyB_w',
    ifcClass: 'IfcBuildingElementPart',
    name: 'BANDEJA - Horizontal_Bend_90',
    family: 'BANDEJA',
    elementTag: '', // explicitly cleared/untagged
    componentId: 'MUST-NOT-APPEAR-AS-TAG',
    systemTag: 'SYS-MUST-NOT-BE-TAG',
    plano: '', // blank Plano must be included!
    subTipo: '1200-G',
    escAcc: 'ACC',
  },
  {
    modelId: 'model-A',
    modelName: 'Area_A.ifc',
    localId: 103,
    globalId: '3zXYwV4lnAzhimhd8JyB01',
    ifcClass: 'IfcCableCarrierFitting',
    name: 'BANDEJA - Tee',
    elementTag: 'PT1.01.02',
    plano: 'P22-DA-3500-07-LY-009',
    subTipo: '600',
  },
  {
    modelId: 'model-A',
    modelName: 'Area_A.ifc',
    localId: 104,
    globalId: '', // missing GlobalId must STILL be eligible for Excel export
    ifcClass: 'IfcCableCarrierSegment',
    name: 'Cable Tray Straight',
    elementTag: '',
    plano: 'P22-DA-3500-07-LY-011',
  },
  {
    modelId: 'model-A',
    modelName: 'Area_A.ifc',
    localId: 105,
    globalId: '0aBCdE4lnAzhimhd8JyB99',
    ifcClass: 'IfcWall',
    name: 'Concrete Wall',
    elementTag: '',
  },
  {
    modelId: 'model-A',
    modelName: 'Area_A.ifc',
    localId: 106,
    ifcClass: 'IfcPropertySet',
    name: 'CCP_TRAY_SYSTEM',
  },
  {
    modelId: 'model-B',
    modelName: 'Area_B.ifc',
    localId: 101, // repeated localId in second model!
    globalId: '1fLomI4lnAzhimhd8JyB$v',
    ifcClass: 'IfcCableCarrierSegment',
    name: 'BANDEJA - Model B',
    elementTag: '',
    plano: 'P22-DA-3500-07-LY-011',
  },
];

function makeRuntimeState({
  visibleModels = ['model-A'],
  hiddenKeys = new Set(['model-A:103', 'model-A:104']),
  isolationMode = 'none',
  isolatedMap = {},
  selectedModelIdMap = { 'model-A': new Set([101, 102, 103]) },
  indexing = false,
} = {}) {
  return {
    indexing,
    selectedModelIdMap,
    visibilityState: {
      visibleModelIds: new Set(visibleModels),
      isolationMode,
      isolatedMap,
      isItemVisible: (modelId, localId) => !hiddenKeys.has(`${modelId}:${Number(localId)}`),
    },
  };
}

describe('visibility-aware Excel export scope resolver & workbook snapshot', () => {
  it('resolves all nine (scope x tagStatus) combinations with exact identity sets and hidden selection counts', () => {
    const rt = makeRuntimeState();

    // 1. Visible + All -> model-A:101, model-A:102
    const vAll = resolveExcelExportSelection(FIXTURE_RECORDS, { scope: EXPORT_SCOPES.VISIBLE, tagStatus: EXPORT_TAG_FILTERS.ALL }, rt);
    assert.deepEqual(vAll.items.map((i) => i.key), ['model-A:101', 'model-A:102']);
    assert.equal(vAll.canExport, true);

    // 2. Visible + Tagged -> model-A:101
    const vTag = resolveExcelExportSelection(FIXTURE_RECORDS, { scope: EXPORT_SCOPES.VISIBLE, tagStatus: EXPORT_TAG_FILTERS.TAGGED }, rt);
    assert.deepEqual(vTag.items.map((i) => i.key), ['model-A:101']);

    // 3. Visible + Untagged -> model-A:102
    const vUntag = resolveExcelExportSelection(FIXTURE_RECORDS, { scope: EXPORT_SCOPES.VISIBLE, tagStatus: EXPORT_TAG_FILTERS.UNTAGGED }, rt);
    assert.deepEqual(vUntag.items.map((i) => i.key), ['model-A:102']);

    // 4. Selected + All -> model-A:101, model-A:103 (hidden!), model-A:102
    const sAll = resolveExcelExportSelection(FIXTURE_RECORDS, { scope: EXPORT_SCOPES.SELECTED, tagStatus: EXPORT_TAG_FILTERS.ALL }, rt);
    assert.deepEqual(sAll.items.map((i) => i.key).sort(), ['model-A:101', 'model-A:102', 'model-A:103']);
    assert.equal(sAll.counts.selectedHiddenCount, 1, 'Retained hidden selection count reported explicitly');

    // 5. Selected + Tagged -> model-A:101, model-A:103 (1 hidden)
    const sTag = resolveExcelExportSelection(FIXTURE_RECORDS, { scope: EXPORT_SCOPES.SELECTED, tagStatus: EXPORT_TAG_FILTERS.TAGGED }, rt);
    assert.deepEqual(sTag.items.map((i) => i.key), ['model-A:101', 'model-A:103']);
    assert.equal(sTag.counts.selectedHiddenCount, 1);

    // 6. Selected + Untagged -> model-A:102 (0 hidden)
    const sUntag = resolveExcelExportSelection(FIXTURE_RECORDS, { scope: EXPORT_SCOPES.SELECTED, tagStatus: EXPORT_TAG_FILTERS.UNTAGGED }, rt);
    assert.deepEqual(sUntag.items.map((i) => i.key), ['model-A:102']);
    assert.equal(sUntag.counts.selectedHiddenCount, 0);

    // 7. All + All -> all 5 eligible across both models (excludes Wall #105 and PropertySet #106, dedupes #101, keeps model-B:101)
    const aAll = resolveExcelExportSelection(FIXTURE_RECORDS, { scope: EXPORT_SCOPES.ALL, tagStatus: EXPORT_TAG_FILTERS.ALL }, rt);
    assert.equal(aAll.items.length, 5);
    assert.ok(aAll.items.some((i) => i.key === 'model-B:101'), 'Repeated localId in second model preserved');

    // 8. All + Tagged -> model-A:101, model-A:103
    const aTag = resolveExcelExportSelection(FIXTURE_RECORDS, { scope: EXPORT_SCOPES.ALL, tagStatus: EXPORT_TAG_FILTERS.TAGGED }, rt);
    assert.deepEqual(aTag.items.map((i) => i.key), ['model-A:101', 'model-A:103']);

    // 9. All + Untagged -> model-A:102, model-A:104, model-B:101
    const aUntag = resolveExcelExportSelection(FIXTURE_RECORDS, { scope: EXPORT_SCOPES.ALL, tagStatus: EXPORT_TAG_FILTERS.UNTAGGED }, rt);
    assert.deepEqual(aUntag.items.map((i) => i.key).sort(), ['model-A:102', 'model-A:104', 'model-B:101']);
  });

  it('excludes ghosted context outside isolation even when isItemVisible returns true', () => {
    const rt = makeRuntimeState({
      hiddenKeys: new Set(),
      isolationMode: 'ghost',
      isolatedMap: { 'model-A': new Set([104]) }, // Only untagged LY-011 element #104 isolated in ghost mode!
    });

    const res = resolveExcelExportSelection(FIXTURE_RECORDS, { scope: EXPORT_SCOPES.VISIBLE, tagStatus: EXPORT_TAG_FILTERS.ALL }, rt);
    assert.deepEqual(res.items.map((i) => i.key), ['model-A:104'], 'Ghosted context outside isolation must be excluded');
  });

  it('fails closed on incomplete indexing, empty selection, and visibility errors', () => {
    // Incomplete indexing disables export with explanation
    const indexingRes = resolveExcelExportSelection(
      FIXTURE_RECORDS,
      { scope: EXPORT_SCOPES.VISIBLE, tagStatus: EXPORT_TAG_FILTERS.ALL },
      makeRuntimeState({ indexing: true }),
    );
    assert.equal(indexingRes.canExport, false);
    assert.match(indexingRes.disabledReason, /indexing/i);

    // Empty selection NEVER expands to all
    const emptySel = resolveExcelExportSelection(
      FIXTURE_RECORDS,
      { scope: EXPORT_SCOPES.SELECTED, tagStatus: EXPORT_TAG_FILTERS.ALL },
      makeRuntimeState({ selectedModelIdMap: {} }),
    );
    assert.equal(emptySel.items.length, 0);
    assert.equal(emptySel.canExport, false);
    assert.match(emptySel.disabledReason, /selected/i);

    // Missing visibility state fails closed (never silently exports all!)
    const visErr = resolveExcelExportSelection(
      FIXTURE_RECORDS,
      { scope: EXPORT_SCOPES.VISIBLE, tagStatus: EXPORT_TAG_FILTERS.ALL },
      { visibilityState: null, selectedModelIdMap: {} },
    );
    assert.equal(visErr.ok, false);
    assert.equal(visErr.canExport, false);
    assert.equal(visErr.items.length, 0);
    assert.match(visErr.disabledReason, /visibility/i);
  });

  it('builds 1:1 Bandejas and Detalle workbook rows preserving blanks, numeric 0, audit fields, and never substituting ComponentId/SystemTag/GlobalId for blank tag', () => {
    const rt = makeRuntimeState({ visibleModels: ['model-A', 'model-B'], hiddenKeys: new Set() });
    const resolved = resolveExcelExportSelection(
      FIXTURE_RECORDS,
      { scope: EXPORT_SCOPES.ALL, tagStatus: EXPORT_TAG_FILTERS.ALL },
      rt,
    );
    const dims = new Map([
      ['model-A:101', { Width: 900, Length: 3.04 }],
      ['model-A:102', { Width: 0, Length: 0 }], // numeric zero must stay 0!
      ['model-A:103', { Width: 600, Length: '' }],
      ['model-A:104', { Width: '', Length: '' }], // missing dims -> warning, NOT skipped!
      ['model-B:101', { Width: 300, Length: 2.5 }],
    ]);

    const snap = buildTrayScheduleSnapshotRows(resolved.items, dims);
    assert.equal(snap.mainRows.length, 5);
    assert.equal(snap.detailRows.length, 5);
    assert.equal(snap.missingDimensionsCount, 1);
    assert.equal(snap.missingGlobalIdCount, 1);
    assert.equal(snap.warnings.length, 2);

    // Write actual .xlsx bytes and read them back via excel-io
    const bytes = exportTrayScheduleExcelBytes(snap.mainRows, snap.detailRows);
    const wb = readWorkbook(bytes);
    assert.deepEqual(wb.sheetNames, ['Bandejas', 'Detalle']);
    const bandejas = wb.readSheet('Bandejas');
    const detalle = wb.readSheet('Detalle');
    assert.equal(bandejas.length, 5, '1:1 row count in Bandejas');
    assert.equal(detalle.length, 5, '1:1 row count in Detalle');

    // Verify untagged #102 kept UNIQUE TAG blank (never ComponentId/SystemTag/GlobalId) and kept 0 numeric
    const idx102 = detalle.findIndex((r) => r.Model === 'Area_A.ifc' && Number(r.Local_ID) === 102);
    assert.ok(idx102 >= 0);
    assert.equal(bandejas[idx102]['UNIQUE TAG'], '', 'Blank tag stays blank in Bandejas');
    assert.equal(bandejas[idx102]['PLANO'], '', 'Blank Plano stays blank');
    assert.equal(bandejas[idx102]['ANCHO'], 0, 'Numeric zero Width preserved');
    assert.equal(bandejas[idx102]['METRADO'], 0, 'Numeric zero Length preserved');
    assert.equal(detalle[idx102]['IFC_GlobalId'], '2aBCdE4lnAzhimhd8JyB_w');

    // Verify both repeated #101 identities exist in Detalle under distinct Models
    const modelA101 = detalle.find((r) => r.Model === 'Area_A.ifc' && Number(r.Local_ID) === 101);
    const modelB101 = detalle.find((r) => r.Model === 'Area_B.ifc' && Number(r.Local_ID) === 101);
    assert.ok(modelA101 && modelB101, 'Both repeated localId #101 rows present in Detalle');
    assert.equal(modelA101['UNIQUE TAG'], 'PT1.01.01');
    assert.equal(modelB101['UNIQUE TAG'], '');
  });

  it('runtime bridge: merges pending edits & explicit clears, freezes values before async reads, and aborts cleanly on model unload', async () => {
    const records = [
      {
        modelId: 'm1',
        localId: 10,
        globalId: '1fLomI4lnAzhimhd8JyB$v',
        ifcClass: 'IfcCableCarrierFitting',
        name: 'BANDEJA - Bend',
        properties: {
          CCP_TRAY_SYSTEM: {
            ElementTag: 'PT4.02.04',
            PLANO: 'P22-DA-3500-07-LY-009',
            SUB_TIPO: '1200-G',
          },
        },
      },
      {
        modelId: 'm1',
        localId: 11,
        globalId: '2aBCdE4lnAzhimhd8JyB_w',
        ifcClass: 'IfcCableCarrierSegment',
        name: 'BANDEJA - Straight',
        properties: {
          CCP_TRAY_SYSTEM: {
            CCP_Tag_Unico: 'PT4.01.01',
            ComponentId: 'COMP-KEEP-SEPARATE',
            Plano: 'P22-DA-3500-07-LY-011',
          },
        },
      },
    ];

    const pendingEdits = new Map([
      // Explicit clear on #11: CCP_Tag_Unico cleared -> MUST be treated as Untagged!
      ['m1:11', { elementTag: '', delete: true, plano: 'P22-DA-3500-07-LY-011', subTipo: '600' }],
    ]);

    const ctx = {
      loadedModels: [{ name: 'P22114.ifc', visible: true, model: { modelId: 'm1', object: { visible: true } } }],
      engine: {
        modelIndex: {
          getStatus: () => ({ indexing: false }),
          getRecords: () => records,
        },
        visibility: {
          isItemVisible: () => true,
        },
        isolation: {
          getMode: () => 'none',
          getIsolatedElements: () => ({}),
        },
      },
    };
    const api = {
      getEffectiveElementRecord: (m, id) => pendingEdits.get(`${m}:${id}`) || null,
      getSelectedModelIdMap: () => ({}),
      readElementDimensions: async (item) => {
        // Mutate pendingEdits mid-flight to verify frozen snapshot is NOT corrupted!
        pendingEdits.set('m1:10', { elementTag: 'MUTATED-MID-FLIGHT', plano: 'CHANGED' });
        return { Width: 900, Length: item.localId === 10 ? 1.5 : 3.2 };
      },
    };

    const candidates = buildExcelExportCandidates(ctx, api);
    assert.equal(candidates.length, 2);
    const vis = buildExcelVisibilityState(ctx);
    assert.equal(vis.visibilityError, '');

    const evaluated = evaluateExcelExportState(ctx, api, {
      scope: EXPORT_SCOPES.VISIBLE,
      tagStatus: EXPORT_TAG_FILTERS.ALL,
    });
    assert.equal(evaluated.counts.byScope.visible.all, 2);
    assert.equal(evaluated.counts.byScope.visible.tagged, 1, 'Cleared #11 is Untagged');
    assert.equal(evaluated.counts.byScope.visible.untagged, 1);

    const out = await executeFrozenExcelExport(ctx, api, evaluated, { returnBytes: true });
    assert.equal(out.ok, true);
    assert.equal(out.rowCount, 2);
    const wb = readWorkbook(out.bytes);
    const bandejas = wb.readSheet('Bandejas');
    assert.equal(bandejas[0]['UNIQUE TAG'], 'PT4.02.04', 'Frozen snapshot preserved pre-async tag');
    assert.equal(bandejas[1]['UNIQUE TAG'], '', 'Cleared tag stays blank in exported workbook');

    // Model unload mid-export aborts cleanly without writing a partial workbook
    const unloadApi = {
      ...api,
      readElementDimensions: async () => {
        ctx.loadedModels = [];
        return { Width: 900, Length: 2 };
      },
    };
    const aborted = await executeFrozenExcelExport(ctx, unloadApi, evaluated, { returnBytes: true });
    assert.equal(aborted.ok, false);
    assert.equal(aborted.reason, 'model-unloaded');
  });
});

it('exports and syncs untagged manual engineering values and explicit clears identically', async () => {
  const { initSupabaseSync } = await import('../../../src/ui/supabase-sync.js');
  const rec = { ...FIXTURE_RECORDS[0], ifcClass:'IfcBuildingElementPart', name:'Standard',
    properties:{CCP_TRAY_SYSTEM:{SubTipo:'old',EscAcc:'old',CCP_Tag_Unico:'old'}} };
  const ctx = {loadedModels:[], engine:{modelIndex:{getRecords:()=>[rec]}}};
  const api = {getEffectiveElementRecord:()=>({elementTag:'',componentId:'keep',subTipo:'900',escAcc:'',tension:'0'})};
  const sync = initSupabaseSync(ctx,api);
  for (const [row] of [buildExcelExportCandidates(ctx,api),sync.getEligibleSyncElements()]) {
    assert.equal(row.elementTag,'');
    assert.equal(row.subTipo,'900');
    assert.equal(row.escAcc,'');
    assert.equal(row.tension,'0');
  }
});
