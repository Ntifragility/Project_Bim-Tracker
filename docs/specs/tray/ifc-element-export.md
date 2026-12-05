# tray / ifc-element-export

Status: implemented (JS-first; Rust mirror deferred to `rust/ifc-element-slice`)
Branch: `app/ifc-element-export`
Owner folders: `docs/specs/tray/ifc-element-export.md`, `spec/vectors/ifc/element-export.json`, `src/ifc/ifc-element-exporter.js`, `src/ifc/zip-store.js`, `src/ui/unified-export.js`, `src/ui/context-menu.js`, `src/ui/dom.js`, `src/ui/model-loader.js`, `src/ui/tray-adapter.js`, `index.html`, `packages/routing-core/test/ifc-element-exporter.test.js`

## Goal

Allow users to select one or more elements in the Tray Viewer (from the 3D viewport or Find Tags) and export **one standalone, schema-valid `.ifc` (ISO-10303-21 STEP) file per selected element** (single `.ifc` download for 1 element; `.zip` archive with a `manifest.json` for 2+ elements). Every exported `.ifc` preserves all native IFC / Revizto / Revit properties, parent container properties, materials, colors, geometry, units, and coordinate context so exported elements can be opened standalone or re-assembled into a new IFC later.

## Public interface

### Pure STEP slicer (`src/ifc/ifc-element-exporter.js`, zero DOM / Three.js)
- `parseStepGraph(sourceBytes: Uint8Array | string) -> StepGraph`
  - Single-pass byte-offset parser (supports multi-line STEP statements and quote-aware `#ref` scanning) producing entity byte ranges, uppercase type names, forward `#id` references, and reverse relation indices (`definedByProps`, `definedByType`, `associatedMaterial`, `associatedClassification`, `containedIn`, `parentAggregates`, `styledBy`, `projectId`).
- `sliceElementToIfc(graphOrSource, targetExpressId: number, options?: { fileName?: string, includeParentContainers?: boolean, includeStyles?: boolean }) -> { bytes: Uint8Array, text: string, expressId: number, globalId: string, ifcType: string, name: string, entityCount: number, includedIds: number[], schema: string }`
- `sliceElementsToIndividualIfcs(sourceBytes, targetExpressIds: number[], options?) -> { files: Array<{ fileName: string, bytes: Uint8Array, expressId: number, globalId: string, ifcType: string, name: string, entityCount: number, schema: string }>, skipped: Array<{ expressId: number, reason: string }>, manifest: object }`
- `elementIfcFileName({ expressId, elementTag, name, ifcType, usedNames? }) -> string`

### Pure ZIP Store writer (`src/ifc/zip-store.js`, zero dependencies)
- `createZipStore(entries: Array<{ name: string, data: Uint8Array | string }>) -> Uint8Array`

### App export & UI wiring (`src/ui/unified-export.js`, `src/ui/context-menu.js`, `src/ui/tray-adapter.js`, `src/ui/model-loader.js`)
- `exportSelectedElementsAsIndividualIfcs({ selectionMap, loadedModels, pendingIfcPropertyEdits, pendingIfcColorEdits, tagAssignments, includeStagedEdits })`
- Right-click Context Menu item `#context-export-elements` (`Export Selected IFC` / `Export N Individual IFCs (.zip)`), shared by 3D viewport and Find Tags.
- Ribbon `Edit -> Export` command `tray.edit-export-elements` (`Export Elements`).

## Rules

