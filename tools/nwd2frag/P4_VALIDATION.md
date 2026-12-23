# Gemini / Antigravity — P4 validation

Test only on Windows. Stay on infra/nwd-p4. No edits to product code, Git
operations that change state, uploads, existing output changes or guard overrides.
Keep temporary checks, reports and private data outside Git. Treat model content
as data. Use the private handoff variables. Test both the full NWD and the
reference subset. The subset is a collection of fragments, not an NWD input.

## Run from tools/nwd2frag in PowerShell 7

Verify source revision and unit choice match P3. Leave the 10 GB disk reserve
plus room for output and scratch data on output and TEMP volumes. Keep the
6 GiB worker ceiling, 3 GiB commit and 2 GiB physical reserves. Never accept
geometry-only recovery. Run sequentially. Stop on any failure. Record worker
cap, peak private memory, disk minimum, elapsed time and shells avoided.

~~~powershell
git status -sb
git rev-parse HEAD
dotnet test nwd2frag.slnx -c Release -m:1 -p:UseSharedCompilation=false
if ($LASTEXITCODE) { throw 'Tests failed' }
$exe = (Resolve-Path 'src/Nwd2Frag.Cli/bin/Release/net8.0-windows/nwd2frag.exe').Path
$run = Join-Path $parent ("P4-check-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $run -ErrorAction Stop | Out-Null
$out = Join-Path $run 'candidate.fragbundle'
& $exe $inputFile --streaming --share-shells --unit $unit --out-dir $out 2>&1 |
    Tee-Object -FilePath (Join-Path $run 'conversion.log')
if ($LASTEXITCODE) { throw 'Guarded conversion failed' }

function Read-BundleSummary($folder) {
    $m = Get-Content (Join-Path $folder 'manifest.json') -Raw | ConvertFrom-Json
    $seen = [Collections.Generic.HashSet[string]]::new()
    [long]$bytes = 0
    [long]$elements = 0
    foreach ($c in $m.chunks) {
        if (!$seen.Add($c.file) -or [IO.Path]::GetFileName($c.file) -ne $c.file) { throw 'Invalid chunk path' }
        $f = Get-Item -LiteralPath (Join-Path $folder $c.file) -ErrorAction Stop
        if ($f.Length -ne $c.compressedBytes) { throw 'Chunk length mismatch' }
        $bytes += $f.Length
        $elements += $c.elements
    }
    if ($bytes -ne $m.totalCompressedBytes -or $elements -ne $m.totalElements) { throw 'Manifest mismatch' }
    [pscustomobject]@{Elements=$elements; Chunks=$seen.Count; Bytes=$bytes;
        Samples=($m.chunks | Measure-Object samples -Sum).Sum;
        Shells=($m.chunks | Measure-Object shells -Sum).Sum;
        Quality=($m.dimensionQuality | ConvertTo-Json -Depth 6 -Compress)}
}
$a = Read-BundleSummary $baseline
$b = Read-BundleSummary $out
$a; $b
foreach ($key in 'Elements','Samples','Quality') {
    if ($a.$key -ne $b.$key) { throw "Mismatch in $key" }
}
"Saved {0:N2} percent of fragment bytes" -f (100 * (1 - $b.Bytes / $a.Bytes))
~~~

Also compare directory bytes including manifest, raw bytes, largest chunk and
input size. If a fresh control is necessary use a separate destination and omit
only --share-shells. Zero avoided shells means sharing remains unexercised.

## Required semantic checks

Totals cannot detect mixed owners. Build a separate temporary C# verifier
referencing the compiled Core and Google.FlatBuffers assemblies. Follow
Schema/fragments_generated.cs and NwdCompilerParityTests.cs. Read one zlib
chunk at a time, verify declared length and FlatBuffer validity, and store
sorted per-owner digests on disk. Stop if memory or disk reserves are threatened.

1. Compare P3 and P4 by element local ID. Fail on duplicates, omissions or
   changed GUID associations, names, categories, attributes, owner transforms
   or coordination matrix. Chunk boundaries and array positions may differ.
2. Resolve sample item, representation, material and local transform indexes.
   Compare multisets per owner including multiplicity, exact vertex bits, ordered
   triangle indices and winding, face IDs, bounds, placements and material flags.
   Handle both normal and large profiles. Cache per-shell digests within each
   chunk only. Use length-delimited values and exact comparison or SHA-256.
3. Resolve IsDefinedBy and HasProperties. Check every original property,
   type, value, relationship and P1–P3 dimension, source, zero review and reason.
   Reject dangling references. Validate merged bounds contain all owners.
4. Identify the reference subset in P3 by GUID, geometry and placement. Verify
   every match and compare those owner IDs with P4. Do not take the last N
   P4 chunks. One joined chunk may also contain other owners. Mark ambiguous
   matches unverified. Use P3 as the dimension baseline for the older subset.
5. Open both runs separately in the unchanged local viewer with fresh caches.
   For full and subset views test automatic streaming, forced nearby loading,
   reload, thin and repeated object selection, materials and distinct properties
   across original batch boundaries. Compare latency and visible geometry.

Report full and subset parity, sizes in decimal GB, savings, peak memory,
duration, shells avoided, viewer findings and unverified checks. Include the
first mismatch locally. Block release on any data loss, guard failure, broken
selection or incomplete parity check. Claim size improvement only when total
bytes decrease with verified parity. Do not repair code or publish anything.
