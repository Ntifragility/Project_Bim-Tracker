# P7 browser decoder

This small standalone Rust crate builds the checked-in decoder loaded by
viewer-core only for P7 chunks. It has its own workspace and lockfile so
the application build and existing Rust workspace do not require another
target. No network fetch outside the app origin is needed at runtime.

Rebuild with Rust 1.100.1 and the wasm32-unknown-unknown target in this
directory (PowerShell, default Cargo target folder):

~~~powershell
$env:RUSTFLAGS = '-C link-arg=--max-memory=335544320'
cargo build --locked --target wasm32-unknown-unknown --release
if ($LASTEXITCODE) { throw 'Build failed' }
Copy-Item target/wasm32-unknown-unknown/release/fragment_brotli.wasm ../src/brotli.wasm
node --test ../test/compact-fragment.test.js
~~~

Each decoder instance uses at most 320 MiB of WebAssembly linear memory
and writes at most 64 KiB per pull. The caller bounds total inflated
commands by the original fragment size before reconstructing the model.
The worker disposes the decoder after one chunk. The DLL-free WASM
module includes the BSD notice for brotli-decompressor, alloc-stdlib and
alloc-no-stdlib. See THIRD_PARTY.txt and Cargo.lock.
