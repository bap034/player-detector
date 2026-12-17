// Writes a zip file with its files stored as they are (video doesn't compress), so it can be assembled from
// pieces without holding the files in memory. Pure: it lays out header bytes around the files' own data,
// which it passes through untouched (the page passes Blobs, tests pass bytes). Uses the ZIP64 extension when
// a file, the whole zip or the number of files is past the classic format's limits (4 GB, 65,535 files).

const LIMIT = 0xffffffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 of bytes, continuing from crc (0 to start): crc32(b, crc32(a)) is the CRC of a then b. */
export function crc32(bytes, crc = 0) {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

/**
 * The zip as parts in order: Uint8Array (headers) and each file's data as given.
 * files: [{name (may contain '/'), data, size (bytes), crc (crc32 of the data)}].
 * date: stored as the files' modified time. forceZip64: use the large-file records even when not needed.
 */
export function zipParts(files, {date = new Date(), forceZip64 = false} = {}) {
  const encoder = new TextEncoder();
  const [time, day] = dosTime(date);
  const parts = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const big = forceZip64 || file.size >= LIMIT || offset >= LIMIT;
    // A local header's ZIP64 field holds both sizes.
    const localExtra = big ? concat(u16(1), u16(16), u64(file.size), u64(file.size)) : new Uint8Array(0);
    const local = concat(u32(0x04034b50), u16(big ? 45 : 20), u16(0x0800), u16(0), u16(time), u16(day), u32(file.crc),
      u32(big ? LIMIT : file.size), u32(big ? LIMIT : file.size), u16(name.length), u16(localExtra.length), name, localExtra);
    parts.push(local, file.data);
    // The central record's ZIP64 field holds only the values its header says are too large, in this order.
    const centralBig = forceZip64 || file.size >= LIMIT;
    const offsetBig = forceZip64 || offset >= LIMIT;
    const fields = [...(centralBig ? [u64(file.size), u64(file.size)] : []), ...(offsetBig ? [u64(offset)] : [])];
    const extra = fields.length ? concat(u16(1), u16(fields.length * 8), ...fields) : new Uint8Array(0);
    central.push(concat(u32(0x02014b50), u16(0x0300 | 45), u16(fields.length ? 45 : 20), u16(0x0800), u16(0), u16(time), u16(day),
      u32(file.crc), u32(centralBig ? LIMIT : file.size), u32(centralBig ? LIMIT : file.size), u16(name.length), u16(extra.length),
      u16(0), u16(0), u16(0), u32((0o100644 << 16) >>> 0), u32(offsetBig ? LIMIT : offset), name, extra));
    offset += local.length + file.size;
  }
  const directory = concat(...central);
  const count = files.length;
  const big = forceZip64 || count >= 0xffff || offset >= LIMIT || directory.length >= LIMIT;
  parts.push(directory);
  if (big) {
    const recordAt = offset + directory.length;
    parts.push(concat(u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(count), u64(count),
      u64(directory.length), u64(offset)));
    parts.push(concat(u32(0x07064b50), u32(0), u64(recordAt), u32(1)));
  }
  parts.push(concat(u32(0x06054b50), u16(0), u16(0), u16(big ? 0xffff : count), u16(big ? 0xffff : count),
    u32(big ? LIMIT : directory.length), u32(big ? LIMIT : offset), u16(0)));
  return parts;
}

/** MS-DOS time and date words (local time, 2-second steps, from 1980). */
function dosTime(date) {
  const year = Math.max(1980, date.getFullYear());
  return [(date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()];
}

function u16(value) { return new Uint8Array([value & 0xff, (value >> 8) & 0xff]); }
function u32(value) { const bytes = new Uint8Array(4); new DataView(bytes.buffer).setUint32(0, value >>> 0, true); return bytes; }
function u64(value) { const bytes = new Uint8Array(8); new DataView(bytes.buffer).setBigUint64(0, BigInt(value), true); return bytes; }

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
