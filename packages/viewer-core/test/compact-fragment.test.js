import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deflateSync, brotliCompressSync } from "node:zlib";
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

const p7 = JSON.parse(readFileSync(new URL("../../../spec/vectors/nwd2frag/p7.json", import.meta.url)));
const deltas = JSON.parse(readFileSync(new URL("../../../spec/vectors/nwd2frag/p6.json", import.meta.url)));
for (const {stride, first, next, delta} of deltas) test("P6 wrap and reset " + stride, async () => {
  const width = stride === 20 ? 2 : 4;
  const raw = Buffer.alloc(8 + stride * 2);
  const code = Buffer.alloc(13 + width * 6);
  code[0] = stride;
  code.writeUInt32LE(2, 1);
  code.writeUInt32LE(8 + stride, 5);
  code.writeInt32LE(-100, 9);
  for (let i = 0; i < 2; i++) {
    raw.writeUInt32LE(i ? 4 : 8 + stride, 4*i);
    const start = 8 + i*stride;
    raw.writeInt32LE(-100 + i*stride, start);
    raw.writeUInt32LE(4, start+4);
    raw.writeUInt32LE(3, start+8);
    for (let j = 0; j < 3; j++) {
      raw.writeUIntLE((i ? next : first)[j], start+12+j*width, width);
      code.writeUIntLE((i ? delta : first)[j], 13+(i*3+j)*width, width);
    }
  }
  const expected = Buffer.concat([raw, raw]);
  const header = Buffer.alloc(40);
  header.write("P6T1");
  header.writeUInt32LE(expected.length, 4);
  createHash("sha256").update(expected).digest().copy(header, 8);
  const file = Buffer.concat([header, deflateSync(Buffer.concat([code, code]))]);
  assert.deepEqual(Buffer.from(await decodeCompact(file, expected.length, "P6T1")), expected);
  await assert.rejects(decodeCompact(file, expected.length, "P5T1"), /header/);
  assert.ok(p7.widths.includes(width));
  header.write(p7.encoding);
  const packed = Buffer.concat([header, brotliCompressSync(Buffer.concat([code, code]))]);
  assert.deepEqual(Buffer.from(await decodeCompact(packed, expected.length, p7.encoding)), expected);
  await assert.rejects(decodeCompact(packed, expected.length, p7.prior), /header/);
  await assert.rejects(decodeCompact(packed.subarray(0, 43), expected.length, p7.encoding));
  const bomb = Buffer.concat([header, brotliCompressSync(Buffer.alloc(expected.length + 1))]);
  await assert.rejects(decodeCompact(bomb, expected.length, p7.encoding), /Oversized/);
  packed[8] ^= 1;
  await assert.rejects(decodeCompact(packed, expected.length, p7.encoding), /digest/);
  file[8] ^= 1;
  await assert.rejects(decodeCompact(file, expected.length, "P6T1"), /digest/);
});

test("P7 pulls multiple blocks and rejects an incomplete final block", async () => {
  const raw = Buffer.alloc(150000);
  const code = Buffer.alloc(13 + 3 * 6);
  code[0] = 20;
  code.writeUInt32LE(3, 1);
  code.writeUInt32LE(52, 5);
  code.writeInt32LE(80, 9);
  for (let i = 0; i < 3; i++) {
    raw.writeUInt32LE(52 - 24*i, i*4);
    raw.writeUInt32LE(80 + i*20, 12 + i*20);
    raw.writeUInt32LE(4, 16 + i*20);
    raw.writeUInt32LE(3, 20 + i*20);
  }
  raw.fill(13, 72);
  const literal = Buffer.alloc(5);
  literal.writeUInt32LE(raw.length - 72, 1);
  const header = Buffer.alloc(40);
  header.write(p7.encoding);
  header.writeUInt32LE(raw.length, 4);
  createHash("sha256").update(raw).digest().copy(header, 8);
  const payload = brotliCompressSync(Buffer.concat([code, literal, raw.subarray(72)]));
  const file = Buffer.concat([header, payload]);
  assert.deepEqual(Buffer.from(await decodeCompact(file, raw.length, p7.encoding)), raw);
  await assert.rejects(decodeCompact(file.subarray(0, -1), raw.length, p7.encoding));
});
