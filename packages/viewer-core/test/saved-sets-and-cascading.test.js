import test from "node:test";
import assert from "node:assert/strict";
import {
  createModelPropertyIndex,
  serializeSelectionSetMembers,
  resolveSelectionSetMembers,
  readLegacyLocalStorageSets,
  removeLegacyLocalStorageSets,
  LEGACY_SAVED_SETS_KEY,
  evaluateCascadingFilter,
  cascadingRowsToSearchSetDefinition,
  deriveFindTagsColumns,
  formatCascadingCellValue,
  reorderCascadingRows,
  DEFAULT_FIND_TAGS_ROWS,
  MAX_FIND_TAGS_ROWS,
  evaluateFindItemsQuery,
  CASCADING_ALL,
  CASCADING_ASSIGNED,
  CASCADING_UNASSIGNED,
} from "../src/index.js";

function makeRec(modelId, localId, globalId, { plano = "", subTipo = "", uniqueTag = "", size = "", arc = "", rating = "" } = {}) {
  return {
    key: `${modelId}:${localId}`,
    modelId,
    modelName: modelId,
    localId,
    globalId,
    name: `Tray #${localId}`,
    ifcClass: "IfcBuildingElementPart",
    ifcClassUpper: "IFCBUILDINGELEMENTPART",
    family: "BANDEJA",
    type: "Standard",
    properties: {
      Identity: { Name: `Tray #${localId}`, "IFC Class": "IfcBuildingElementPart", GlobalId: globalId, Model: modelId },
      CCP_TRAY_SYSTEM: {
        ...(uniqueTag !== "" ? { "UNIQUE TAG": uniqueTag } : {}),
        ...(plano !== "" ? { PLANO: plano } : {}),
        ...(subTipo !== "" ? { SUB_TIPO: subTipo } : {}),
      },
    },
    nativeProperties: [
      ...(size !== "" ? [{ origin: "instance", psetName: "Dimensions", propertyName: "Size", kind: "text", isBlank: false, values: [{ display: size, raw: size, kind: "text" }] }] : []),
      ...(arc !== "" ? [{ origin: "instance", psetName: "Other", propertyName: "Arc Length", kind: "text", isBlank: false, values: [{ display: arc, raw: arc, kind: "text" }] }] : []),
      ...(rating !== "" ? [{ origin: "instance", psetName: "Vendor", propertyName: "Rating", kind: "text", isBlank: false, values: [{ display: rating, raw: rating, kind: "text" }] }] : []),
    ],
  };
}

test("Selection sets: preserves distinct duplicate GlobalIds across two files regardless of load order and reports unresolved", () => {
  const editedA = makeRec("P22114_edited.ifc", 37102, "1fLomI4lnAzhimhd8JyB$v", { uniqueTag: "PT4.02.04" });
  const origA = makeRec("P22114.ifc", 37102, "1fLomI4lnAzhimhd8JyB$v", {});
  const byKey = new Map([[editedA.key, editedA], [origA.key, origA]]);

  const serialized = serializeSelectionSetMembers([editedA.key], byKey);
  assert.equal(serialized.members.length, 1);
  assert.equal(serialized.members[0].sourceModelKey, "P22114_edited.ifc");
  assert.equal(serialized.members[0].globalId, "1fLomI4lnAzhimhd8JyB$v");

  // Reopen in REVERSE order (orig first, edited second) -> still resolves strictly to edited!
  const resolved = resolveSelectionSetMembers(serialized.members, [origA, editedA]);
  assert.deepEqual(resolved.resolvedKeys, ["P22114_edited.ifc:37102"]);
  assert.equal(resolved.unresolvedMembers.length, 0);

  // Missing model -> reports unresolved without guessing origA!
  const missing = resolveSelectionSetMembers(serialized.members, [origA]);
  assert.deepEqual(missing.resolvedKeys, []);
  assert.equal(missing.unresolvedMembers.length, 1);
  assert.equal(missing.unresolvedMembers[0].reason, "model-not-loaded");
});

test("Legacy localStorage migration: readLegacyLocalStorageSets is strictly read-only until explicit remove", () => {
  const store = new Map([[LEGACY_SAVED_SETS_KEY, JSON.stringify([{ id: "old-1", name: "Legacy Set", kind: "selection", keys: ["M:1"] }])]]);
  const fakeStorage = {
    getItem: (k) => store.get(k) ?? null,
    removeItem: (k) => store.delete(k),
  };
  const preview = readLegacyLocalStorageSets(fakeStorage);
  assert.equal(preview.length, 1);
  assert.equal(preview[0].name, "Legacy Set");
  assert.equal(store.has(LEGACY_SAVED_SETS_KEY), true); // untouched!

  removeLegacyLocalStorageSets(fakeStorage);
  assert.equal(store.has(LEGACY_SAVED_SETS_KEY), false);
});

