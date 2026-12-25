# Improvement Christmas

**Cable Tray Viewer · Reliability and family classification**
Design baseline  |  24 December 2026  |  main @ 5000776  |  local work on `app/tray-family-sync`

## What must be true

A user can clear a field, select another tray immediately, find every member of a PLANO, and classify similar trays without losing assignments. **A click must never edit the wrong tray. A tray without a Unique Tag can still belong to a PLANO and a SUB_TIPO.**

Start with selection correctness and protection against unintended edits. Then unify the property views and validate persistence. Finish by validating the family workflow on a representative IFC before enabling broad use.

### Current state

- **Local implementation** — Family tab, comparison of one or more examples, selection of matches, SUB_TIPO-only batch edits, and protection against accidental sequential retagging. See the [family specification](docs/specs/tray/family-sync.md) and [tests](packages/routing-core/test/tray-family.test.js).
- **Evidence** — 255 JavaScript tests, tray production build and architecture boundary check passed on the local branch. Isolated tests exercised real handlers with controlled events, records and delayed reads. These results establish specific failure mechanisms. They do not establish which one occurred in the user's model.
- **Open** — The nine findings below need fixes or verification. No live IFC session has established geometry deletion, an engine crash or a permanently hung worker. The local feature is not a release sign-off.

## 1. Defects and repair targets

P0 protects selection and data integrity. P1 restores consistent lookup and display. A reproduced test refers to an isolated JavaScript test unless otherwise stated.

| ID | Priority and evidence | Failure mechanism | Required change and proof |
|---|---|---|---|
| BUG-01 | P0 · reproduced | [Overlay guards](src/ui/viewer-chrome.js) disable picking on press. Release outside the sidebar can bypass restoration. | Centralize the picking policy. Drag out of Properties, release over the canvas, then select a tray with the next click. Keep measurement and section tools in control. |
| BUG-02 | P0 · reproduced with Highlight Tagged on | [Tagged color refresh](src/ui/appearance.js) sets a shared programmatic flag. [Selection](src/ui/selection.js) drops genuine events during the refresh. | Separate style work from selection commands. A click during slow, failed or overlapping refreshes must reach Properties exactly once. |
| BUG-03 | P0 · reproduced | A slower identity, orbit or property read for A can finish after B and overwrite B's state. | Version all selection work, including the final DOM write. After A then B, only B can populate Properties or receive an edit. |
| BUG-04 | P1 · code review | [Properties](src/ui/properties-panel.js) falls back to saved System Tag or derived ESC/ACC when the user explicitly clears a field. | Distinguish absent, intentionally empty and populated. Show the same result in single and combined views after deselection, undo and reload. |
| BUG-05 | P0 · incorrect edit payload reproduced | [Multi-edit](src/ui/lateral-dock.js) reads the first tray's Unique Tag and supplies it to every target when only System Tag changes. | Patch each target individually. Clearing System Tag on A, B and an untagged tray must preserve their three original Unique Tag states in any order. |
| BUG-06 | P0 · reproduced | [Tag search and tree](src/tagging/tag-search.js) exclude `delete: true` records even when [effective records](src/ui/tagging-panel.js) retain PLANO. | Interpret removal as a tag operation. Keep independent properties searchable. The dropdown, results, tree and selected IDs must agree. |
| BUG-07 | P0 · reproduced | Late reads refill `multiSelectionElements` after clear. The selection getter reconstructs a group from outdated details. | A clear advances the version. Empty selection is authoritative. After late completion the viewport, selection getter, Properties and tree stay empty. |
| BUG-08 | P1 · code review, runtime verification pending | [Find Items overlay](src/ui/viewer-chrome.js) omits all fields on tag removal. The [property index](packages/viewer-core/src/model-property-index.js) can retain outdated values. | Refresh affected index records on every write path, including removal of the last pending value. Compare Find Items, Select Same and TAG Finder after each transition. |
| BUG-09 | P0 · overwrite risk in code | [System and batch assignment](src/ui/tagging-panel.js) can replace a pending record with an identity missing edited properties. | Route every writer through per-element patches. Test pending P2 over saved P1, retag, undo, redo and export. P2 must survive. |

