// Cuts a clip out of an MP4 without re-encoding: the clip's samples are copied byte for byte, so cutting is
// fast and loses nothing. Pure: it describes the new file as parts (new header bytes, and byte ranges of the
// source to copy), which the page turns into a Blob of File slices and node tests read directly.
//
// Video can only start decoding at a keyframe (every few seconds), so a clip takes its samples from the
// keyframe at or before the start, and an edit list tells players to begin showing at the exact start.
// Audio is cut the same way. Samples go in one run per track (video, then audio); fine for files that are
// read whole or with range requests.

const MOVIE_TIMESCALE = 1000;

/**
 * Which samples a clip from start_s to end_s needs, per track (movie from readMovie):
 * [{track, first, last (sample indexes in decode order), mediaStart (new media time of start_s)}].
 */
export function planClip(movie, start_s, end_s) {
  if (!(end_s > start_s)) throw Error('A clip must end after it starts');
  const video = movie.tracks.find(track => track.kind === 'vide');
  const plans = [];
  for (const track of [video, ...movie.tracks.filter(track => track.kind === 'soun')]) {
    const samples = track.samples;
    if (!samples.length) continue;
    // Presentation time t is media time t * timescale + shift.
    const startMedia = Math.round(start_s * track.timescale) + track.shift;
    const endMedia = Math.round(end_s * track.timescale) + track.shift;
    let first;
    if (track.kind === 'vide') {
      first = 0;
      samples.forEach((sample, index) => { if (sample.key && sample.cts <= startMedia) first = index; });
    } else {
      first = samples.findIndex(sample => sample.dts + sample.duration > startMedia);
      if (first < 0) continue;
    }
    let last = first;
    while (last + 1 < samples.length && samples[last + 1].dts < endMedia) last++;
    plans.push({track, first, last, mediaStart: Math.max(0, startMedia - samples[first].dts)});
  }
  if (!plans.length || plans[0].track.kind !== 'vide') throw Error('The clip has no video');
  return {start_s, end_s, tracks: plans};
}

/** The clip's size in bytes (samples only; the header adds a little). */
export function clipBytes(plan) {
  let total = 0;
  for (const {track, first, last} of plan.tracks) for (let i = first; i <= last; i++) total += track.samples[i].size;
  return total;
}

/**
 * The clip as parts in file order: Uint8Array (new bytes) or {offset, size} (a range of the source file).
 * Consecutive source samples are merged into one range.
 */
export function writeClip(plan) {
  const duration = Math.round((plan.end_s - plan.start_s) * MOVIE_TIMESCALE);
  const ranges = [];
  // Header size does not depend on the chunk offsets' values, so lay out once with zeros, then for real.
  const layout = chunkOffsets => moovBox(plan, duration, chunkOffsets);
  const ftyp = box('ftyp', ascii('isom'), u32(512), ascii('isom'), ascii('iso2'), ascii('avc1'), ascii('mp41'));
  const draftMoov = layout(plan.tracks.map(() => 0));
  const sampleBytes = clipBytes(plan);
  const large = sampleBytes + 16 > 0xffffffff;
  const mdatHeader = large ? concat(u32(1), ascii('mdat'), u64(sampleBytes + 16)) : concat(u32(sampleBytes + 8), ascii('mdat'));
  let at = ftyp.length + draftMoov.length + mdatHeader.length;
  const offsets = [];
  for (const {track, first, last} of plan.tracks) {
    offsets.push(at);
    for (let i = first; i <= last; i++) {
      const sample = track.samples[i];
      const previous = ranges.at(-1);
      if (previous && previous.offset + previous.size === sample.offset) previous.size += sample.size;
      else ranges.push({offset: sample.offset, size: sample.size});
      at += sample.size;
    }
  }
  const moov = layout(offsets);
  if (moov.length !== draftMoov.length) throw Error('Clip header changed size');
  return [ftyp, moov, mdatHeader, ...ranges];
}

function moovBox(plan, duration, chunkOffsets) {
  const traks = plan.tracks.map((part, index) => trakBox(part, index + 1, duration, chunkOffsets[index]));
  return box('moov', mvhd(duration, plan.tracks.length + 1), ...traks);
}

