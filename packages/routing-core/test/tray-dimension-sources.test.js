import vector from '../../../spec/vectors/viewer/tray-source-units.json' with { type: 'json' };
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_SOURCE_REF,
  collectOriginAwareNativeProperties,
  discoverDimensionCandidates,
  encodeDimensionSourceRef,
  resolveTrayDimension,
  resolveTrayElementDimensionsForOutput,
  summarizeSelectionDimensions,
} from 'viewer-core';
import {
  applyDimensionSourceMapping,
  applyDimensionUnit,
  createDimensionSourceStorage,
  restoreAndValidateModelDimensionSources,
  serializeModelDimensionSources,
} from '../../../src/tagging/dimension-source-store.js';
import {
  buildTrayScheduleSnapshotRows,
  EXPORT_SCOPES,
  EXPORT_TAG_FILTERS,
  resolveExcelExportSelection,
} from '../../../src/tagging/excel-export-scope.js';
import { executeFrozenExcelExport } from '../../../src/ui/excel-export-dialog.js';
import { exportTrayScheduleExcelBytes, readWorkbook } from 'excel-io';

function makeRawItem({
  category = 'IFCCABLECARRIERSEGMENT',
  name = 'Tray',
  globalId = 'GID-1',
  instancePsets = [],
  typePsets = [],
  quantities = [],
}) {
  const mkProp = (pName, val, type = 'IFCLENGTHMEASURE', unit = null, id = null) => ({
    ...(id ? { _localId: { value: id } } : {}),
    Name: { value: pName },
    NominalValue: type ? { value: val, type } : { value: val },
    ...(unit ? { Unit: unit } : {}),
  });
  const mkQty = (qName, val, unit = null, id = null) => ({
    ...(id ? { _localId: { value: id } } : {}),
    Name: { value: qName },
    LengthValue: { value: val, type: 'IFCLENGTHMEASURE' },
    ...(unit ? { Unit: unit } : {}),
  });

  const IsDefinedBy = [
    ...instancePsets.map((ps) => ({
      Name: { value: ps.name },
      HasProperties: ps.props.map((p) => mkProp(p.name, p.value, p.type, p.unit, p.id)),
    })),
    ...quantities.map((qs) => ({
      Name: { value: qs.name },
      Quantities: qs.quantities.map((q) => mkQty(q.name, q.value, q.unit, q.id)),
    })),
  ];

  const IsTypedBy = typePsets.length
    ? [
        {
          _category: { value: 'IFCCABLECARRIERSEGMENTTYPE' },
          HasPropertySets: typePsets.map((ps) => ({
            Name: { value: ps.name },
            HasProperties: ps.props.map((p) => mkProp(p.name, p.value, p.type, p.unit, p.id)),
          })),
        },
      ]
    : [];

  return {
    _category: { value: category },
    Name: { value: name },
    GlobalId: { value: globalId },
    IsDefinedBy,
    IsTypedBy,
  };
}

function makeRecord({
  modelId = 'm1',
  modelName = 'Trays.ifc',
  localId = 1,
  globalId = 'GID-1',
  ifcClass = 'IfcCableCarrierSegment',
  name = 'Straight Tray',
  projectLengthUnit = 'MILLI_METRE',
  rawItem,
  boxSizeM = null,
}) {
  const nativeProperties = collectOriginAwareNativeProperties(rawItem, { projectLengthUnit });
  return {
    key: `${modelId}:${localId}`,
    modelId,
    modelName,
    localId,
    globalId,
    ifcClass,
    ifcClassUpper: ifcClass.toUpperCase(),
    name,
    projectLengthUnit,
    boxSizeM,
    nativeProperties,
  };
}

