import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { familyPreview, sameSelection, splitTagged } from '../../../src/tagging/family-filter.js';
const v = JSON.parse(readFileSync(new URL('../../../spec/vectors/tray/family-sync.json', import.meta.url)));
const rows = [{}, v.same, v.other, v.fitting].map((patch,i) => ({
  ...v.reference, ...patch, properties: { Spec: { Finish: i ? 'Zinc' : 'Steel' } },
  plano: i ? 'P2' : 'P1', subTipo: i ? '' : 'Ladder',
}));
test('family preview includes untagged members and distinguishes common from variable values', () => {
  const p = familyPreview(rows, rows[0], ['Family','Type']);
  assert.deepEqual(p.matches.map(r => r.localId), v.expected);
  assert.equal(p.fields.find(f => f.key === 'PLANO').distinct, 2);
  assert.equal(p.fields.find(f => f.key === 'Family').distinct, 1);
  assert.equal(familyPreview(rows, rows[0], ['Family']).matches.length, 3);
  assert.equal(familyPreview(rows, rows[0], ['Family','Spec / Finish']).matches.length, 1);
  assert.equal(familyPreview(rows, rows[0], []).matches.length, 0);
});
test('exact model and element selection required', () => {
  assert.ok(sameSelection(rows.slice(0,2), { M: new Set([2,1]) }));
  assert.ok(!sameSelection(rows.slice(0,2), { M: new Set([1]), N: new Set([2]) }));
});
test('Tag Sel skips assigned trays and allows a cleared assignment', () => {
  const p = splitTagged(rows, r => [null,{componentId:'A'},{elementTag:'B'},{delete:true,elementTag:'C'}][r.localId-1]);
  assert.deepEqual(p.free.map(r=>r.localId), [1,4]);
  assert.deepEqual(p.tags, ['A','B']);
});

test('discover common IFC properties without relying on an existing SUB_TIPO', async () => {
  const { compareExamples } = await import('../../../src/tagging/family-filter.js');
  const fields = compareExamples(rows, rows.slice(1,3));
  assert.equal(fields.find(f => f.key === 'Type').shared, false);
  assert.equal(fields.find(f => f.key === 'Spec / Finish').count, 2);
  assert.equal(fields.find(f => f.key === 'Family').count, 3);
  assert.ok(!fields.some(f => f.key === 'SUB_TIPO' && f.shared));
});

test('family panel rejects a stale selection and sends only SUB_TIPO for changed rows', async t => {
  const { createFamilyPanel } = await import('../../../src/ui/family-panel.js');
  const make = () => ({
    style: {}, children: [], setAttribute() {},
    append(...els) { this.children.push(...els); },
    replaceChildren() { this.children = []; },
  });
  const previous = globalThis.document;
  globalThis.document = {createElement: make};
  t.after(() => { if (previous) globalThis.document = previous; else delete globalThis.document; });
  const index = {
    getRecord: (_,id) => rows.find(r => r.localId === id),
    getRecords: () => rows,
    getStatus: () => ({indexing:false}),
  };
  const ctx = {engine:{modelIndex:index}, currentSelectionMap:{M:new Set([1])}};
  const edits = [];
  const api = {
    getEffectiveElementRecord: index.getRecord,
    applySelectionMap: async map => { ctx.currentSelectionMap = map; return true; },
    setElementsProperties: (changed,patch) => edits.push([changed.map(r=>r.localId), patch]),
  };
  const panel = createFamilyPanel(ctx, api, make, make());
  panel.capture();
  const [,,,,,select,input,sync] = panel.root.children;
  assert.equal(input.value, 'Ladder');
  assert.ok(sync.disabled);
  await select.onclick();
  assert.ok(!sync.disabled);
  ctx.currentSelectionMap.M.delete(2);
  sync.onclick();
  assert.equal(edits.length,0);
  await select.onclick();
  sync.onclick();
  assert.deepEqual(edits, [[[2], {subTipo:'Ladder'}]]);
});