**Diagnostic control.** Two trays remained in P1 after 100 pure selection cycles. Clearing one saved Unique Tag reduced the P1 result to one. Clearing both reduced it to zero while both effective records still contained P1. Separately, a delayed selection restored two IDs to the getter after clear. Reproduce both paths independently before attributing a missing highlight to data loss.

## 2. Target architecture

Follow [ARCHITECTURE.md](ARCHITECTURE.md). The current tray entry point is [src/main.js](src/main.js). Keep it as composition code. Introduce small tray-side modules behind existing APIs and migrate callers incrementally. The names below describe proposed responsibilities, not existing exports.

```mermaid
flowchart TD
  Tools[Sidebar, ribbon, ruler and section] --> Policy[Picking policy]
  Policy --> Viewer[Viewer-core adapter]
  Viewer -->|User picks| Selection[Selection controller]
  Finder[TAG Finder and Find Items] -->|Explicit selection commands| Selection
  Family[Family comparison] -->|Select preview| Selection
  Selection -->|Exact IDs and revision| Details[Identity and property reads]
  Details -->|Current revision only| UI[Properties and selection indicators]
  Selection -->|Captured targets| Commands[Edit commands]
  Family -->|Reviewed SUB_TIPO patch| Commands
  Commands --> Store[Annotation store and undo history]
  IFC[Loaded IFC values] --> Store
  Store -->|Effective records| Finder
  Store -->|Effective records| Family
  Store --> UI
  Store -->|Changed IDs| Styles[Tag colors and labels]
  Styles -->|Style only| Viewer
  Store --> Persist[Session and IFC export adapters]
  Index[Indexed IFC properties] --> Family
  Index --> Finder
```

| Owner | Authoritative state or contract | Existing integration points |
|---|---|---|
| Viewer adapter and picking policy | Pointer ownership, active tools, model visibility, hit testing and style channels | [viewer-chrome](src/ui/viewer-chrome.js), [appearance](src/ui/appearance.js), [viewer-core](packages/viewer-core/src/engine.js) |
| Selection controller | Ordered element keys, membership, source and monotonic selection revision | [selection](src/ui/selection.js), [properties](src/ui/properties-panel.js), [TAG Finder](src/ui/tag-finder-panel.js) |
| Annotation store | Loaded values, pending per-field changes, effective record, data revision and reversible transactions | [tagging panel](src/ui/tagging-panel.js), [auxiliary bar](src/ui/tagging-aux-bar.js), [system manager](src/ui/system-manager.js) |
| Query and family tools | Derived matches, reference examples, filters and immutable preview | [family filter](src/tagging/family-filter.js), [family panel](src/ui/family-panel.js), [IFC metadata extraction](packages/viewer-core/src/navisworks-query.js) |
| Persistence adapters | Versioned session data and IFC read/write results per model | [autosave](src/ui/session-autosave.js), [unified export](src/ui/unified-export.js), [IFC tag exporter](src/ifc/ifc-tag-exporter.js) |

Keep DOM events, rendering and async orchestration in the UI or viewer adapter. Preserve the existing dependency direction. Shared viewer code receives generic records and events, never tray rules. Do not modify That Open libraries or introduce a tray-to-conduit dependency. Keep domain rules portable to the planned tray-tagging and ifc-io cores. Any shared package change needs its own scoped implementation spec.

### 2.1 Picking and selection

