import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseDimensionToMm,
  extractElementIdentityAndDimensions,
  buildStandardTree,
  buildCompactTree,
  buildPropertiesTree,
  buildSetsTree,
  evaluateFindItemsQuery,
  computeSelectSamePresets,
} from "../src/navisworks-query.js";
import { createModelPropertyIndex } from "../src/model-property-index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vectorsPath = path.resolve(__dirname, "../../../spec/vectors/viewer/navisworks-selection.json");
const vectors = JSON.parse(fs.readFileSync(vectorsPath, "utf8"));

describe("viewer-core / navisworks-selection golden vectors & unit tests", () => {
  const indexedRecords = vectors.elements.map((el) =>
    extractElementIdentityAndDimensions(el.raw, {
      modelId: el.modelId,
      modelName: el.modelName,
      localId: el.localId,
      storey: el.storey,
      boxSizeM: el.boxSizeM || null,
    }),
  );

  it("parses metric and imperial dimension strings into millimetres reliably", () => {
    assert.equal(parseDimensionToMm(0.2), 200);
    assert.equal(parseDimensionToMm("0.2 m"), 200);
    assert.equal(parseDimensionToMm("200 mm"), 200);
    assert.equal(parseDimensionToMm("20 cm"), 200);
    assert.equal(parseDimensionToMm("4 in"), 101.6);
    assert.equal(parseDimensionToMm("1 ft"), 304.8);
    assert.equal(parseDimensionToMm("200", { defaultUnit: "mm" }), 200);
    assert.equal(parseDimensionToMm(12.5, { defaultUnit: "auto", referenceAxisM: 12.5 }), 12500);
  });

  it("passes all golden identity & dimension extraction assertions (Revit Family:Type:Id + bbox fallback)", () => {
    for (const assertion of vectors.identityAssertions) {
      const rec = indexedRecords.find((r) => r.localId === assertion.localId);
      assert.ok(rec, `found record #${assertion.localId}`);
      assert.equal(rec.family, assertion.expectedFamily);
      assert.equal(rec.typeName, assertion.expectedTypeName);
      assert.equal(rec.dimensionsMm.width, assertion.expectedWidthMm);
      assert.equal(rec.dimensionsMm.height, assertion.expectedHeightMm);
      assert.equal(rec.dimensionsMm.length, assertion.expectedLengthMm);
      assert.equal(rec.dimensionSource, assertion.expectedDimensionSource);
    }
  });

  it("passes all golden Find Items queries (Same Family + Width = 200 mm with tolerance & Scope filtering)", () => {
    for (const q of vectors.queries) {
      const scopeKeys = Array.isArray(q.scopeLocalIds)
        ? q.scopeLocalIds.map((id) => `elec.ifc:${id}`)
        : null;
      const matches = evaluateFindItemsQuery({
        records: indexedRecords,
        scopeKeys,
        rules: q.rules,
        toleranceMm: q.toleranceMm ?? vectors.toleranceMmDefault,
      });
      assert.deepEqual(
        matches.map((m) => m.localId),
        q.expectedLocalIds,
        `Query '${q.name}' matched expected localIds`,
      );
    }
  });

  it("builds Standard, Compact, Properties, and Sets Navisworks trees with unified 200 mm bucket", () => {
    const std = buildStandardTree(indexedRecords);
    assert.equal(std.length, 1);
    assert.equal(std[0].label, "Electrical_Tray_Model.ifc");
    assert.equal(std[0].count, 5);

    const compact = buildCompactTree(indexedRecords);
    assert.equal(compact[0].children.length, 2, "Level 01 and Level 02");

    const propsTree = buildPropertiesTree(indexedRecords);
    const dimCat = propsTree.find((n) => n.label === "Dimensions");
    assert.ok(dimCat, "Dimensions category pinned in Properties tree");
    const widthProp = dimCat.children.find((n) => n.label === "Width");
    assert.ok(widthProp, "Width property node exists");
    const bucket200 = widthProp.children.find((n) => n.label === "200 mm");
    assert.ok(bucket200, "0.2 m, 199.95 mm, 20 cm, and 0.2 m bbox coalesce into 200 mm bucket");
    assert.equal(bucket200.count, 4);

    const setsTree = buildSetsTree(
      [
        {
          id: "s1",
          name: "Escalera 200mm",
          kind: "search",
          rules: [
            { op: "AND", category: "Identity", property: "Family", condition: "=", value: "Bandeja Tipo Escalera" },
            { op: "AND", category: "Dimensions", property: "Width", condition: "=", value: "200" },
          ],
          toleranceMm: 1.0,
        },
      ],
      indexedRecords,
    );
    assert.equal(setsTree[0].count, 3);
  });

  it("generates Navisworks Select Same presets including Same Family & Width (200 mm)", () => {
    const anchor = indexedRecords.find((r) => r.localId === 101);
    const presets = computeSelectSamePresets(anchor, indexedRecords);
    const sameFamWidth = presets.find((p) => p.id === "same-family-width");
    assert.ok(sameFamWidth);
    assert.equal(sameFamWidth.count, 3);

    const sameFam = presets.find((p) => p.id === "same-family");
    assert.ok(sameFam);
    assert.equal(sameFam.count, 4);
  });

  it("createModelPropertyIndex respects model visibility and overlay property providers", () => {
    const idx = createModelPropertyIndex();
    idx.ingestSyntheticRecords("elec.ifc", "Electrical_Tray_Model.ifc", indexedRecords);
    assert.equal(idx.getRecords().length, 5);

    const presets = idx.getSelectSamePresets("elec.ifc", 101);
    assert.ok(presets.some((p) => p.id === "same-family-width" && p.count === 3));

    idx.setModelVisibility("elec.ifc", false);
    assert.equal(idx.getRecords({ visibleOnly: true }).length, 0);
    assert.equal(idx.getRecords({ visibleOnly: false }).length, 5);
  });

  it("createModelPropertyIndex tolerates uninitialized FragmentsManager getters safely", () => {
    const uninitFragments = {
      get list() {
        throw new Error("FragmentsManager not initialized. Call init() first.");
      },
    };
    const idx = createModelPropertyIndex({ fragments: uninitFragments });
    assert.deepEqual(idx.getRecords(), []);
  });
});
