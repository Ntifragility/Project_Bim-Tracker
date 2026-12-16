# nwd2frag on Windows

Build with `dotnet build nwd2frag.slnx -c Release` and test with
`dotnet test nwd2frag.slnx -c Release --no-build` from this directory.
Double-click `src/Nwd2Frag.Cli/bin/Release/net8.0-windows/nwd2frag.exe`
or run it from a terminal. Both entry points use the same protections.

## Conversion safeguards

Each model runs in a separate Windows worker. The launcher verifies the Windows
Job Object limit before sending the conversion request. The default maximum is
6 GiB of committed process memory, including native allocations. The launcher
lowers it if necessary to leave 3 GiB of available system commit at startup.
It refuses to start if that leaves less than 1 GiB for the worker.

The launcher checks available RAM (2 GiB minimum), available commit (3 GiB
minimum), and free space on both the Windows and destination volumes (15 GiB
minimum each). Checks run before conversion, approximately every 200 ms during
conversion, and before publication. Other applications and fast writes can
consume resources between checks. Each concurrent launch has its own budget.
Run one conversion at a time. Direct calls to NwdCompiler.Compile bypass the
Windows launcher and its protections.

| CLI option | Meaning |
| --- | --- |
| `--max-ram-gb 6` | Upper bound on worker committed memory in GiB |
| `--min-free-gb 15` | Disk space reserve per volume in GiB |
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
