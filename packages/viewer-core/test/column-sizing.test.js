import test from "node:test";
import assert from "node:assert/strict";
import {
  createTextMeasurer,
  computeTableColumnLayout,
  finalizeColumnLayout,
  createAsyncColumnSizer,
  deriveFindTagsColumns,
  CASCADING_ALL,
} from "../src/index.js";

function makeRec(localId, { uniqueTag = "", plano = "", size = "", vendorWidth = "", normWidth = "" } = {}) {
  return {
    key: `M.ifc:${localId}`,
    modelId: "M.ifc",
    modelName: "M.ifc",
    localId,
    globalId: `G${localId}`,
    name: `Tray #${localId}`,
    ifcClass: "IfcBuildingElementPart",
    ifcClassUpper: "IFCBUILDINGELEMENTPART",
    properties: {
      Identity: { Name: `Tray #${localId}` },
      Dimensions: normWidth ? { Width: normWidth } : {},
      CCP_TRAY_SYSTEM: {
        ...(uniqueTag ? { "UNIQUE TAG": uniqueTag } : {}),
        ...(plano ? { PLANO: plano } : {}),
      },
    },
    nativeProperties: [
      ...(size ? [{ origin: "instance", psetName: "Dimensions", propertyName: "Size", kind: "text", isBlank: false, values: [{ display: size, raw: size, kind: "text" }] }] : []),
      ...(vendorWidth ? [{ origin: "instance", psetName: "Vendor", propertyName: "Width", kind: "text", isBlank: false, values: [{ display: vendorWidth, raw: vendorWidth, kind: "text" }] }] : []),
    ],
  };
}

test("column-sizing: measures longest value after row 120 and beyond 420px without clipping, plus headers and accents", () => {
  // Deterministic 8px per character measurer
  const measurer = createTextMeasurer({ measureFn: (str) => str.length * 8 });
  const rows = [
    { id: "r1", field: { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "PLANO" }, value: CASCADING_ALL },
    { id: "r2", field: { namespace: "native", origin: "instance", category: "Dimensions", property: "Size" }, value: CASCADING_ALL },
  ];
  const cols = deriveFindTagsColumns(rows);

  const records = [];
  for (let i = 1; i <= 250; i += 1) {
    records.push(makeRec(i, {
      uniqueTag: `PT1.${String(i).padStart(3, "0")}`,
      plano: i === 225
        ? "P22-DA-3500-07-LY-011-ÁREA-HÚMEDA-SECCIÓN-NORTE-EXTENDIDA-0001" // 62 chars -> 496px + 16 = 512px > 420px!
        : "LY-011",
      size: "900x100",
    }));
  }

  const layout = computeTableColumnLayout({
    columns: cols,
    records,
    measurer,
  });

  // Row 225 (well past row 120) must size PLANO column beyond 420px with zero clipping!
  assert.equal(layout.widths[1], 62 * 8 + 16);
  assert.ok(layout.widths[1] > 420, "Auto column width must exceed 420px when content requires it");
  assert.equal(layout.totalTableWidth, layout.widths[0] + layout.widths[1] + layout.widths[2]);
  assert.ok(layout.preferredPanelWidth >= layout.totalTableWidth + 34);
});

test("column-sizing: empty results stay compact and longer headers win over narrow cells", () => {
  const measurer = createTextMeasurer({ measureFn: (str) => str.length * 8 });
  const cols = deriveFindTagsColumns([
    { id: "r1", field: { namespace: "dimensions", origin: "normalized", category: "Dimensions", property: "Width" }, value: CASCADING_ALL },
    { id: "r2", field: { namespace: "native", origin: "instance", category: "Vendor", property: "Width" }, value: CASCADING_ALL },
  ]);

  const emptyLayout = computeTableColumnLayout({ columns: cols, records: [], measurer });
  assert.ok(emptyLayout.preferredPanelWidth <= 356, "Empty results stay compact");

  // Disambiguated header "WIDTH · DIMENSIONS · NORM" (25 chars -> 200 + 24 = 224px) wins over "900 mm" (6 chars -> 48 + 16 = 64px)
  const sparseLayout = computeTableColumnLayout({
    columns: cols,
    records: [makeRec(1, { uniqueTag: "A1", normWidth: "900 mm", vendorWidth: "300 mm" })],
    measurer,
  });
  assert.equal(sparseLayout.widths[1], cols[1].label.length * 8 + 24);
  assert.equal(sparseLayout.widths[2], cols[2].label.length * 8 + 24);
});

test("column-sizing: manual overrides persist by canonical fieldId and deleting restores continuous Auto", () => {
  const measurer = createTextMeasurer({ measureFn: (str) => str.length * 8 });
  const cols = deriveFindTagsColumns([
    { id: "r1", field: { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "PLANO" }, value: CASCADING_ALL },
  ]);
  const manual = new Map([[cols[1].colId, 110]]);

  const pinned = computeTableColumnLayout({
    columns: cols,
    records: [makeRec(1, { uniqueTag: "PT1", plano: "VERY-LONG-DRAWING-NAME-12345" })],
    manualWidths: manual,
    measurer,
  });
  assert.equal(pinned.widths[1], 110);

  // Restore Auto by deleting manual override -> immediately expands to full text without rescanning
  manual.delete(cols[1].colId);
  const restored = finalizeColumnLayout({
    columns: cols,
    autoWidths: pinned.autoWidths,
    manualWidths: manual,
    rowCount: 1,
  });
  assert.equal(restored.widths[1], "VERY-LONG-DRAWING-NAME-12345".length * 8 + 16);
});

test("column-sizing: text measurer bounds cache memory and async sizer discards stale scans", async () => {
  const measurer = createTextMeasurer({ maxEntries: 20, measureFn: (s) => s.length * 7 });
  for (let i = 0; i < 60; i += 1) {
    measurer.measure(`val-${i}`, "12px sans-serif");
  }
  assert.ok(measurer.size() <= 20, "Cache size must remain bounded at maxEntries");

  const sizer = createAsyncColumnSizer({ batchSize: 10, measurer });
  const cols = deriveFindTagsColumns([
    { id: "r1", field: { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "PLANO" }, value: CASCADING_ALL },
  ]);
  const bigA = Array.from({ length: 35 }, (_, i) => makeRec(i + 1, { plano: "FIRST-STALE-SCAN-VALUE-0000000" }));
  const bigB = Array.from({ length: 35 }, (_, i) => makeRec(i + 1, { plano: "SECOND-WINNING-SCAN" }));

  const delivered = [];
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });
  sizer.schedule({ columns: cols, records: bigA }, (layout, gen) => delivered.push({ gen, w: layout.widths[1] }));
  const winGen = sizer.schedule({ columns: cols, records: bigB }, (layout, gen) => {
    delivered.push({ gen, w: layout.widths[1] });
    resolveDone();
  });

  await done;
  assert.equal(delivered.length, 1, "Stale scan must be discarded");
  assert.equal(delivered[0].gen, winGen);
  assert.equal(delivered[0].w, "SECOND-WINNING-SCAN".length * 7 + 16);
});
