# chrome / universal-settings-menu

Status: implemented
Branch: `app/universal-settings-chrome`
Owner folders: `docs/specs/chrome/universal-settings-menu.md`, `packages/viewer-core/src/perf-hud.js`, `packages/viewer-core/src/chunked-panel.js`, `packages/ribbon-chrome/src/ribbon.js`, `packages/ribbon-chrome/src/tokens.css`, `packages/ribbon-chrome/test/settings-menu.test.js`, `src/ui/viewer-chrome.js`, `src/ui/tray-adapter.js`, `conduit-takeoff/src/ui/viewer-chrome.js`, `conduit-takeoff/src/ui/conduit-adapter.js`

## Goal

Preserve an unobstructed, CAD-native 3D viewport across **both** modules (Conduit Takeoff and Cable Tray Viewer) by removing permanently-floating developer/streaming widgets (`Perf & Resources` and idle `Open Bundle | Open URL`) from the 3D canvas and consolidating them inside a **Universal Settings (`Settings`) button & dropdown menu** in the shared `ribbon-chrome` Quick Access Toolbar (`rc-qat`).

## Public interface

### `packages/viewer-core/src/perf-hud.js`
- `computePerfHudTopOffset({ containerTop, ribbonBottom, ribbonHeight, gapPx }) -> number`
  - Pure layout solver placing `#svf2-perf-hud` `12px` directly below `#ribbon` (whether expanded or collapsed, across both full-bleed overlaid containers and flex-stacked containers), and moving straight up to `top: 12px` whenever no `#ribbon` exists or is visible.
- `mountPerfHud(container, options?: { engine, chunkedManager?, defaultOpen?: boolean, defaultVisible?: boolean, storageKey?: string })`
  - `defaultVisible` defaults to `false` (or persisted user preference under `storageKey` when provided).
  - Observes `#ribbon` and `container` via `ResizeObserver`, `MutationObserver` (`data-rc-collapsed`), and `window` resize events so `#svf2-perf-hud` glides dynamically whenever the ribbon collapses, expands, or is absent.
  - Pauses its `requestAnimationFrame` and `setInterval` telemetry loop whenever `visible === false` so zero CPU/GPU polling occurs while hidden.
  - Returned controller exposes:
    - `isVisible() -> boolean`
    - `setVisible(next: boolean) -> boolean`
    - `toggleVisible() -> boolean`
    - `syncPosition() -> number`
    - `dispose() -> void`

### `packages/viewer-core/src/chunked-panel.js`
- `mountChunkedBundlePanel(container, options?: { engine, onStatus?, onBundleOpened?, hideWhenIdle?: boolean })`
  - `hideWhenIdle` defaults to `true`: when no `.fragbundle` is active (`!st.active`), `#svf2-chunk-host` renders `display: none` instead of floating `Open Bundle | Open URL` over the 3D canvas.
  - When a `.fragbundle` is active (`st.active === true`), `#svf2-chunk-host` appears as the compact streaming status/zone pill so the engineer can monitor progress, toggle zones, or close the bundle.
  - Returned controller exposes:
    - `openPicker() -> void` (local `.fragbundle` folder)
    - `openUrlModal() -> void` (cloud `.fragbundle` URL modal)
    - `clearCache() -> Promise<void>` (clears IndexedDB `.fragbundle` chunk cache)
    - `openBundleFromUrl(url: string) -> Promise<void>`
    - `manager`, `cache`, `zoneOverlay`, `dispose()`

### `packages/ribbon-chrome/src/ribbon.js`
- Declarative `RibbonDef.settings?: Array<SettingsSection>`:
  - `SettingsSection`: `{ id: string, label: string, items: Array<SettingsItem> }`
  - `SettingsItem`:
    - Toggle item: `{ id: string, kind: 'toggle', label: string, description?: string, checked: (ctx) => boolean, onToggle: (next: boolean, ctx) => void }`
    - Action item: `{ id: string, kind: 'action', label: string, description?: string, enabled?: (ctx) => boolean, visible?: (ctx) => boolean, closeOnRun?: boolean, run: (ctx) => void }`
