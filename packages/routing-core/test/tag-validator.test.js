import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTagIntegrity } from '../../../src/ifc/tag-validator.js';

test('accepts unique matched IFC and Excel tags', () => {
  const result = validateTagIntegrity({
    elements: [{ localId: 1, systemTag: ' CT-001 ', elementTag: 'CT-001-C001' }],
    excelTags: [{ rowNumber: 2, tag: 'ct-001' }],
  });
  assert.equal(result.valid, true);
  assert.equal(result.counts.matchedTags, 1);
  assert.equal(result.warnings.length, 0);
});

test('allows repeated system tags but blocks duplicate unique tags, duplicate Excel tags, and blanks', () => {
  const result = validateTagIntegrity({
    elements: [
      { localId: 1, systemTag: 'CT-001', elementTag: 'CT-001-C001' },
      { localId: 2, systemTag: 'ct-001', elementTag: 'ct-001-c001' },
    ],
    excelTags: [
      { rowNumber: 2, tag: 'CT-001' },
      { rowNumber: 3, tag: ' ct-001 ' },
      { rowNumber: 4, tag: ' ' },
    ],
  });
  assert.equal(result.valid, false);
  assert.deepEqual(result.errors.map((issue) => issue.code), [
    'duplicate-unique-tag',
    'duplicate-excel-tag',
    'blank-excel-tag',
  ]);
});

test('reports unmatched tags as non-blocking warnings', () => {
  const result = validateTagIntegrity({
    elements: [{ localId: 1, systemTag: 'IFC-ONLY', elementTag: 'IFC-ONLY-C001' }],
    excelTags: [{ rowNumber: 2, tag: 'EXCEL-ONLY' }],
  });
  assert.equal(result.valid, true);
  assert.deepEqual(result.warnings.map((issue) => issue.code), [
    'unassigned-excel-tags',
    'ifc-tags-missing-from-excel',
  ]);
});

test('validates tray assignments without requiring an Excel list', () => {
  const result = validateTagIntegrity({
    elements: [{ localId: 1, systemTag: 'SYS-001', elementTag: 'SYS-001-C001' }],
  });
  assert.equal(result.valid, true);
  assert.equal(result.warnings.length, 0);
});

test('blank, identical or absent legacy IDs cannot block export or replace a unique tag', () => {
  const elements = [
    {localId:963, elementTag:'AT8.01.03'},
    {localId:10108, elementTag:'', componentId:'AT8.01.03'},
    {localId:30685, elementTag:'AT8.01.04', componentId:'AT8.01.03'},
  ];
  assert.equal(validateTagIntegrity({elements}).valid, true);
});