test("Dynamic cascading Find Tags: narrows downstream values, handles 0/blank/untagged, resets invalid downstream, and matches Search Set recall", () => {
  const records = [
    makeRec("M.ifc", 1, "G1", { plano: "LY-011", subTipo: "600", uniqueTag: "PT1.01", size: "600x100", rating: "0" }),
    makeRec("M.ifc", 2, "G2", { plano: "LY-011", subTipo: "900", uniqueTag: "PT1.02", size: "900x100" }),
    makeRec("M.ifc", 3, "G3", { plano: "LY-009", subTipo: "300", uniqueTag: "PT4.01", size: "300x100" }),
    makeRec("M.ifc", 4, "G4", { plano: "LY-011", subTipo: "", uniqueTag: "", size: "600x100" }), // untagged + blank SUB_TIPO!
  ];

  // 1. Select PLANO = LY-011 -> SUB_TIPO options must ONLY include 600 and 900 (NOT 300!), plus Unassigned (1)
  const r1 = evaluateCascadingFilter({
    records,
    rows: [
      { id: "r1", field: { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "PLANO" }, value: "LY-011" },
      { id: "r2", field: { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "SUB_TIPO" }, value: CASCADING_ALL },
    ],
  });
  assert.deepEqual(r1.matchedKeys, ["M.ifc:1", "M.ifc:2", "M.ifc:4"]); // untagged #4 included!
  assert.deepEqual(r1.rowOptions[1].values.map((v) => v.value), ["600", "900"]);
  assert.equal(r1.rowOptions[1].unassignedCount, 1);

  // 2. Downstream invalid choice auto-resets to All and reports resetRowIds
  const rReset = evaluateCascadingFilter({
    records,
    rows: [
      { id: "r1", field: { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "PLANO" }, value: "LY-011" },
      { id: "r2", field: { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "SUB_TIPO" }, value: "300" },
    ],
  });
  assert.deepEqual(rReset.resetRowIds, ["r2"]);
  assert.equal(rReset.normalizedRows[1].value, CASCADING_ALL);

  // 3. Zero ("0") is treated as a valid populated value, NOT unassigned
  const rZero = evaluateCascadingFilter({
    records,
    rows: [
      { id: "r3", field: { namespace: "native", origin: "instance", category: "Vendor", property: "Rating" }, value: "0" },
    ],
  });
  assert.deepEqual(rZero.matchedKeys, ["M.ifc:1"]);
  assert.equal(rZero.rowOptions[0].assignedCount, 1);
  assert.equal(rZero.rowOptions[0].unassignedCount, 3);

  // 4. Save cascading filter (with Assigned/Unassigned + freeText) as Search Set -> recall reproduces exact same keys!
  const rowsForSet = [
    { id: "r1", field: { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "PLANO" }, value: "LY-011" },
    { id: "r2", field: { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "SUB_TIPO" }, value: CASCADING_UNASSIGNED },
  ];
  const direct = evaluateCascadingFilter({ records, freeText: "#4", rows: rowsForSet });
  const def = cascadingRowsToSearchSetDefinition(rowsForSet, "#4");
  const recalled = evaluateFindItemsQuery({
    records,
    rules: def.rules,
    filterText: def.filterText,
    toleranceMm: def.toleranceMm,
    matchCase: def.matchCase,
  }).map((r) => r.key);
  assert.deepEqual(direct.matchedKeys, ["M.ifc:4"]);
  assert.deepEqual(recalled, direct.matchedKeys);
});

test("model-property-index: setSetsRepository clears in-memory sets on sign-out and isolates switches", async () => {
  const idx = createModelPropertyIndex();
  idx.ingestSyntheticRecords("M.ifc", "M.ifc", [makeRec("M.ifc", 1, "G1", { plano: "LY-011" })]);
  idx.saveSelectionSet({ name: "Temp Local", elementKeys: ["M.ifc:1"] });
  assert.equal(idx.getSavedSets().length, 1);

  // Switch to sign-out (null repo) -> clears in-memory sets cleanly
  await idx.setSetsRepository(null, { clearExisting: true });
  assert.equal(idx.getSavedSets().length, 0);
});

