# Antigravity QA · Round 4 — BIM Tracker Cable Tray Viewer

**Release gate** — Run 3A first, then 3B and 3C. Run the full 15-case matrix afterward. Treat every earlier result as a baseline. Any wrong-target write, ghost selection or lost property blocks release.

**Assignment** — Test the current local changes, reproduce any remaining bugs, and return a report with evidence. Keep the implementation unchanged. Prioritize wrong-target edits, missing trays in PLANO results and unintended property changes. Run the actual browser workflow even if every automated test passes.

## 1. Test the right build

- Windows project folder — `C:\Users\Marco Villafuerte\Desktop\Project_Bim_Tracker`
- Expected branch — `app/tray-tag-integrity` based on `05f2e5f`. **The implementation includes uncommitted and untracked files.** A clean GitHub clone or checkout of main does not contain this work. If testing elsewhere, obtain a full working-tree snapshot including new source files, specs and tests. Exclude credentials.
- Use the tray web app from source. No DLL required. Do not pull, reset, clean, stash, commit or push. Record any differences from this baseline.
- Use an isolated browser profile and disposable IFC copies. Allow local IndexedDB session storage. Keep external services disconnected except for the authorized staging checks in DB1–DB2. Do not overwrite original models, credentials or existing user sessions.
- Read `docs/specs/tray/tag-integrity.md`, `Improvement Christmas.md`, `docs/specs/tray/christmas-reliability.md` and `docs/specs/tray/family-sync.md`. Put the report and evidence outside the working tree. If a dependency, browser, model or tool is missing, record the blocked cases and continue independent checks.

## 2. Automated checks and launch

Run in PowerShell. Capture each exit code and the first useful error, including pre-existing failures. Use installed dependencies. If absent, install from the lockfile in a disposable working copy.

```powershell
Set-Location -LiteralPath 'C:\Users\Marco Villafuerte\Desktop\Project_Bim_Tracker'
git status -sb
git rev-parse HEAD
node --version
npm --version
node --test --test-force-exit packages/routing-core/test/tag-integrity.test.js packages/routing-core/test/selection-concurrency.test.js packages/routing-core/test/christmas-reliability.test.js packages/routing-core/test/tray-family.test.js packages/routing-core/test/tag-finder-context-menu.test.js
npm test
py -3.11 scripts/check-boundaries.py
git diff --check
$qaBuild = Join-Path $env:TEMP ('tray-qa-' + [guid]::NewGuid())
npm run build:tray -- --outDir "$qaBuild"
```

The previous local run passed 278 JavaScript tests, the tray production build and the boundary check. Cargo and the optional tray WASM binding were unavailable. Record the actual backend and any warnings. Do not infer browser results from the Node suite.

Start the tray server from the project root in a separate terminal. Use the installed Vite binary to avoid rebuilding unrelated WASM assets.

```powershell
.\node_modules\.bin\vite.cmd --host 127.0.0.1 --port 5178 --strictPort
```

