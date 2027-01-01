# tray / plan-view (Phase 1)

Status: **draft** -> implementing
Branch: `app/tray-plan-view`
Owner folders:
- `spec/tray-plan-view.md`
- `spec/vectors/viewer/tray-plan-view.json`
- `packages/viewer-core/src/{engine.js,camera-navigation.js,section-controller.js}`
- `packages/viewer-core/test/tray-plan-section.test.js`
- `packages/ribbon-chrome/src/shared-model-tab.js`
- `packages/ribbon-chrome/test/model-tab-parity.test.js`
- `src/main.js`
- `src/ui/{tray-plan-range.js,tray-plan-controller.js,tray-plan-panel.js,tray-adapter.js,appearance.js,selection.js,tagging-aux-bar.js,escape-handler.js,model-loader.js}`
- `packages/routing-core/test/tray-plan-view.test.js`

---

## Goal

Allow a Cable Tray engineer to open **Plan View** beside Top View in the Model ribbon, enter a Project Base Point elevation and vertical slice offsets (below/above in metres), and inspect the live IFC geometry from directly above in true orthographic projection clipped to `[elevation - below, elevation + above]`. Only in-range geometry and existing Cable Tray / Fitting tags appear. Users can pan, zoom, select elements, inspect Properties, switch elevations while keeping horizontal framing, and exit cleanly back to the prior 3D view without losing work or writing to DB/localStorage/IFC.

---

## Public Interface

### Pure Range & Coordinate Module (`src/ui/tray-plan-range.js`)
- `parseMetricNumber(raw)` -> `{ ok: true, value: number } | { ok: false, error: string }`
- `validatePlanRangeInput({ elevation, below, above })` -> `{ ok: true, elevationM, belowM, aboveM, lowerM, upperM } | { ok: false, error: string }`
- `transformRangeToWorldY({ lowerM, upperM, projectToWorldY })` -> `{ ok: true, worldMinY, worldMaxY } | { ok: false, error: string }`
- `verifyCommonProjectReference(loadedModels, coordinates)` -> `{ ok: true, datum: 'project' } | { ok: false, error: string, unalignedModels?: string[] }`
- `filterPlanCandidates(records, { worldMinY, worldMaxY, tolerance, isVisible })` -> `Array<Candidate>`
- `computeClippedAnchorPoint({ segmentStart, segmentEnd, surfacePoints, boxMin, boxMax, worldMinY, worldMaxY, tolerance })` -> `{ x, y, z, verified: true } | null`
- `formatPlanTagText({ uniqueTag, systemTag, tagMode })` -> `string`

### Scoped Section Extension (`packages/viewer-core/src/section-controller.js`)
- `beginScopedHorizontalRange(minY, maxY)` -> `{ active: true, minY, maxY }` (snapshots & suspends any manual section plane/box)
- `updateScopedHorizontalRange(minY, maxY)` -> `{ active: true, minY, maxY }`
- `endScopedHorizontalRange()` -> restores exact prior manual section state (idempotent)
- `isScopedHorizontalRangeActive()` -> `boolean`

### Session Controller (`src/ui/tray-plan-controller.js`)
- `createTrayPlanController(ctx, dom, api)` -> `{ enter, apply, setTagMode, fit, exit, dispose, getState, isActive, onStateChange, filterPickHits }`

### Nonmodal Panel (`src/ui/tray-plan-panel.js`)
- `createTrayPlanPanel(ctx, controller, api)` -> `{ open, close, isOpen, handleEscape, sync, dispose }`

---

## Rules

