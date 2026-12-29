# tray / supabase-tag-sync

Status: implemented (JS-first; Rust reconciler mirror deferred to `rust/tray-tagging-sync`)
Branch: `app/tray-supabase-sync`
Owner folders: `docs/specs/tray/supabase-tag-sync.md`, `docs/specs/tray/supabase-schema.sql`, `spec/vectors/tray/supabase-sync.json`, `packages/supabase-io/`, `src/tagging/tag-sync.js`, `src/ui/supabase-sync.js`, `src/ui/tagging-aux-bar.js`, `src/ui/tagging-panel.js`, `src/ui/lateral-dock.js`, `src/ui/tray-adapter.js`, `src/main.js`, `packages/routing-core/test/tag-sync.test.js`, `scripts/check-boundaries.py`, `package.json`, `.env.example`, `.gitignore`

## Goal

Connect the Cable Tray Viewer (`tray`) to a central **Supabase PostgreSQL engineering tag registry** (`public.tray_tag_registry`, scoped by `(project_code, unique_tag)`) following the AVEVA Engineering <-> AVEVA E3D ("Compare & Update") architecture. When the engineer clicks **From DB**, **every 3D element sharing a `UNIQUE TAG`** (`elementTag` / `componentId`) automatically receives its synchronized `Electrical` IFC properties (and **To DB** upserts the loaded model's `UNIQUE TAG` attributes back to Supabase):
- `SUB_TIPO` (`subTipo` -> `CCP_TRAY_SYSTEM.SubTipo`)
- `TENSION` (`tension` -> `CCP_TRAY_SYSTEM.Tension`)
- `ESC/ACC` (`escAcc` -> `CCP_TRAY_SYSTEM.EscAcc`)

All synchronized updates flow through the single source-of-truth state pipeline (`ctx.tagAssignments` + one atomic `undoStack` batch + `commitProjection()`) so `Ctrl+Z` undoes the batch in 1 step and **Export Tagged IFC** writes `SubTipo`, `Tension`, and `EscAcc` directly into the `.ifc` STEP file.

## Public interface

### Standalone I/O Plugin (`packages/supabase-io/src/index.js`, zero repo imports — Rule `T1`)
- `normalizeSupabaseConfig(raw) -> { valid: boolean, config?: { url: string, anonKey: string, projectCode: string }, error?: string }`
- `class SupabaseIoError extends Error { status: number, code: string, details?: string, partial?: { confirmedChunks: number, totalChunks: number, confirmedCount: number, totalCount: number } }`
- `createSupabaseRegistryClient(config, options?: { fetchImpl?: typeof fetch, tableName?: string, batchSize?: number, timeoutMs?: number })`
  - `testConnection(options?: { signal?: AbortSignal }) -> Promise<{ ok: boolean, latencyMs: number, status?: number, code?: string, error?: string }>`
  - `fetchByProject(projectCode?: string, options?: { tags?: string[], pageSize?: number, signal?: AbortSignal }) -> Promise<Array<{ uniqueTag: string, subTipo: string, tension: string, escAcc: string, updatedAt: string }>>`
  - `upsertRows(projectCode: string, rows: Array<{ uniqueTag: string, subTipo?: string, tension?: string, escAcc?: string, updatedBy?: string }>, options?: { signal?: AbortSignal, onChunk?: (progress) => void }) -> Promise<{ upsertedCount: number, confirmedChunks: number, totalChunks: number }>`

### Feedback & Operation Wrapper (`src/ui/supabase-sync.js`)
- Routes `From DB`, `To DB`, and `Test Connection` (from Ribbon, Aux Bar, or Settings modal) through a single `runSyncOperation` wrapper that:
  - Ignores duplicate clicks while busy without overwriting active progress.
  - Emits immediate progress via `reportStatus` and a compact bottom-right accessible live-region toast (`z-index: 280`, above viewer controls and open Settings modal; `pointer-events: none` except dismiss/cancel buttons; zero focus theft).
  - Auto-dismisses success/warning results after `3000 ms` and error results after `7000 ms` (with manual dismiss).
  - Distinguishes zero matches (`From DB · No matching tags`) from zero changes (`From DB · Already up to date`), counts elements on pull (`From DB · N element(s) updated`) and distinct tags on push (`To DB · N tag(s) saved`), and maps `busy`, `cancelled`, `offline`, `timeout`, `expired-session` (`401`), `access-denied` (`403`), `table-missing` (`404`), `unconfigured`, and `partial-write` explicitly without exposing raw responses or keys.

### Pure Domain Reconciler (`src/tagging/tag-sync.js`, zero DOM / Three.js / `fetch`)
- `normalizeUniqueTagKey(uniqueTag: string) -> string`
- `buildUniqueTagIndex(elements: Array<object>) -> Map<string, Array<object>>`
- `computeSyncPlan(elements: Array<object>, registryRows: Array<object>, options?: { conflictMode?: 'prefer-remote' | 'fill-empty', deriveEscAccWhenBlank?: boolean }) -> { updates: Array<SyncElementUpdate>, summary: SyncSummary }`
- `extractRegistryUpsertRows(elements: Array<object>) -> Array<{ uniqueTag: string, subTipo: string, tension: string, escAcc: string }>`

### Thin UI Coordinator & State Wiring (`src/ui/supabase-sync.js`, `src/ui/tagging-aux-bar.js`, `src/ui/tray-adapter.js`)
- `api.applySyncedElementProperties(updates, options?) -> { appliedCount: number }`
  - Applies synchronized `subTipo`, `tension`, and `escAcc` atomically across `ctx.tagAssignments`, preserving `elementTag`, `componentId`, `systemTag`, `sequenceNumber`, `plano`, `rev`, and `tipoMaterial`, and pushes a single `undoStack` entry (`type: 'supabase-sync'`).
- `initSupabaseSync(ctx, api) -> { isConfigured(), getConfig(), saveConfig(), clearConfig(), synchronize(options?), pushToRegistry(options?), openDialog() }`
- Ribbon `Tag -> Registry` commands:
  - `tray.sync-supabase` (`From DB`, keytip `TSY`)
  - `tray.supabase-push` (`To DB`, keytip `TSP`)
  - `tray.supabase-settings` (`DB Settings`, keytip `TSD`)
- Auxiliary Tagging Bar (`#tray-tagging-aux-bar`):
  - `From DB` and `To DB` quick action buttons (right-click opens `DB Settings`).

## Rules

- **R1 (Standalone Plugin Boundary — `D4` / `T1`):** `packages/supabase-io` imports nothing from `packages/*`, `apps/*`, `crates/*`, `bindings/*`, `src/*`, or `conduit-takeoff/*`. It uses native `fetch` (injectable via `fetchImpl`) against Supabase PostgREST (`/rest/v1/tray_tag_registry`).
- **R2 (Pure Domain Reconciler):** `src/tagging/tag-sync.js` contains zero DOM, browser storage, Three.js, or network calls. Given identical `(elements, registryRows, options)`, `computeSyncPlan` deterministically produces identical `{ updates, summary }`.
- **R3 (Many-Elements-to-One-Tag Fan-Out):** When `N >= 1` loaded elements across one or more models share the same normalized `UNIQUE TAG` (`normalizeUniqueTagKey` = `trim().toUpperCase()`), a single matching Supabase registry row fans out to **all `N` elements** in one atomic plan.
- **R4 (Untagged Isolation):** Elements with an empty `UNIQUE TAG` (`elementTag` / `componentId`) are counted in `summary.elementsScanned` (`untaggedElements`) and are never mutated by `computeSyncPlan` or exported by `extractRegistryUpsertRows`.
- **R5 (Conflict Modes):**
  - `'prefer-remote'` (default, AVEVA master DB authoritative): any non-empty remote `subTipo`, `tension`, or `escAcc` overwrites a differing local value; an empty remote field preserves the existing local value (unless `escAcc` is empty and derived by `R6`).
  - `'fill-empty'`: remote non-empty values populate blank local fields only; when both local and remote are non-empty and differ, the local value is preserved and `summary.skippedConflicts` increments once per element with at least one skipped field conflict.
- **R6 (`ESC/ACC` `.01.` / `.02.` Fallback):** When `deriveEscAccWhenBlank` is `true` (default), if the remote `escAcc` is blank AND the local `escAcc` is blank, `escAcc` automatically falls back to `deriveEscAccFromUniqueTag(uniqueTag)` (`.01.` -> `'Bandeja'`, `.02.` -> `'Accesorio'`). An explicit non-empty remote `escAcc` always takes precedence in `'prefer-remote'` mode.
- **R7 (Preservation of Non-Registry Fields):** Synchronizing `SUB_TIPO`, `TENSION`, and `ESC/ACC` never clears or alters an element's `UNIQUE TAG`, `SYSTEM TAG`, `PLANO`, `REV`, `TIPO DE MATERIAL`, or sequence counter.
- **R8 (Single Atomic Undo & Full Projection):** Applying `plan.updates` records at most one `undoStack` batch entry (`Ctrl+Z` restores every element's prior state in one step) and calls `commitProjection()` once so Properties Palette, Aux Bar, Find Tags, IndexedDB session autosave, Excel Schedule, and **Export Tagged IFC** (`CCP_TRAY_SYSTEM`) reflect the synchronized values immediately.
- **R9 (Chunked PostgREST Queries & Deduplicated Upsert):** `supabase-io` chunks tag-filtered `fetchByProject` requests into safe PostgREST batches (`batchSize`, default `200`) with double-quoted PostgREST `in.("...")` escaping, and `extractRegistryUpsertRows` deduplicates elements sharing the same `UNIQUE TAG` (preferring non-empty attribute values across peers) before `POST ?on_conflict=project_code,unique_tag`.
- **R10 (Public-Repo Hygiene — `D6`):** Zero real Supabase URLs, keys, or project credentials are stored in source files, specs, or test vectors. Configuration resolves from `import.meta.env.VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_SUPABASE_PROJECT` merged with optional browser-local runtime settings (`localStorage['covillaf:traySupabaseConfig']`).
- **R11 (Single Canonical Excel Export Pipeline):** Every Excel export entry point in Cable Tray Viewer (`Sequence Tag Bar -> Export Excel`, `Systems -> Export Excel`, Quick Access Toolbar `tray.export-mapping`, and `#btn-export-tags`) routes through one single source-of-truth exporter (`api.exportTrayScheduleExcel()`), emitting the canonical 2-worksheet `<ModelName>_Tags.xlsx` deliverable (`Bandejas` 11-column formatted takeoff schedule + `Detalle` BIM `IFC_GlobalId`/`Local_ID` audit sheet).
- **R12 (Clean `Tag` Ribbon Register — Supabase Primary):** The redundant `tray.link-excel` (`Link Excel`) command is removed from the `Tag` Ribbon tab so `Registry` (`From DB`, `To DB`, `DB Settings`) is the single authoritative register group on the `Tag` tab, while keeping `#btn-upload-excel` inside the docked `Schedules` drawer for optional offline spreadsheet QA.
- **R13 (`CCP_TRAY_SYSTEM` Properties Panel Presentation):** In the left Properties panel, the `CCP_TRAY_SYSTEM` engineering property group must always be **pinned at the top**, **expanded by default**, and rendered **without duplicate properties** (e.g. canonical `CCP_Tag_Unico` must not be duplicated alongside legacy `ElementTag` or repeated from native IFC property sets).

## Database DDL

The canonical PostgreSQL table, index, timestamp trigger, and Row-Level Security (RLS) policy template live in `docs/specs/tray/supabase-schema.sql`.

## Acceptance criteria

Golden vectors live in `spec/vectors/tray/supabase-sync.json` and cover:
1. **Shared `UNIQUE TAG` fan-out:** 3 elements across models sharing `CT01.01.05` all receive `{ subTipo: "ESCALERILLA", tension: "MT", escAcc: "Bandeja" }` in a single plan while preserving each element's existing `plano`, `rev`, `tipoMaterial`, and `systemTag`.
2. **Case-insensitive & trimmed tag join:** `" ct01.02.01 "` matches registry row `"CT01.02.01"`.
3. **`prefer-remote` conflict mode:** non-empty remote values overwrite differing local `subTipo`/`tension`, while blank remote `tension` leaves local `tension` untouched.
4. **`fill-empty` conflict mode:** fills blank local fields, preserves non-empty differing local fields, and increments `summary.skippedConflicts`.
5. **`deriveEscAccWhenBlank` fallback:** when remote `escAcc` is `""` and local `escAcc` is `""`, `.01.` derives `'Bandeja'` and `.02.` derives `'Accesorio'`; when remote `escAcc` is explicitly provided, remote wins.
6. **Unmatched & untagged handling:** model tags absent from Supabase appear sorted in `summary.unmatchedTags`; untagged elements produce zero updates; already-matching elements count in `summary.unchangedElements` without emitting redundant no-op updates.
7. **Outbound `extractRegistryUpsertRows` deduplication:** multiple 3D elements sharing `CT01.01.05` collapse into one clean outbound registry row combining non-empty `subTipo`, `tension`, and `escAcc`.

## Out of scope

- Realtime WebSocket subscriptions (`supabase_realtime`); synchronization is explicit and user-triggered ("Compare & Update") so model state never mutates unexpectedly mid-edit.
- Conduit Takeoff integration (`apps/conduit-takeoff` remains isolated per `R4`/`T3`).
- Rust mirror in `crates/tray-tagging` (deferred to follow-up `rust/tray-tagging-sync` using `spec/vectors/tray/supabase-sync.json`).

## Open questions / [UNVERIFIED] items

- None for v1. Production RLS policies in `docs/specs/tray/supabase-schema.sql` provide both an authenticated-user template and an internal-team anon-key project-scoped template so the owner can choose their security posture in Supabase Studio.

## Viewer recovery and write acknowledgement

- Match the bound source model and exact, case-sensitive IFC GlobalId. A generic IfcBuildingElementPart
  may lose its only tray marker when the original IFC is reopened. Probe its valid GlobalId on reads
  only. An exact registry match admits it to reconciliation. Never expand the upload set from a probe.
- Use CCP_Tag_Unico (elementTag) for visible tray identity. ComponentId remains independent legacy
  metadata. A cleared tag stays cleared. Check duplicates per IFC and confirm incoming tag changes.
- Count each changed GlobalId once. Report skipped conflicts, declined tags and missing registry rows.
  Reject stale reads after local changes, including while waiting for confirmation.
- Confirm a write chunk only after matching returned source, GlobalIds, versions, submitted values and
  count. Treat inconsistent responses as unknown outcomes and read again before retrying.
- The registry carries uniqueTag, subTipo, tension and escAcc. Preserve other IFC fields on pull.
