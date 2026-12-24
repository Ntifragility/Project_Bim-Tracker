# nwd2frag on Windows

Build with `dotnet build nwd2frag.slnx -c Release` and test with
`dotnet test nwd2frag.slnx -c Release --no-build` from this directory.
Double-click `src/Nwd2Frag.Cli/bin/Release/net8.0-windows/nwd2frag.exe`
or run it from a terminal. Both entry points use the same protections.

## Dimensions and source units

Use the document's length unit when available. If the reader reports an unknown
unit, the desktop app asks for the source coordinate unit and defaults to Cancel.
The CLI stops until you supply a verified unit with `--unit m`, `--unit ft`,
`--unit mm`, `--unit cm` or `--unit in`. This affects the scale of the whole model.
Do not infer the unit from the label of a single property. Invalid or singular
mesh transforms stop conversion before publication. Mirrored transforms remain valid.

The compiler keeps the original property sets. For each missing element dimension
it can add a geometry-derived value in metres to the Dimensions set. Nonempty
Length/Longitud, Width/Ancho/Anchura and Height/Alto/Altura values take precedence
individually. A dimension on a parent partition does not suppress an element value.
Computed values retain floating-point round-trip precision, including values below
one millimetre. Original numeric doubles also use round-trip formatting. A viewer
may still round measurements for display.

With dimensions enabled, the **Dimension Sources** property set labels Length,
Width and Height individually.

- **Original** means a recognized nonempty source property was preserved, even
  when its value is zero. The label does not validate the value or its unit.
- **Calculated** means a positive geometric estimate in metres.
- **Unavailable** means neither a source value nor a usable extent was found.
  For example, a flat face has no measured thickness. No zero is inserted.

For rotated parts the compiler compares bounding boxes aligned with the element,
the first part of a multipart element and the edges of the largest triangle.
It selects the smallest surface area among these candidates and reports the
longest, middle and shortest extents as Length, Width and Height. A single
uniformly scaled cylinder uses axial length and two diameters instead.
These estimates can differ from design dimensions, especially on irregular
shapes. Check source units and original properties before quantity takeoff.
Use `--no-dims` to omit both generated sets. Recompile into a new
folder to compare results. Local IDs can change across builds.

### Reviewing original zeros

If all recognized, nonempty original values on an axis are explicit zeros
and the geometric extent is positive, **Geometry Estimates for Original Zeros**
shows an Estimated Length, Estimated Width or Estimated Height in metres.
The original value and its Original label remain intact. Estimates use the
same geometry rules as calculated dimensions. They can differ from the design
axis and should be reviewed before use. A zero may be intentional.

The check accepts signed zero literals with a decimal point or comma and
an optional mm, cm, m, ft or in suffix. Mixed, conflicting or unrecognized
values suppress the extra estimate. A flat face receives no invented thickness.

The desktop and CLI completion summaries count all three axes together.
Separate estimates for original zeros do not increase those totals.
With dimensions enabled, classic and streaming bundle manifests include
`dimensionQuality`. For each of `length`, `width` and `height`, the counts
`original`, `calculated` and `unavailable` sum to `totalElements`.
`originalZero` counts a subset of `original`, and `reviewEstimate` counts the
subset of those zeros with an additional estimate. Counts refer to element
occurrences even when they share a mesh. Standalone fragments retain the
per-element properties without a manifest.

### Why a dimension is unavailable

In **Dimension Sources**, check Length Reason, Width Reason or Height Reason.
Two positive measured extents and a missing third extent indicate a planar
mesh at measurement precision. This can represent a surface of a real solid.
It does not establish a physical thickness of zero. Other missing axes are
marked as having insufficient measurable extent.

For a planar element with an explicit nonempty Thickness, Espesor or Grosor
property, the height reason points to the original data for review. Check its
unit and context. It could describe a layer. A depth field, a neighbouring
surface or an inherited partition value cannot establish element height.

Each axis in `dimensionQuality` reports `planar` and `insufficientExtent`.
Their sum is `unavailable`. The `thicknessHint` count is a subset of planar
cases, including explicit zero or text values. The completion summary
reports planar occurrences and how many have a property to inspect.

## P5 compact triangles

Use a **new output folder** with the updated web viewer on localhost or HTTPS.
Run `nwd2frag.exe model.nwd --streaming --share-shells --compact-triangles --out-dir new.fragbundle`.
The two preview flags are independent. Omitting `--compact-triangles` preserves
the previous output format. The desktop dialog still uses the legacy encoding.
Older viewers cannot load P5 chunks. Keep the entire bundle together.

