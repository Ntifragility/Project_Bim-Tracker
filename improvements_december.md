# Improvements — December

## To-Do

### 1. Centralize Supabase Sync UI Command Descriptors (Command Pattern)
- **Problem:** Three UI surfaces (`src/ui/tray-adapter.js`, `src/ui/tagging-aux-bar.js`, `src/ui/supabase-sync.js`) each hardcode their own button labels, tooltips, and click bindings for the same Supabase sync actions (`From DB`, `To DB`, `DB Settings`), causing label drift and multi-file edits for simple renames.
- **Target design:**
  - Export a single canonical command descriptor map (e.g. `SUPABASE_SYNC_COMMANDS`) from `src/ui/supabase-sync.js` (or a shared command registry) defining `{ id, label, tooltip, run }` once per action.
  - Have the Ribbon (`src/ui/tray-adapter.js`), Sequence Tagging Bar (`src/ui/tagging-aux-bar.js`), and Supabase Settings Modal (`src/ui/supabase-sync.js`) all consume those descriptors directly.
  - Optionally propagate shared `busy`/disabled state across all 3 surfaces while a sync or push is in flight.
- **Done criteria:** Renaming a Supabase action label or tooltip requires editing 1 file only, and all 3 UI surfaces stay automatically in sync.

### 2. Evaluate Consolidating the Two IFC → `.frag` Compilers
- **Current state:** The repo currently maintains two separate IFC → `.frag` converters:
  1. `scripts/convert-ifc-to-frag.mjs` (Node.js + `web-ifc` WASM): older local dev-server helper invoked by `packages/viewer-core/src/vite-plugin.js` (`/covillaf/convert-frag/*`) to produce a single `.frag` file. Requires Node.js and still hits WASM's ~2–4 GB heap ceiling.
  2. `tools/ifc2frag-cpp/` (`tools/ifc2frag-cpp/build/ifc2frag.exe`, native 64-bit C++): standalone Windows desktop compiler with no Node.js dependency, no WASM RAM cap, and `.fragbundle` spatial/category chunking (`--split-by-storey` / `--split-by-category`) for 60 FPS streaming.
- **Decision to revisit:** Check whether it is worth keeping both or retiring `scripts/convert-ifc-to-frag.mjs` (e.g., having `vite-plugin.js` shell out to `ifc2frag.exe` when present or relying strictly on in-browser `< 200 MB` + `ifc2frag.exe` `>= 200 MB`) to reduce maintenance and parity drift.
