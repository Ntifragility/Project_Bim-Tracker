// Exact comparison by default. Use --semantic only for differently batched runs.
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { inflateSync } from "node:zlib";
import { decodeCompact } from "../../packages/viewer-core/src/compact-fragment.js";

const [control, candidate] = process.argv.slice(2);
if (!control || !candidate) throw new Error("Usage: node verify-p5.mjs <control-folder> <P5-folder> [--semantic]");

async function manifest(folder) {
  const data = await readFile(join(folder, "manifest.json"));
  const { chunks, totalCompressedBytes, ...meta } = JSON.parse(data);
  assert.equal(meta.format, "fragbundle");
  assert.ok(chunks.length);
  for (const key of ["id", "file"]) assert.equal(new Set(chunks.map(c => c[key])).size, chunks.length);
  assert.equal(chunks.reduce((n, c) => n + c.compressedBytes, 0), totalCompressedBytes);
  assert.equal(chunks.reduce((n, c) => n + c.uncompressedBytes, 0), meta.totalUncompressedBytes);
  assert.equal(chunks.reduce((n, c) => n + c.elements, 0), meta.totalElements);
  return { chunks, meta, size: data.length + totalCompressedBytes };
}

async function decode(folder, { file, encoding, compressedBytes, uncompressedBytes }) {
  assert.equal(basename(file), file);
  const path = join(folder, file);
  assert.equal((await stat(path)).size, compressedBytes, file);
  assert.ok(Number.isSafeInteger(uncompressedBytes) && uncompressedBytes > 0 && uncompressedBytes <= 512 * 1024 ** 2,
    "Outside bounded verification size. Report as unverified.");
  const bytes = await readFile(path);
  if (encoding === "P5T1") {
    assert.ok(file.endsWith(".p5frag"));
    return decodeCompact(bytes, uncompressedBytes);
  }
  assert.ok(!encoding && file.endsWith(".frag"));
  const raw = inflateSync(bytes, { maxOutputLength: uncompressedBytes });
  assert.equal(raw.length, uncompressedBytes);
  return raw;
}

const a = await manifest(control), b = await manifest(candidate);
if (process.argv[4] === "--semantic") {
  const { Model } = await import("@thatopen/fragments");
  const { ByteBuffer } = await import("flatbuffers");
  const { owners, compareOwners } = await import("./p5-owners.mjs");
  const common = ({ totalUncompressedBytes, ...meta }) => meta;
  assert.deepEqual(common(a.meta), common(b.meta));
  assert.ok(a.chunks.every(c => !c.encoding) && b.chunks.some(c => c.encoding === "P5T1"));
  async function* batches(dir, chunks, label) {
    let n = 0;
    for (const c of chunks) {
      try {
        const bytes = await decode(dir, c);
        yield owners(Model.getRootAsModel(new ByteBuffer(bytes)), c);
      } catch (cause) {
        throw new Error(label + " " + c.id, { cause });
      }
      if (++n % 200 === 0) console.log(label, n);
    }
  }
  const matched = await compareOwners(batches(control, a.chunks, "P4"), batches(candidate, b.chunks, "P5"));
  assert.equal(matched, a.meta.totalElements);
  console.log({ matched, controlChunks: a.chunks.length, candidateChunks: b.chunks.length });
  // The fragments package starts background timers on import.
  process.exit(0);
}
assert.deepEqual(a.meta, b.meta);
assert.equal(a.chunks.length, b.chunks.length, "Batch boundaries differ. Exact comparison requires matching runs.");
const logical = ({ encoding, file, compressedBytes, ...rest }) => rest;
let compact = 0;
for (let i = 0; i < a.chunks.length; i++) {
  const x = a.chunks[i], y = b.chunks[i];
  assert.deepEqual(logical(x), logical(y), "Chunk metadata differs at " + i);
  assert.ok(!x.encoding, "Use a legacy control");
  const actual = await decode(candidate, y);
  const expected = await decode(control, x);
  assert.ok(expected.equals(actual), "Raw bytes differ at " + x.id);
  if (y.encoding) compact++;
  if ((i + 1) % 100 === 0) console.log("Verified", i + 1, "chunks");
}
assert.ok(compact, "No compact chunk exercised");
console.log({ exactChunks: b.chunks.length, compact, elements: b.meta.totalElements,
  controlBytes: a.size, candidateBytes: b.size, savingsPercent: 100 * (1 - b.size / a.size) });
