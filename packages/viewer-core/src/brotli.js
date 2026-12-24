// Only load the local decoder for P7. One WASM instance per requested chunk.
let modulePromise;
async function loadModule() {
  const url = new URL("./brotli.wasm", import.meta.url);
  if (url.protocol === "file:" && typeof process !== "undefined" && process.versions?.node) {
    const fs = await import(/* @vite-ignore */ "node:fs/promises");
    return WebAssembly.compile(await fs.readFile(url));
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error("Could not load the local P7 decoder");
  return WebAssembly.compile(await response.arrayBuffer());
}

export async function inflateBrotli(input, commands) {
  modulePromise ??= loadModule().catch(error => { modulePromise = null; throw error; });
  const { memory, prepare, pull, output } = new WebAssembly.Instance(await modulePromise).exports;
  const start = prepare(input.byteLength);
  if (!start) throw new Error("Invalid P7 payload size");
  new Uint8Array(memory.buffer, start, input.byteLength).set(input);
  let length = 0;
  while (true) {
    const n = pull();
    if (n < 0) throw new Error("Invalid P7 Brotli stream");
    if (!n) return length;
    if (length + n > commands.length) throw new Error("Oversized P7 command stream");
    // Rust may grow WASM memory between pulls. Reacquire the view each time.
    commands.set(new Uint8Array(memory.buffer, output(), n), length);
    length += n;
  }
}