- **R1 (Input validation):** Accept negative, zero, and positive elevations with decimal point `.` or decimal comma `,`. Reject blank, non-finite, ambiguous thousands separators (`1,234.56`, `1.234,56`, `1,234,567`, `1 234`), negative below/above offsets, and zero total thickness (`below + above <= 0`). Defaults: `below = 0.500`, `above = 0.500`, `elevation = ""`, `tagMode = "unique"`.
- **R2 (Elevation & datum contract):** Compute `lowerM = elevationM - belowM`, `upperM = elevationM + aboveM` in metres and transform both limits via the verified Project Base Point transform (`coordinates.toScene({ x: 0, y: 0, z }).y`). Require `Project Base Point` datum; if `Shared (IFC Survey)` is active, explain and offer the existing switch without silently changing it.
- **R3 (True orthographic top view):** Switch `OrthoPerspectiveCamera` to `"Orthographic"` looking down world `-Y` with north-up screen orientation consistent with Top View. Enable pan/zoom/fit; suspend orbit, tilt, conflicting view shortcuts, and manual section editing. Preserve horizontal XY framing and zoom on subsequent elevation `Apply`; fit explicitly on first entry or `Fit plan`.
- **R4 (Two-sided horizontal clipping & reversible section):** Clip all visible model geometry and selection highlights to `[worldMinY, worldMaxY]` using bottom plane `normal (0, +1, 0)` at `worldMinY` and top plane `normal (0, -1, 0)` at `worldMaxY`. Snapshot and suspend any prior manual section plane/box and restore it identically on exit.
- **R5 (Inclusive candidate filtering & clipped picking):** Broad-phase inclusive overlap `maxY >= worldMinY - eps && minY <= worldMaxY + eps` respecting hidden elements, isolation, and repeated local IDs across models. Discard ray hits outside `[worldMinY, worldMaxY]` and continue to the next valid hit so a clipped upper tray never blocks selecting a lower run.
- **R6 (Read-only inspection in Plan View):** Plan clicks inspect only. Visibly suspend `Click: ON` if active and suppress tag writes at selection dispatch. Restore prior toolbar state on exit without advancing sequence or writing tag fields.
- **R7 (Plan tags overlay):** Source `CCP_Tag_Unico` (`elementTag`) and `SystemTag` (`systemTag`) from effective tagged elements without deriving one from the other. Modes: `unique`, `system`, `both` (separate lines), `off`. Limit to visible cable trays and fittings. Anchor to verified in-range clipped segment midpoint or in-range surface point; suppress unverified anchors. Temporarily suppress ordinary floating labels without calling preference-writing setters; restore normal overlay on exit.
- **R8 (Lifecycle & failure handling):** Maintain a single in-memory session (`idle | editing | applying | active | restoring`) with a monotonic generation counter to ignore stale async updates. Snapshot once on first valid `Apply`; never overwrite snapshot on subsequent `Apply`. Exit safely on model unload/replacement. Cleanup is idempotent across repeated entry/exit cycles.

---

## Acceptance Criteria

Stored as golden vectors in `spec/vectors/viewer/tray-plan-view.json` and verified by automated tests in `packages/routing-core/test/tray-plan-view.test.js` and `packages/viewer-core/test/tray-plan-section.test.js`.

| Case | Input | Expected Result |
|---|---|---|
| Positive range | `elevation = "9.500"`, `below = "0.500"`, `above = "0.500"` | `lowerM = 9.0`, `upperM = 10.0` |
| Negative range + decimal comma | `elevation = "-1,200"`, `below = "0,300"`, `above = "0,100"` | `lowerM = -1.5`, `upperM = -1.1` |
| Zero elevation | `elevation = "0"`, `below = "0.5"`, `above = "0.5"` | `lowerM = -0.5`, `upperM = 0.5` |
| Invalid inputs | blank, `"1,234.56"`, `"1.234,56"`, negative offset, `below=0 & above=0` | Rejected with clear error; prior applied plan intact |
| Shifted origin & mm/m parity | `originShiftY = -4.2` | `worldMinY = lowerM - 4.2`, `worldMaxY = upperM - 4.2` |
| Stacked trays same XY | Tray A at `+9.500`, Tray B at `+10.800`, slice `[9.0, 10.0]` vs `[10.3, 11.3]` | Only lower tray in lower slice; only upper tray in upper slice |
| Sloping run spanning slab | Segment `(0, 8.0, 0) -> (10, 12.0, 0)`, slab `[9.0, 10.0]` | Clipped anchor at `(3.75, 9.5, 0)` strictly inside slab |
| Tag formatting | Unique `AT8.01.03`, System `AT8`, missing variants | Exact text per mode (`unique`, `system`, `both`, `off`); never derives one from the other |
| Reversible section & lifecycle | Existing section + `Click: ON` + `Labels: OFF` + 10 open/exit cycles | Prior state restored cleanly; zero leaked planes, listeners, or markers |

---

## Out of Scope

Vector extraction, 2D drafting/hidden-line removal, editable annotations, saved plan views, print scales, sheets, PDF/SVG/DXF export, DB/gateway/IFC/Excel changes, new browser persistence, and Conduit changes.
