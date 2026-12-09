# chrome / unified-model-ribbon

Status: implemented
Branch: `app/unified-model-ribbon`
Owner folders: `docs/specs/chrome/unified-model-ribbon.md`, `conduit-takeoff/src/ui/conduit-adapter.js`, `conduit-takeoff/src/ui/model-visibility.js`, `conduit-takeoff/src/ui/model-load.js`, `conduit-takeoff/src/main.js`, `packages/ribbon-chrome/test/model-tab-parity.test.js`

## Goal

Guarantee **100% structural, visual, and functional parity** in the Ribbon **`Model`** tab (`Source`, `Views`, `Visibility`) between **Cable Tray Viewer** (the canonical reference) and **Conduit Takeoff**, while keeping product-specific tabs (`Tag`/`Systems`/`Edit` vs. `Trace`/`Quantities`/`Project`) independent.

## Gap Analysis Resolved

Previously, Cable Tray's `Model` tab had:
- **`Source`:** `Open Native\nIFC` (2-line big button) + small stack (`Load Sample`, `Open Cache (.frag)`, ..., `Save Cache (.frag)`)
- **`Views`:** `Fit View`, `Top View` / `Front View`, `Right View`
- **`Visibility` (3 rows, 7 buttons):**
  1. `XYZ Axes` | `Grid` | `Wireframe`
  2. `Dark Mode` | `Floating Tags`
  3. `Section` | `Ruler`

Conduit Takeoff's `Model` tab diverged in 3 places:
1. `Open Native IFC` lacked the `\n` line break (`Open Native\nIFC`).
2. `Visibility` was missing **`Wireframe`**, **`Dark Mode`**, and **`Floating Tags`** (only 4 buttons in 2 rows instead of 7 buttons in 3 rows).
3. Conduit's `Grid` button searched `scene.three.children` for `GridHelper` instead of resolving That Open's `OBC.Grids` world grid instance.

## Public interface

### Conduit `Model` Visibility Controller (`conduit-takeoff/src/ui/model-visibility.js`)
- `createModelVisibility({ state, els, engine, api })`
  - `toggleGrid() -> boolean`: resolves That Open's `OBC.Grids` world grid (with scene child fallback) and toggles visibility cleanly.
  - `toggleWireframe() -> boolean`: flips `state.isWireframe` and invokes `engine.setWireframe(next)` across all loaded meshes.
  - `toggleDarkMode() -> boolean`: toggles `engine.world.scene.three.background` between dark (`#0a0b0e`) and light (`#f3f4f6`), matching Cable Tray verbatim.
  - `toggleFloatingTags() -> boolean` & `refreshFloatingTags() -> void`: renders/toggles 3D-projected floating run & marker tags (`Run N · <size>`) anchored to each conduit run's 3D midpoint in `#viewer-container` (clicking a floating tag selects that run).

### Conduit Ribbon Adapter (`conduit-takeoff/src/ui/conduit-adapter.js`)
- Updates `Model` tab (`id: 'model'`) to match Cable Tray's exact group layout, labels, icons, button sizes, and row structure:
  - `Source`: `Open Native\nIFC` + small stack
  - `Views`: `Fit View`, `Top View` / `Front View`, `Right View`
  - `Visibility`:
    - Row 1: `XYZ Axes` (`MVA`), `Grid` (`MVX`), `Wireframe` (`MVW`)
    - Row 2: `Dark Mode` (`MVD`), `Floating Tags` (`MVL`)
    - Row 3: `Section` (`MVS`), `Ruler` (`MVRU`)

## Rules

- **R1 (1:1 `Model` Tab Structural Parity):** In `createTrayRibbonDef` and `createConduitRibbonDef`, tab `0` (`id: 'model'`) must expose the exact same group count, group captions (`Source`, `Views`, `Visibility`), row/column geometry, button labels, icons, and sizes.
- **R2 (No Dead Buttons):** Every command in Conduit's `Model` tab (`XYZ Axes`, `Grid`, `Wireframe`, `Dark Mode`, `Floating Tags`, `Section`, `Ruler`) executes real 3D viewport operations on Conduit's `engine` and `state.network`.
- **R3 (Product Isolation — `T3`):** Conduit Takeoff implements its `Model -> Visibility` controller inside `conduit-takeoff/src/ui/model-visibility.js` using `viewer-core` / Three.js / `@thatopen/components` directly, with zero cross-imports from `src/tagging` or `src/ui/*`.
- **R4 (Zero Merge Conflict with Sibling Chrome/Supabase Branches):** Hunks in `conduit-adapter.js` and `conduit-takeoff/src/main.js` stay isolated from `settings` / `Source` streaming items and Tray `Tag` tab commands so branches merge cleanly in any order.

## Acceptance criteria

1. Automated structural parity test (`packages/ribbon-chrome/test/model-tab-parity.test.js`) imports both `createTrayRibbonDef` and `createConduitRibbonDef` and asserts exact deep equality across the `Model` tab's group labels, row counts, button labels, icons, and sizes (`Open Native\nIFC`, `Views` 2×2, `Visibility` `[XYZ Axes, Grid, Wireframe]`, `[Dark Mode, Floating Tags]`, `[Section, Ruler]`).
2. `npm test`, `npm run build`, `npm run build:conduit`, and `scripts/check-boundaries.py` all pass with 0 errors.
