// Reads the video track's sample table from an MP4 file (the ISO base media format phones and Veo use),
// so frames can be fed to a WebCodecs VideoDecoder without playing the video. Pure: no DOM; it reads the
// file through a function you pass, so it works with a browser File and with Node.
//
// Covers plain (non-fragmented) MP4 with H.264 (avc1/avc3) or H.265 (hvc1/hev1) video.

/** read(offset, length) → Promise<Uint8Array>; size: the file's length in bytes. */
export async function readVideoTrack(read, size) {
  const moov = await findTopLevel(read, size, 'moov');
  if (!moov) throw Error('Not an MP4 file this scanner can read (no movie header found)');
  const data = await read(moov.offset, moov.size);
  for (const trak of children(data, moov.headerSize, data.length, 'trak')) {
    const track = parseTrak(data, trak);
    if (track) return track;
  }
  throw Error('No video track found in this file');
}

async function findTopLevel(read, size, type) {
  let offset = 0;
  while (offset + 8 <= size) {
    const head = await read(offset, Math.min(16, size - offset));
    const view = dataView(head);
    let boxSize = view.getUint32(0);
    let headerSize = 8;
    if (boxSize === 1) {
      boxSize = Number(view.getBigUint64(8));
      headerSize = 16;
    } else if (boxSize === 0) {
      boxSize = size - offset;
    }
    if (boxSize < headerSize) return null;
    if (fourcc(head, 4) === type) return {offset, size: boxSize, headerSize};
    offset += boxSize;
  }
  return null;
}

