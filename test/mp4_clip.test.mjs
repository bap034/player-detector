import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readMovie, readVideoTrack} from '../src/mp4_demux.js';
import {planClip, writeClip, clipBytes} from '../src/mp4_clip.js';

// A made-up movie: 10 s of 10 fps video (a keyframe every 2 s) and 50 audio frames a second, as a sample
// table pointing into a fake source file whose bytes say which sample they are.
const avcEntry = (() => {
  const avcC = [0, 0, 0, 15, ...'avcC'].map(c => typeof c === 'string' ? c.charCodeAt(0) : c).concat([1, 0x64, 0, 0x28, 0xff, 0xe0, 0]);
  const body = new Array(78).fill(0);
  body[24] = 0x07; body[25] = 0x80; body[26] = 0x04; body[27] = 0x38;   // 1920 x 1080
  const entry = [0, 0, 0, 8 + 78 + avcC.length, ...[...'avc1'].map(c => c.charCodeAt(0)), ...body, ...avcC];
  return new Uint8Array([0, 0, 0, 16 + entry.length, ...[...'stsd'].map(c => c.charCodeAt(0)), 0, 0, 0, 0, 0, 0, 0, 1, ...entry]);
})();
const mp4aEntry = new Uint8Array([0, 0, 0, 16 + 8, ...[...'stsd'].map(c => c.charCodeAt(0)), 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 8, ...[...'mp4a'].map(c => c.charCodeAt(0))]);

function fakeMovie() {
  let offset = 1000;
  const video = Array.from({length: 100}, (_, i) => {
    const sample = {offset, size: 100 + (i % 7), dts: i * 3000, cts: i * 3000 + 3000, duration: 3000, key: i % 20 === 0};
    offset += sample.size;
    return sample;
  });
  const audio = Array.from({length: 500}, (_, i) => {
    const sample = {offset, size: 10, dts: i * 960, cts: i * 960, duration: 960, key: true};
    offset += sample.size;
    return sample;
  });
  return {
    timescale: 1000,
    tracks: [
      {kind: 'vide', id: 1, timescale: 30000, stsd: avcEntry, width: 1920, height: 1080, samples: video, shift: 3000},
      {kind: 'soun', id: 2, timescale: 48000, stsd: mp4aEntry, width: 0, height: 0, samples: audio, shift: 0},
    ],
    size: offset,
  };
}

const sourceByte = offset => offset % 251;

/** The clip's bytes, with source ranges filled from the fake source. */
function assemble(parts) {
  const total = parts.reduce((sum, part) => sum + (part instanceof Uint8Array ? part.length : part.size), 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    if (part instanceof Uint8Array) out.set(part, at);
    else for (let i = 0; i < part.size; i++) out[at + i] = sourceByte(part.offset + i);
    at += part instanceof Uint8Array ? part.length : part.size;
  }
  return out;
}

const reader = bytes => [async (offset, length) => bytes.slice(offset, offset + length), bytes.length];

test('a clip starts at the keyframe at or before its start and lasts until its end', () => {
  const movie = fakeMovie();
  // Video presentation time t is media t * 30000 + 3000 (the edit list's shift).
  const plan = planClip(movie, 4.55, 6.0);
  const [video, audio] = plan.tracks;
  assert.equal(video.first, 40, 'keyframe at 4.0 s (sample 40, shown at media 123000 = 4.0 s)');
  assert.equal(video.last, 60, 'up to the last frame decoded before 6.0 s');
  // 4.55 s is media 136500 + 3000 = 139500; the clip's media starts at sample 40's dts, 120000.
  assert.equal(video.mediaStart, 19500);
  assert.equal(audio.first, Math.floor(4.55 * 48000 / 960));
  assert.equal(audio.mediaStart, 4.55 * 48000 - audio.first * 960);
  assert.throws(() => planClip(movie, 5, 5), /must end after/);
});

test('the written clip reads back with the same samples, bytes and an edit list to the exact start', async () => {
  const movie = fakeMovie();
  const plan = planClip(movie, 4.55, 6.0);
  const parts = writeClip(plan);
  const bytes = assemble(parts);
  assert.equal(parts.filter(part => !(part instanceof Uint8Array)).length, 2, 'one source range per track: video and audio are each contiguous');

  const back = await readMovie(...reader(bytes));
  assert.equal(back.timescale, 1000);
  const [video, audio] = back.tracks;
  assert.equal(video.kind, 'vide');
  assert.equal(video.width, 1920);
  assert.deepEqual(video.stsd, avcEntry, 'the sample description is copied whole');
  assert.equal(video.samples.length, 21);
  assert.equal(video.shift, 19500, 'the edit list starts showing at 4.55 s');
  assert.equal(audio.samples.length, plan.tracks[1].last - plan.tracks[1].first + 1);
  const source = movie.tracks[0].samples;
  video.samples.forEach((sample, i) => {
    const original = source[40 + i];
    assert.equal(sample.size, original.size);
    assert.equal(sample.key, original.key, `sample ${i} key`);
    assert.equal(sample.dts, original.dts - source[40].dts);
    assert.equal(sample.cts - sample.dts, original.cts - original.dts, 'composition offsets kept');
    assert.equal(bytes[sample.offset], sourceByte(original.offset), 'the sample\'s bytes are the source\'s');
    assert.equal(bytes[sample.offset + sample.size - 1], sourceByte(original.offset + original.size - 1));
  });
  assert.equal(bytes.length - clipBytes(plan) < 4000, true, 'the header is small');

  // The decoder-facing reader sees presentation times starting at the clip's start.
  const track = await readVideoTrack(...reader(bytes));
  assert.equal(track.codec, 'avc1.640028');
  const firstShown = Math.min(...track.samples.map(sample => sample.cts)) / track.timescale;
  assert.ok(Math.abs(firstShown - (4.0 - 4.55)) < 1e-9, 'the keyframe lead-in is before time 0');
});

test('the movie and track headers say the clip\'s length', async () => {
  const bytes = assemble(writeClip(planClip(fakeMovie(), 1, 3.5)));
  const view = new DataView(bytes.buffer);
  const find = type => { for (let i = 0; i < 4000; i++) if (String.fromCharCode(...bytes.slice(i, i + 4)) === type) return i - 4; };
  const mvhd = find('mvhd');
  assert.equal(view.getUint32(mvhd + 12 + 8), 1000);
  assert.equal(view.getUint32(mvhd + 12 + 12), 2500);
  const elst = find('elst');
  assert.equal(view.getUint32(elst + 12 + 4), 2500, 'the edit shows exactly 2.5 s');
});