1. **Compute permission in one place.** Use active tool state and the set of overlay-owned pointer IDs. Track release and cancellation in window capture, plus lost capture, blur and teardown. Release only the relevant pointer. Recompute permission after the gesture so its release cannot select through an overlay. Remove competing ribbon timers. Never force selection on while a tool owns the pointer.
2. **Normalize identity.** Resolve model UUID aliases to the canonical loaded model ID. Use the pair `(modelId, localId)` throughout. Reject missing models and invalid IDs. Two models may both have element 42. Use a model generation to reject reads from an unloaded instance.
3. **Commit intent first.** Replace, add, toggle and clear produce one immutable snapshot with a new revision. A replacement can cause a library clear followed by highlight. Treat those as one command, retaining its origin. Retire the shared `pendingSelectionSource` and global `isProgrammaticSelect` gate as callers migrate.
4. **Guard every asynchronous result.** Check revision and model generation before writing identity, orbit target, routing state, palette, tree, labels or Click-to-Tag. Stage property data before rendering. A stale callback cannot clear newer loading state. A failed identity read leaves the actual selected IDs intact and displays a retryable error.
5. **Clear is final.** Reset primary, ordered IDs, multi-selection index, tray details, routing and pending orbit state. Never repopulate membership from cached details. On unload, invalidate outstanding work and remove that model's keys.
6. **Keep style work separate.** Refresh tagged colors and floating labels once per change batch. Coalesce obsolete refreshes and handle failed jobs. Only a genuine single viewport pick may invoke Click-to-Tag. Finder, Family, undo, redo, Excel and style events cannot assign tags.

### 2.2 Property transactions

Use the loaded record as the baseline and a sparse patch for each key. An omitted field means preserve. An empty string means clear. A nonempty value means replace. `<Varies>` is presentation text only. Derive defaults only for fields without an explicit decision. Preserve an intentional clear through session restore and IFC round-trip where the format supports it.

| Command | Fields allowed to change | Required behavior |
|---|---|---|
| Clear Unique Tag | Unique Tag, component identifier and explicitly owned tag metadata | Recommended default is to preserve independent System Tag and manual ESC/ACC. Confirm the dependency rules below before changing legacy export behavior. |
| Clear or change System Tag | System Tag only | Preserve each target's own Unique Tag, including absence. Never copy the primary element's identifiers. |
| Edit PLANO, REV, SUB_TIPO, ESC/ACC, TENSION or material | Only the fields submitted | Do not synthesize identifiers or restore unrelated cleared values. |
| Sequential tagging | New identifiers and sequence metadata on eligible trays | Skip assigned elements, preserve independent fields, consume numbers only for new assignments. |
| Family sync | SUB_TIPO only | Skip unchanged rows, preserve cleared values and pending tag removal. One undo restores the entire batch. |

Capture target keys and a revision when editing starts. Reject stale targets before Apply. Resolve all before/after records and validate the entire batch before writing. Commit once, store inverse patches including field absence, advance the revision and publish changed keys. Undo and redo use the same publication path. A no-op must not consume an undo entry or sequence number.

Use one effective-record reader for Properties, tree, dropdowns, TAG Finder, family comparison, classification counts and the viewer property overlay. Keep a separate predicate for workflows requiring a Unique Tag, such as the tagged-only register. Remove the blanket deletion check from property search only after the record adapter interprets legacy deletion flags. A removed tag cannot reappear through native IFC fallback.

### 2.3 Query consistency and persistence

- On apply, clear, import, external sync, undo, redo, restore and model unload, invalidate affected query records. Rebuild the overlay from live effective fields, including explicit clears. If the last pending edit disappears, restore the baseline or clear the stale overlay. Never erase unrelated native property sets.
- Use the same normalized equality and active filter scope in tree, flat search, counts and selection. Distinguish a missing assignment from a hidden model, an active text filter or a failed highlight. A display limit must never truncate group selection.
- Read legacy `delete: true` as a pending tag removal while keeping retained annotations. Keep that translation at the storage boundary. Preserve prior sessions and provide a reversible migration before changing serialized data.
- Export a copy from one resolved revision. Await pending palette edits. Cover new properties on an element with pending tag removal, including a property that had no previous IFC property ID. Verify unaffected geometry, identifiers and relationships after reimport. Report skipped records and retain their pending changes.
- Test the actual configured export backend and any enabled alternative. Compare results for the same vectors. In-memory success alone does not establish IFC persistence.

