# P7 release checks

Build the Windows CLI in Release. Run existing compiler, viewer and owner
tests. Use the P6 baseline and the same source revision, units and flags.
In a fresh folder use --streaming --share-shells --brotli-triangles.
Do not lower guards or accept missing properties.

From tools/nwd2frag with Node 22 and the repository dependencies installed:

~~~powershell
node verify-p5.mjs $baseline $candidate --p7
node --max-old-space-size=1536 verify-p5.mjs $baseline $candidate --p7 --semantic
~~~

Check both exit codes separately. Require matching owner digests and
complete decoded bytes whenever batch boundaries match. Record differences
in adaptive batching and investigate any mismatches. Require P7T1 chunks.
Compare actual total bytes with the P6 control and source file, elapsed
time and resource usage. Include legacy chunks and the manifest in totals.

Test the updated viewer in Chrome over localhost or HTTPS with legacy,
P5, P6 and P7 files. Check automatic streaming, manual area load and
clear, repeated picks, dimensions, measurement, reload and errors.
Verify that the built viewer serves the WASM file locally. Test a bad
header, corrupt digest, truncated stream and oversized output. Keep
private fixtures and logs outside Git.
