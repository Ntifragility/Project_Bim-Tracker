# Christmas reliability implementation

See [Improvement Christmas](../../../Improvement%20Christmas.md) for S1–S4, E1–E3, P1–P3 and X1. Scope covers tray viewer selection, appearance, chrome, palette, tagging, system manager, tag search, session and JS IFC adapters, their tray vectors and regression tests. Shared viewer changes are excluded.
A clear or new selection invalidates older reads. Capture stable per-model edit targets. Treat retained properties independently of pending tag removal. Preserve manual values when clearing fields. Exercise the real JS exporter with a disposable fixture.

## Antigravity follow-up

Own the tray UI selection, picking, Properties, Family, tagging, clear and export adapters, src/style.css, src/ifc/ifc-tag-exporter.js and tray regression tests. S3 and S4 require exclusive highlighter mutations and latest-intent confirmation before editing. Preserve additive intent. E2 requires usable combined/individual navigation and page-bound writes. X1 skips empty secondary exports while reporting rejected records. T1 prioritizes current tags over historical clear warnings.

## Antigravity retest checkpoint

The tray viewer now serializes highlighter writes and waits for exact model/ID agreement before publishing a replacement. The active dock supports individual pages as well as Combined. Retag notices use the effective assignment, and unified export skips an unchanged model while reporting rejected records separately.

Run the headless browser check from the project root with Chrome and playwright-core available to Node. Start the local tray Vite server in another terminal using the instructions in ANTIGRAVITY_TESTS.md. Set TRAY_PORT if the port differs from 5178. The optional QA script uses synthetic tray geometry derived from public/fixtures/survey-box.ifc and an isolated browser.

~~~powershell
node --test --test-force-exit packages/routing-core/test/selection-concurrency.test.js
node scripts/tray-selection-qa.mjs
~~~

The local Chrome run passed S3, 100 five-element S4 cycles, an attempted edit during replacement, E2 navigation and individual editing, T1 undo, and X1 with both an untouched secondary model and an unappliable secondary assignment. Real canvas clicks and Ctrl+click also passed. The full JS run passed 268 tests. The tray build and boundary checks passed.

Open evidence gaps include production IFC scale, Antigravity's original fixtures, GPU/browser variants and the optional WASM backend. A Fragments worker reported "Model not found" at load for both the original baseline and current branch, before successful load. Investigate separately. A secondary model with no pending assignments was skipped correctly. The specific rejected record from the original X1 report was unavailable.

## Final Round 3

Own src/ui/escape-handler.js, src/ui/tagging-aux-bar.js, scripts/tray-selection-qa.mjs, the Round 3 vector and ANTIGRAVITY_TESTS.md. Hidden utility panels must not consume Escape. Visible overlays, inputs and tools keep their priority. Redo of a Unique Tag clear or explicit unassignment restores one protective click. Verify pending Family Sync cannot write, and compare exact PLANO memberships after actual IndexedDB session recovery.

System lookup in src/ui/system-manager.js must skip pending and saved records without systemTag during retagging. Cover both in packages/routing-core/test/christmas-reliability.test.js.
