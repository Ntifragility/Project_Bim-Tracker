// Zero-dependency PKZIP Store (method 0) archive builder for browser & Node.
//
// Produces standard ZIP archives with UTF-8 filenames (general purpose bit 11)
// and IEEE 802.3 CRC-32 checksums, readable by Windows Explorer, macOS Finder,
// Linux unzip, 7-Zip, and Python zipfile.

const TEXT_ENCODER = new TextEncoder();

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  return { dosTime, dosDate };
}

/**
 * Builds an uncompressed PKZIP archive from `{ name, data }` entries.
 *
 * @param {Array<{ name: string, data: Uint8Array | ArrayBuffer | string }>} entries
 * @returns {Uint8Array}
 */
export function createZipStore(entries = []) {
  const { dosTime, dosDate } = dosDateTime();
  const prepared = entries.map((entry) => {
    const nameBytes = TEXT_ENCODER.encode(String(entry.name || 'file'));
    let dataBytes;
    if (entry.data instanceof Uint8Array) {
      dataBytes = entry.data;
    } else if (entry.data instanceof ArrayBuffer) {
      dataBytes = new Uint8Array(entry.data);
    } else if (ArrayBuffer.isView(entry.data)) {
      dataBytes = new Uint8Array(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength);
    } else {
      dataBytes = TEXT_ENCODER.encode(String(entry.data ?? ''));
    }
    return {
      nameBytes,
      dataBytes,
      crc: crc32(dataBytes),
    };
  });

  let localTotalSize = 0;
  let cdTotalSize = 0;
  for (const item of prepared) {
    localTotalSize += 30 + item.nameBytes.byteLength + item.dataBytes.byteLength;
    cdTotalSize += 46 + item.nameBytes.byteLength;
  }

  const totalSize = localTotalSize + cdTotalSize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  let offset = 0;
  const localOffsets = [];

  // 1. Local file headers + file payloads
  for (const item of prepared) {
    localOffsets.push(offset);
    view.setUint32(offset, 0x04034b50, true);            // local file header signature
    view.setUint16(offset + 4, 20, true);                // version needed (2.0)
    view.setUint16(offset + 6, 0x0800, true);            // UTF-8 filename flag
    view.setUint16(offset + 8, 0, true);                 // compression method: Store
    view.setUint16(offset + 10, dosTime, true);
    view.setUint16(offset + 12, dosDate, true);
    view.setUint32(offset + 14, item.crc, true);
    view.setUint32(offset + 18, item.dataBytes.byteLength, true);
    view.setUint32(offset + 22, item.dataBytes.byteLength, true);
    view.setUint16(offset + 26, item.nameBytes.byteLength, true);
    view.setUint16(offset + 28, 0, true);                // extra field length
    offset += 30;
    out.set(item.nameBytes, offset);
    offset += item.nameBytes.byteLength;
    out.set(item.dataBytes, offset);
    offset += item.dataBytes.byteLength;
  }

  // 2. Central directory records
  const cdOffset = offset;
  for (let i = 0; i < prepared.length; i += 1) {
    const item = prepared[i];
    view.setUint32(offset, 0x02014b50, true);            // central dir header signature
    view.setUint16(offset + 4, 20, true);                // version made by
    view.setUint16(offset + 6, 20, true);                // version needed
    view.setUint16(offset + 8, 0x0800, true);            // UTF-8 filename flag
    view.setUint16(offset + 10, 0, true);                // compression method: Store
    view.setUint16(offset + 12, dosTime, true);
    view.setUint16(offset + 14, dosDate, true);
    view.setUint32(offset + 16, item.crc, true);
    view.setUint32(offset + 20, item.dataBytes.byteLength, true);
    view.setUint32(offset + 24, item.dataBytes.byteLength, true);
    view.setUint16(offset + 28, item.nameBytes.byteLength, true);
    view.setUint16(offset + 30, 0, true);                // extra length
    view.setUint16(offset + 32, 0, true);                // comment length
    view.setUint16(offset + 34, 0, true);                // disk number start
    view.setUint16(offset + 36, 0, true);                // internal file attrs
    view.setUint32(offset + 38, 0, true);                // external file attrs
    view.setUint32(offset + 42, localOffsets[i], true);  // local header offset
    offset += 46;
    out.set(item.nameBytes, offset);
    offset += item.nameBytes.byteLength;
  }

  // 3. End of central directory record (EOCD)
  view.setUint32(offset, 0x06054b50, true);
  view.setUint16(offset + 4, 0, true);                   // disk number
  view.setUint16(offset + 6, 0, true);                   // start disk
  view.setUint16(offset + 8, prepared.length, true);     // entries on this disk
  view.setUint16(offset + 10, prepared.length, true);    // total entries
  view.setUint32(offset + 12, cdTotalSize, true);        // size of central dir
  view.setUint32(offset + 16, cdOffset, true);           // offset of central dir
  view.setUint16(offset + 20, 0, true);                  // comment length

  return out;
}
