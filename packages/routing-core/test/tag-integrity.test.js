import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tagConflicts } from '../../../src/tagging/tag-integrity.js';
import { KeytipManager } from '../../ribbon-chrome/src/keytips.js';
const rows = JSON.parse(readFileSync(new URL('../../../spec/vectors/tray/tag-integrity.json', import.meta.url)));
test('per IFC ownership and registry ambiguity', () => {
  assert.equal(tagConflicts(rows).length, 0);
  assert.equal(tagConflicts(rows, [], true).length, 1);
  assert.equal(tagConflicts(rows, [rows[0]]).length, 0);
  const other = {...rows[1], modelId:'A', localId:2};
  assert.equal(tagConflicts(rows, [other]).length, 1);
  assert.equal(tagConflicts([], [rows[0],other]).length, 1);
  assert.equal(tagConflicts(rows, [{...other, elementTag:''}]).length, 0);
});
test('email typing does not activate KeyTips', () => {
  const m = new KeytipManager({});
  for (const key of ['Alt','AltGraph','@','a']) {
    m._onKeyDown({key,target:{closest:()=>true},preventDefault:()=>assert.fail(key)});
    assert.ok(!m.isVisible);
  }
});

import { effectiveUniqueTag } from '../../../src/tagging/tag-integrity.js';
import { getNextAvailableSequence } from '../../../src/tagging/sequential-tagger.js';

test('only actual unique tags reserve numbers, including hidden owners and pending clears', () => {
  const owner = { modelId: 'M', localId: 1, elementTag: 'AT1.01.01', visible: false };
  const edit = { ...owner, localId: 2 };
  const cleared = { elementTag: '', componentId: owner.elementTag };
  const next = pending => getNextAvailableSequence({
    prefix: 'AT1.01.', existingTags: [effectiveUniqueTag(owner, pending)],
  });
  assert.equal(next(undefined), 2);
  assert.equal(next({ componentId: 'other' }), 2);
  assert.equal(next(cleared), 1);
  assert.equal(next({delete: true}), 1);
  assert.equal(effectiveUniqueTag({componentId: owner.elementTag}), '');
  assert.equal(tagConflicts([owner], [edit]).length, 1);
  assert.equal(tagConflicts([{...owner,...cleared}], [edit]).length, 0);
});
