# Viewer / reliable element selection

Branch fix/viewer-selection owns this spec, the gpu-picking-background and
thin-element-picking vectors and tests, viewer-core/src/{canvas-theme,engine,
thin-element-picking}.js, src/ui/{viewer-chrome,tray-adapter}.js and
conduit-takeoff/src/ui/model-visibility.js.

Preserve scene and selection identities across independently loaded fragments.
Render theme colors on the canvas, keeping the scene background null so a GPU
miss stays empty and other models can contribute hits. Honor the direct hit.
On a missed primary selection click in the tray viewer, query resident visible
geometry within four CSS pixels. Rank distance then depth. Reject clipped,
hidden, unloaded or stale results. Leave measurement snaps, camera controls,
automatic streaming, compiler and That Open libraries unchanged.

Run both vector suites in JavaScript because these cover browser adapters.
Verify empty clicks, repeated owners, zoom and reload using identical P3 and
P4 camera poses. A visible neighbor can win where projected edges overlap.

## Overlapping detail hits
Scope for fix/selection-depth is this spec, spec/vectors/viewer/thin-element-picking.json
and packages/viewer-core/src/thin-element-picking.js. For detail picking,
rank projected screen distances to one millionth of a CSS pixel. Resolve
ties by depth so projection noise cannot favor distant terrain. Keep the
exact four-pixel cutoff, direct-hit priority and visibility checks. Verify
both camera directions, including a genuinely closer terrain face.
