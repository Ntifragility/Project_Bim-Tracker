# conduit / ifc-native-persistence

Status: implemented (JS-first; Rust mirror deferred to `rust/conduit-ifc-roundtrip`)
Branch: `app/conduit-ifc-persistence`
Owner folders: `docs/specs/conduit/ifc-native-persistence.md`, `packages/conduit-core/src/ifc-exporter.js`, `packages/conduit-core/src/trace-excel.js`, `packages/conduit-core/test/ifc-persistence.test.js`, `conduit-takeoff/src/ui/conduit-adapter.js`, `conduit-takeoff/src/ui/model-load.js`, `conduit-takeoff/src/ui/project-io.js`, `conduit-takeoff/src/ui/runs-list.js`, `conduit-takeoff/src/ui/summary.js`, `conduit-takeoff/src/ui/session-autosave.js`, `conduit-takeoff/src/ui/dom.js`, `conduit-takeoff/src/main.js`, `conduit-takeoff/index.html`

## Goal

Eliminate the proprietary `.conduit.json` sidecar project format (`Project -> Open` / `Project -> Save`) completely from Conduit Takeoff by making the exported **`.ifc` overlay (`_overlay.ifc`)** the single, self-contained persistence and BIM federation format, backed by invisible **IndexedDB session autosave** for mid-session browser refresh/crash recovery.

## Public interface

### Pure IFC Exporter & Reconstructor (`packages/conduit-core/src/ifc-exporter.js`, `packages/conduit-core/src/trace-excel.js`)
- `exportOverlayIfc({ runs, nodes, markers?, wasteFactor?, schema, projectName, unit, toOriginal, getRunColor }) -> string`
  - Emits 3D swept conduit segments + NEC bends + `Pset_ConduitRun` (`RunId`, `Tag`, `RunName`, `Size`, `System`, `TotalLengthM`, `TotalLengthFt`, `Sticks10Ft`, `TotalBendDeg`, `PartCount`, `ColorHex`, `Comments`, and `Waypoints` serialized as `"x1,y1,z1;x2,y2,z2;..."` in canonical IFC Z-up metres).
  - Emits optional `Pset_ConduitProject` on `IFCPROJECT` containing `WasteFactor` and serialized pull-box/junction `Markers`.
- `extractConduitNetworkFromStep(ifcText, options?: { toScene?: (ifcPt) => { x, y, z } }) -> { isConduitOverlay: boolean, runs: Array<object>, nodes: Array<object>, markers: Array<object>, settings: { wasteFactor?: number } }`
  - Reconstructs full editable `nodes` and `runs` (`id`, `name`, `tag`, `size`, `system`, `color`, `comments`, `nodeIds`, plus canonical `ifcWaypoints`) from `Pset_ConduitRun.Waypoints` (with backward-compatible fallback to `IFCPOLYLINE` / `IFCCARTESIANPOINT` endpoints for older exported `_overlay.ifc` files).

### Conduit App Persistence & UI (`conduit-takeoff/src/ui/`)
- `model-load.js`: Opening an exported `_overlay.ifc` via `Model -> Open Native IFC` detects `isConduitOverlay === true` and restores live, editable 3D conduit runs directly into `state.network` (converting canonical IFC Z-up coordinates to scene space via `engine.coordinates.toScene`, and automatically re-projecting if a georeferenced reference building model is loaded afterward).
- `session-autosave.js`: Debounced (`500 ms`) IndexedDB session autosave (`covillaf-conduit-autosave-v1`) keyed by reference model identity so accidental browser refreshes restore active traced runs invisibly without sidecar downloads.
- `conduit-adapter.js` & `index.html`: Removes `.conduit.json` `Open` (`conduit.proj-load`) and `Save` (`conduit.proj-save`), promotes `Export\nIFC` (`conduit.proj-ifc`) to primary big button in `Project -> Export`, and updates Quick Access Toolbar (`qat`) to `['conduit.proj-ifc', 'conduit.trace-undo', 'conduit.trace-redo']`.

## Rules

- **R1 (Zero `.conduit.json` Sidecar UI):** Conduit Takeoff exposes zero `.conduit.json` `Open` or `Save` buttons in the Ribbon, QAT, or DOM. `.ifc` and `.xlsx`/`.csv` are the only user-facing files.
- **R2 (Lossless Multi-Generation IFC Roundtrip):** Exporting `network -> exportOverlayIfc -> extractConduitNetworkFromStep` preserves every run's `name`, `tag`, `size`, `system`, `color`, `comments`, waypoint count, and 3D waypoint coordinates within `1e-4 m` (`0.1 mm`), across 1st, 2nd, and Nth load -> edit -> export cycles.
- **R3 (Coordinate Frame Independence):** Waypoints inside `Pset_ConduitRun.Waypoints` are always written in canonical IFC original Z-up metres (`toOriginal`). On import, `toScene` maps them into the active Three.js Y-up scene frame; if a reference model is loaded *after* importing an overlay `.ifc`, stored `ifcWaypoints` re-map automatically to the reference model's `baseCoordinationMatrix`.
- **R4 (Legacy Overlay Fallback):** If an older `_overlay.ifc` contains `IFCELEMENTASSEMBLY` + `Pset_ConduitRun` without a `Waypoints` property, `extractConduitNetworkFromStep` reconstructs the ordered centerline waypoints from the aggregated straight segments' `IFCPOLYLINE` -> `IFCCARTESIANPOINT` coordinates.
- **R5 (Reference Model Discrimination):** Normal architectural/structural/MEP `.ifc` files (which do not contain `Pset_ConduitRun`) return `isConduitOverlay: false` and load strictly as 3D background reference geometry.
- **R6 (Invisible IndexedDB Crash Recovery):** Mid-session edits to `state.network`, `state.markerStore`, and `state.settings.wasteFactor` persist automatically to IndexedDB and restore cleanly when the same reference model (or untitled scratch session) reloads.

## Acceptance criteria

1. `packages/conduit-core/test/ifc-persistence.test.js` verifies:
   - Multi-run `exportOverlayIfc -> extractConduitNetworkFromStep` lossless roundtrip (waypoints, trade sizes, systems, colors, comments, markers, wasteFactor, and `toOriginal`/`toScene` coordinate transform).
   - Multi-generation roundtrip (export Gen 1 -> import -> delete 1 run, resize 1 run, add 1 run -> export Gen 2 -> import -> exact 100% match).
   - Legacy `_overlay.ifc` (without `Waypoints` property) fallback reconstruction from `IFCPOLYLINE` points.
   - Non-overlay reference `.ifc` returns `isConduitOverlay: false`.
   - `createConduitRibbonDef` contains zero `conduit.proj-load` or `conduit.proj-save` commands and passes `createRibbon` contract validation with `conduit.proj-ifc` in `qat`.
2. `npm test`, `npm run build`, `npm run build:conduit`, and `scripts/check-boundaries.py` pass with 0 errors.
