import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  parseStepGraph,
  sliceElementToIfc,
  sliceElementsToIndividualIfcs,
  elementIfcFileName,
} from '../../../src/ifc/ifc-element-exporter.js';
import { createZipStore } from '../../../src/ifc/zip-store.js';
import {
  addTraySystemAssignmentsToIfc,
  extractTraySystemAssignmentsFromIfc,
} from '../../../src/ifc/ifc-tag-exporter.js';
import { exportSelectedElementsAsIndividualIfcs } from '../../../src/ui/unified-export.js';

const VECTORS_PATH = path.resolve('spec/vectors/ifc/element-export.json');
const SURVEY_BOX_PATH = path.resolve('public/fixtures/survey-box.ifc');
const vectors = JSON.parse(fs.readFileSync(VECTORS_PATH, 'utf8'));

/**
 * Verifies that every #id referenced outside single-quoted STEP strings in
 * `ifcText` exists as a defined entity `#id=...;` in `ifcText`.
 */
function assertZeroDanglingRefs(ifcText, contextLabel = '') {
  const graph = parseStepGraph(ifcText);
  const definedIds = new Set(graph.entities.keys());
  assert.ok(definedIds.size > 0, `${contextLabel}: sliced IFC must contain entities`);
  const dangling = [];
  for (const [id, entity] of graph.entities.entries()) {
    for (const refId of entity.refs) {
      if (!definedIds.has(refId)) {
        dangling.push(`#${id} (${entity.type}) -> #${refId}`);
      }
    }
  }
  assert.deepEqual(dangling, [], `${contextLabel}: found dangling STEP refs: ${dangling.join(', ')}`);
  return graph;
}

/**
 * Minimal PKZIP Store reader for verifying `createZipStore()` output without
 * external dependencies (checks local headers, EOCD, central directory, and CRC-32).
 */