function trakBox({track, first, last, mediaStart}, id, duration, chunkOffset) {
  const samples = track.samples.slice(first, last + 1);
  const mediaDuration = samples.reduce((sum, sample) => sum + sample.duration, 0);
  const video = track.kind === 'vide';
  const tkhd = fullBox('tkhd', 0, 3, u32(0), u32(0), u32(id), u32(0), u32(duration), u32(0), u32(0),
    u16(0), u16(0), u16(video ? 0 : 0x0100), u16(0), MATRIX, u32(video ? track.width << 16 : 0), u32(video ? track.height << 16 : 0));
  // Show from the exact start: the media before mediaStart decodes but is not shown.
  const elst = fullBox('elst', 0, 0, u32(1), u32(duration), u32(mediaStart), u16(1), u16(0));
  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(track.timescale), u32(mediaDuration), u16(0x55c4), u16(0));
  const hdlr = fullBox('hdlr', 0, 0, u32(0), ascii(track.kind), u32(0), u32(0), u32(0),
    ascii(video ? 'VideoHandler\0' : 'SoundHandler\0'));
  const header = video ? fullBox('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0)) : fullBox('smhd', 0, 0, u16(0), u16(0));
  const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));
  const tables = [track.stsd, stts(samples)];
  const offsets = samples.map(sample => sample.cts - sample.dts);
  if (offsets.some(offset => offset !== 0)) tables.push(ctts(offsets));
  if (video && samples.some(sample => !sample.key)) tables.push(stss(samples));
  tables.push(fullBox('stsc', 0, 0, u32(1), u32(1), u32(samples.length), u32(1)));
  tables.push(fullBox('stsz', 0, 0, u32(0), u32(samples.length), ...samples.map(sample => u32(sample.size))));
  tables.push(fullBox('stco', 0, 0, u32(1), u32(chunkOffset)));
  return box('trak', tkhd, box('edts', elst),
    box('mdia', mdhd, hdlr, box('minf', header, dinf, box('stbl', ...tables))));
}

function mvhd(duration, nextTrack) {
  return fullBox('mvhd', 0, 0, u32(0), u32(0), u32(MOVIE_TIMESCALE), u32(duration), u32(0x00010000), u16(0x0100), u16(0),
    u32(0), u32(0), MATRIX, ...Array.from({length: 6}, () => u32(0)), u32(nextTrack));
}

function stts(samples) {
  const runs = [];
  for (const sample of samples) {
    const run = runs.at(-1);
    if (run && run.delta === sample.duration) run.count++;
    else runs.push({count: 1, delta: sample.duration});
  }
  return fullBox('stts', 0, 0, u32(runs.length), ...runs.flatMap(run => [u32(run.count), u32(run.delta)]));
}

function ctts(offsets) {
  const runs = [];
  for (const offset of offsets) {
    const run = runs.at(-1);
    if (run && run.offset === offset) run.count++;
    else runs.push({count: 1, offset});
  }
  const signed = offsets.some(offset => offset < 0);
  return fullBox('ctts', signed ? 1 : 0, 0, u32(runs.length), ...runs.flatMap(run => [u32(run.count), signed ? i32(run.offset) : u32(run.offset)]));
}

function stss(samples) {
  const keys = samples.map((sample, index) => (sample.key ? index + 1 : 0)).filter(Boolean);
  return fullBox('stss', 0, 0, u32(keys.length), ...keys.map(u32));
}

// ---- bytes ----

const MATRIX = concat(...[0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].map(value => u32(value)));

function u16(value) { return new Uint8Array([(value >> 8) & 0xff, value & 0xff]); }
function u32(value) { const bytes = new Uint8Array(4); new DataView(bytes.buffer).setUint32(0, value >>> 0); return bytes; }
function i32(value) { const bytes = new Uint8Array(4); new DataView(bytes.buffer).setInt32(0, value); return bytes; }
function u64(value) { const bytes = new Uint8Array(8); new DataView(bytes.buffer).setBigUint64(0, BigInt(value)); return bytes; }
function ascii(text) { return new Uint8Array([...text].map(character => character.charCodeAt(0))); }

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function box(type, ...parts) {
  const body = concat(...parts);
  return concat(u32(body.length + 8), ascii(type), body);
}

function fullBox(type, version, flags, ...parts) {
  return box(type, new Uint8Array([version, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff]), ...parts);
}