- Renders `.rc-settings-wrap` + `.rc-settings-btn` (`data-rc-settings-btn`, gear SVG + `"Settings"` label) in `.rc-qat` beside `.rc-app-switcher`, opening `.rc-settings-menu` (`role="menu"`).
- `RibbonApi` additions:
  - `openSettings() -> void`
  - `closeSettings() -> void`
  - `toggleSettings() -> boolean`
  - `isSettingsOpen() -> boolean`

## Rules

- **R1 (Clean Viewport by Default):** Neither `Perf & Resources` nor idle `Open Bundle | Open URL` is visible on initial page load in either module. Only active viewport tools (Revizto toolbar, XYZ triad, and active streaming/mode pills) occupy the 3D canvas.
- **R2 (Zero Hidden Telemetry Overhead):** When `Perf & Resources` is hidden (`isVisible() === false`), its `requestAnimationFrame` FPS loop and `400 ms` scene traversal interval are suspended, resuming cleanly when toggled on.
- **R3 (Active Stream Feedback Preserved):** Once a user opens a local or cloud `.fragbundle` from `Settings`, `#svf2-chunk-host` automatically becomes visible as a compact streaming status pill until the bundle is closed (`✕`), at which point it hides again.
- **R4 (Declarative & Universal Chrome):** `ribbon-chrome` remains 100% product-agnostic (`T2`/chrome isolation). Both `tray-adapter.js` and `conduit-adapter.js` pass declarative `def.settings` sections to `createRibbon`.
- **R5 (Menu Dismissal & Accessibility):** `.rc-settings-btn` maintains `aria-expanded="true|false"` and `aria-haspopup="menu"`. Pressing `Escape`, clicking outside `.rc-settings-wrap`, or running an action item (`closeOnRun !== false`) closes the menu. Toggle items keep the menu open so users can inspect immediate viewport feedback.
- **R6 (Ribbon Source Group De-duplication):** `Open Chunked Bundle` and `Desktop Compiler` move out of the primary `Model -> Source` ribbon column into `Settings -> Chunked Streaming (.fragbundle)` alongside `Open Cloud Bundle URL` and `Clear Cloud Bundle Cache`, keeping `Model -> Source` focused on daily `.ifc` and `.frag` workflows (`Open Native IFC`, `Load Sample`, `Open Cache (.frag)`, `Save Cache (.frag)`).
- **R7 (Dynamic Integration Slot):** `Settings` sections evaluate `item.visible?.(ctx)` on every `refresh()` and menu open; sections whose items are all hidden are omitted automatically (allowing optional integrations such as `Supabase Tag Registry...` to appear seamlessly whenever registered on `api`).

## Acceptance criteria

1. Unit tests in `packages/ribbon-chrome/test/settings-menu.test.js` verify:
   - `Settings` button renders in `.rc-qat` when `def.settings` is provided and is omitted when absent.
   - Clicking `Settings` opens `.rc-settings-menu` (`aria-expanded="true"`), clicking outside or pressing `Escape` closes it.
   - `kind: 'toggle'` items read `checked(ctx)`, call `onToggle(!current, ctx)`, update visual checked state, and keep the menu open.
   - `kind: 'action'` items invoke `run(ctx)`, respect `enabled(ctx)` and `visible(ctx)`, hide empty sections, and close the menu on execution.
   - Validation rejects malformed `def.settings` items missing `id` or handler (`AdapterError`).
2. `Perf & Resources` (`mountPerfHud`) mounts hidden by default (`defaultVisible: false`), removes emoji from its header (`Perf & Resources`), suspends polling when hidden, and toggles cleanly via `setVisible` / `toggleVisible`.
3. `mountChunkedBundlePanel` hides `#svf2-chunk-host` when idle (`!st.active`) and reveals it automatically when a `.fragbundle` becomes active.
4. Both Cable Tray Viewer (`5173`) and Conduit Takeoff (`5174`) expose the identical universal `Settings` menu in the top-right bar and pass `npm test`, `npm run build`, `npm run build:conduit`, and `scripts/check-boundaries.py`.
