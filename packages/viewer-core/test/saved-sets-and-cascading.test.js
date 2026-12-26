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
