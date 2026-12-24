# viewer / navisworks-selection
Status: approved
Branch: viewer/navisworks-selection        Owner folders: docs/specs/viewer/, packages/viewer-core/, packages/ribbon-chrome/, spec/vectors/viewer/, src/ui/, conduit-takeoff/src/ui/
Extends: `docs/specs/viewer/assembly-select.md`

## Goal
Provide Autodesk Navisworks-parity model discovery and dimension-aware batch selection across all loaded IFC, `.frag`, and `.fragbundle` models via three coordinated tools in the Top Main Ribbon (`Model` tab → `Select & Search` group): **`Selection Tree`** (`Standard | Compact | Properties | Sets`), **`Find Items`** (Scope Tree + `Category | Property | Condition | Value` rule builder), and **`Select Same ▾`** (1-click family & dimension matching).

## Public interface
```ts
// Pure query & normalization engine (packages/viewer-core/src/navisworks-query.js)
parseDimensionToMm(raw: unknown, opts?: { defaultUnit?: 'm' | 'mm' }): number | null
extractElementIdentityAndDimensions(rawItem: object, opts?: {
  modelId: string,
  modelName?: string,
  localId: number,
  storey?: string,
  boxSizeM?: { x: number, y: number, z: number } | null,
  extraProps?: Record<string, Record<string, string | number | boolean>>
}): IndexedElementRecord

buildStandardTree(records: IndexedElementRecord[], opts?: { filterText?: string }): TreeNode[]
buildCompactTree(records: IndexedElementRecord[], opts?: { filterText?: string }): TreeNode[]
buildPropertiesTree(records: IndexedElementRecord[], opts?: { filterText?: string }): TreeNode[]
buildSetsTree(savedSets: SavedSearchOrSelectionSet[], records: IndexedElementRecord[]): TreeNode[]

evaluateFindItemsQuery(params: {
  records: IndexedElementRecord[],
  scopeKeys?: Set<string> | string[] | null,
  rules: FindRule[],
  toleranceMm?: number,
  matchCase?: boolean,
}): IndexedElementRecord[]

computeSelectSamePresets(anchor: IndexedElementRecord, records: IndexedElementRecord[], opts?: {
  toleranceMm?: number
}): SelectSamePreset[]
```

## Rules
- **R1 (Taskbar & Panel Layout):** `Selection Tree`, `Find Items`, and `Select Same ▾` live in the `Select & Search` group of the `Model` tab (`createSharedModelTab`) identically in Cable Tray Viewer and Conduit Takeoff. `Selection Tree` opens on the right edge of the viewport (`right: 0` docked / `right: 14px` floating), opposite `#sidebar.rc-dock-left` (`left: 0`), so Properties and Selection Tree remain visible simultaneously.
- **R2 (Family & Type Resolution):** Family resolves in priority order: (1) `IsTypedBy` type object family prefix before `:`, (2) `ObjectType` prefix before `:`, (3) `Name` prefix before `:` (stripping trailing numeric Revit element IDs such as `Family:200x100:349102`), (4) human-readable `ifcClass`.
- **R3 (Dimension Unit Normalization & Tolerance):** Dimensions (`Width`, `Height`, `Length`, `Diameter`) extracted from IFC property sets/quantities normalize deterministically to millimetres (`mm`): explicit unit suffixes (`mm`, `cm`, `m`, `in`, `ft`) convert directly; unitless positive values `< 10` in metre-based IFC models convert `× 1000` to `mm`, while values `>= 10` are treated as `mm` unless `defaultUnit: 'm'` is explicitly forced with typed metre metadata. Numeric dimension comparisons (`=`, `!=`, `>`, `>=`, `<`, `<=`) honor `toleranceMm` (default `± 1.0 mm`).
- **R4 (Geometry Bounding-Box Fallback):** When no Pset/Quantity dimension is defined on an element, sorted 3D bounding-box extents (`smallest -> heightMm`, `middle -> widthMm`, `largest -> lengthMm`) provide fallback dimensions flagged with `dimensionSource: 'bbox'`.
- **R5 (Navisworks Rule Semantics):** `Find Items` evaluates ordered rules with per-row `op` (`'AND'` | `'OR'`), `category`, `property`, `condition` (`'=' | '!=' | '>' | '>=' | '<' | '<=' | 'contains' | 'defined' | 'undefined'`), and `value`, intersected with any checked Scope Tree filter (`scopeKeys`).
- **R6 (Hidden & Unloaded Exclusion):** Hidden or unloaded models are excluded from active 3D selection emission (`SelectSet` / `modelIdMap`); unloaded `.fragbundle` chunks are unregistered upon unload and indexed incrementally upon load.
- **R7 (Pure Boundaries):** `packages/ribbon-chrome` remains pure DOM (zero Three.js / That Open imports); `packages/viewer-core` imports no app or product core (`scripts/check-boundaries.py`).

## Acceptance criteria (vectors: `spec/vectors/viewer/navisworks-selection.json`)
| Case | Check |
|---|---|
| `revit-family-type-split` | `"Bandeja Tipo Escalera:200x100:349102"` -> `family = "Bandeja Tipo Escalera"`, `typeName = "200x100"` |
| `unit-normalization-mm` | `0.2`, `"0.2 m"`, `"200 mm"`, `"20 cm"`, `"199.95 mm"` all match `Dimensions.Width = 200` within `± 1.0 mm` |
| `same-family-and-width-200` | `Family = "Bandeja Tipo Escalera" AND Width = 200` returns only the 200 mm members of that family, excluding 300 mm members and 200 mm members of `"Bandeja Fondo Perforado"` |
| `bbox-fallback-dimensions` | Element without Pset dimensions and `boxSizeM = { x: 3.0, y: 0.1, z: 0.2 }` resolves `heightMm = 100`, `widthMm = 200`, `lengthMm = 3000` |
| `properties-tree-grouping` | `buildPropertiesTree` groups `Dimensions -> Width -> 200 mm (N)` and `300 mm (M)` with exact element keys |
| `scope-plus-or-condition` | Scope restricted to `Level 01` + `(Width = 200 OR Width = 300)` excludes `Level 02` items |

## Out of scope
- Modifying `Buscador de TAGs` (`src/ui/tag-finder-panel.js`), which remains dedicated to quick tag-register lookup in the `Tag` ribbon tab.
- Offline indexing of unstreamed `.fragbundle` chunks that have never been loaded into memory.

## Parity reference
- Navisworks Manage `Home -> Select & Search` (`Selection Tree`, `Find Items`, `Select Same`) + `docs/specs/viewer/assembly-select.md`.

## Open questions — none (all three owner layout rulings confirmed 2026-12-23).
