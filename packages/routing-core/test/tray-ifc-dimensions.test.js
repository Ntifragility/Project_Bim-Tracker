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
