import test from 'node:test';
import assert from 'node:assert/strict';
import { collectTrayDimensions, writeTrayDimensions } from '../../../src/ifc/tray-dimensions.js';
import { parseStepGraph } from '../../../src/ifc/ifc-element-exporter.js';
import { exportSelectedElementsAsIndividualIfcs } from '../../../src/ui/unified-export.js';

const source = new TextEncoder().encode("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n" +
  "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n" +
  "#2=IFCCABLECARRIERFITTING('a',$,'Bend',$,$,$,$,$,.BEND.);\n" +
  "#3=IFCCABLECARRIERSEGMENT('b',$,'Tray',$,$,$,$,$,.CABLETRAYSEGMENT.);\n" +
  "#4=IFCPROPERTYSINGLEVALUE('SystemTag',$,IFCLABEL('AT8'),$);\n" +
  "#5=IFCPROPERTYSET('c',$,'CCP_TRAY_SYSTEM',$,(#4));\n" +
  "#6=IFCRELDEFINESBYPROPERTIES('d',$,$,$,(#2, #3), #5);\nENDSEC;\nEND-ISO-10303-21;");
const dim = valueMm => ({ status: 'ok', valueMm });
const row = { modelId: 'm', localId: 2, dimensions: { width: dim(600), length: dim(76) } };
const text = bytes => new TextDecoder().decode(bytes);
function properties(bytes, id) {
  const graph = parseStepGraph(bytes);
  const entity = n => graph.entities.get(n);
  const rels = graph.definedByProps.get(id);
  assert.equal(rels.length, 1);
  const set = entity(entity(rels[0]).refs.at(-1));
  assert.match(text(bytes.slice(set.start,set.end)), /CCP_TRAY_SYSTEM/);
  return set.refs.map(n => text(bytes.slice(entity(n).start, entity(n).end))).join('\n');
}

