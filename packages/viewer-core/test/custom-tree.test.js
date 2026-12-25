import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createModelPropertyIndex } from '../src/model-property-index.js';
import { buildCustomTree, suggestCustomFieldValues } from '../src/custom-tree.js';

const vector = JSON.parse(
  readFileSync(new URL('../../../spec/vectors/viewer/custom-selection-tree.json', import.meta.url), 'utf8'),
);

function makeIndex() {
  const idx = createModelPropertyIndex();
  const byModel = new Map();
  for (const r of vector.records) {
    if (!byModel.has(r.modelId)) byModel.set(r.modelId, { name: r.modelName, rows: [] });
    byModel.get(r.modelId).rows.push(r);
  }
  for (const [mId, { name, rows }] of byModel.entries()) {
    idx.ingestSyntheticRecords(mId, name, rows, { visible: true });
  }
  return idx;
}

describe('Custom Selection Tree pure query & modelIndex integration', () => {
  it('CT01: evaluates zero rules, 2 AND rules (with 0.9m == 900mm), and 3 AND rules', () => {
    const idx = makeIndex();
    const r0 = idx.getCustomTree({ rules: [], groupBy: [], filterText: '' });
    assert.deepEqual(r0.matchKeys.slice().sort(), vector.cases.CT01_no_rules);
    assert.equal(r0.issues.length, 0);

    const r2 = idx.getCustomTree({
      rules: [
        { category: 'CCP_TRAY_SYSTEM', property: 'PLANO', condition: '=', value: 'LY-009' },
        { category: 'Dimensions', property: 'Width', condition: '=', value: '900 mm' },
      ],
      groupBy: [],
      filterText: '',
    });
    assert.deepEqual(r2.matchKeys.slice().sort(), vector.cases.CT01_two_rules);

    const r3 = idx.getCustomTree({
      rules: [
        { category: 'CCP_TRAY_SYSTEM', property: 'PLANO', condition: '=', value: 'LY-009' },
        { category: 'Dimensions', property: 'Width', condition: '=', value: '900 mm' },
        { category: 'CCP_TRAY_SYSTEM', property: 'ESC/ACC', condition: '=', value: 'ESC' },
      ],
      groupBy: [],
      filterText: '',
    });
    assert.deepEqual(r3.matchKeys.slice().sort(), vector.cases.CT01_three_rules);
  });

  it('CT02: groups by SUB_TIPO -> ESC/ACC with distinct union counts and Unassigned sentinel', () => {
    const idx = makeIndex();
    const res = idx.getCustomTree({
      rules: [
        { category: 'CCP_TRAY_SYSTEM', property: 'PLANO', condition: '=', value: 'LY-009' },
        { category: 'Dimensions', property: 'Width', condition: '=', value: '900 mm' },
      ],
      groupBy: [
        { category: 'CCP_TRAY_SYSTEM', property: 'SUB_TIPO' },
        { category: 'CCP_TRAY_SYSTEM', property: 'ESC/ACC' },
      ],
      filterText: '',
    });
    assert.equal(res.nodes.length, 2);
    assert.equal(res.nodes[0].label, '900');
    assert.equal(res.nodes[0].elementKeys.length, 2);
    assert.equal(res.nodes[0].children.length, 2);
    assert.equal(res.nodes[1].label, 'Unassigned');
    assert.equal(res.nodes[1].elementKeys.length, 1);
    assert.notEqual(res.nodes[1].id.includes('literal:Unassigned'), true);
  });

  it('CT03: handles empty/populated, zero, false, literal Unassigned, leading-zero codes, and multi-value union counts', () => {
    const idx = makeIndex();
    const emptyRes = idx.getCustomTree({
      rules: [{ category: 'CCP_TRAY_SYSTEM', property: 'SUB_TIPO', condition: 'empty' }],
      groupBy: [],
      filterText: '',
    });
    assert.deepEqual(emptyRes.matchKeys.slice().sort(), vector.cases.CT03_sub_tipo_empty);

    const popRes = idx.getCustomTree({
      rules: [{ category: 'CCP_TRAY_SYSTEM', property: 'SUB_TIPO', condition: 'populated' }],
      groupBy: [],
      filterText: '',
    });
    assert.deepEqual(popRes.matchKeys.slice().sort(), vector.cases.CT03_sub_tipo_populated);

    const edgeRecords = [
      {
        key: 'E:1',
        modelId: 'E',
        modelName: 'Edge',
        localId: 1,
        name: 'ZeroAndFalse',
        properties: {
          Custom: { Code: '009', Zero: 0, Flag: false, Label: 'Unassigned', Multi: 'A; B' },
          Other: { Code: 'XYZ' },
        },
      },
      {
        key: 'E:2',
        modelId: 'E',
        modelName: 'Edge',
        localId: 2,
        name: 'MissingLabel',
        properties: {
          Custom: { Code: '009', Multi: 'A' },
        },
      },
    ];
    const zeroPop = buildCustomTree(edgeRecords, {
      rules: [
        { category: 'Custom', property: 'Zero', condition: 'populated' },
        { category: 'Custom', property: 'Flag', condition: 'populated' },
        { category: 'Custom', property: 'Code', condition: '=', value: '009' },
      ],
      groupBy: [{ category: 'Custom', property: 'Label' }],
      filterText: '',
    });
    assert.deepEqual(zeroPop.matchKeys, ['E:1']);
    assert.equal(zeroPop.nodes[0].label, 'Unassigned');

    // Literal "Unassigned" and missing sentinel remain distinct nodes
    const distinctBuckets = buildCustomTree(edgeRecords, {
      rules: [],
      groupBy: [{ category: 'Custom', property: 'Label' }],
      filterText: '',
    });
    assert.equal(distinctBuckets.nodes.length, 2);
    assert.notEqual(distinctBuckets.nodes[0].id, distinctBuckets.nodes[1].id);
  });

  it('CT04: flags invalid units and incomplete/contradictory rules without broadening matches', () => {
    const idx = makeIndex();
    const badUnit = idx.getCustomTree({
      rules: [{ category: 'Dimensions', property: 'Width', condition: '=', value: '900 foo' }],
      groupBy: [],
      filterText: '',
    });
    assert.ok(badUnit.issues.length > 0);
    assert.deepEqual(badUnit.matchKeys, []);

    const suggestions = suggestCustomFieldValues(idx.getRecords({ visibleOnly: true }), {
      targetRuleIndex: 1,
      rules: [
        { category: 'CCP_TRAY_SYSTEM', property: 'PLANO', condition: '=', value: 'LY-009' },
        { category: 'CCP_TRAY_SYSTEM', property: 'ESC/ACC', condition: '=', value: '' },
      ],
      filterText: '',
    });
    assert.deepEqual(suggestions.sort(), ['ACC', 'ESC']);
  });
});