function dataView(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function fourcc(bytes, at) {
  return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
}

/** Boxes directly inside [start, end) of data: {type, start (of header), body, end}. */
function boxes(data, start, end) {
  const view = dataView(data);
  const found = [];
  let at = start;
  while (at + 8 <= end) {
    let size = view.getUint32(at);
    let body = at + 8;
    if (size === 1) {
      size = Number(view.getBigUint64(at + 8));
      body = at + 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < 8 || at + size > end) break;
    found.push({type: fourcc(data, at + 4), start: at, body, end: at + size});
    at += size;
  }
  return found;
}

function children(data, start, end, type) {
  return boxes(data, start, end).filter(box => box.type === type);
}

/** The first box along a path of types, e.g. find(data, trak, 'mdia', 'minf', 'stbl'). */
function find(data, box, ...path) {
  let current = box;
  for (const type of path) {
    current = children(data, current.body, current.end, type)[0];
    if (!current) return null;
  }
  return current;
}

function parseTrak(data, trak) {
  const view = dataView(data);
  const hdlr = find(data, trak, 'mdia', 'hdlr');
  if (!hdlr || fourcc(data, hdlr.body + 8) !== 'vide') return null;

  const mdhd = find(data, trak, 'mdia', 'mdhd');
  const version = data[mdhd.body];
  const timescale = view.getUint32(mdhd.body + (version === 1 ? 20 : 12));
  const duration = version === 1 ? Number(view.getBigUint64(mdhd.body + 24)) : view.getUint32(mdhd.body + 16);

  const stbl = find(data, trak, 'mdia', 'minf', 'stbl');
  const entry = parseSampleEntry(data, find(data, stbl, 'stsd'));
  const samples = sampleTable(data, stbl);

  // An edit list can start the presentation part-way into the media; line times up with playback.
  const elst = find(data, trak, 'edts', 'elst');
  let shift = 0;
  if (elst) {
    const v = data[elst.body];
    const count = view.getUint32(elst.body + 4);
    for (let i = 0, at = elst.body + 8; i < count; i++, at += v === 1 ? 20 : 12) {
      const mediaTime = v === 1 ? Number(view.getBigInt64(at + 8)) : view.getInt32(at + 4);
      if (mediaTime >= 0) {
        shift = mediaTime;
        break;
      }
    }
  }
  for (const sample of samples) sample.cts -= shift;

  return {...entry, timescale, duration_s: duration / timescale, samples};
}

/** Codec string, coded size and decoder description from the first sample entry. */
function parseSampleEntry(data, stsd) {
  const view = dataView(data);
  const entry = boxes(data, stsd.body + 8, stsd.end)[0];
  const width = view.getUint16(entry.body + 24);
  const height = view.getUint16(entry.body + 26);
  const inner = boxes(data, entry.body + 78, entry.end);
  const config = inner.find(box => box.type === 'avcC' || box.type === 'hvcC');
  if (!config) throw Error(`Unsupported video codec "${entry.type}": this scanner reads H.264 and H.265`);
  const description = data.slice(config.body, config.end);
  const codec = config.type === 'avcC' ? avcCodec(entry.type, description) : hevcCodec(entry.type, description);
  return {codec, codedWidth: width, codedHeight: height, description};
}

const hex = (value, digits = 2) => value.toString(16).toUpperCase().padStart(digits, '0');

/** "avc1.64002A" from the avcC profile, compatibility and level bytes. */
export function avcCodec(type, avcC) {
  return `${type}.${hex(avcC[1])}${hex(avcC[2])}${hex(avcC[3])}`.replace(/\.(.*)/, (_, rest) => `.${rest.toLowerCase()}`);
}

/** "hvc1.1.6.L120.B0" from the hvcC header, as WebCodecs and MSE expect. */
export function hevcCodec(type, hvcC) {
  const space = ['', 'A', 'B', 'C'][hvcC[1] >> 6];
  const tier = (hvcC[1] >> 5) & 1 ? 'H' : 'L';
  const profile = hvcC[1] & 0x1f;
  let compat = (hvcC[2] << 24 | hvcC[3] << 16 | hvcC[4] << 8 | hvcC[5]) >>> 0;
  let reversed = 0;
  for (let bit = 0; bit < 32; bit++) {
    reversed = (reversed << 1) | (compat & 1);
    compat >>>= 1;
  }
  const constraints = [...hvcC.slice(6, 12)];
  while (constraints.length && constraints.at(-1) === 0) constraints.pop();
  const parts = [type, `${space}${profile}`, (reversed >>> 0).toString(16).toUpperCase(), `${tier}${hvcC[12]}`,
    ...constraints.map(byte => hex(byte))];
  return parts.join('.');
}

/** Every sample in decode order: {offset, size, dts, cts, key}. Times are in the track's timescale. */
function sampleTable(data, stbl) {
  const view = dataView(data);
  const box = type => find(data, stbl, type);

  const stsz = box('stsz');
  const fixedSize = view.getUint32(stsz.body + 4);
  const count = view.getUint32(stsz.body + 8);
  const sizes = Array.from({length: count}, (_, i) => fixedSize || view.getUint32(stsz.body + 12 + i * 4));

  const stco = box('stco') ?? box('co64');
  const chunkCount = view.getUint32(stco.body + 4);
  const chunkOffsets = Array.from({length: chunkCount}, (_, i) => stco.type === 'co64'
    ? Number(view.getBigUint64(stco.body + 8 + i * 8)) : view.getUint32(stco.body + 8 + i * 4));

  const stsc = box('stsc');
  const runs = Array.from({length: view.getUint32(stsc.body + 4)}, (_, i) => ({
    firstChunk: view.getUint32(stsc.body + 8 + i * 12),
    perChunk: view.getUint32(stsc.body + 12 + i * 12),
  }));

  const samples = [];
  let index = 0;
  for (let chunk = 1, run = 0; chunk <= chunkCount && index < count; chunk++) {
    while (run + 1 < runs.length && runs[run + 1].firstChunk <= chunk) run++;
    let offset = chunkOffsets[chunk - 1];
    for (let i = 0; i < runs[run].perChunk && index < count; i++, index++) {
      samples.push({offset, size: sizes[index], dts: 0, cts: 0, key: false});
      offset += sizes[index];
    }
  }

  const stts = box('stts');
  let dts = 0;
  index = 0;
  for (let i = 0, entries = view.getUint32(stts.body + 4); i < entries; i++) {
    const runLength = view.getUint32(stts.body + 8 + i * 8);
    const delta = view.getUint32(stts.body + 12 + i * 8);
    for (let j = 0; j < runLength && index < samples.length; j++, index++) {
      samples[index].dts = dts;
      samples[index].cts = dts;
      dts += delta;
    }
  }

  const ctts = box('ctts');
  if (ctts) {
    const signed = data[ctts.body] === 1;
    index = 0;
    for (let i = 0, entries = view.getUint32(ctts.body + 4); i < entries; i++) {
      const runLength = view.getUint32(ctts.body + 8 + i * 8);
      const offset = signed ? view.getInt32(ctts.body + 12 + i * 8) : view.getUint32(ctts.body + 12 + i * 8);
      for (let j = 0; j < runLength && index < samples.length; j++, index++) samples[index].cts += offset;
    }
  }

  const stss = box('stss');
  if (stss) {
    for (let i = 0, entries = view.getUint32(stss.body + 4); i < entries; i++) {
      const sample = samples[view.getUint32(stss.body + 8 + i * 4) - 1];
      if (sample) sample.key = true;
    }
  } else {
    for (const sample of samples) sample.key = true;
  }
  return samples;
}
