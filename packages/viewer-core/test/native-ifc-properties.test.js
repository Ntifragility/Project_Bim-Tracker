import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractElementIdentityAndDimensions } from "../src/navisworks-query.js";
import { createModelPropertyIndex } from "../src/model-property-index.js";

const vectors = JSON.parse(
  readFileSync(new URL("../../../spec/vectors/viewer/native-ifc-properties.json", import.meta.url), "utf8"),
);

function indexFromFixtureList(items) {
  const idx = createModelPropertyIndex();
  const byModel = new Map();
  for (const item of items) {
    const rec = extractElementIdentityAndDimensions(item.raw, {
      modelId: item.modelId,
      modelName: item.modelName,
      localId: item.localId,
    });
    if (!byModel.has(item.modelId)) byModel.set(item.modelId, { modelName: item.modelName, rows: [] });
    byModel.get(item.modelId).rows.push(rec);
  }
  for (const [mId, { modelName, rows }] of byModel.entries()) {
    idx.ingestSyntheticRecords(mId, modelName, rows, { visible: true });
  }
  return idx;
}

describe("Native IFC property coverage & field resolution (N1-N5)", () => {
  it("N1: exposes native Dimensions (Size, Rung Space, Angle, Volume, Bend Radius) and native Identity (Code) alongside normalized fields", () => {
    const idx = indexFromFixtureList([vectors.N1]);
    const fields = idx.getCustomFieldCatalog?.() || [];
    const hasNative = (cat, prop) =>
      fields.some((f) => f.namespace === "native" && f.category === cat && f.property === prop);

    for (const prop of ["Size", "Rung Space", "Angle", "Volume", "Bend Radius"]) {
      assert.equal(hasNative("Dimensions", prop), true, `Expected native Dimensions.${prop} in field catalog`);
    }
    assert.equal(hasNative("Identity", "Code"), true, "Expected native Identity.Code in field catalog");

    // Viewer normalized identity & dimensions still exist
    const resNorm = idx.getCustomTree({
      rules: [{ namespace: "dimensions", origin: "normalized", category: "Dimensions", property: "Width", condition: "=", value: "900 mm" }],
      groupBy: [],
      filterText: "",
    });
    assert.deepEqual(resNorm.matchKeys, ["A:100"]);
  });

  it("N2: Vendor.Width matches Vendor's width only, never normalized Dimensions.Width, independent of Pset order", () => {
    const idx = indexFromFixtureList(vectors.N2);

    const match300 = idx.getCustomTree({
      rules: [{ category: "Vendor", property: "Width", condition: "=", value: "300 mm" }],
      groupBy: [{ category: "Vendor", property: "Width" }],
      filterText: "",
    });
    assert.deepEqual(match300.matchKeys, ["A:100"]);
    assert.equal(match300.nodes[0]?.label, "300 mm");

    const match900 = idx.getCustomTree({
      rules: [{ category: "Vendor", property: "Width", condition: "=", value: "900 mm" }],
      groupBy: [],
      filterText: "",
    });
    assert.deepEqual(match900.matchKeys, ["B:100"]);

    const matchEmpty = idx.getCustomTree({
      rules: [{ category: "Vendor", property: "Width", condition: "empty" }],
      groupBy: [],
      filterText: "",
    });
    assert.deepEqual(matchEmpty.matchKeys, ["A:101"]);
  });

  it("N3: Size = 900x100, Angle = 90, Volume = 1.2 work without mm coercion while confirmed native length supports unit conversion", () => {
    const idx = indexFromFixtureList([vectors.N1]);

    const sizeExact = idx.getCustomTree({
      rules: [{ category: "Dimensions", property: "Size", condition: "=", value: "900x100" }],
      groupBy: [],
      filterText: "",
    });
    assert.equal(sizeExact.issues.length, 0);
    assert.deepEqual(sizeExact.matchKeys, ["A:100"]);

    const sizeContains = idx.getCustomTree({
      rules: [{ category: "Dimensions", property: "Size", condition: "contains", value: "900x" }],
      groupBy: [],
      filterText: "",
    });
    assert.deepEqual(sizeContains.matchKeys, ["A:100"]);

    const rungEquivalentUnit = idx.getCustomTree({
      rules: [{ namespace: "native", origin: "instance", category: "Dimensions", property: "Rung Space", condition: "=", value: "229 mm" }],
      groupBy: [],
      filterText: "",
    });
    assert.equal(rungEquivalentUnit.issues.length, 0);
    assert.deepEqual(rungEquivalentUnit.matchKeys, ["A:100"]);
  });

  it("N4: preserves both instance and type origins independently and prefers instance over type for effective lookup regardless of traversal order", () => {
    const idx = indexFromFixtureList(vectors.N4);

    const occOnly = idx.getCustomTree({
      rules: [{ namespace: "native", origin: "instance", category: "Vendor", property: "Rating", condition: "=", value: "occurrence" }],
      groupBy: [],
      filterText: "",
    });
    assert.deepEqual(occOnly.matchKeys, ["A:200"]);

    const typeAll = idx.getCustomTree({
      rules: [{ namespace: "native", origin: "type", category: "Vendor", property: "Rating", condition: "=", value: "type" }],
      groupBy: [],
      filterText: "",
    });
    assert.deepEqual(typeAll.matchKeys.slice().sort(), ["A:200", "A:201"]);

    const effectiveOcc = idx.getCustomTree({
      rules: [{ namespace: "native", origin: "effective", category: "Vendor", property: "Rating", condition: "=", value: "occurrence" }],
      groupBy: [],
      filterText: "",
    });
    assert.deepEqual(effectiveOcc.matchKeys, ["A:200"]);

    const effectiveType = idx.getCustomTree({
      rules: [{ namespace: "native", origin: "effective", category: "Vendor", property: "Rating", condition: "=", value: "type" }],
      groupBy: [],
      filterText: "",
    });
    assert.deepEqual(effectiveType.matchKeys, ["A:201"]);
  });

  it("N5: keeps core Identity (Tray A, A.ifc, CORE-GUID-300) distinct from native Identity Data (Product A, Ladder, NATIVE-LABEL-GUID)", () => {
    const idx = indexFromFixtureList([vectors.N5]);

    const coreName = idx.getCustomTree({
      rules: [{ namespace: "identity", origin: "core", category: "Identity", property: "Name", condition: "=", value: "Tray A" }],
      groupBy: [],
      filterText: "",
    });
    assert.deepEqual(coreName.matchKeys, ["A:300"]);

    const nativeName = idx.getCustomTree({
      rules: [{ namespace: "native", origin: "instance", category: "Identity Data", property: "Name", condition: "=", value: "Product A" }],
      groupBy: [],
      filterText: "",
    });
    assert.deepEqual(nativeName.matchKeys, ["A:300"]);

    const coreModel = idx.getCustomTree({
      rules: [{ namespace: "identity", origin: "core", category: "Identity", property: "Model", condition: "=", value: "A.ifc" }],
      groupBy: [],
      filterText: "",
    });
    assert.deepEqual(coreModel.matchKeys, ["A:300"]);

    const nativeModel = idx.getCustomTree({
      rules: [{ namespace: "native", origin: "instance", category: "Identity Data", property: "Model", condition: "=", value: "Ladder" }],
      groupBy: [],
      filterText: "",
    });
    assert.deepEqual(nativeModel.matchKeys, ["A:300"]);
  });

  it("N3b/N3c/N3d: Angle/Volume reject mm coercion & 1mm tolerance, Size rejects >, and projectLengthUnit=METRE converts >10m lengths", () => {
    const idx = indexFromFixtureList([vectors.N1]);

    // Angle = 90° and Angle = 90 match; Angle = 90.5 does NOT match (no 1mm tolerance); Angle = 0.09 m does NOT match
    assert.deepEqual(
      idx.getCustomTree({
        rules: [{ namespace: "native", origin: "instance", category: "Dimensions", property: "Angle", condition: "=", value: "90°" }],
        groupBy: [],
        filterText: "",
      }).matchKeys,
      ["A:100"],
    );
    assert.deepEqual(
      idx.getCustomTree({
        rules: [{ namespace: "native", origin: "instance", category: "Dimensions", property: "Angle", condition: "=", value: "90.5" }],
        groupBy: [],
        filterText: "",
      }).matchKeys,
      [],
    );
    assert.deepEqual(
      idx.getCustomTree({
        rules: [{ namespace: "native", origin: "instance", category: "Dimensions", property: "Volume", condition: "=", value: "1.2 m³" }],
        groupBy: [],
        filterText: "",
      }).matchKeys,
      ["A:100"],
    );
    assert.deepEqual(
      idx.getCustomTree({
        rules: [{ namespace: "native", origin: "instance", category: "Dimensions", property: "Volume", condition: "=", value: "1200 mm" }],
        groupBy: [],
        filterText: "",
      }).matchKeys,
      [],
    );
    // Text field (Size) rejects numeric > visibly without broadening
    const badOp = idx.getCustomTree({
      rules: [{ namespace: "native", origin: "instance", category: "Dimensions", property: "Size", condition: ">", value: "500" }],
      groupBy: [],
      filterText: "",
    });
    assert.ok(badOp.issues.length > 0);
    assert.deepEqual(badOp.matchKeys, []);

    // Metre-based IFC length > 10m (e.g. 11.514 m in P22114) converts accurately when projectLengthUnit = METRE
    const longRec = extractElementIdentityAndDimensions(
      {
        _category: { value: "IFCCABLECARRIERSEGMENT" },
        Name: { value: "LongTray" },
        IsDefinedBy: [
          {
            _category: { value: "IFCPROPERTYSET" },
            Name: { value: "Dimensions" },
            HasProperties: [
              { Name: { value: "Length" }, NominalValue: { value: 11.51466595, type: "IFCLENGTHMEASURE" } },
            ],
          },
        ],
      },
      { modelId: "M", modelName: "M.ifc", localId: 500, projectLengthUnit: "METRE" },
    );
    const longIdx = createModelPropertyIndex();
    longIdx.ingestSyntheticRecords("M", "M.ifc", [longRec], { visible: true });
    assert.deepEqual(
      longIdx.getCustomTree({
        rules: [{ namespace: "native", origin: "instance", category: "Dimensions", property: "Length", condition: "=", value: "11.515 m" }],
        groupBy: [],
        filterText: "",
      }).matchKeys,
      ["M:500"],
    );
  });

  it("N4b: deliberate blank instance override stays blank in effective lookup and explicit empty CCP overlay deletes saved tag", () => {
    const rec = extractElementIdentityAndDimensions(
      {
        _category: { value: "IFCCABLECARRIERSEGMENT" },
        Name: { value: "BlankOverrideTray" },
        IsDefinedBy: [
          {
            _category: { value: "IFCPROPERTYSET" },
            Name: { value: "Vendor" },
            HasProperties: [{ Name: { value: "Rating" }, NominalValue: { value: "", type: "IFCLABEL" } }],
          },
          {
            _category: { value: "IFCPROPERTYSET" },
            Name: { value: "CCP_TRAY_SYSTEM" },
            HasProperties: [{ Name: { value: "PLANO" }, NominalValue: { value: "LY-OLD", type: "IFCLABEL" } }],
          },
        ],
        IsTypedBy: [
          {
            _category: { value: "IFCCABLECARRIERSEGMENTTYPE" },
            HasPropertySets: [
              {
                _category: { value: "IFCPROPERTYSET" },
                Name: { value: "Vendor" },
                HasProperties: [{ Name: { value: "Rating" }, NominalValue: { value: "type-val", type: "IFCLABEL" } }],
              },
            ],
          },
        ],
      },
      { modelId: "A", modelName: "A.ifc", localId: 400, extraProps: { CCP_TRAY_SYSTEM: { PLANO: "" } } },
    );
    const idx = createModelPropertyIndex();
    idx.ingestSyntheticRecords("A", "A.ifc", [rec], { visible: true });

    // Effective lookup honors blank instance override (empty!)
    assert.deepEqual(
      idx.getCustomTree({
        rules: [{ namespace: "native", origin: "effective", category: "Vendor", property: "Rating", condition: "empty" }],
        groupBy: [],
        filterText: "",
      }).matchKeys,
      ["A:400"],
    );
    // Type origin still exposes type-val
    assert.deepEqual(
      idx.getCustomTree({
        rules: [{ namespace: "native", origin: "type", category: "Vendor", property: "Rating", condition: "=", value: "type-val" }],
        groupBy: [],
        filterText: "",
      }).matchKeys,
      ["A:400"],
    );
    // Explicit empty CCP_TRAY_SYSTEM overlay stays empty (never revives LY-OLD)
    assert.deepEqual(
      idx.getCustomTree({
        rules: [{ namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "PLANO", condition: "empty" }],
        groupBy: [],
        filterText: "",
      }).matchKeys,
      ["A:400"],
    );
  });

  it("N6: two-rule native Dimensions.Size + Vendor.Width combined and grouped by a type-origin field", () => {
    const makeItem = (modelId, localId, size, vendorWidth, typeSeries) => ({
      modelId,
      modelName: `${modelId}.ifc`,
      localId,
      raw: {
        _category: { value: "IFCCABLECARRIERSEGMENT" },
        Name: { value: `Tray-${modelId}-${localId}` },
        IsDefinedBy: [
          {
            _category: { value: "IFCPROPERTYSET" },
            Name: { value: "Dimensions" },
            HasProperties: [
              { Name: { value: "Width" }, NominalValue: { value: "900 mm", type: "IFCLABEL" } },
              { Name: { value: "Size" }, NominalValue: { value: size, type: "IFCTEXT" } },
            ],
          },
          {
            _category: { value: "IFCPROPERTYSET" },
            Name: { value: "Vendor" },
            HasProperties: [
              { Name: { value: "Width" }, NominalValue: { value: vendorWidth, type: "IFCLABEL" } },
            ],
          },
        ],
        IsTypedBy: [
          {
            _category: { value: "IFCCABLECARRIERSEGMENTTYPE" },
            HasPropertySets: [
              {
                _category: { value: "IFCPROPERTYSET" },
                Name: { value: "Catalog" },
                HasProperties: [{ Name: { value: "Series" }, NominalValue: { value: typeSeries, type: "IFCLABEL" } }],
              },
            ],
          },
        ],
      },
    });

    const idx = indexFromFixtureList([
      makeItem("A", 100, "900x100", "300 mm", "HD-1"),
      makeItem("B", 100, "900x100", "300 mm", "HD-2"),
      makeItem("A", 101, "900x100", "600 mm", "HD-1"),
      makeItem("A", 102, "600x100", "300 mm", "HD-1"),
    ]);

    const res = idx.getCustomTree({
      rules: [
        { namespace: "native", origin: "instance", category: "Dimensions", property: "Size", condition: "=", value: "900x100" },
        { namespace: "native", origin: "instance", category: "Vendor", property: "Width", condition: "=", value: "300 mm" },
      ],
      groupBy: [{ namespace: "native", origin: "type", category: "Catalog", property: "Series" }],
      filterText: "",
    });

    assert.equal(res.issues.length, 0);
    assert.deepEqual(res.matchKeys.slice().sort(), ["A:100", "B:100"]);
    assert.equal(res.nodes.length, 2);
    assert.equal(res.nodes[0].label, "HD-1");
    assert.deepEqual(res.nodes[0].elementKeys, ["A:100"]);
    assert.equal(res.nodes[1].label, "HD-2");
    assert.deepEqual(res.nodes[1].elementKeys, ["B:100"]);
  });

  it("N7: aggregated 3D child inherits parent Revizto/Revit Psets (Other, Dimensions, General) while keeping child tags and child values first", async () => {
    const parentRaw = {
      _category: { value: "IFCBUILDINGELEMENTPART" },
      Name: { value: "BANDEJA - Horizontal_Bend_90" },
      GlobalId: { value: "PARENT-GUID-36959" },
      IsDefinedBy: [
        {
          _category: { value: "IFCPROPERTYSET" },
          Name: { value: "Other" },
          HasProperties: [
            { Name: { value: "Category" }, NominalValue: { value: "Cable Tray Fittings", type: "IFCTEXT" } },
            { Name: { value: "Bend or Fitting" }, NominalValue: { value: 2, type: "IFCINTEGER" } },
            { Name: { value: "Bend Radius Label" }, NominalValue: { value: "1050", type: "IFCTEXT" } },
            { Name: { value: "Arc Length" }, NominalValue: { value: "1649", type: "IFCTEXT" } },
            { Name: { value: "Angle 1" }, NominalValue: { value: 45, type: "IFCPLANEANGLEMEASURE" } },
          ],
        },
        {
          _category: { value: "IFCPROPERTYSET" },
          Name: { value: "Dimensions" },
          HasProperties: [
            { Name: { value: "Size" }, NominalValue: { value: "900x100-900x100", type: "IFCTEXT" } },
            { Name: { value: "Rung Space" }, NominalValue: { value: "229", type: "IFCTEXT" } },
            { Name: { value: "Angle" }, NominalValue: { value: 89.9999999999, type: "IFCPLANEANGLEMEASURE" } },
          ],
        },
      ],
    };

    const childRaw = {
      _category: { value: "IFCBUILDINGELEMENTPART" },
      Name: { value: "BANDEJA - Horizontal_Bend_90" },
      GlobalId: { value: "CHILD-GUID-37102" },
      IsDefinedBy: [
        {
          _category: { value: "IFCPROPERTYSET" },
          Name: { value: "Other" },
          HasProperties: [
            { Name: { value: "Category" }, NominalValue: { value: "Cable Tray Fittings", type: "IFCTEXT" } },
            { Name: { value: "Family Name" }, NominalValue: { value: "BANDEJA - Horizontal_Bend_90", type: "IFCTEXT" } },
          ],
        },
      ],
    };

    const fakeModel = {
      modelId: "P22114",
      name: "P22114.ifc",
      async getSpatialStructure() {
        return {
          category: "IFCPROJECT",
          children: [
            {
              category: "IFCBUILDINGSTOREY",
              localId: 10,
              name: "Level 1",
              children: [
                {
                  category: "IFCBUILDINGELEMENTPART",
                  localId: 36959,
                  name: "BANDEJA - Horizontal_Bend_90",
                  children: [
                    {
                      category: "IFCBUILDINGELEMENTPART",
                      localId: 37102,
                      name: "BANDEJA - Horizontal_Bend_90",
                      children: [],
                    },
                  ],
                },
              ],
            },
          ],
        };
      },
      async getItemsData(ids) {
        return ids.map((id) => (id === 36959 ? parentRaw : id === 37102 ? childRaw : {}));
      },
      async getBoxes(ids) {
        return ids.map(() => null);
      },
    };

    const idx = createModelPropertyIndex();
    idx.setOverlayPropertiesProvider((mId, lid) =>
      lid === 37102 ? { CCP_TRAY_SYSTEM: { PLANO: "LY-011", "UNIQUE TAG": "PT4.02.04" } } : null,
    );
    await idx.indexModel(fakeModel, { modelId: "P22114", modelName: "P22114.ifc" });

    // Parent chain lookup works for Properties sidebar
    assert.deepEqual(idx.getParentElementChain?.("P22114", 37102), [36959]);

    // Combined filter: parent's Other.Arc Length + child's CCP_TRAY_SYSTEM.PLANO matches child 37102!
    const combined = idx.getCustomTree({
      rules: [
        { namespace: "native", origin: "instance", category: "Other", property: "Arc Length", condition: "=", value: "1649" },
        { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "PLANO", condition: "=", value: "LY-011" },
      ],
      groupBy: [],
      filterText: "",
    });
    assert.deepEqual(combined.matchKeys, ["P22114:37102"]);

    // Parent's Dimensions.Size also inherited onto 37102
    const sizeMatch = idx.getCustomTree({
      rules: [
        { namespace: "native", origin: "instance", category: "Dimensions", property: "Size", condition: "=", value: "900x100-900x100" },
        { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "UNIQUE TAG", condition: "=", value: "PT4.02.04" },
      ],
      groupBy: [],
      filterText: "",
    });
    assert.deepEqual(sizeMatch.matchKeys, ["P22114:37102"]);
  });

  it("N7b: preserves explicitly blank child properties against parent inheritance and records original ancestor provenance", async () => {
    const grandRaw = {
      _category: { value: "IFCBUILDINGELEMENTPART" },
      Name: { value: "Grandparent" },
      IsDefinedBy: [
        {
          _category: { value: "IFCPROPERTYSET" },
          Name: { value: "General" },
          HasProperties: [
            { Name: { value: "System Note" }, NominalValue: { value: "FromGrandparent", type: "IFCTEXT" } },
          ],
        },
      ],
    };
    const parentRaw = {
      _category: { value: "IFCBUILDINGELEMENTPART" },
      Name: { value: "Parent" },
      IsDefinedBy: [
        {
          _category: { value: "IFCPROPERTYSET" },
          Name: { value: "Other" },
          HasProperties: [
            { Name: { value: "Comments" }, NominalValue: { value: "ParentComment", type: "IFCTEXT" } },
          ],
        },
      ],
    };
    const childRaw = {
      _category: { value: "IFCBUILDINGELEMENTPART" },
      Name: { value: "Child" },
      IsDefinedBy: [
        {
          _category: { value: "IFCPROPERTYSET" },
          Name: { value: "Other" },
          HasProperties: [
            // Deliberately blank on child — must NOT inherit ParentComment
            { Name: { value: "Comments" }, NominalValue: { value: "", type: "IFCTEXT" } },
          ],
        },
      ],
    };

    const fakeModel = {
      modelId: "H1",
      name: "H1.ifc",
      async getSpatialStructure() {
        return {
          category: "IFCPROJECT",
          children: [
            {
              category: "IFCBUILDINGSTOREY",
              localId: 1,
              children: [
                {
                  category: "IFCBUILDINGELEMENTPART",
                  localId: 10,
                  children: [
                    {
                      category: "IFCBUILDINGELEMENTPART",
                      localId: 20,
                      children: [
                        { category: "IFCBUILDINGELEMENTPART", localId: 30, children: [] },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        };
      },
      async getItemsData(ids) {
        const map = { 10: grandRaw, 20: parentRaw, 30: childRaw };
        return ids.map((id) => map[id] || {});
      },
      async getBoxes(ids) {
        return ids.map(() => null);
      },
    };

    const idx = createModelPropertyIndex();
    await idx.indexModel(fakeModel, { modelId: "H1", modelName: "H1.ifc" });

    // 1. Explicitly blank child property stays empty (never inherits "ParentComment")
    const emptyComments = idx.getCustomTree({
      rules: [{ namespace: "native", origin: "effective", category: "Other", property: "Comments", condition: "empty" }],
      groupBy: [],
      filterText: "",
    });
    assert.ok(emptyComments.matchKeys.includes("H1:30"), "Explicitly blank child property must stay empty");
    const childRec = idx.getRecord("H1", 30);
    assert.equal(childRec.properties?.Other?.Comments, undefined);

    // 2. Provenance of property originating on Grandparent #10 points to #10, NOT intermediate #20
    const inheritedNote = childRec.nativeProperties.find(
      (e) => e.psetName === "General" && e.propertyName === "System Note",
    );
    assert.ok(inheritedNote, "Child inherited General.System Note");
    assert.equal(inheritedNote.inheritedFromParentId, 10);
  });

  it("N8: excludes IFCPROPERTYSET/metadata records from Find Items, Custom, and Sets while preserving legacy saved searches and repeated local IDs", async () => {
    const psetRaw = {
      _category: { value: "IFCPROPERTYSET" },
      Name: { value: "Other" },
      HasProperties: [
        { Name: { value: "Arc Length" }, NominalValue: { value: "1649", type: "IFCTEXT" } },
      ],
    };
    const typeRaw = {
      _category: { value: "IFCCABLECARRIERFITTINGTYPE" },
      Name: { value: "Standard" },
      HasPropertySets: [psetRaw],
    };
    const fittingRaw = {
      _category: { value: "IFCBUILDINGELEMENTPART" },
      Name: { value: "BANDEJA - Horizontal_Bend_90" },
      GlobalId: { value: "1fLomI4lnAzhimhd8JyB$v" },
      IsDefinedBy: [
        psetRaw,
        {
          _category: { value: "IFCPROPERTYSET" },
          Name: { value: "Dimensions" },
          HasProperties: [
            { Name: { value: "Size" }, NominalValue: { value: "900x100-900x100", type: "IFCTEXT" } },
          ],
        },
      ],
    };

    const makeFakeModel = (id) => ({
      modelId: id,
      name: `${id}.ifc`,
      async getItemsOfCategories() {
        return {
          IFCPROPERTYSET: [5222, 5228],
          IFCCABLECARRIERFITTINGTYPE: [6000],
          IFCBUILDINGELEMENTPART: [37102],
        };
      },
      async getItemsData(ids) {
        const map = { 5222: psetRaw, 5228: psetRaw, 6000: typeRaw, 37102: fittingRaw };
        return ids.map((x) => map[x] || {});
      },
      async getBoxes(ids) { return ids.map(() => null); },
    });

    const idx = createModelPropertyIndex();
    await idx.indexModel(makeFakeModel("EDITED"), { modelId: "EDITED", modelName: "EDITED.ifc" });
    await idx.indexModel(makeFakeModel("ORIG"), { modelId: "ORIG", modelName: "ORIG.ifc" });

    // Zero IFCPROPERTYSET or *TYPE records indexed
    const allRecs = idx.getRecords({ visibleOnly: true });
    assert.deepEqual(allRecs.map((r) => r.key).sort(), ["EDITED:37102", "ORIG:37102"]);

    // One-rule & two-rule parity between Find Items, Custom, and Saved Search Sets
    const twoRules = [
      { op: "AND", namespace: "native", origin: "instance", category: "Other", property: "Arc Length", condition: "=", value: "1649" },
      { op: "AND", namespace: "native", origin: "instance", category: "Dimensions", property: "Size", condition: "=", value: "900x100-900x100" },
    ];
    const findKeys = idx.findItems({ rules: twoRules }).map((r) => r.key).sort();
    const customKeys = idx.getCustomTree({ rules: twoRules, groupBy: [], filterText: "" }).matchKeys.slice().sort();
    assert.deepEqual(findKeys, ["EDITED:37102", "ORIG:37102"]);
    assert.deepEqual(customKeys, findKeys);

    // Impossible Size returns 0 in both
    const impossible = [
      { op: "AND", namespace: "native", origin: "instance", category: "Other", property: "Arc Length", condition: "=", value: "1649" },
      { op: "AND", namespace: "native", origin: "instance", category: "Dimensions", property: "Size", condition: "=", value: "9999x9999" },
    ];
    assert.deepEqual(idx.findItems({ rules: impossible }), []);
    assert.deepEqual(idx.getCustomTree({ rules: impossible, groupBy: [], filterText: "" }).matchKeys, []);

    // Legacy saved search (without namespace/origin) still matches eligible elements only
    const legacySet = idx.saveSearchSet({
      name: "Legacy Arc",
      rules: [{ op: "AND", category: "Other", property: "Arc Length", condition: "=", value: "1649" }],
    });
    const setNode = idx.getTree("sets").find((n) => n.setId === legacySet.id);
    assert.deepEqual(setNode.elementKeys.slice().sort(), ["EDITED:37102", "ORIG:37102"]);

    // Hidden model excluded from both Find Items and Custom
    idx.setModelVisibility("ORIG", false);
    assert.deepEqual(idx.findItems({ rules: twoRules }).map((r) => r.key), ["EDITED:37102"]);
    assert.deepEqual(idx.getCustomTree({ rules: twoRules, groupBy: [], filterText: "" }).matchKeys, ["EDITED:37102"]);
  });
});

it("isolates CCP properties to direct occurrences without losing untagged data", () => {
  const ccp = value => ({
    Name: "CCP_TRAY_SYSTEM",
    HasProperties: [{ Name: "SubTipo", NominalValue: { value } }],
  });
  const nested = {
    Name: "Revizto", HasProperties: [{ Name: "Ref", NominalValue: {value:"A"} }],
    IsDefinedBy: [ccp("1200")],
  };
  const read = links => extractElementIdentityAndDimensions({
    IsDefinedBy: [nested, ...links], IsTypedBy: [{ HasPropertySets: [ccp("600")] }],
  }, { modelId: "M", localId: 11191 });
  const rec = read([]);
  assert.equal(rec.properties.CCP_TRAY_SYSTEM, undefined);
  assert.equal(rec.properties.Revizto.Ref, "A");
  assert.equal(rec.nativeProperties.some(e => e.psetName === "CCP_TRAY_SYSTEM"), false);
  for (const link of [ccp("900-G"), { RelatingPropertyDefinition: ccp("900-G") }]) {
    assert.deepEqual(read([link]).properties.CCP_TRAY_SYSTEM, { SubTipo: "900-G" });
  }
});