Eligible chunks use `.p5frag` files. Each is restored on demand in a browser
worker and checked against the original uncompressed fragment's SHA-256.
The checksum detects corruption, not malicious replacement. The loader requires
Web Crypto and DecompressionStream. Chunks over 256 MiB raw or lacking a
recognized run remain ordinary `.frag` files. Each requested compact fragment
temporarily needs space for both the command stream and its reconstructed bytes.
Decoding is serialized. See P5_VALIDATION.md before deployment.

## P4 exact shell sharing

Run `nwd2frag.exe model.nwd --streaming --share-shells --out-dir new.fragbundle`.
The existing streaming mode and desktop defaults are unchanged. See
[P4 validation](P4_VALIDATION.md) before relying on savings.

The reader still groups owners in batches of 512. P4 holds at most one
eligible normalized batch while looking at its neighbour. A match joins
the pair in one independently loadable fragment. Hash lookups require exact
ordered vertex bytes, ordered indices and matching bounds. Only the shell
is shared. Each sample retains its owner, material and transforms. IDs for
elements and their property relations are assigned before joining.

Each candidate is limited to 512 elements, 4,096 samples, 32,768 property
items and a 16 MiB packing estimate. Joining requires at least 1 GiB of
reported headroom. These thresholds supplement the worker and disk guards.
The preview packs synchronously. Unmatched, oversized or low-headroom
batches remain independent. No sharing occurs across output files. Chunk
IDs, extents and load granularity can change. Use a fresh folder and
compare total bytes and viewer latency. A smaller file is not guaranteed.

## Experimental adaptive streaming

Choose **Yes** in the streaming dialog or run
`nwd2frag.exe model.nwd --streaming`. The default CLI mode remains classic.
The new mode supports DbCache models and produces a separate
`model.streaming.fragbundle`. Use a unique `--out-dir` for a custom destination.
Single-file and spatial/partition split modes are separate options.

The worker indexes original geometry records in the open NWD,
validates fragment references and stores class-86 tab values in temporary
files. It checks SHA-256 digests when reading them back. A geometry layout
retry rebuilds the index. The worker restores complete element groups by
the original owner node and checks bounds and primitive counts before
writing each batch. It writes a common coordinate shift based on the first
eligible batch. Local element and property IDs advance across batches.

When an imported IFC subtree has only a partition as its native element
owner, the compiler groups geometry by the nearest descendant occurrence
with a verified IFC element GlobalId along the mesh's ancestor path.
The occurrence supplies the name, ID and properties. Original partition
properties remain available in separate "Partition / ..." tabs. Without
a verified identity the original grouping remains in effect. This can
change batch numbers and local IDs, so regenerate the whole bundle into a
fresh folder and recheck saved selections that use old local IDs.

Batches target 512 owners, 200,000 triangles or 8,192 meshes. One owner is
never split. Chunks follow owner order, with no spatial grid or principal
chunk. Consumers must support this bundle layout. Shared geometry and
computed property sets may repeat across files. Shell totals count these
copies. Output IDs and the shift may differ from a classic run.

The guarded worker samples process, physical memory and commit headroom at
batch boundaries. It can retain up to 256 MiB of additional decoded chunks
and overlap packing one detached scene with reading the next batch. With
little headroom it uses the active chunk alone and packs synchronously.
Owner boundaries, ordering and record digest checks stay the same.
The dialog and CLI use fast lossless compression (level 1) for streaming.
This can increase output size. Use `--streaming --zlib-level 6` for the
previous compression setting or level 9 for maximum compression.

After indexing, progress measures processed source fragments. Estimated
time remaining uses average fragment throughput. Fragment costs vary and
the final pack and manifest can still take time. Progress is capped at 99%
until the worker finishes writing its staged output.

The hierarchy, fragment table, record index and at least one batch still need RAM.
Allow free space above the reserve for temporary property values and staged
output together. The optional output limit counts
published files. Disk reserve checks cover scratch space too. Existing
triangle, visibility, property projection and category filters still apply.
The mode does not promise lossless support for every native record.

## Conversion safeguards

Each model runs in a separate Windows worker. The launcher verifies the Windows
Job Object limit before sending the conversion request. The default maximum is
6 GiB of committed process memory, including native allocations. The launcher
lowers it if necessary to leave 3 GiB of available system commit at startup.
It refuses to start if that leaves less than 1 GiB for the worker.

