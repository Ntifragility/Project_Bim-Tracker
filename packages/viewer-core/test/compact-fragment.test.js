import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import { decodeCompact } from "../src/compact-fragment.js";

const widths = JSON.parse(readFileSync(new URL("../../../spec/vectors/nwd2frag/p5.json", import.meta.url)));
for (const {stride, indexBytes} of widths) test("restore exact profile bytes " + stride, async () => {
  const gap = stride === 24 ? 4 : 0;
  const raw = Buffer.alloc(8 + gap + 2 * stride);
  const code = Buffer.alloc(13 + gap + 2 * indexBytes);
  code[0] = stride;
  code.writeUInt32LE(2, 1);
  code.writeUInt32LE(8 + gap + stride, 5);
  code.writeInt32LE(-300, 9);
  for (let i = 0; i < 2; i++) {
    raw.writeUInt32LE(8 + gap + (1-i)*stride - 4*i, 4*i);
    const start = 8 + gap + i*stride;
    raw.writeInt32LE(-300 + i*stride, start);
    raw.writeUInt32LE(4, start+4);
    raw.writeUInt32LE(3, start+8);
    raw.fill(37+i, start+12, start+12+indexBytes);
    code.fill(37+i, 13+gap+i*indexBytes, 13+gap+(i+1)*indexBytes);
  }
  const header = Buffer.alloc(40);
  header.write("P5T1");
  header.writeUInt32LE(raw.length, 4);
  createHash("sha256").update(raw).digest().copy(header, 8);
  const file = Buffer.concat([header, deflateSync(code)]);
  assert.deepEqual(Buffer.from(await decodeCompact(file, raw.length)), raw);
  await assert.rejects(decodeCompact(file, raw.length + 1));
  await assert.rejects(decodeCompact(file.subarray(0, 41), raw.length));
  file[8] ^= 1;
  await assert.rejects(decodeCompact(file, raw.length), /digest/);
  for (const tag of [0, 20, 24, 99]) {
    code[0] = tag;
    code.writeUInt32LE(0xffffffff, 1);
    await assert.rejects(decodeCompact(Buffer.concat([header, deflateSync(code)]), raw.length));
  }
});
