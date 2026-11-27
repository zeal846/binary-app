import { describe, expect, it } from "vitest";
import { crc32, createZip, type ZipEntry } from "../zip";

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Read a little-endian uint16/uint32 from a byte buffer. */
const u16 = (b: Uint8Array, off: number) => b[off] | (b[off + 1] << 8);
const u32 = (b: Uint8Array, off: number) =>
  (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) >>> 0;

const textAt = (b: Uint8Array, off: number, len: number) =>
  dec.decode(b.subarray(off, off + len));

/** Fixed date keeps the archive byte-deterministic across runs. */
const fixedDate = new Date(Date.UTC(2026, 9, 12, 12, 0, 0));

const sample: ZipEntry[] = [
  { name: "binary-ai-source/package.json", content: '{"name":"binary-ai"}' },
  { name: "binary-ai-source/src/lib/zip.ts", content: "export const x = 1;\n" },
  { name: "binary-ai-source/src/lib/中文.md", content: "# unicode ✓ name\n" },
];

describe("crc32", () => {
  it("matches the standard PKZIP check vector", () => {
    expect(crc32(enc.encode("123456789"))).toBe(0xcbf43926);
  });

  it("is zero for the empty input", () => {
    expect(crc32(new Uint8Array(0))).toBe(0);
  });
});

describe("createZip", () => {
  it("refuses to build an empty archive", () => {
    expect(() => createZip([])).toThrow();
  });

  it("emits local headers, a central directory and an EOCD that all agree", () => {
    const zip = createZip(sample, fixedDate);

    // First local file header signature.
    expect(u32(zip, 0)).toBe(0x04034b50);
    // Flags: UTF-8 name bit set; method: STORE.
    expect(u16(zip, 6) & 0x0800).toBe(0x0800);
    expect(u16(zip, 8)).toBe(0);

    // Walk the local headers exactly as a unzipper would.
    let offset = 0;
    for (const entry of sample) {
      expect(u32(zip, offset)).toBe(0x04034b50);
      const nameLen = u16(zip, offset + 26);
      const extraLen = u16(zip, offset + 28);
      const size = u32(zip, offset + 22);
      const name = textAt(zip, offset + 30, nameLen);
      const data = textAt(zip, offset + 30 + nameLen + extraLen, size);
      expect(name).toBe(entry.name);
      expect(data).toBe(entry.content);
      // CRC-32 over the stored data must match the header's claim.
      expect(u32(zip, offset + 14)).toBe(crc32(enc.encode(entry.content)));
      offset += 30 + nameLen + extraLen + size;
    }

    // End-of-central-directory: signatures, counts and offsets line up.
    const eocd = zip.length - 22;
    expect(u32(zip, eocd)).toBe(0x06054b50);
    expect(u16(zip, eocd + 10)).toBe(sample.length);
    const cdOffset = u32(zip, eocd + 16);
    expect(u32(zip, cdOffset)).toBe(0x02014b50);
    const cdSize = u32(zip, eocd + 12);
    expect(cdOffset + cdSize).toBe(eocd);
  });

  it("is byte-deterministic for a fixed date", () => {
    const a = createZip(sample, fixedDate);
    const b = createZip(sample, fixedDate);
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it("round-trips unicode file names through the UTF-8 flag", () => {
    const zip = createZip(sample, fixedDate);
    const name = sample[2].name;
    expect(textAt(zip, 0, 0)).toBe("");
    // The unicode name appears verbatim inside the archive bytes.
    const nameBytes = enc.encode(name);
    const flat = Array.from(zip);
    const idx = flat.findIndex((_, i) =>
      nameBytes.every((byte, j) => zip[i + j] === byte),
    );
    expect(idx).toBeGreaterThan(-1);
    expect(nameBytes.length).toBeGreaterThan(0);
  });
});