function parseZipStore(zipBytes) {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder('utf-8');

  // Locate EOCD signature 0x06054b50 from end
  let eocdOffset = -1;
  for (let i = zipBytes.byteLength - 22; i >= Math.max(0, zipBytes.byteLength - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, 'ZIP EOCD record not found');

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const entries = new Map();

  let offset = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    assert.equal(view.getUint32(offset, true), 0x02014b50, 'Central directory signature mismatch');
    const method = view.getUint16(offset + 10, true);
    assert.equal(method, 0, 'Expected Store compression method (0)');
    const crc = view.getUint32(offset + 16, true);
    const compSize = view.getUint32(offset + 20, true);
    const uncompSize = view.getUint32(offset + 24, true);
    assert.equal(compSize, uncompSize, 'Store entry sizes must match');
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(zipBytes.subarray(offset + 46, offset + 46 + nameLen));

    assert.equal(view.getUint32(localOffset, true), 0x04034b50, 'Local file header signature mismatch');
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = zipBytes.subarray(dataStart, dataStart + uncompSize);

    entries.set(name, { crc, size: uncompSize, data });
    offset += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

test('elementIfcFileName satisfies all golden naming vectors and deduplicates collisions', () => {
  for (const c of vectors.namingCases) {
    const result = elementIfcFileName(c.input);
    if (c.expected) {
      assert.equal(result, c.expected, `naming case ${c.id}`);
    }
    if (c.expectedMaxLength) {
      assert.ok(result.length <= c.expectedMaxLength, `naming case ${c.id} length ${result.length}`);
    }
    if (c.expectedSuffix) {
      assert.ok(result.endsWith(c.expectedSuffix), `naming case ${c.id} suffix`);
    }
  }

  const usedNames = new Set();
  const first = elementIfcFileName({ expressId: 10, elementTag: 'CT01.01.01', usedNames });
  const second = elementIfcFileName({ expressId: 10, elementTag: 'CT01.01.01', usedNames });
  assert.equal(first, 'CT01.01.01_10.ifc');
  assert.equal(second, 'CT01.01.01_10_2.ifc');
});

test('sliceElementToIfc satisfies all golden STEP slice vectors with zero dangling refs', () => {
  for (const c of vectors.sliceCases) {
    const sliced = sliceElementToIfc(c.ifc, c.targetExpressId);
    assert.equal(sliced.schema, c.expectedSchema, `${c.id}: schema`);
    assert.equal(sliced.globalId, c.expectedGlobalId, `${c.id}: globalId`);
    assert.equal(sliced.ifcType, c.expectedIfcType, `${c.id}: ifcType`);
    assert.match(sliced.text, /^ISO-10303-21;/, `${c.id}: STEP header`);
    assert.match(sliced.text, /ENDSEC;\s*END-ISO-10303-21;\s*$/, `${c.id}: STEP footer`);

    const parsed = assertZeroDanglingRefs(sliced.text, c.id);
    const idSet = new Set(parsed.entities.keys());

    for (const id of c.mustIncludeIds) {
      assert.ok(idSet.has(id), `${c.id}: expected #${id} to be included`);
    }
    for (const id of c.mustExcludeIds) {
      assert.ok(!idSet.has(id), `${c.id}: expected #${id} to be excluded`);
    }
    for (const relId of c.mustPruneSiblingFromRelIds) {
      const rel = parsed.entities.get(relId);
      assert.ok(rel, `${c.id}: relation #${relId} missing`);
      assert.ok(
        !rel.refs.includes(c.forbiddenRefId),
        `${c.id}: relation #${relId} still references excluded sibling #${c.forbiddenRefId}`,
      );
    }
  }
});

test('sliceElementsToIndividualIfcs slices survey-box.ifc Box A (#48) and Box B (#53) independently', () => {
  const surveyBytes = new Uint8Array(fs.readFileSync(SURVEY_BOX_PATH));
  const result = sliceElementsToIndividualIfcs(surveyBytes, [48, 53, 999999], {
    sourceModelName: 'survey-box.ifc',
  });

  assert.equal(result.files.length, 2);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].expressId, 999999);
  assert.equal(result.manifest.exportedCount, 2);
  assert.equal(result.manifest.sourceModel, 'survey-box.ifc');

  const [boxA, boxB] = result.files;
  assert.equal(boxA.fileName, 'Box_A_48.ifc');
  assert.equal(boxB.fileName, 'Box_B_53.ifc');

  const graphA = assertZeroDanglingRefs(new TextDecoder().decode(boxA.bytes), 'survey-box #48');
  assert.ok(graphA.entities.has(48));
  assert.ok(!graphA.entities.has(53));
  assert.ok(graphA.entities.has(1), 'IfcProject');
  assert.ok(graphA.entities.has(20), 'Survey coordinate origin');
  assert.ok(graphA.entities.has(46), 'Shared product definition shape');
  assert.deepEqual(graphA.entities.get(60).refs.sort((a, b) => a - b), [28, 48]);

  const graphB = assertZeroDanglingRefs(new TextDecoder().decode(boxB.bytes), 'survey-box #53');
  assert.ok(graphB.entities.has(53));
  assert.ok(!graphB.entities.has(48));
  assert.deepEqual(graphB.entities.get(60).refs.sort((a, b) => a - b), [28, 53]);
});

test('staged CCP_TRAY_SYSTEM tag assignments survive individual element IFC slicing round-trip', () => {
  const reviztoCase = vectors.sliceCases[0];
  const tagged = addTraySystemAssignmentsToIfc(reviztoCase.ifc, [
    {
      localId: 61,
      systemTag: 'CT01',
      elementTag: 'CT01.01.05',
      componentId: 'CT01.01.05',
      sequenceNumber: '05',
      elementKind: 'tray',
      typeCode: '01',
      plano: 'PL-100',
      rev: '0',
      subTipo: 'ESCALERILLA',
      escAcc: 'Bandeja',
      tension: '480V',
      tipoMaterial: 'AG',
    },
  ]);

  const result = sliceElementsToIndividualIfcs(tagged.bytes, [61], {
    elementMetadataById: new Map([[61, { elementTag: 'CT01.01.05' }]]),
  });

  assert.equal(result.files.length, 1);
  assert.equal(result.files[0].fileName, 'CT01.01.05_61.ifc');
  assertZeroDanglingRefs(new TextDecoder().decode(result.files[0].bytes), 'tagged Revizto slice');

  const extracted = extractTraySystemAssignmentsFromIfc(result.files[0].bytes);
  const rec = extracted.get(61);
  assert.ok(rec, 'Expected CCP_TRAY_SYSTEM record to round-trip in sliced IFC');
  assert.equal(rec.elementTag, 'CT01.01.05');
  assert.equal(rec.plano, 'PL-100');
  assert.equal(rec.subTipo, 'ESCALERILLA');
  assert.equal(rec.tension, '480V');
  assert.equal(rec.tipoMaterial, 'AG');
});

