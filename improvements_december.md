# Improvements — December

## To-Do

### 1. Centralize Supabase Sync UI Command Descriptors (Command Pattern)
- **Problem:** Three UI surfaces (`src/ui/tray-adapter.js`, `src/ui/tagging-aux-bar.js`, `src/ui/supabase-sync.js`) each hardcode their own button labels, tooltips, and click bindings for the same Supabase sync actions (`From DB`, `To DB`, `DB Settings`), causing label drift and multi-file edits for simple renames.
- **Target design:**
  - Export a single canonical command descriptor map (e.g. `SUPABASE_SYNC_COMMANDS`) from `src/ui/supabase-sync.js` (or a shared command registry) defining `{ id, label, tooltip, run }` once per action.
  - Have the Ribbon (`src/ui/tray-adapter.js`), Sequence Tagging Bar (`src/ui/tagging-aux-bar.js`), and Supabase Settings Modal (`src/ui/supabase-sync.js`) all consume those descriptors directly.
  - Optionally propagate shared `busy`/disabled state across all 3 surfaces while a sync or push is in flight.
- **Done criteria:** Renaming a Supabase action label or tooltip requires editing 1 file only, and all 3 UI surfaces stay automatically in sync.
