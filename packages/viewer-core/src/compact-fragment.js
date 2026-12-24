import { inflateBrotli } from "./brotli.js";

// Restore the original FlatBuffer, including padding, before That Open reads it.
export async function decodeCompact(bytes, expected, encoding = "P5T1") {
  const brotli = encoding === "P7T1";
  const delta = brotli || encoding === "P6T1";
  if (!Number.isSafeInteger(expected) || expected < 8 || expected > 256 * 1024 * 1024 ||
      (!delta && encoding !== "P5T1") || bytes.length <= 40 || String.fromCharCode(...bytes.subarray(0, 4)) !== encoding ||
      new DataView(bytes.buffer, bytes.byteOffset, 8).getUint32(4, true) !== expected) {
    throw new Error("Invalid Compact header or size");
  }
  if (!globalThis.crypto?.subtle || (!brotli && typeof DecompressionStream === "undefined")) {
    throw new Error("Compact requires HTTPS or localhost and a supported decoder");
  }
  // Each run saves more than its framing overhead. Bound inflation even for
  // a malformed compressed stream, before reading any commands.
  const commands = new Uint8Array(expected);
  let length;
  if (brotli) {
    length = await inflateBrotli(bytes.subarray(40), commands);
  } else {
    const reader = new Blob([bytes.subarray(40)]).stream()
      .pipeThrough(new DecompressionStream("deflate")).getReader();
    length = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.length > expected) {
        await reader.cancel();
        throw new Error("Oversized Compact command stream");
      }
      commands.set(value, length);
      length += value.length;
    }
  }
  const src = new DataView(commands.buffer, 0, length);
  const out = new Uint8Array(expected);
  const dst = new DataView(out.buffer);
  let pos = 0, cursor = 0;
  function read() {
    const n = src.getUint32(pos, true);
    pos += 4;
    return n;
  }
  function copy(n) {
    if (pos + n > length || cursor + n > expected) throw new Error("Invalid Compact literal");
    out.set(commands.subarray(pos, pos + n), cursor);
    pos += n;
    cursor += n;
  }
  while (pos < length) {
    const stride = src.getUint8(pos++);
    const count = read();
    if (!count) throw new Error("Empty Compact command");
    if (stride === 0) {
      copy(count);
      continue;
    }
    if (stride !== 20 && stride !== 24) throw new Error("Unknown Compact command");
    const offset = read(), displacement = read();
    const gap = offset - 4 - (count - 1) * (stride + 4);
    const size = stride === 20 ? 6 : 12;
    if (gap < 0 || gap > 8 || cursor + gap + count * (stride + 4) > expected ||
        pos + gap + count * size > length) throw new Error("Invalid Compact triangle run");
    for (let i = 0; i < count; i++, cursor += 4) {
      dst.setUint32(cursor, offset - i * (stride + 4), true);
    }
    copy(gap);
    for (let i = 0; i < count; i++, cursor += stride) {
      dst.setUint32(cursor, displacement + i * stride, true);
      dst.setUint32(cursor + 4, 4, true);
      dst.setUint32(cursor + 8, 3, true);
      if (!delta || i === 0) {
        for (let j = 0; j < size; j++) out[cursor + 12 + j] = commands[pos++];
      } else {
        // DataView writes wrap to the index width. The prior triple is already restored.
        const width = size / 3;
        for (let j = 0; j < size; j += width, pos += width) {
          const at = cursor + 12 + j;
          if (width === 2) dst.setUint16(at, dst.getUint16(at - stride, true) + src.getUint16(pos, true), true);
          else dst.setUint32(at, dst.getUint32(at - stride, true) + src.getUint32(pos, true), true);
        }
      }
    }
  }
  if (cursor !== expected) throw new Error("Incomplete Compact output");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", out));
  if (!digest.every((v, i) => bytes[8 + i] === v)) throw new Error("Compact digest mismatch");
  return out;
}