Open [the local tray viewer](http://127.0.0.1:5178/) in a WebGL-capable browser. If the port is occupied, choose another unused port and record it. Stop only the server you started. Capture browser version, GPU/WebGL status, console errors, failed network requests and model load time. Keep secrets and customer-identifying data out of evidence.

## 2A. Run the Chrome regression script

With Vite still running, use a second PowerShell terminal in the project root. Chrome must be installed. The following installs the same Playwright driver used in the local run into a fresh temporary folder. Skip installation if `playwright-core` is already available to Node.

```powershell
Set-Location -LiteralPath 'C:\Users\Marco Villafuerte\Desktop\Project_Bim_Tracker'
$qaTools = Join-Path $env:TEMP ('tray-browser-qa-' + [guid]::NewGuid())
npm install --prefix "$qaTools" --ignore-scripts --no-audit --no-fund playwright-core@1.66.1
if ($LASTEXITCODE -ne 0) { throw 'Browser driver installation failed' }
$env:NODE_PATH = Join-Path $qaTools 'node_modules'
$env:TRAY_PORT = '5178'
node scripts/tray-selection-qa.mjs
$LASTEXITCODE
```

Set `TRAY_PORT` to the server's actual port. Save the log and exit code. The script creates two synthetic models from the survey fixture, runs in its own headless Chrome session and closes that session. It also creates a 100-tray cohort for same-profile IndexedDB recovery. It checks first Escape, delayed pick cancellation, redo protection, pending Family Sync, 100 clear cycles, edits, navigation, tag restoration, export counts and canvas clicks. It also checks duplicate rejection and Locate after reload. A zero exit code covers only its assertions. Continue in a separate visible Chrome session with independent fixtures. If Chrome automation is blocked, record the reason and proceed with manual tests.

## 3. Prepare fixtures

Use a representative cable-tray IFC with segments, fittings, several shared types and a mix of saved and untagged elements. Include two models with overlapping local IDs if available. The repository's survey box is only a startup smoke test. If no suitable project model is available, use a generated disposable IFC for applicable cases and explicitly mark real-model testing blocked.

Record the starting values for each sample using model plus local ID, and GlobalId across reloads. Include Unique Tag, System Tag, PLANO, REV, SUB_TIPO, ESC/ACC, TENSION and material. Keep a copy of the baseline outside the app. Compare membership by **exact identities**, since a correct count can hide the wrong selection.

Start with Click-to-Tag, Highlight Tagged, Hide Tagged, isolation, ruler and section tools off. Clear search text and dropdown filters. Enable each setting separately when requested. Reset to the original fixture between independent cases.

## 3A. Round 4 release checks — tag integrity, export and keyboard

Use a disposable copy of `Desktop/P22114 - AREA HUMEDA (INGENIERIA)_edited.ifc` for real-model checks if available. Keep it local. Use separately prepared synthetic fixtures for deliberate collisions and all database tests. Record evidence per ID. Never carry over a prior PASS.

| ID | Action and acceptance criteria |
|---|---|
| K1 | In visible Chrome, physically type an email using the affected keyboard layout and AltGr combination. Continue typing, backspace and tab to password. Repeat in Properties and filters. No swallowed characters or KeyTips. Verify Alt and Escape still work outside editors. Record layout. Automated events alone leave physical testing BLOCKED. |
| U1 | Give tray A the tag QA-01. On B in the same IFC try QA-01 and a padded lowercase variant through Properties and manual tagging. Try a shared tag on a multi-selection. Reject the entire conflicting edit without changing other fields, sequence or undo history. Reapplying A’s own tag and sharing System Tag remain legal. |
| U2 | Exercise Click-to-Tag, sequential and batch tagging, system rename and regeneration against occupied IDs. Require unique results or atomic rejection. Clear a tag, reuse it, then undo and redo. Check saved versus pending ownership after reload. |
| V1 | Open a copy with a pre-existing duplicate. Validate Tags and attempt unified export independently. Both must show a visible report with the tag and each model/local ID. Export must produce no file. Use Locate on each entry to verify selection, zoom and Properties. Clear or retag one, revalidate, then export and reopen in a clean profile. Verify correction by GlobalId. Repeat with the real model and record its actual findings. |
| V2 | With a disposable local spreadsheet and system-tag column selected, test duplicate and blank Excel rows. Require correct row numbers and a visible error. Remove the cause and confirm the report clears. Distinguish warnings from blocking errors. |
| X2 | Export one IFC containing both tagged and blank UNIQUE TAGs, then an entirely untagged IFC with a PLANO edit. Include a previously saved tag cleared in Properties. Reopen each download without session restore. Blank tags stay blank, unaffected System Tag, PLANO, REV and SUB_TIPO survive. Blank tags alone never block unified IFC export. |
| M1 | Load two IFCs sharing a local ID and a normalized UNIQUE TAG. Each independently valid IFC must remain exportable. Verify Locate distinguishes models. A shared registry must reject ambiguous sync in both directions. |

### Live Supabase checks

Only use an explicitly authorized, disposable staging project with synthetic tags and a dedicated account. Verify destination before either operation. Never use production, expose credentials, approve unrelated deletions or change policies. If unavailable, mark live checks BLOCKED and continue offline. Report mocked results separately.

- **DB1** — With one unique tag, push known SUB_TIPO, TENSION and ESC/ACC values. Verify the exact staging row. Change the synthetic baseline, pull and verify only the intended tray changes. Check undo and success feedback.
- **DB2** — Repeat both directions with a legacy duplicate and the M1 pair. Require visible rejection, no registry data request or deletion, no merged row and no local change. Compare before/after snapshots and sanitized network evidence. Resolve the collision and retry. Restore only authorized disposable test data.

## 3B. Previous priority regressions

Start with a fresh visible Chrome profile. Run every case again. A previous PASS or a scripted result alone cannot establish an interactive PASS. Capture model ID, local ID, GlobalId, console errors and before/after values.

1. **S4 · First Escape** — Before touching Batch Preview or Tag Validation, start a delayed viewport pick with focus on the canvas. Press physical Escape once before it resolves. Wait for all reads to finish. Verify empty selection, highlights, palette and checked rows. Repeat with a pending group selection and after opening and closing both panels. Record attempts and late reappearances. Separately confirm that a visible overlay or focused editor retains its normal Escape priority.
2. **T1 · Redo** — Enable Click-to-Tag. Clear a Unique Tag in Properties, undo and redo. The first viewport click must show “Tag cleared” and leave the tag blank and sequence unchanged. A deliberate second click should tag once. Repeat using Unassign. Test undo alone separately for the restored-tag warning.
3. **T1 · Missing System Tag** — Leave a REV-only edit pending on another untagged tray while doing step 2. Verify no exception, correct system members, unchanged REV and continued click selection.
4. **S3 · Family Sync** — Select matches, type a new SUB_TIPO, then start a delayed replacement selection. Attempt Sync before it settles. Neither group may change. Reselect matches and sync deliberately. Only the intended SUB_TIPO values may change. Check undo and redo.
5. **P2 · Session** — Follow P1 and P2 below. Wait for autosave and verify the IndexedDB entry. Reload the same origin and profile, reopening the same IFC if needed. Compare all 100 identities individually against the expected 85 A, 10 B and 5 blank. Keep the fresh-profile X1 export test separate.

## 3C. Original regression scenarios

Recreate the original two models if available. Otherwise build two disposable tray IFCs with distinct GlobalIds, overlapping local ID 100, at least five selectable trays in total, and a mix of tagged and untagged trays. Record the real runtime IDs. Use a fresh session for export isolation. Repeat export after S3 to check for unintended pending records.

| Priority | Original failure | Independent retest and required evidence |
|---|---|---|
| P0 · S3 | Two replacement picks merged and wrote REV-B to both models. | Fire A:100 then B:100 without awaiting A. Repeat in reverse, with different IDs, and within one model. Include a short delay so A has already begun highlighting. Also click rapidly on the actual canvas. After settling, compare the highlighter, selection getter and displayed model. Edit REV through Properties. Only the final target may change. Inspect both pending records and the exported IFC. |
| P0 · S3 edit guard | A stale palette could edit unintended targets. | While a replacement is pending, press Enter or Apply on the previous palette. Confirm neither model receives the attempted value. Repeat with Family Sync. Once the new palette is ready, verify a normal edit succeeds. Ctrl+click must still add and remove intended elements. |
| P0 · S4 | Five ghost items survived a clear. | Run 100 concurrent group-of-five and clear pairs, first back-to-back, then with a short delay before clear. Check every cycle after completion and again after reads settle. Require zero IDs in the highlighter and getter, no primary element, empty Properties and no checked rows. Repeat with Escape during a slow pick. Record failures per attempt. |
| P1 · E2 | Individual navigation was unavailable in the active palette. | Use visible controls inside `#dock-properties-pane`. Switch Combined → first → next → previous → Combined. Include matching IDs from different models. Edit System Tag on one page, verify only that exact tray changes, the page stays active and the full group remains selected. Verify undo, redo and combined edits separately. |
| P2 · X1 | Model B logged a unified export error. | Export A with a valid edit and B untouched. Expect one download, zero skips. Separately supply one unusable B record, such as an empty REV on an unannotated tray, with a valid A edit. Expect one download and one reported skip. Check console and downloaded files. Preserve legitimate clears of saved values. Repeat with valid edits in both models and expect two files. Record B's pending count before each run. |
| P2 · T1 | Undo left a stale cleared-tag warning. | Clear a saved Unique Tag, undo, then pick it with Click-to-Tag enabled. Repeat after manual retag and redo. For a tagged tray require `Already tagged · <current tag>`, no sequence advance and no reassignment. For a genuinely cleared tray check that the first protective click does not immediately retag it. |

### Inspect selection in the browser

After loading both models, use this read-only DevTools helper to capture evidence. Run `traySnapshot()` before and after each operation. Save the returned values, including model IDs. Keep intentional group selections separate from accidental unions.

```javascript
function traySnapshot() {
  const api = window.__TRAY_API__;
  const ctx = api.ctx;
  const keys = map => Object.entries(map ?? {}).flatMap(([m, ids]) =>
    Array.from(ids, id => m + ':' + id)).sort();
  const active = ctx.selectedIfcElement;
  return {
    pending: ctx.selectionPending,
    confirmed: api.selectionConfirmed(),
    revision: ctx.selectionRevision,
    highlighted: keys(ctx.highlighter.selection.select),
    selected: keys(api.getSelectedModelIdMap()),
    primary: active ? [active.modelId, active.localId] : null,
    page: ctx.multiSelectionIndex,
    pendingAssignments: Array.from(ctx.tagAssignments.keys()).sort()
  };
}
```

**Known baseline observation.** During fixture load, the Fragments worker logged `Model not found` before both models loaded successfully on the original baseline and the patched branch. Capture timing and any actual impact separately from the X1 export error. Report missing geometry or unusable selection even if a similar log existed previously.

## 4. Interactive acceptance tests

| ID | Actions | Pass condition |
|---|---|---|
| S1 · BUG-01 | In Properties, press inside a text field, drag outside and release over the model. Repeat with ribbon controls, window blur, and pointer cancellation when available. Click a different tray. | No click-through during release. The very next ordinary click works. Ruler and section dragging continue to block picking only while appropriate. |
| S2 · BUG-02 | Enable Highlight Tagged. Clear a field, apply, immediately click B while labels/colors refresh. Repeat 20 times on a busy view. Repeat with highlighting off and Hide Tagged on separately. | No lost clicks on visible trays. Selection, Properties and tree agree. A late refresh cannot deselect a newer pick. |
| S3 · BUG-03 | Rapidly select A then B. Delay processing with CPU throttling if available. Repeat across two models sharing a local ID. Edit REV on B. | B wins in the viewport, Properties, tree and edit target. A is unchanged. No unexpected camera movement. |
| S4 · BUG-07 | Select a large group, immediately clear it, and wait for reads to finish. Repeat 100 select/deselect cycles using automation if available. Then select a PLANO group. | No ghost selections, stale fields, reappearing checkmarks or unrelated trays. Record actual cycles completed. |
| E1 · BUG-04 | Clear each editable property separately. Test Enter and Apply, then reselect, undo and redo. Include ESC/ACC with a Unique Tag containing .01. or .02. | Cleared fields stay blank. No fallback to old or derived values. Unrelated properties retain their exact previous values. |
| E2 · BUG-05 | Select trays with Unique Tags A, B and blank. Change only System Tag, then clear it. Repeat in reverse order and from an individual page of a multi-selection. | Unique Tags remain A, B and blank. No duplicate identifiers. An individual page edits only the displayed tray. |
| E3 · BUG-09 | Change saved PLANO P1 to pending P2. Apply a system assignment, batch replacement, system rename or sequence regeneration in separate runs. Undo where supported. | P2 and other independent edits survive each operation. Flag any command that silently restores P1. |
| P1 · BUG-06 | Assign 100 trays to PLANO A. Clear Unique Tag on 20 and System Tag on 30 others. Also test explicit tag unassignment on a saved tray. | All 100 still match A. Verify search dropdown, tree membership, group checkbox, Select All and actual highlighted IDs. |
| P2 · BUG-08 | From P1, move 10 trays to B. Clear PLANO on five other A trays. Undo twice, redo twice, then reload a saved session. | A/B/blank totals progress through 85/10/5, 90/10/0, 100/0/0 and back. Compare TAG Finder with Find Items and Select Same. Count blanks from the original cohort even when a tray has no annotations left. |
| P3 · Scope | Repeat group selection with a hidden model, isolation, active search text and a group larger than 200. Right-click a result and choose Focus. | Explain all exclusions by scope. A row display cap must not truncate group selection. Focus zooms to the correct element. |
| T1 · Retag protection | With Click-to-Tag on, click an already tagged tray. Try Tag Sel on one tagged tray, a mixed selection and an entirely tagged selection. | Brief inline warning such as **Already tagged · PT1.01.025**. No overwrite or sequence advance for skipped trays. Only eligible trays consume numbers. |
| F1 · Family discovery | Open **Ctrl+F → Family**. Use one example, then multiple examples of one IFC class. Inspect shared native properties, differing dimensions and PLANO. Toggle criteria. Try mixed fitting and segment examples. | Shared-value counts and AND intersections match independent inspection. Untagged members are included. Mixed classes and empty criteria cannot silently select everything. |
| F2 · Safe sync | Select matches, then change selection, change a filter, unload a reference model or modify a matching value before Sync. Try a blank SUB_TIPO. | Stale or incomplete targets and blank input cannot produce unintended writes. Recheck preview and selection before retrying. |
| F3 · SUB_TIPO only | Review 12 matches with four already classified as desired, or use equivalent documented counts. Type the family label, select matches and sync. Undo once and redo. | Exactly eight SUB_TIPO changes in this example. Every other property stays identical. A single undo restores the full batch. |
| X1 · Persistence | Export to a new IFC. Include a saved tray with a pending tag removal and a newly added SUB_TIPO. Open the export in a fresh browser profile without restoring session data. Inspect with an independent IFC reader if available. | Compare every affected GlobalId and field. No revived tags, missing annotations, duplicate property sets, unintended native Tag changes or geometry loss. Record skips or parser warnings. |

**Distinguish two actions.** In Properties, clearing Unique Tag should preserve independent System Tag and ESC/ACC values. Explicit unassignment can remove the assignment. Both must preserve PLANO and SUB_TIPO. Flag any ambiguity with a before/after example.

## 5. Diagnose and report

For a missing tray, locate the first disagreement among saved IFC value, pending edit, effective record, filtered matches, requested selection, actual highlight and displayed Properties. Record the active filters, tool state, exact click order and elapsed time. For intermittent failures, report failures per attempt. Do not change source to make a test pass.

Return a Markdown report named `Antigravity QA Results - Round 4.md` with the following sections.

1. **Verdict** — ready, blocked, or changes required. Wrong-target edits, lost data and unexpected retagging block release.
   Include a five-row comparison of S3, S4, E2, X1 and T1 with the original symptom, new evidence and verdict. Mark a defect partially verified if only the script passed. Preserve prior reports. Include separate evidence for K1, U1, U2, V1, V2, X2, M1, DB1 and DB2. Identify the tested revision and any differences from the PR. Separate functional readiness from pending PR CI.
2. **Environment** — branch, commit, working-tree status, runtime, browser, backend, fixture description and commands run.
3. **Results** — one row per ID with PASS, FAIL, BLOCKED or NOT RUN, expected versus observed behavior, and evidence. Separate automated from interactive coverage.
4. **Defects** — severity, minimum reproduction, affected keys, before/after values, frequency, logs or screenshots, and suspected code location if supported.
5. **Open risks** — outstanding real-model, persistence, performance and alternative-backend checks. Record anything that could not be tested.

Do not claim a pass for an unexecuted case. Report findings to the project owner before implementing changes.


Recommend merge only after every required case passes on this revision and PR checks are green. Flag any blocked or unexecuted required test. Leave merging to the owner.