The launcher checks available RAM (2 GiB minimum), available commit (3 GiB
minimum), and free space on both the Windows and destination volumes (10 GB
minimum each). Checks run before conversion, approximately every 200 ms during
conversion, and before publication. Other applications and fast writes can
consume resources between checks. Each concurrent launch has its own budget.
Run one conversion at a time. Direct calls to NwdCompiler.Compile bypass the
Windows launcher and its protections.

| CLI option | Meaning |
| --- | --- |
| `--max-ram-gb 6` | Upper bound on worker committed memory in GiB |
| `--min-free-gb N` | Optional override in GiB for compatibility. Without the flag the reserve is exactly 10,000,000,000 bytes |
| `--max-output-mb 2048` | Optional maximum published size per model in MiB, including the manifest |

Use positive integers. Lowering the disk reserve reduces protection. If a
conversion stops, free disk space or close other applications before retrying.
The converter still builds a complete scene in memory. Large models can exceed
the budget. No automatic simplification or property removal occurs on failure.

The GUI and CLI retain properties and small elements and use the original
round geometry tessellation by default. Existing visibility and supported mesh
rules still apply. The CLI retains `--min-size-mm` and `--adaptive-round` for
explicit detail reduction.

## Optional geometry-only recovery

Every file starts with a full read. If the reader reports a logical hierarchy
or partition property parsing error, the GUI and interactive terminal ask
whether to retry that file once without the hierarchy and source properties.
No is the default and cancels the batch. In a terminal, enter `y` or `yes`
to approve. Redirected input cannot approve a retry. The former `--no-props`
switch is rejected to prevent bypassing this decision.

Approval starts a fresh worker with the same safeguards and a new resource
check. A successful retry replaces matching output files. Original property
tabs and the model tree are absent. Computed dimensions may remain. Grouping,
visibility and materials can differ. Review the conversion summary before
using the result. Memory limits, disk limits and unrelated errors never
trigger a geometry-only retry.

When a record extends past the end of a decoded hierarchy or property stream,
the prompt lists the stream size, reader position, bytes remaining and the
interpreted record length. These are offsets and lengths inside decompressed
data. They cannot tell you how many elements or properties are recoverable.
When the stream size is known, the paused bar shows the reader's byte
position as a percentage of that stream. It does not track overall conversion.

## Output and recovery

Use Cancel in the GUI or Ctrl+C in the terminal. The launcher discards
unfinished files in a unique staging folder on the output volume. Existing
output stays in place during conversion, so allow space for both versions.
A new bundle is published by renaming its folder. For an existing folder,
matching files are backed up and replaced individually, with the manifest
last. Unrelated files are retained. The launcher attempts rollback if a move
fails. Avoid simultaneous writers to the same destination.

A power loss or forced launcher exit can leave a .nwd2frag-* directory.
Check its backup subfolder before removing anything, especially if an existing
bundle was being updated. Updating an existing folder is not atomic.

## P6 delta triangles

Use `nwd2frag.exe model.nwd --streaming --share-shells --delta-triangles --out-dir new.fragbundle`.
This opt-in flag implies compact encoding. P6T1 stores differences between
corresponding triangle indices with exact unsigned wraparound. It keeps
the P5 fallback and digest checks. The updated viewer reads legacy, P5 and
P6 chunks on localhost or HTTPS. Older viewers need the previous output
flags. See [P6 validation](P6_VALIDATION.md) before deployment.

## P7 lossless compression

Use `nwd2frag.exe model.nwd --streaming --share-shells --brotli-triangles --out-dir new.fragbundle`.
P7 uses the P6 triangle representation and Brotli compression in .p7frag
chunks. The Brotli setting is fixed. The zlib level still applies to
standard fallback chunks. Use a new output folder and the updated viewer
with its bundled WebAssembly file on HTTPS or localhost. Older viewers
need their original output flags. See [P7 validation](P7_VALIDATION.md).

## Desktop profiles and packaging

Classic Automatic remains the default. P4 shares geometry while retaining
standard fragments. P5, P6 and P7 require the corresponding or newer viewer.
Each optimized profile writes beside the source in its own .p4.fragbundle,
.p5.fragbundle, .p6.fragbundle or .p7.fragbundle folder. P7 requires the
local WASM decoder. The worker limit is shown in decimal GB. The configured
ceiling remains 6 GiB. Build from tools/nwd2frag:

~~~powershell
dotnet publish src/Nwd2Frag.Cli/Nwd2Frag.Cli.csproj -c Release -r win-x64 -p:PublishProfile=Standalone
~~~

The executable extracts native libraries on first launch. Preserve
third-party notices when redistributing.