## 3. User workflows

### Already tagged

Click-to-Tag and Tag Sel must protect existing assignments. Show **Already tagged · PT1.01.025** inline for three seconds, without a modal or focus change. Keep selection and sequence unchanged. A newer message must survive an older timeout. For mixed selections show **12 tagged · 5 skipped**. An explicit edit in Properties remains available. Preserve the separate confirmation for intentional batch replacement.

### Discover a family and synchronize SUB_TIPO

**SUB_TIPO is the user-entered family label.** IFC family and type are evidence for grouping. Different exporters may encode the distinguishing value in different places. Do not hard-code a property name as the universal answer.

1. Select one or more known examples and open **TAG Finder → Family → Use selection**. Require one IFC class for this version. Compare fittings separately from segments. Include untagged records and visible indexed models. Make the active model scope explicit.
2. Inspect native IFC family and type, names from IsTypedBy or ObjectType, property sets, declared width, height and diameter, plus live annotations. Distinguish measured properties from bounding-box estimates. Avoid instance IDs, GlobalId, Unique Tag, coordinates, length and guessed dimensions as automatic family criteria.
3. Compare populated values shared by every reference. Normalize case and whitespace, and compare dimensions in consistent units. Show mixed values separately. Count each shared value across the same IFC class. A property present on every object gives little discrimination. A rare value is useful evidence only if it describes a repeatable feature.
4. Preselect meaningful shared family and type values when available. Let the user check additional properties. Combine checked properties with AND. Never select the whole class silently if no criterion is usable. Show each criterion's count, the intersection count and current SUB_TIPO distribution including unassigned trays.
5. **Select matches** replaces viewport selection without tagging. Require the preview and actual selection to agree by exact model and element keys. Reject incomplete indexing, missing references and changed membership or values. Revalidate the preview against model and data revisions before writing. Keep the family reference stable when selecting the matches.
6. Enter a nonempty SUB_TIPO and show the number of actual changes. **Sync SUB_TIPO** applies only to the reviewed group in a single transaction. Make clearing a separate explicit property edit. Refresh all consumers and support Ctrl+Z and redo.

**Example, not a model measurement.** Two sample fittings share a manufacturer type and a 90° angle but differ in width and PLANO. Of 80 fittings, 25 share the type, 30 share the angle and 12 share both. Select those 12. If four already have the requested SUB_TIPO, change eight. Preserve the 12 original identifiers and PLANO assignments.

## 4. Implementation sequence

| Stage | Work and dependencies | Exit criterion |
|---|---|---|
| 0 · Capture | Add deterministic vectors and failing tests before fixes. Record front-end version, backend, active tools, Highlight Tagged and Hide Tagged states, visible models and active filters. | Reproduce BUG-01/02/03/05/06/07 independently. Record remaining hypotheses as unverified. |
| 1 · Selection | Fix BUG-01/02/03/07 through the picking policy, command origin, authoritative snapshot and stale-read guards. | Rapid picks, clears, overlay releases and failed reads cannot redirect an edit. |
| 2 · Edit safety | Fix BUG-04/05/09 through sparse patches and reversible batches. Check Properties, batch, auxiliary bar, system manager, imported changes and sync writers. | Only intended fields differ. Undo and redo restore exact per-element values. |
| 3 · PLANO and persistence | Fix BUG-06/08 using the effective reader, query invalidation and export/session adapters. Depends on stage 2. | Finder, tree, property index and reopened IFC agree for the same scope. |
| 4 · Feature integration | Rebase the local sequential-tag protection and family workflow on stages 1–3. Validate representative tray and fitting families. | Preview, selected keys and final change set agree. No accidental retagging. |
| 5 · Release | Run the matrix below, inspect a real model with the user workflow, review independent diffs and document outcomes. | Close findings only with evidence. Keep release blocked for wrong-target edits or data loss. |

