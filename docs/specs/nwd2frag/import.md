# nwd2frag / adaptive compiler import
Own tools/nwd2frag, this spec, spec/vectors/nwd2frag and docs/licenses.md.
Build the Windows CLI independently via nwd2frag.slnx. Keep the viewer and
Rust workspace unchanged. Preserve the modified reader, guards and source properties.
Compare imported source blobs against the original Git commits, allowing only
project reference relocation. Run the .NET regression suite for the cases in
the import vector. Private model conversions and binary publishing are out of scope.
Full end-to-end large-model validation remains open due to host memory limits.