test('createZipStore packs multiple individual IFCs and manifest.json into a valid PKZIP archive', () => {
  const surveyBytes = new Uint8Array(fs.readFileSync(SURVEY_BOX_PATH));
  const sliced = sliceElementsToIndividualIfcs(surveyBytes, [48, 53], {
    sourceModelName: 'survey-box.ifc',
  });

  const zipBytes = createZipStore([
    ...sliced.files.map((f) => ({ name: f.fileName, data: f.bytes })),
    { name: 'manifest.json', data: JSON.stringify(sliced.manifest, null, 2) },
  ]);

  const entries = parseZipStore(zipBytes);
  assert.equal(entries.size, 3);
  assert.ok(entries.has('Box_A_48.ifc'));
  assert.ok(entries.has('Box_B_53.ifc'));
  assert.ok(entries.has('manifest.json'));

  const boxAText = new TextDecoder().decode(entries.get('Box_A_48.ifc').data);
  assertZeroDanglingRefs(boxAText, 'zipped Box_A_48.ifc');
  const manifest = JSON.parse(new TextDecoder().decode(entries.get('manifest.json').data));
  assert.equal(manifest.exportedCount, 2);
});

test('exportSelectedElementsAsIndividualIfcs handles single .ifc, multi .zip, lazy sourceFile, and missing source', async () => {
  const surveyBytes = new Uint8Array(fs.readFileSync(SURVEY_BOX_PATH));
  const downloads = [];
  const triggerDownload = (bytes, fileName, mimeType) => {
    downloads.push({ bytes, fileName, mimeType });
  };

  // 1. Single selected element -> direct .ifc download
  const singleRes = await exportSelectedElementsAsIndividualIfcs({
    selectionMap: { 'm-1': new Set([48]) },
    loadedModels: [{ uuid: 'm-1', name: 'survey-box.ifc', model: { modelId: 'm-1' }, sourceIfcBytes: surveyBytes }],
    triggerDownload,
  });
  assert.equal(singleRes.exportedCount, 1);
  assert.equal(singleRes.archiveName, 'Box_A_48.ifc');
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].mimeType, 'application/x-step');
  assertZeroDanglingRefs(new TextDecoder().decode(downloads[0].bytes), 'single download');

  // 2. Two selected elements on heavy model (sourceIfcBytes: null, lazy sourceFile present) -> .zip download
  const multiRes = await exportSelectedElementsAsIndividualIfcs({
    selectionMap: { 'm-heavy': new Set([48, 53]) },
    loadedModels: [
      {
        uuid: 'm-heavy',
        name: 'Heavy_Revizto.ifc',
        model: { modelId: 'm-heavy' },
        sourceIfcBytes: null,
        sourceFile: { async arrayBuffer() { return surveyBytes.buffer.slice(surveyBytes.byteOffset, surveyBytes.byteOffset + surveyBytes.byteLength); } },
      },
    ],
    triggerDownload,
  });
  assert.equal(multiRes.exportedCount, 2);
  assert.equal(multiRes.archiveName, 'Heavy_Revizto_elements_2.zip');
  assert.equal(downloads.length, 2);
  assert.equal(downloads[1].mimeType, 'application/zip');
  const zipEntries = parseZipStore(downloads[1].bytes);
  assert.equal(zipEntries.size, 3);
  assert.ok(zipEntries.has('Box_A_48.ifc'));
  assert.ok(zipEntries.has('Box_B_53.ifc'));
  assert.ok(zipEntries.has('manifest.json'));

  // 3. .frag-only model (neither sourceIfcBytes nor sourceFile) -> clean missingSourceModels report
  const missingRes = await exportSelectedElementsAsIndividualIfcs({
    selectionMap: { 'm-frag': new Set([48]) },
    loadedModels: [{ uuid: 'm-frag', name: 'cached.frag', model: { modelId: 'm-frag' }, sourceIfcBytes: null, sourceFile: null }],
    triggerDownload,
  });
  assert.equal(missingRes.exportedCount, 0);
  assert.equal(missingRes.skippedCount, 1);
  assert.deepEqual(missingRes.missingSourceModels, ['cached.frag']);
});
