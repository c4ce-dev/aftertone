// src/tools/zip.js
//
// Minimal in-browser ZIP encoder — STORE method only (no compression).
// The output is a fully valid .zip file readable by macOS Finder, Windows
// Explorer, and `unzip`. No external dep needed (we'd otherwise need JSZip).
//
// Why "store-only" is fine here:
//   • Our payload is HTML — text content. Even at 30 KB per file × 11 files
//     the total ZIP is < 400 KB, fast to write, fast to download. Compressing
//     would shave ~50% but adds a deflate implementation we don't need.
//   • macOS Finder shows the .zip as a folder when double-clicked, same UX.
//
// Format reference (PKWARE APPNOTE):
//   - Local file header per entry            (signature 0x04034b50)
//   - File name + file data, in stream order
//   - Central directory entry per entry      (signature 0x02014b50)
//   - End-of-central-directory record (EOCD) (signature 0x06054b50)

const TEXT_ENC = new TextEncoder();

// CRC-32 — standard polynomial 0xEDB88320, table-driven for speed.
let _crcTable = null;
function makeCrcTable() {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    t[i] = c >>> 0;
  }
  return t;
}
function crc32(bytes) {
  if (!_crcTable) _crcTable = makeCrcTable();
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    crc = (crc >>> 8) ^ _crcTable[(crc ^ bytes[i]) & 0xFF];
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// Pack a JS Date into MS-DOS time + date 16-bit fields (ZIP legacy format).
function dosDateTime(d) {
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  return { date, time };
}

/**
 * Build a ZIP blob from an array of files.
 *
 * @param {Array<{ name: string, data: string | Uint8Array }>} files
 * @param {Date} [now=new Date()]
 * @returns {Blob}
 */
export function buildZip(files, now = new Date()) {
  const { date: dosDate, time: dosTime } = dosDateTime(now);

  const localChunks = [];      // local headers + names + data
  const centralChunks = [];    // central directory entries
  let runningOffset = 0;

  for (const f of files) {
    const nameBytes = TEXT_ENC.encode(f.name);
    const dataBytes = (f.data instanceof Uint8Array)
      ? f.data
      : TEXT_ENC.encode(String(f.content ?? f.data ?? ''));
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    // ── Local file header (30 bytes + name + data) ──────────────────────
    const lh = new ArrayBuffer(30);
    const lv = new DataView(lh);
    lv.setUint32(0, 0x04034b50, true);  // local file header sig
    lv.setUint16(4, 20, true);          // version needed
    lv.setUint16(6, 0, true);           // general purpose flag
    lv.setUint16(8, 0, true);           // compression method (0 = store)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);       // compressed size (= size, store)
    lv.setUint32(22, size, true);       // uncompressed size
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);          // extra field len
    localChunks.push(new Uint8Array(lh), nameBytes, dataBytes);

    // ── Central directory entry (46 bytes + name) ──────────────────────
    const ch = new ArrayBuffer(46);
    const cv = new DataView(ch);
    cv.setUint32(0, 0x02014b50, true);  // central dir sig
    cv.setUint16(4, 20, true);          // version made by
    cv.setUint16(6, 20, true);          // version needed
    cv.setUint16(8, 0, true);           // flag
    cv.setUint16(10, 0, true);          // method
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);          // extra
    cv.setUint16(32, 0, true);          // comment
    cv.setUint16(34, 0, true);          // disk #
    cv.setUint16(36, 0, true);          // internal attrs
    cv.setUint32(38, 0, true);          // external attrs
    cv.setUint32(42, runningOffset, true); // local header offset
    centralChunks.push(new Uint8Array(ch), nameBytes);

    runningOffset += 30 + nameBytes.length + dataBytes.length;
  }

  // ── End of central directory record (22 bytes) ────────────────────────
  let centralSize = 0;
  for (const c of centralChunks) centralSize += c.length;
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);             // disk #
  ev.setUint16(6, 0, true);             // disk where central starts
  ev.setUint16(8, files.length, true);  // entries on this disk
  ev.setUint16(10, files.length, true); // total entries
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, runningOffset, true);// central dir offset
  ev.setUint16(20, 0, true);            // comment len

  return new Blob([...localChunks, ...centralChunks, new Uint8Array(eocd)],
    { type: 'application/zip' });
}