test('shared set isolated, millimetres explicit, second export stable and missing length cleared', () => {
  const { bytes } = writeTrayDimensions(source, [row]);
  const props = properties(bytes, 2);
  assert.match(props, /SystemTag/);
  assert.match(props, /'Width',\$,IFCLENGTHMEASURE\(600\.\),#7/);
  assert.match(props, /'Length',\$,IFCLENGTHMEASURE\(0\.076\),#1/);
  assert.ok(text(bytes).includes('#7=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'));
  assert.equal(properties(bytes, 3), properties(source, 3));
  assert.equal(writeTrayDimensions(bytes, [row]).applied, 0);
  const updated = writeTrayDimensions(bytes, [{ ...row, dimensions: { width: dim(300), length: { status: 'missing' } } }]);
  assert.match(properties(updated.bytes, 2), /IFCLENGTHMEASURE\(300\.\)/);
  assert.doesNotMatch(properties(updated.bytes, 2), /'Length'/);
});

test('individual IFC download retains the mapped properties and explicit unit', async () => {
  let output;
  await exportSelectedElementsAsIndividualIfcs({
    loadedModels: [{ model: { modelId: 'm' }, name: 'test.ifc', sourceIfcBytes: source }],
    selectionMap: { m: new Set([2]) }, dimensionRows: [row], triggerDownload(bytes) { output = bytes; },
  });
  assert.match(properties(output, 2), /IFCLENGTHMEASURE\(0\.076\)/);
  assert.match(text(output), /MILLI/);
});

test('mapping-only edit creates a CCP set without a tag and honors selection scope', async () => {
  const rows = await collectTrayDimensions({ dimensionSourceMappings: new Map([['m:2', row]]) }, {
    getAllAnnotatedElements: () => [{ modelId: 'm', localId: 3 }],
    resolveTrayElementDimensions: () => null,
    readElementDimensions: async () => row.dimensions,
  }, { m: [2] });
  assert.deepEqual(rows, [row]);
  const bare = text(source).replace(/#6=IFCRELDEFINESBYPROPERTIES.*;/, '');
  const { bytes } = writeTrayDimensions(new TextEncoder().encode(bare), rows);
  assert.match(properties(bytes, 2), /IFCLENGTHMEASURE\(0\.076\)/);
});

import fixture from '../../../spec/vectors/viewer/tray-ifc-sources.json' with {type:'json'};
import { extractTraySystemAssignmentsFromIfc } from '../../../src/ifc/ifc-tag-exporter.js';
import { resolveTrayElementDimensionsForOutput } from 'viewer-core';

test('IFC alone restores both properties and manual units on a shared set', () => {
  const rec = {projectLengthUnit:'MILLI_METRE',nativeProperties:['Width','Length'].map(propertyName => ({
    psetName:"Dimensión's",propertyName,origin:'instance',unit:'mm',
    values:[{raw:propertyName === 'Length' ? fixture.raw : fixture.width}]
  }))};
  const mapping = Object.fromEntries(rec.nativeProperties.map(p => [p.propertyName.toLowerCase(),
    {...p,mode:'property',fallbackUnit:p.propertyName === 'Length' ? fixture.unit : 'mm'}]));
  const dimensions = resolveTrayElementDimensionsForOutput(rec,mapping);
  const {bytes} = writeTrayDimensions(source,[{localId:2,dimensions}]);
  const restored = new Map();
  extractTraySystemAssignmentsFromIfc(bytes,{dimensionSources:restored});
  assert.equal(restored.size,1);
  assert.equal(restored.get(2).length.fallbackUnit,'m');
  assert.equal(restored.get(2).width.fallbackUnit,'mm');
  const reloaded = resolveTrayElementDimensionsForOutput(rec,restored.get(2));
  assert.equal(reloaded.longitudM,fixture.expectedM);
  assert.equal(reloaded.anchoMm,fixture.width);
  assert.equal(writeTrayDimensions(bytes,[{localId:2,dimensions:reloaded}]).applied,0);
});

test('resetting to Auto replaces a previous manual source in a tagless file', () => {
  const bare = text(source).replace(/#6=IFCRELDEFINESBYPROPERTIES.*;/, '');
  const ref = { mode:'property', psetName:'Dimensions', propertyName:'Tray Length',
    origin:'type', isQuantity:true, occurrenceIndex:2, fallbackUnit:'cm' };
  const write = (bytes, length) => writeTrayDimensions(bytes,[{localId:2,dimensions:{length}}]).bytes;
  const manual = write(new TextEncoder().encode(bare), {
    ...dim(100), mode:'property', chosenRef:ref, fallbackUnit:'cm',
  });
  const dimensionSources = new Map();
  assert.equal(extractTraySystemAssignmentsFromIfc(manual,{dimensionSources}).size,0);
  assert.deepEqual(dimensionSources.get(2).length,ref);
  const reset = write(manual,{...dim(100),mode:'auto',sourceUnit:'mm'});
  dimensionSources.clear();
  extractTraySystemAssignmentsFromIfc(reset,{dimensionSources});
  assert.deepEqual(dimensionSources.get(2).length,{mode:'auto'});
  assert.doesNotMatch(properties(reset,2), /Tray%20Length|manual/);
});

test('re-export embedded Auto rows after bulk override, even with unchanged output', async () => {
  const ref = {mode:'property',psetName:'Dimensions',propertyName:'Length',origin:'instance',fallbackUnit:'m'};
  const auto = { ...dim(9265), mode:'auto', sourceUnit:'mm', chosenRef:ref };
  const baseline = writeTrayDimensions(source,[{localId:2,dimensions:{length:auto}}]).bytes;
  const embedded = new Map();
  extractTraySystemAssignmentsFromIfc(baseline,{dimensionSources:embedded});
  const ctx = {loadedModels:[{model:{modelId:'m'},ifcDimensionSources:embedded}],
    dimensionSourceMappings:new Map([['m:2',{modelId:'m',localId:2,length:ref}]])};
  const api = {resolveTrayElementDimensions:()=>({length:{...auto,mode:'property',sourceUnit:'m'}})};
  for (const scope of [null,{m:[2]}]) {
    const rows = await collectTrayDimensions(ctx,api,scope);
    assert.equal(rows.length,1);
    const {bytes} = writeTrayDimensions(baseline,rows);
    const restored = new Map();
    extractTraySystemAssignmentsFromIfc(bytes,{dimensionSources:restored});
    assert.equal(restored.get(2).length.fallbackUnit,'m');
    assert.match(properties(bytes,2),/IFCLENGTHMEASURE\(9.265\)/);
  }
  assert.deepEqual(await collectTrayDimensions(ctx,api,{m:[3]}),[]);
});
