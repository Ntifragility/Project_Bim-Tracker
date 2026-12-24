# Improvements — December

## Completed (Low-Risk / Zero-Feature-Loss Batch)

- [x] **1. Centralize Supabase Sync UI Command Descriptors (Command Pattern)**
  - Exported `SUPABASE_SYNC_COMMANDS` (`fromDb`, `toDb`, `settings`) from `src/ui/supabase-sync.js`.
  - Wired Ribbon (`src/ui/tray-adapter.js`), Sequence Tagging Bar (`src/ui/tagging-aux-bar.js`), and Supabase Settings Modal (`src/ui/supabase-sync.js`) to consume those single descriptors, including shared `isBusy()` button disabling while network requests are in flight.
- [x] **2. Parameterized Shared `Model` Ribbon Tab (`createSharedModelTab`)**
  - Extracted `packages/ribbon-chrome/src/shared-model-tab.js` so Cable Tray and Conduit Takeoff share one visual `Model` tab definition (`Source`, `Views`, `Visibility`) while preserving every existing `tray.*` and `conduit.*` command ID, group ID, keytip, and handler 1:1.
- [x] **3. Lazy-Load `excel-io` on Demand in Cable Tray**
  - Switched `src/ui/excel-panel.js`, `src/ui/tagging-aux-bar.js`, and `src/ui/tagging-panel.js` to dynamic `await import('excel-io')` on click/upload, splitting SheetJS out of Cable Tray's initial startup bundle without touching `three` / `@thatopen` / WebWorker chunking.
- [x] **4. Git Ignore `scratch/`**
  - Added `scratch/` to `.gitignore` so working trees stay clean.

---

## Deferred / Guarded Backlog (With Risk Notes)

### 1. Evaluate Consolidating the Two IFC → `.frag` Compilers (Do NOT delete blindly)
- **Current state:**
  1. `scripts/convert-ifc-to-frag.mjs` (Node.js + `web-ifc` WASM): invoked by `packages/viewer-core/src/vite-plugin.js` (`/covillaf/convert-frag/*`), which is still called by `engine.convertAndLoadLargeIfc` and `#convert-frag-input` in both apps during local dev.
  2. `tools/ifc2frag-cpp/` (`tools/ifc2frag-cpp/build/ifc2frag.exe`, native 64-bit C++): standalone Windows desktop compiler with `.fragbundle` spatial/category chunking (`--split-by-storey` / `--split-by-category`) for 60 FPS streaming.
- **Safety guard:** Never delete `scripts/convert-ifc-to-frag.mjs` unless `vite-plugin.js` is first updated to invoke `ifc2frag.exe` behind `/covillaf/convert-frag/*`.

### 2. Add a Lightweight Browser Smoke Test (Playwright)
- Add one read-only E2E smoke spec that opens Cable Tray and Conduit Takeoff, clicks each Ribbon tab, and asserts zero console/page errors.

### 3. Extract Pure Math Helpers Only from Large Controllers
- `conduit-takeoff/src/drawing-tool.js` (1,600+ lines) and `packages/viewer-core/src/section-controller.js` (1,600+ lines) hold tight stateful closures. Only extract stateless pure math helpers when refactoring; do not split live pointer/closure state without dedicated integration tests.

### 4. Stale Worktree & Remote Branch Cleanup (Owner Action)
- Desktop worktrees `wt-conduit`, `wt-tray`, and `wt-viewer` are clean (`0` uncommitted files); `wt-svf2-lite` has an untracked `migration.md` — inspect before removing.
- Enable GitHub **Settings → General → Automatically delete head branches** to prevent merged PR branches from accumulating.