For each implementation slice, list owned files, add acceptance vectors before implementation, test the existing failure, then land the smallest fix. Keep changes to shared viewer infrastructure separate from tray UI work. Preserve the local family work during integration.

## 5. Acceptance and regression matrix

Use two model fixtures with overlapping local IDs, saved and pending annotations, missing properties, a fitting and a segment. Use controllable deferred promises for timing tests. Compare exact key sets and before/after records, not just totals.

| Test | Procedure | Expected evidence |
|---|---|---|
| S1 · BUG-01 | Press in Properties, release over canvas. Repeat with cancel, lost capture, blur, ribbon and multiple pointers. | No click-through. Next normal click works. Ruler and section restrictions still hold. |
| S2 · BUG-02 | Pause, reject and overlap tag-color refreshes. Pick B with Highlight Tagged both on and off. | B is selected once. No lost input or background retag. |
| S3 · BUG-03 | Start A then B, resolve B first. Repeat with delayed property data, orbit work and an unloaded model. | Every consumer shows B. Editing affects B alone. |
| S4 · BUG-07 | Select A+B, clear before reads return and complete the old reads. Repeat 100 times. | Empty keys, details and checkboxes. A later PLANO command starts from empty. |
| E1 · BUG-04 | Clear each editable field individually on saved and pending trays. Deselect, reselect, undo and redo. | Explicit blanks persist. Other fields match their snapshots. |
| E2 · BUG-05 | Change only System Tag on A, B and a blank Unique Tag. Reverse order and repeat. | Unique Tags remain A, B and blank. No accidental deletion or duplication. |
| E3 · BUG-09 | Stage P2 over P1, then assign through each allowed system or batch workflow. | P2 remains effective. Undo of the assignment preserves P2. |
| P1 · BUG-06 | Give 100 trays PLANO A. Run 100 selection cycles. Clear 20 Unique Tags and 30 System Tags. | All 100 remain searchable by A. The same 100 keys are selected. |
| P2 · BUG-06/08 | Move 10 of the 100 to B. Clear PLANO on five remaining A trays. Undo twice, redo, restore session and reimport exported copy. | A/B/unassigned totals are 85/10/5, then 90/10/0, then 100/0/0. Redo restores 85/10/5. Compare all query surfaces. |
| P3 · BUG-08 | Test hidden models, isolation, existing queries, duplicate local IDs and a group over 200 items. | Counts explain the active scope. No wrong-model edits or truncation. |
| T1 · Tag protection | Click a tagged tray. Tag a mixed selection, then an entirely tagged selection. | Inline warning, no overwritten tags, one sequence increment per newly assigned tray. |
| F1 · Family identification | Compare same-class examples with shared type and varying widths, PLANO and SUB_TIPO. Include an untagged tray and a fitting of another class. | Shared and differing properties are accurate. Only matching keys in scope are selected. |
| F2 · Family safety | Change selection, unload a model or edit a matching field between preview and sync. Test zero matches and incomplete indexing. | No stale or partial write. Recompute and review before retrying. |
| F3 · Family persistence | Sync eight of 12, including an element pending tag removal. Undo, redo, save session and export/reload. | Exactly eight SUB_TIPO differences, no changed unrelated fields, no tag resurrection. |
| X1 · Failure handling | Reject a property read, fail an export and simulate a missing target during validation. | Input remains usable. No silent data loss, partial batch or false success. |

### Verification and diagnostics