describe('Cable Tray Width and Length Dimension Sources', () => {
  it('resolves straight trays and fittings in Auto mode, never prioritizes Rung Width, and excludes CCP_TRAY_SYSTEM', () => {
    const straightRaw = makeRawItem({
      category: 'IFCCABLECARRIERSEGMENT',
      name: 'Ladder Tray 300',
      globalId: 'GID-STRAIGHT',
      instancePsets: [
        {
          name: 'Dimensions',
          props: [
            { name: 'Rung Width', value: 25, type: 'IFCLENGTHMEASURE' },
            { name: 'Width', value: 300, type: 'IFCLENGTHMEASURE' },
            { name: 'Length', value: 3040, type: 'IFCLENGTHMEASURE' },
          ],
        },
        {
          name: 'CCP_TRAY_SYSTEM',
          props: [
            { name: 'Width', value: 999, type: 'IFCLENGTHMEASURE' },
            { name: 'Length', value: 9999, type: 'IFCLENGTHMEASURE' },
          ],
        },
      ],
    });
    const straightRec = makeRecord({
      localId: 101,
      globalId: 'GID-STRAIGHT',
      ifcClass: 'IfcCableCarrierSegment',
      projectLengthUnit: 'MILLI_METRE',
      rawItem: straightRaw,
    });

    const widthCands = discoverDimensionCandidates(straightRec, 'width');
    assert.ok(!widthCands.some((c) => c.psetName === 'CCP_TRAY_SYSTEM'), 'CCP_TRAY_SYSTEM excluded to prevent circular refs');
    const rungCand = widthCands.find((c) => c.propertyName === 'Rung Width');
    assert.ok(rungCand, 'Rung Width still discoverable under all linear measurements');
    assert.equal(rungCand.isSuggested, false, 'Rung Width must NOT be suggested as overall tray width');

    const wAuto = resolveTrayDimension(straightRec, 'width', AUTO_SOURCE_REF);
    const lAuto = resolveTrayDimension(straightRec, 'length', AUTO_SOURCE_REF);
    assert.equal(wAuto.status, 'ok');
    assert.equal(wAuto.valueMm, 300);
    assert.equal(wAuto.chosenRef.propertyName, 'Width');
    assert.equal(lAuto.status, 'ok');
    assert.equal(lAuto.valueMm, 3040);
    assert.equal(lAuto.valueM, 3.04);
    assert.equal(lAuto.chosenRef.propertyName, 'Length');

    // Element with ONLY Rung Width and no tray width must NOT pick Rung Width in Auto
    const rungOnlyRaw = makeRawItem({
      instancePsets: [
        { name: 'Dimensions', props: [{ name: 'Rung Width', value: 25, type: 'IFCLENGTHMEASURE' }] },
      ],
    });
    const rungOnlyRec = makeRecord({ localId: 102, rawItem: rungOnlyRaw, projectLengthUnit: 'MILLI_METRE' });
    const rungOnlyAuto = resolveTrayDimension(rungOnlyRec, 'width', AUTO_SOURCE_REF);
    assert.equal(rungOnlyAuto.status, 'empty', 'Auto must never fall back to Rung Width');

    // Fitting with Tray Width & Tray Length (76 mm -> 0.076 m)
    const fittingRaw = makeRawItem({
      category: 'IFCCABLECARRIERFITTING',
      name: 'Bend 90',
      globalId: 'GID-FIT',
      instancePsets: [
        {
          name: 'Dimensions',
          props: [
            { name: 'Tray Width', value: 600, type: 'IFCLENGTHMEASURE' },
            { name: 'Tray Length', value: 76, type: 'IFCLENGTHMEASURE' },
          ],
        },
      ],
    });
    const fittingRec = makeRecord({
      localId: 201,
      globalId: 'GID-FIT',
      ifcClass: 'IfcCableCarrierFitting',
      projectLengthUnit: 'MILLI_METRE',
      rawItem: fittingRaw,
    });
    const outFit = resolveTrayElementDimensionsForOutput(fittingRec);
    assert.equal(outFit.anchoMm, 600);
    assert.equal(outFit.longitudM, 0.076, '76 mm must convert to 0.076 in metre column');
    assert.equal(outFit.width.chosenRef.propertyName, 'Tray Width');
    assert.equal(outFit.length.chosenRef.propertyName, 'Tray Length');
  });

  it('distinguishes identically named sources across psets, Instance vs Type, Quantity vs Property, and duplicate slots', () => {
    const dupRaw = makeRawItem({
      instancePsets: [
        {
          name: 'Dimensions',
          props: [
            { name: 'Width', value: 300, type: 'IFCLENGTHMEASURE', id: 10 },
            { name: 'Width', value: 350, type: 'IFCLENGTHMEASURE', id: 11 },
          ],
        },
        {
          name: 'CustomPset',
          props: [{ name: 'Width', value: 450, type: 'IFCLENGTHMEASURE', id: 12 }],
        },
      ],
      typePsets: [
        {
          name: 'Dimensions',
          props: [{ name: 'Width', value: 600, type: 'IFCLENGTHMEASURE', id: 13 }],
        },
      ],
      quantities: [
        {
          name: 'Dimensions',
          quantities: [{ name: 'Width', value: 500, id: 14 }],
        },
      ],
    });

    const rec = makeRecord({ localId: 301, rawItem: dupRaw, projectLengthUnit: 'MILLI_METRE' });
    const cands = discoverDimensionCandidates(rec, 'width');
    assert.equal(cands.length, 5);
    const refKeys = new Set(cands.map((c) => c.refKey));
    assert.equal(refKeys.size, 5, 'Every identically named source must have a unique refKey');

    // Selecting the Type source resolves 600 mm; selecting Instance #2 resolves 350 mm
    const typeCand = cands.find((c) => c.psetName === 'Dimensions' && c.origin === 'type');
    const inst2Cand = cands.find((c) => c.psetName === 'Dimensions' && c.origin === 'instance' && !c.isQuantity && c.occurrenceIndex === 1);
    const qtyCand = cands.find((c) => c.isQuantity);
    assert.ok(typeCand && inst2Cand && qtyCand);
    assert.equal(inst2Cand.hasDuplicateInSlot, true);
    assert.match(inst2Cand.label, /#2/);

    assert.equal(resolveTrayDimension(rec, 'width', typeCand.ref).valueMm, 600);
    assert.equal(resolveTrayDimension(rec, 'width', inst2Cand.ref).valueMm, 350);
    assert.equal(resolveTrayDimension(rec, 'width', qtyCand.ref).valueMm, 500);
  });

  it('flags missing sources and unknown units cleanly without switching to Auto or substituting zero', () => {
    const raw = makeRawItem({
      instancePsets: [
        {
          name: 'Dimensions',
          props: [
            { name: 'Width', value: 300, type: 'IFCLENGTHMEASURE' },
            { name: 'OddLength', value: '76 widgets', type: 'IFCLABEL' },
          ],
        },
      ],
    });
    const rec = makeRecord({ localId: 401, rawItem: raw, projectLengthUnit: 'MILLI_METRE' });

    const missingRef = {
      mode: 'property',
      psetName: 'Dimensions',
      propertyName: 'Disappeared Tray Width',
      origin: 'instance',
      isQuantity: false,
      occurrenceIndex: 0,
    };
    const missingRes = resolveTrayDimension(rec, 'width', missingRef);
    assert.equal(missingRes.status, 'missing');
    assert.equal(missingRes.valueMm, null);
    assert.equal(missingRes.displayValue, '', 'Missing source must leave result blank (never 0 or Auto)');

    const oddRef = {
      mode: 'property',
      psetName: 'Dimensions',
      propertyName: 'OddLength',
      origin: 'instance',
      isQuantity: false,
      occurrenceIndex: 0,
    };
    const unknownRes = resolveTrayDimension(rec, 'length', oddRef);
    assert.equal(unknownRes.status, 'unknown-unit');
    assert.equal(unknownRes.valueMm, null);
    assert.equal(unknownRes.valueM, null);
    assert.match(unknownRes.warning, /Unknown unit/i);

    const out = resolveTrayElementDimensionsForOutput(rec, { width: missingRef, length: oddRef });
    assert.equal(out.anchoMm, '');
    assert.equal(out.longitudM, '');
  });

  it('supports mixed multi-selection (Varies), partial-coverage Apply to available, independent Width/Length, and reset to Auto', () => {
    const straight1 = makeRecord({
      localId: 1,
      globalId: 'G-1',
      rawItem: makeRawItem({
        instancePsets: [{ name: 'Dimensions', props: [{ name: 'Width', value: 300 }, { name: 'Length', value: 2500 }] }],
      }),
    });
    const straight2 = makeRecord({
      localId: 2,
      globalId: 'G-2',
      rawItem: makeRawItem({
        instancePsets: [{ name: 'Dimensions', props: [{ name: 'Width', value: 450 }, { name: 'Length', value: 3000 }] }],
      }),
    });
    const fitting1 = makeRecord({
      localId: 3,
      globalId: 'G-3',
      ifcClass: 'IfcCableCarrierFitting',
      rawItem: makeRawItem({
        category: 'IFCCABLECARRIERFITTING',
        instancePsets: [{ name: 'Dimensions', props: [{ name: 'Tray Width', value: 300 }, { name: 'Tray Length', value: 76 }] }],
      }),
    });

    const selection = [straight1, straight2, fitting1];
    const mappings = new Map();

    // Mixed selection shows Varies and availability counts (Tray Length -> 1 of 3)
    const lenSummary = summarizeSelectionDimensions(selection, 'length', mappings);
    assert.equal(lenSummary.resolvedDisplay, 'Varies');
    const trayLenCand = lenSummary.candidates.find((c) => c.propertyName === 'Tray Length');
    assert.ok(trayLenCand);
    assert.equal(trayLenCand.availableCount, 1);
    assert.equal(trayLenCand.totalCount, 3);
    assert.deepEqual(trayLenCand.availableKeys, ['m1:3']);
    assert.deepEqual(trayLenCand.unavailableKeys, ['m1:1', 'm1:2']);

    // Pre-assign a custom Length mapping on m1:1 to prove partial apply preserves skipped elements
    const origLenRef = { mode: 'property', psetName: 'Dimensions', propertyName: 'Length', origin: 'instance', isQuantity: false, occurrenceIndex: 0 };
    applyDimensionSourceMapping(mappings, [straight1], 'length', origLenRef);

    // Partial coverage apply of Tray Length -> applies ONLY to m1:3, skips m1:1 & m1:2
    const partialRes = applyDimensionSourceMapping(mappings, selection, 'length', trayLenCand.ref, {
      availableKeys: trayLenCand.availableKeys,
    });
    assert.deepEqual(partialRes.appliedKeys, ['m1:3']);
    assert.deepEqual(partialRes.skippedKeys, ['m1:1', 'm1:2']);
    assert.equal(encodeDimensionSourceRef(mappings.get('m1:1').length), encodeDimensionSourceRef(origLenRef), 'Skipped element preserved previous mapping');
    assert.equal(encodeDimensionSourceRef(mappings.get('m1:3').length), encodeDimensionSourceRef(trayLenCand.ref));

    // Independent Width change on m1:3 must NOT alter Length mapping on m1:3
    const trayWidthRef = { mode: 'property', psetName: 'Dimensions', propertyName: 'Tray Width', origin: 'instance', isQuantity: false, occurrenceIndex: 0 };
    applyDimensionSourceMapping(mappings, [fitting1], 'width', trayWidthRef);
    assert.equal(encodeDimensionSourceRef(mappings.get('m1:3').width), encodeDimensionSourceRef(trayWidthRef));
    assert.equal(encodeDimensionSourceRef(mappings.get('m1:3').length), encodeDimensionSourceRef(trayLenCand.ref));

    // Resetting Length to Auto on m1:3 must keep Width mapping intact
    applyDimensionSourceMapping(mappings, [fitting1], 'length', AUTO_SOURCE_REF);
    assert.equal(encodeDimensionSourceRef(mappings.get('m1:3').width), encodeDimensionSourceRef(trayWidthRef));
    assert.equal(mappings.get('m1:3').length, undefined);
  });

  it('persists model- and element-scoped references locally and validates them on reopen', () => {
    const mem = new Map();
    const fakeStorage = {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => mem.set(k, v),
      removeItem: (k) => mem.delete(k),
    };
    const store = createDimensionSourceStorage({ storage: fakeStorage });

    const mappings = new Map();
    const widthRef = { mode: 'property', psetName: 'Dimensions', propertyName: 'Tray Width', origin: 'instance', isQuantity: false, occurrenceIndex: 0 };
    const missingRef = { mode: 'property', psetName: 'Dimensions', propertyName: 'OldRemovedProp', origin: 'instance', isQuantity: false, occurrenceIndex: 0 };
    applyDimensionSourceMapping(mappings, [{ modelId: 'm1', localId: 10, globalId: 'GID-A' }], 'width', widthRef);
    applyDimensionSourceMapping(mappings, [{ modelId: 'm1', localId: 10, globalId: 'GID-A' }], 'length', missingRef);

    const payload = serializeModelDimensionSources({
      modelId: 'm1',
      modelName: 'Plant_Trays.ifc',
      byteLength: 42000,
      mappingsMap: mappings,
    });
    assert.equal(store.saveModelMappings(payload), true);

    // Reopen model (even with shifted localId 99, reconciled via GlobalId!)
    const loaded = store.loadModelMappings('Plant_Trays.ifc', 42000);
    assert.ok(loaded);
    const liveRec = makeRecord({
      modelId: 'm2',
      localId: 99,
      globalId: 'GID-A',
      rawItem: makeRawItem({
        instancePsets: [{ name: 'Dimensions', props: [{ name: 'Tray Width', value: 600 }] }],
      }),
    });
    const restored = restoreAndValidateModelDimensionSources(loaded, {
      modelId: 'm2',
      recordsByLocalId: new Map([[99, liveRec]]),
      globalIdToLocalId: new Map([['GID-A', 99]]),
      projectLengthUnit: 'MILLI_METRE',
    });

    assert.equal(restored.restoredEntries.length, 1);
    assert.equal(restored.restoredEntries[0].localId, 99, 'Reconciled via GlobalId');
    assert.equal(restored.missingWidthKeys.length, 0);
    assert.deepEqual(restored.missingLengthKeys, ['m2:99'], 'Missing source flagged on reopen');
  });

  it('exports Excel workbook using the exact same resolver as sidebar: 76 mm -> 0.076 m, preserves METRADO ROUNDUP, leaves missing blank', async () => {
    const straightRec = makeRecord({
      localId: 10,
      globalId: 'GID-S1',
      ifcClass: 'IfcCableCarrierSegment',
      name: 'Straight 300',
      projectLengthUnit: 'MILLI_METRE',
      rawItem: makeRawItem({
        category: 'IFCCABLECARRIERSEGMENT',
        globalId: 'GID-S1',
        instancePsets: [
          { name: 'Dimensions', props: [{ name: 'Width', value: 300 }, { name: 'Length', value: 3040 }] },
        ],
      }),
    });
    const fittingRec = makeRecord({
      localId: 20,
      globalId: 'GID-F1',
      ifcClass: 'IfcCableCarrierFitting',
      name: 'Fitting 76mm',
      projectLengthUnit: 'MILLI_METRE',
      rawItem: makeRawItem({
        category: 'IFCCABLECARRIERFITTING',
        globalId: 'GID-F1',
        instancePsets: [
          { name: 'Dimensions', props: [{ name: 'Tray Width', value: 600 }, { name: 'Tray Length', value: 76 }] },
        ],
      }),
    });
    const missingRec = makeRecord({
      localId: 30,
      globalId: 'GID-M1',
      ifcClass: 'IfcCableCarrierSegment',
      name: 'Missing Source Tray',
      projectLengthUnit: 'MILLI_METRE',
      rawItem: makeRawItem({
        category: 'IFCCABLECARRIERSEGMENT',
        globalId: 'GID-M1',
        instancePsets: [{ name: 'Dimensions', props: [{ name: 'Width', value: 300 }, { name: 'Length', value: 2000 }] }],
      }),
    });

    const mappings = new Map();
    applyDimensionSourceMapping(mappings, [missingRec], 'length', {
      mode: 'property',
      psetName: 'Dimensions',
      propertyName: 'RemovedLength',
      origin: 'instance',
      isQuantity: false,
      occurrenceIndex: 0,
    });

    const recordMap = new Map([
      [10, straightRec],
      [20, fittingRec],
      [30, missingRec],
    ]);

    const ctx = {
      loadedModels: [{ name: 'Trays.ifc', visible: true, model: { modelId: 'm1', object: { visible: true } } }],
      dimensionSourceMappings: mappings,
      engine: {
        modelIndex: {
          getStatus: () => ({ indexing: false }),
          getRecords: () => [straightRec, fittingRec, missingRec],
          getRecord: (_m, lid) => recordMap.get(Number(lid)) || null,
        },
        visibility: { isItemVisible: () => true },
        isolation: { getMode: () => 'none', getIsolatedElements: () => ({}) },
      },
    };
    const api = {
      getEffectiveElementRecord: (_m, lid) => ({
        elementTag: lid === 10 ? 'CT01.01.01' : lid === 20 ? 'CT01.02.01' : 'CT01.01.02',
        plano: 'E-301',
        rev: '0',
      }),
      getSelectedModelIdMap: () => ({}),
    };

    const evaluated = resolveExcelExportSelection(
      [straightRec, fittingRec, missingRec].map((r) => ({
        ...r,
        elementTag: r.localId === 10 ? 'CT01.01.01' : r.localId === 20 ? 'CT01.02.01' : 'CT01.01.02',
        plano: 'E-301',
        rev: '0',
      })),
      { scope: EXPORT_SCOPES.ALL, tagStatus: EXPORT_TAG_FILTERS.ALL },
      {
        indexing: false,
        visibilityState: { visibleModelIds: new Set(['m1']), isolationMode: 'none', isolatedMap: {}, isItemVisible: () => true },
        selectedModelIdMap: {},
      },
    );

    const out = await executeFrozenExcelExport(ctx, api, evaluated, { returnBytes: true });
    assert.equal(out.ok, true);
    assert.equal(out.rowCount, 3);
    assert.ok(out.warnings.some((w) => /missing mapped/i.test(w)), 'Missing mapped source reported in export warnings');

    const wb = readWorkbook(out.bytes);
    const bandejas = wb.readSheet('Bandejas');
    const detalle = wb.readSheet('Detalle');

    const rowStraight = bandejas.find((r) => r['UNIQUE TAG'] === 'CT01.01.01');
    const detStraight = detalle.find((r) => r['UNIQUE TAG'] === 'CT01.01.01');
    assert.equal(rowStraight['ANCHO'], 300);
    assert.equal(detStraight['LONGITUD'], 3.04);
    assert.equal(rowStraight['METRADO'], 3.1, 'ROUNDUP(3.04, 1) = 3.1');

    const rowFit = bandejas.find((r) => r['UNIQUE TAG'] === 'CT01.02.01');
    const detFit = detalle.find((r) => r['UNIQUE TAG'] === 'CT01.02.01');
    assert.equal(rowFit['ANCHO'], 600);
    assert.equal(detFit['LONGITUD'], 0.076, '76 mm exports as 0.076 in metre column');
    assert.equal(rowFit['METRADO'], 0.1, 'ROUNDUP(0.076, 1) = 0.1');

    const rowMissing = bandejas.find((r) => r['UNIQUE TAG'] === 'CT01.01.02');
    const detMissing = detalle.find((r) => r['UNIQUE TAG'] === 'CT01.01.02');
    assert.equal(rowMissing['ANCHO'], 300);
    assert.equal(detMissing['LONGITUD'], '', 'Missing mapped Length stays blank');
    assert.equal(rowMissing['METRADO'], '', 'Missing mapped Length leaves METRADO blank (never 0)');
  });
});

it('bulk source units override detected and written units and survive serialization', () => {
  const rows = vector.raw.map((value, i) => makeRecord({
    localId: i + 1, globalId: 'g' + i, projectLengthUnit: vector.projectUnit[i],
    rawItem: makeRawItem({ instancePsets: [{ name: 'Dimensions', props: [
      { name: 'Length', value }, { name: 'Width', value: 0.9 },
    ] }] }),
  }));
  const map = new Map();
  const summary = dim => summarizeSelectionDimensions(rows, dim, map);
  const output = r => resolveTrayElementDimensionsForOutput(r, map.get(r.key));
  assert.deepEqual(rows.map(r => output(r).longitudM), vector.detectedM);
  assert.equal(applyDimensionUnit(map, summary('length'), 'mm'), 5);
  assert.equal(applyDimensionUnit(map, summary('width'), 'm'), 5);
  assert.deepEqual(rows.map(r => output(r).longitudM), vector.overrideMmToM);
  assert.deepEqual(rows.map(r => output(r).anchoMm), [900, 900, 900, 900, 900]);
  assert.equal(map.get(rows[4].key).length.fallbackUnit, 'mm');
  const saved = serializeModelDimensionSources({modelId: 'm1', mappingsMap: map});
  assert.equal(saved.mappings['gid:g0'].length.fallbackUnit, 'mm');
  assert.equal(saved.mappings['gid:g0'].width.fallbackUnit, 'm');
  applyDimensionUnit(map, summary('length'), '');
  assert.deepEqual(rows.map(r => output(r).longitudM), vector.detectedM);
  assert.equal(output(rows[0]).anchoMm, 900);
});

it('keeps distinct property references and skips missing properties during a bulk unit change', () => {
  const rows = ['Length', 'Tray Length', null].map((propertyName, i) => ({
    modelId: 'm', localId: i + 1, key: 'm:' + (i + 1),
    nativeProperties: propertyName ? [{
      psetName: 'Dimensions', propertyName, origin: 'instance',
      ifcValueType: 'IFCLENGTHMEASURE', unit: 'METRE', values: [{raw: 76}],
    }] : [],
  }));
  const map = new Map();
  const summary = () => summarizeSelectionDimensions(rows, 'length', map);
  const values = () => rows.map(r => resolveTrayElementDimensionsForOutput(r, map.get(r.key)).longitudM);
  assert.deepEqual(values(), [76, 76, '']);
  assert.equal(applyDimensionUnit(map, summary(), 'mm'), 2);
  assert.deepEqual(values(), [0.076, 0.076, '']);
  assert.equal(map.get('m:1').length.propertyName, 'Length');
  assert.equal(map.get('m:2').length.propertyName, 'Tray Length');
  assert.equal(map.has('m:3'), false);
  assert.equal(applyDimensionUnit(map, summary(), ''), 2);
  assert.deepEqual(values(), [76, 76, '']);
});
