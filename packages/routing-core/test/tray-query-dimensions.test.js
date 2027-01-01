import { buildTrayScheduleWorkbook } from 'excel-io';
import test from 'node:test';
import assert from 'node:assert/strict';
import v from '../../../spec/vectors/viewer/tray-measurements.json' with {type:'json'};
import { createModelPropertyIndex, resolveTrayElementDimensionsForOutput } from 'viewer-core';
import { projectTrayQuery, trayLengthSummary } from '../../../src/tagging/tray-query-dimensions.js';

const field = {namespace:'engineering', origin:'effective', category:'CCP_TRAY_SYSTEM', property:'Length'};
const source = {mode:'property', origin:'instance', psetName:'Dimensions', propertyName:'Length'};
const rec = {
  key:'a:1', modelId:'a', localId:1, ifcClass:'IfcBuildingElementPart',
  properties:{CCP_TRAY_SYSTEM:{Length:'0.009265'}},
  nativeProperties:[{...source, unit:'MILLI_METRE', ifcValueType:'IFCLENGTHMEASURE',
    values:[{raw:v.raw, display:v.display}]}]
};
test('CCP filters, table and total use source overrides without changing native data', () => {
  const index = createModelPropertyIndex();
  index.ingestSyntheticRecords('a','sample',[rec,{...rec,key:'a:2',localId:2}]);
  const length = {...source, fallbackUnit:v.sourceUnit};
  index.setQueryProjection((records, rows) => projectTrayQuery(records, rows,
    r => resolveTrayElementDimensionsForOutput(r, {length})));
  const query = () => index.getCascadingFilterResult({visibleOnly:false,rows:[{field,value:v.expected}]});
  const result = query();
  assert.equal(result.rowOptions[0].values[0].value,v.expected);
  assert.equal(result.matchedRecords.length,2);
  assert.equal(trayLengthSummary(result.matchedRecords), 'Total length: ' + v.total + ' m');
  assert.equal(rec.properties.CCP_TRAY_SYSTEM.Length,'0.009265');
  assert.equal(rec.nativeProperties[0].values[0].display,v.display);
  length.fallbackUnit = 'mm';
  assert.equal(query().rowOptions[0].values[0].value,'0.01');
  assert.equal(resolveTrayElementDimensionsForOutput(rec,{length}).longitudM,0.009265);
});
test('missing measurements are excluded and legitimate zero is counted', () => {
  assert.equal(trayLengthSummary([{}]), 'Total length: —');
  assert.equal(trayLengthSummary([{trayLengthM:0},{}]), 'Total length: 0.00 m (1 of 2)');
});

test('Excel displays two decimals without rounding the stored length', () => {
  const sheet = buildTrayScheduleWorkbook([], [{LONGITUD:v.raw}]).Sheets.Detalle;
  assert.equal(sheet.A2.v, v.raw);
  assert.equal(sheet.A2.z, '0.00');
});