- Add tray vectors under [spec/vectors/tray](spec/vectors/tray) and focused tests under [packages/routing-core/test](packages/routing-core/test). Test shared viewer behavior in [packages/viewer-core/test](packages/viewer-core/test). Include the existing family and tag-search suites.
- Run `npm test`, `npm run build:tray` and `py -3.11 scripts/check-boundaries.py`. Follow [AGENTS.md](AGENTS.md) for full affected builds, Rust formatting, lint, workspace tests, binding builds and CI before release. Record unavailable toolchains and untested backends explicitly.
- For runtime evidence, use a disposable IFC copy with known assignments. Log command source, revision, pointer/tool owner, selected IDs, query counts, stale completions and export skips in opt-in diagnostics. Avoid recording project metadata or property text by default. Capture timestamps and the first divergent stage.
- Distinguish failures in this order. Check effective PLANO, then membership in filtered results, requested IDs, actual highlighter IDs, selection snapshot and finally rendered Properties. The first disagreement identifies the layer to repair.
- Compare selection latency and index refresh cost on a representative large model before and after changes. Avoid full re-indexing on ordinary viewport clicks. Keep the original IFC and session backup until round-trip checks pass.

## 6. Decisions and remaining evidence

**Confirmed requirements.** SUB_TIPO is the only family sync output. All unrelated values must survive. Existing sequential tags receive a concise warning. PLANO membership is independent of Unique Tag assignment and selection state.

**Proposed defaults requiring model validation.** Use visible indexed models of one IFC class for discovery. Start with shared family and type when informative. Compare actual project examples to determine which native properties best identify each tray family. If a model mixes several IFC classes for one family, review separate previews before expanding scope.

**Open dependency decision.** The current Unique Tag removal path also clears System Tag, sequence and ESC/ACC. Establish which fields are derived versus manually maintained. Until provenance is known, preserve independent user values and avoid extending destructive behavior. Verify how each exporter encodes empty versus absent fields before promising persistence across third-party IFC tools.

**Completion record.** For each issue record the fixture, reproduction result before and after, test name, commit, backend, model scope and remaining limitations. The local JavaScript test count is a baseline. Live selection and IFC round-trip evidence are still required.


## 7. Implementation checkpoint · local branch app/tray-family-sync

This checkpoint updates the baseline in section 1. The changes are local and have not been released.

| Area | Implemented and checked | Still to verify |
|---|---|---|
| BUG-01/02 | [Pointer policy](src/ui/picking-policy.js) restores picking outside overlays and respects active tools. [Appearance](src/ui/appearance.js) no longer blocks selection during tag-color refresh. Controlled release and delayed refresh tests pass. | Physical mouse gestures, touch, section dragging and Hide Tagged with a production model. |
| BUG-03/07 | [Selection](src/ui/selection.js) versions reads and keeps one membership map. [Properties](src/ui/properties-panel.js) invalidates stale renders. Reversed read order and clear during a pending group read pass. | Browser timing, model unload during navigation, orbit behavior and Excel integration. |
| BUG-04/05/09 | [Per-element patches](src/tagging/property-patch.js) preserve unrelated fields. The palette binds to its displayed targets. System assignment, batch replacement and sequence regeneration carry custom properties forward. | Exercise each menu path on saved and pending records in both selection orders. |
| BUG-06/08 | Search and grouping keep retained PLANO and SUB_TIPO. Assignment writes notify the viewer property index once per synchronous batch. | Compare actual Find Items, Select Same and TAG Finder in a federated model. Measure full overlay refresh cost. |
| IFC and session | The JS exporter accepts independent field clears and can add missing custom properties during tag removal. The 100-tray fixture retained 100 A memberships after 20 Unique Tag and 30 System Tag clears, then returned 85 A, 10 B and five unassigned after restore and reimport. | Validate an actual project IFC and a third-party reader. The fixture exercises the JavaScript exporter only. |

**Working decision.** In Properties, clearing Unique Tag preserves System Tag and ESC/ACC. Explicit unassignment removes the assignment as a separate action. Confirm this distinction with real data. Family sync still writes only SUB_TIPO.

**Evidence.** [Nine regression tests](packages/routing-core/test/christmas-reliability.test.js) and [test vectors](spec/vectors/tray/christmas-reliability.json). The full JavaScript run passed 264 tests. The tray production build, Python 3.11 boundary check and Git whitespace check passed. Cargo was unavailable and the optional tray WASM binding was absent. There is no live IFC or CI sign-off.