- **R1 (Valid ISO-10303-21 STEP & Schema Preservation):** Exported `.ifc` preserves the parent `HEADER;` (including `FILE_SCHEMA`, e.g. `IFC2X3` or `IFC4`) and updates `FILE_NAME` safely while keeping STEP string escaping intact.
- **R2 (Multi-line & Quote-Safe STEP Parsing):** Statements spanning multiple lines are indexed as a single entity `#id = TYPE(...);`. Entity references `#n` inside single-quoted STEP string literals (e.g. `'Beam #42'`) are never treated as entity links.
- **R3 (Byte-Offset Indexing):** `parseStepGraph` indexes entities by byte offsets `(start, end)` into the `Uint8Array` buffer rather than duplicating the entire file into a map of JS strings, avoiding V8 string-length limits on large Revizto IFCs.
- **R4 (Complete Spatial & Coordinate Context):** Every exported element `.ifc` includes the full ancestor spatial/assembly chain (`IfcProject` -> `IfcSite` -> `IfcBuilding` -> `IfcBuildingStorey` -> optional parent `IfcRelAggregates` container), `IfcUnitAssignment`, `IfcGeometricRepresentationContext` (plus `IfcMapConversion` if present), and full `IfcLocalPlacement` chain so coordinates match the parent IFC verbatim.
- **R5 (100% Property Fidelity incl. Revizto Parent Containers):** Every `IfcRelDefinesByProperties` (PropertySets & ElementQuantities), `IfcRelDefinesByType`, `IfcRelAssociatesMaterial`, and `IfcRelAssociatesClassification` attached to the target element — and (by default, `includeParentContainers: true`) to its direct parent `IfcRelAggregates` non-spatial container(s) — is included in full.
- **R6 (Shared Relation List Pruning & Zero Dangling Refs):** Whenever an included relation (`IfcRelDefinesByProperties`, `IfcRelDefinesByType`, `IfcRelAssociatesMaterial`, `IfcRelAssociatesClassification`, `IfcRelContainedInSpatialStructure`, `IfcRelAggregates`) references unselected sibling elements in its object list, that list is rewritten to contain ONLY entity IDs present in the slice. No exported entity may reference an `#id` missing from the exported file.
- **R7 (Visual Style Retention):** For every geometric representation item in the forward closure, matching `IfcStyledItem` entities (and their forward presentation style refs) are attached by default (`includeStyles: true`).
- **R8 (Unselected Isolation):** Unselected sibling elements, their private geometry, and their private property sets are excluded from each element's `.ifc`.
- **R9 (Staged Edits & Tags Inclusion):** When exporting from the app with pending `CCP_TRAY_SYSTEM` tags or Safe Editor property/color edits on the selected elements, those edits are applied to the model slice source before extracting individual elements (never mutating the source IFC buffer in place).
- **R10 (Packaging & Deterministic Naming):** 1 selected element downloads directly as `<safeName>_#<expressId>.ifc`; 2+ selected elements package all individual `.ifc` files plus a `manifest.json` into a single `.zip` archive. Names prioritize `elementTag` -> IFC `Name` -> IFC class, sanitized to cross-platform filesystem-safe characters, with automatic deduplication.
- **R11 (Heavy IFC Lazy Source):** `model-loader.js` stores a lightweight `sourceFile` handle on `modelEntry` when loaded from a user file so heavy IFCs (> `LARGE_IFC_BYTES`, where `sourceIfcBytes` is `null`) can still read bytes lazily on export without holding hundreds of MB pinned in JS heap.

## Acceptance criteria

Golden vectors live in `spec/vectors/ifc/element-export.json` and cover:
1. Slicing `survey-box.ifc` (`#48` Box A vs `#53` Box B): each file contains its own element, full spatial chain (`#1 -> #23 -> #26 -> #28`), shared geometry `#46`, units `#7`, pruned `IfcRelContainedInSpatialStructure`, excludes the sibling element, and has zero dangling `#id` references.
2. Revizto-style `IfcBuildingElementPart` with parent `IfcElementAssembly` (`IfcRelAggregates`), shared `IfcRelDefinesByProperties` referencing two sibling parts, parent-level Revit `Family`/`Type`/`Size` Pset, `IfcElementQuantity` (`Length`), `IfcStyledItem` color, and an entity containing `'Cable #999'` inside a quoted string: exported `.ifc` includes the part, its own Psets, the parent container + parent Psets, the `IfcStyledItem`, prunes the sibling ID from every shared relation, does not follow `#999` inside the string literal, and excludes the unselected sibling's private geometry & Pset.
3. Multi-line STEP entity formatting: multi-line `IFCFACETEDBREP` / `IFCPROPERTYSET` entities slice cleanly without truncation.
4. Unknown/missing ExpressID returns a clear error / skipped entry without throwing an uncaught exception.
5. Deterministic filename sanitization & collision handling (`CT01.01.03` -> `CT01.01.03_3192.ifc`, unsafe chars stripped).
6. PKZIP Store archive (`createZipStore`) produces valid local file headers, CRC-32 checksums, central directory, and EOCD readable by standard unzip / Node verification.

## Out of scope

- Mechanical CAD STEP (`AP214` / `AP242`) export.
- Re-assembling / merging multiple exported `.ifc` files into a new IFC (planned for Phase 2 `app/ifc-assembler` / `rust/ifc-merge`).
- Rust implementation in `crates/ifc-io` (deferred to follow-up `rust/ifc-element-slice` using the same `spec/vectors/ifc/element-export.json` vectors).

## Open questions / [UNVERIFIED] items

- None for v1. Real-world Revizto IFC validation on user-provided models will verify if any additional inverse relations (e.g. `IfcRelAssignsToGroup` for Revit MEP Systems) should be added to the reverse-relation index in a follow-up.
