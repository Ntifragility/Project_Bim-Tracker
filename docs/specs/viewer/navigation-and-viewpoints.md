# viewer / navigation-and-viewpoints

Status: implemented
Branch: `viewer/navigation-and-viewpoints`
Owner folders: `packages/viewer-core/`, `docs/specs/viewer/`, plus thin app wiring in `src/ui/` and `conduit-takeoff/src/ui/`

## Goal

Extend `packages/viewer-core` with three shared capabilities consumed identically by both Cable Tray Viewer and Conduit Takeoff:
1. **Saved Viewpoints** (`viewpoints-controller.js` + `viewpoints-panel.js`): capture, persist (`localStorage` + JSON import/export), rename, update, step through, and restore camera + section-plane viewpoints (`Ctrl+Shift+V` or `Model -> Views -> Save View / Saved Viewpoints`).
2. **Unified Command History Arbitration** (`command-history.js`): priority-ordered `Ctrl+Z` / `Ctrl+Y` / `Ctrl+Shift+Z` undo/redo dispatcher shared across apps, falling back cleanly to camera navigation history (`camera-navigation.js`) when no app-level edit provider handles the shortcut.
3. **Radius-based Chunk Preloading & Compiler Workflow Guide** (`chunked-loader.js` + `chunked-panel.js`): `selectChunksInRadius` for viewpoints/camera prefetching in `.fragbundle` models, plus an inline SVG `.ifc` / `.frag` / `.fragbundle` workflow diagram inside `showDesktopCompilerModal`.

## Public interface

- `createViewpointsController({ world, section, storageKey? })` -> `{ captureCurrentViewpoint, applyViewpoint, renameViewpoint, updateViewpoint, deleteViewpoint, stepNext, stepPrev, list, exportJson, importJson, onChange, dispose }`
- `normalizeViewpointRecord(raw)` -> normalized viewpoint object (`id`, `name`, `camera`, `section`, `createdAt`, `updatedAt`)
- `mountViewpointsPanel(container, controller, options?)` -> `{ open, close, toggle, isOpen, dispose }`
- `createCommandHistory({ cameraNav? })` -> `{ registerProvider, unregisterProvider, setCameraNav, undo, redo, handleKeyDown }`
- `isTypingTarget(target)` -> `boolean`
- `selectChunksInRadius(chunks, center, radiusMeters)` -> filtered chunk list
- `engine.viewpoints` exposed on `createCovillafEngine(...)`

## Rules

- **R1 (Downward-Only Boundary):** `packages/viewer-core` imports only Three.js / That Open / internal `viewer-core` modules; apps import `viewer-core` and never import each other.
- **R2 (Non-Destructive Shortcuts):** `command-history.js` ignores `Ctrl+Z` / `Ctrl+Y` when focus is inside an editable target (`INPUT`, `TEXTAREA`, `SELECT`, `contentEditable`).
- **R3 (Viewpoint Persistence & Portability):** Viewpoints persist in `localStorage` and round-trip through JSON export/import via `normalizeViewpointRecord`.
- **R4 (Model Tab Parity):** Both Cable Tray (`src/ui/tray-adapter.js`) and Conduit Takeoff (`conduit-takeoff/src/ui/conduit-adapter.js`) expose `Save View` and `Saved Viewpoints` (`size: 'small'`) in `Model -> Views` and clean up their `Ctrl+Shift+V` listeners via `api.disposeViewpointsShortcut`.

## Acceptance criteria

- `packages/viewer-core/test/viewpoints.test.js` passes (capture, persist, rename, update, step, delete, JSON round-trip).
- `packages/viewer-core/test/command-history.test.js` passes (priority provider dispatch, camera fallback, typing-target guard).
- `packages/viewer-core/test/camera-navigation.test.js` and `packages/viewer-core/test/chunked-loader.test.js` pass.
- `packages/ribbon-chrome/test/model-tab-parity.test.js` passes across both apps.

## Out of scope

- Cloud/Supabase synchronization of saved viewpoints (local + JSON export only for v1).
- Modifying That Open libraries.

## Open questions / [UNVERIFIED] items

- None.
