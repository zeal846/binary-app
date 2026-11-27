/**
 * Minimal, dependency-free ZIP writer (STORE method, no compression).
 *
 * Used by the operator's "Download source code" export: source text files are
 * already compressed on disk, so STORE is the honest format — every byte the
 * operator downloads is exactly the byte the project ships, and the archive
 * opens in any unzip tool (verified structurally in zip.test.ts and with a
 * real unzipper during integration).
 *
 * Spec references: PKWARE APPNOTE local file header (0x04034b50), central
 * directory entry (0x02014b50) and end-of-central-directory (0x06054b50).
 */

export interface ZipEntry {
  /** Archive-relative path, e.g. "binary-ai-source/src/lib/zip.ts". */
  name: string;
  /** File content (UTF-8 text). */
  content: string;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let bit = 0; bit < 8; bit++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (PKZIP polynomial) of raw bytes. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** DOS timestamp pair (the archive's fixed, reproducible modification time). */
function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear());
  return {
    // HH:MM:SS → 5-bit hours, 6-bit minutes, 5-bit halves of a second.
    time:
      ((date.getHours() & 0x1f) << 11) |
      ((date.getMinutes() & 0x3f) << 5) |
      ((date.getSeconds() / 2) & 0x1f),
    // YYYY-MM-DD → 7-bit year offset, 4-bit month, 5-bit day.
    date: (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f),
  };
}

/**
 * Build a complete ZIP archive as raw bytes. Entries are STOREd verbatim with
 * the UTF-8 name flag (bit 11) set, so non-ASCII paths round-trip correctly.
 * Deterministic for a fixed `date` — tests parse the output back byte-exactly.
 */
export function createZip(entries: ZipEntry[], date = new Date()): Uint8Array {
  if (entries.length === 0) {
    throw new Error("Cannot build an empty ZIP archive.");
  }
  const encoder = new TextEncoder();
  const { time, date: dosDate } = dosDateTime(date);
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = encoder.encode(entry.content);
    const crc = crc32(data);
    if (data.length > 0xffffffff || offset > 0xffffffff) {
      throw new Error("ZIP64 is not supported — export too large.");
    }

    // ---- Local file header + payload ----
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); // local file header signature
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // flags: UTF-8 names
    lv.setUint16(8, 0, true); // method: STORE
    lv.setUint16(10, time, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true); // compressed size
    lv.setUint32(22, data.length, true); // uncompressed size
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // extra field length
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    localParts.push(local);

    // ---- Central directory entry ----
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); // central directory signature
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // flags: UTF-8 names
    cv.setUint16(10, 0, true); // method: STORE
    cv.setUint16(12, time, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true); // local header offset
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  // ---- End of central directory ----
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // EOCD signature
  ev.setUint16(8, entries.length, true); // entries on this disk
  ev.setUint16(10, entries.length, true); // total entries
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true); // central directory offset

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

/**
 * Trigger a browser download of raw bytes as `filename` (application/zip).
 * Follows the same object-URL + anchor pattern as downloadCsvFile in csv.ts.
 */
export function downloadZipFile(filename: string, bytes: Uint8Array): void {
  // Copy into a fresh ArrayBuffer-backed view so the BlobPart typing accepts
  // it across DOM lib versions (Uint8Array<ArrayBufferLike> is not always one).
  const blob = new Blob([bytes.slice().buffer as ArrayBuffer], {
    type: "application/zip",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
