# Gemini / Antigravity — P5 release validation

Test only. Use the private handoff variables. Work locally on fix/p5-compact-triangles.
Do not edit implementation, existing outputs or Git state, install tools, upload
models or merge. Use a new destination. Never lower limits, accept geometry-only
recovery or close user applications. Keep private reports outside the repo.

## Full-model comparison

Use PowerShell 7, Node 22+, .NET SDK from global.json and Windows Desktop runtime 8.
Confirm the control is the same input revision compiled with P4 sharing, matching
coordinate unit and compression level. Verify at least 10 GB disk reserve plus
room for output and scratch on all involved volumes. Keep 6 GiB worker ceiling,
3 GiB commit reserve and 2 GiB physical reserve. Stop on guard failures or low
headroom. Run sequentially. Record peak private memory, min disk, elapsed time,
worker cap, shared shells and any warnings.

~~~powershell
Set-Location $repo
git status -sb
git rev-parse HEAD
node --test packages/viewer-core/test/compact-fragment.test.js
if ($LASTEXITCODE) { throw 'Viewer tests failed' }
Set-Location tools/nwd2frag
dotnet test nwd2frag.slnx -c Release -m:1 -p:UseSharedCompilation=false
if ($LASTEXITCODE) { throw 'Compiler tests failed' }
$exe = (Resolve-Path 'src/Nwd2Frag.Cli/bin/Release/net8.0-windows/nwd2frag.exe').Path
$run = Join-Path $parent ("P5-check-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $run -ErrorAction Stop | Out-Null
$out = Join-Path $run 'candidate.fragbundle'
& $exe $inputFile --streaming --share-shells --compact-triangles --unit $unit --out-dir $out 2>&1 |
    Tee-Object -FilePath (Join-Path $run 'conversion.log')
if ($LASTEXITCODE) { throw 'Conversion failed' }
node verify-p5.mjs $baseline $out
if ($LASTEXITCODE) { throw 'Parity not verified' }
~~~

The verifier reads one pair at a time and compares every restored byte, including
geometry, winding, owners, materials, transforms, property values and relations.
It checks manifest metadata, requires actual compact chunks and reports savings.
When the manifests confirm different batch splits, report exact pairing as
unavailable. Compare the two existing runs without recompiling:

~~~powershell
node --test p5-owners.test.mjs
if ($LASTEXITCODE) { throw 'Verifier tests failed' }
node --max-old-space-size=1536 verify-p5.mjs $baseline $out --semantic
if ($LASTEXITCODE) { throw 'Semantic parity failed' }
~~~

This mode checks every compact SHA-256 against its original raw payload and
compares all resolved owners across batches. Only a complete match qualifies
as semantic parity. Never dismiss a decoder error, matching-layout byte
mismatch or owner mismatch. Keep the exact and semantic results separate.
Do not compare the legacy small subset directly as the full-model control.

## Browser checks

Run node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5199 --strictPort
from the branch root. Use fresh Chrome profiles on http://127.0.0.1:5199/.
Open the legacy subset and control separately, then the candidate via Open
Chunked Bundle. Confirm automatic loading remains lazy. Check a merged chunk
and the subset region at identical camera positions. Force nearby loading if
an owner is absent and report residency separately from picking. Compare owner
IDs, shape, colors, properties, dimension source labels, thin edges at two zoom
levels, background clicks and reloading. Inspect errors, worker latency and
memory. Return to a legacy bundle. Stop only your own test server.

Report pass/fail/unverified for each gate, exact chunk count, compact count,
input and output decimal GB, savings vs control, time, peak memory, largest chunk
and visible regressions. A mismatch, untested parity, lost selection, no compact
chunks, failed guard or larger output blocks release. Report only; no repairs.
