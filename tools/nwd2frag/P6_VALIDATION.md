# P6 validation for Gemini

Validation only. Use the private handoff bindings. Read AGENTS.md and
ARCHITECTURE.md. Confirm branch fix/p6-triangle-deltas and record HEAD.
Do not edit code, Git state, inputs, existing bundles or logs. Use a unique
scratch folder. Never upload models, clear user caches, delete files, or
close unrelated applications. Run jobs sequentially. Record failures.

## Check the build

Use Windows PowerShell 5.1 or newer, Node 22+, installed dependencies and
the project SDK. Confirm free space before any build. Keep the 10 decimal
GB disk reserve on system and output volumes. Keep the default guarded
worker (6 GiB maximum), 2 GiB physical and 3 GiB commit reserves.
Never bypass the worker, lower limits or accept geometry-only output.

~~~powershell
Set-Location $repo
git status -sb
git rev-parse HEAD
if ((git branch --show-current) -ne 'fix/p6-triangle-deltas') { throw 'Wrong branch' }
node --test packages/viewer-core/test/compact-fragment.test.js tools/nwd2frag/p5-owners.test.mjs
if ($LASTEXITCODE) { throw 'Viewer or verifier tests failed' }
Set-Location tools/nwd2frag
dotnet test nwd2frag.slnx -c Release -m:1 -p:UseSharedCompilation=false
if ($LASTEXITCODE) { throw 'Compiler tests failed' }
$exe = (Resolve-Path 'src/Nwd2Frag.Cli/bin/Release/net8.0-windows/nwd2frag.exe').Path
~~~

## Guarded full conversion

Use the existing P5 control from the same NWD revision, unit, shell sharing
and zlib settings. No P4 rerun. Check capacity for a complete candidate
plus scratch in addition to the reserve. If insufficient, report BLOCKED,
do not delete anything. Continue any independent checks that fit.

~~~powershell
$control = Get-Content -Raw -LiteralPath (Join-Path $baseline 'manifest.json') | ConvertFrom-Json
if (!($control.chunks | Where-Object encoding -eq 'P5T1')) { throw 'Expected P5 control' }
$free = ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($parent))).AvailableFreeSpace
if ($free -lt (10000000000L + $control.totalCompressedBytes + 1000000000L)) { throw 'Insufficient candidate and scratch space' }
$run = Join-Path $parent ("P6-check-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $run -ErrorAction Stop | Out-Null
$out = Join-Path $run 'candidate.fragbundle'
& $exe $inputFile --streaming --share-shells --delta-triangles --unit $unit --out-dir $out 2>&1 |
    Tee-Object -FilePath (Join-Path $run 'conversion.log')
if ($LASTEXITCODE) { throw 'Conversion failed' }
node verify-p5.mjs $baseline $out --p6
$exact = $LASTEXITCODE
node --max-old-space-size=1536 verify-p5.mjs $baseline $out --p6 --semantic
if ($LASTEXITCODE) { throw 'Semantic parity failed' }
~~~

Despite its historical filename the verifier requires actual P6T1 chunks
when using --p6. Check .p6frag counts, magic, .frag fallback count, manifest
totals, digest verification and every owner. Record both exit codes.
If exact comparison fails, inspect chunk boundaries. Only a confirmed
adaptive split difference makes exact pairing unavailable. Never excuse a
matching-layout byte mismatch, corrupt payload or owner mismatch. Require
semantic parity even when exact comparison passes.

## Viewer

From the branch root use node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5199 --strictPort.
Use an isolated Chrome profile on localhost. Open the legacy subset, P5
control and P6 candidate separately. Confirm actual .p6frag requests and
worker decoding. Use identical camera and viewport settings. Check lazy
initial load, automatic zoom-in streaming and zoom-out unload, Load Area,
Clear, reload, materials, properties, dimensions and sources, measurements,
repeated instances, thin edges at two zooms and empty-space clearing.
Confirm residency separately from picking. Inspect errors. Repeat cold and
warm timings at least three times if possible, alternating order. Report
JS heap after GC separately from peak buffers and process memory. Stop
only servers and profiles started for this validation.

## Report

Give PASS / FAIL / UNVERIFIED for every check. Include control and candidate
paths, logs, decimal GB with manifest, percentage reduction, time, cap,
peak private RAM, minimum free disk, chunks, largest chunk, samples, owners,
shells, dimension counts and mismatches. Compare rendering and selection.
Check git status again. Block release on failed guards, absent P6,
unresolved parity, regressions or no size reduction. Do not merge.