test("Find Tags dynamic columns: derives ordered columns, deduplicates UNIQUE TAG, disambiguates same-name fields, and formats values", () => {
  assert.equal(MAX_FIND_TAGS_ROWS, 5);

  // 1. Default rows -> TAG UNICO | Plano | SubTipo
  const defCols = deriveFindTagsColumns(DEFAULT_FIND_TAGS_ROWS);
  assert.deepEqual(defCols.map((c) => c.label), ["TAG UNICO", "Plano", "SubTipo"]);

  // 2. Five rows including UNIQUE TAG and two same-name Width fields from different origins
  const rows = [
    { id: "r1", field: { namespace: "dimensions", origin: "normalized", category: "Dimensions", property: "Width" }, value: CASCADING_ALL },
    { id: "r2", field: { namespace: "native", origin: "instance", category: "Vendor", property: "Width" }, value: CASCADING_ALL },
    { id: "r3", field: { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "UNIQUE TAG" }, value: CASCADING_ALL },
    { id: "r4", field: { namespace: "native", origin: "instance", category: "Dimensions", property: "Size" }, value: CASCADING_ALL },
    { id: "r5", field: { namespace: "identity", origin: "core", category: "Identity", property: "Family" }, value: CASCADING_ALL },
  ];
  const cols = deriveFindTagsColumns(rows);
  // UNIQUE TAG must appear only once (at index 0), so 1 + 4 = 5 columns
  assert.equal(cols.length, 5);
  assert.equal(cols[0].label, "TAG UNICO");
  assert.equal(cols[1].label, "Width · Dimensions · Norm");
  assert.equal(cols[2].label, "Width · Vendor · Inst");
  assert.equal(cols[3].label, "Size");
  assert.equal(cols[4].label, "Family");

  // 3. Value formatting preserves 0 and false, joins multiple values, and returns "-" for missing
  const rec = makeRec("M.ifc", 10, "G10", { uniqueTag: "PT1.01", size: "900x100", rating: "0" });
  rec.nativeProperties.push(
    { origin: "instance", psetName: "Vendor", propertyName: "Width", kind: "text", isBlank: false, values: [{ display: "300 mm", raw: "300 mm", kind: "text" }, { display: "350 mm", raw: "350 mm", kind: "text" }] },
    { origin: "instance", psetName: "Vendor", propertyName: "Flag", kind: "boolean", isBlank: false, values: [{ display: "false", raw: false, kind: "boolean" }] },
  );
  assert.equal(formatCascadingCellValue(rec, cols[0]), "PT1.01");
  assert.equal(formatCascadingCellValue(rec, cols[2]), "300 mm, 350 mm");
  assert.equal(formatCascadingCellValue(rec, cols[3]), "900x100");
  assert.equal(formatCascadingCellValue(rec, { field: { namespace: "native", origin: "instance", category: "Vendor", property: "Rating" } }), "0");
  assert.equal(formatCascadingCellValue(rec, { field: { namespace: "native", origin: "instance", category: "Vendor", property: "Flag" } }), "false");
  assert.equal(formatCascadingCellValue(rec, { field: { namespace: "native", origin: "instance", category: "Vendor", property: "MissingProp" } }), "-");

  // 4. Reordering is immutable and handles bounds safely
  const reordered = reorderCascadingRows(rows, 4, 1);
  assert.deepEqual(reordered.map((r) => r.id), ["r1", "r5", "r2", "r3", "r4"]);
  assert.deepEqual(rows.map((r) => r.id), ["r1", "r2", "r3", "r4", "r5"]);
  assert.deepEqual(reorderCascadingRows(rows, -1, 2).map((r) => r.id), ["r1", "r2", "r3", "r4", "r5"]);

  // 5. evaluateCascadingFilter itself does NOT truncate >5 rows (preserves older saved sets / Find Items)
  const sixRows = [...rows, { id: "r6", field: { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "PLANO" }, value: CASCADING_ALL }];
  const res6 = evaluateCascadingFilter({ records: [rec], rows: sixRows });
  assert.equal(res6.normalizedRows.length, 6);
});

test("Find Tags includes hidden items and models only on request and refreshes visibility", () => {
  const idx = createModelPropertyIndex();
  for (const m of ["A","B"]) idx.ingestSyntheticRecords(m, m, [makeRec(m, 1, "G"+m, {uniqueTag:"AT1.01.01"})], {visible:m==="A"});
  let shown = false;
  const search = visibleOnly => idx.getCascadingFilterResult({
    freeText:"AT1.01", visibleOnly, isItemVisible: () => shown,
  }).matchedKeys.sort();
  assert.deepEqual(search(true), []);
  assert.deepEqual(search(false), ["A:1","B:1"]);
  shown = true;
  assert.deepEqual(search(true), ["A:1"]);
});
