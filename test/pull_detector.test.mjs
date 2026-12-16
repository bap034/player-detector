import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as P from '../src/pull_detector.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/veo_pan_16x.json', import.meta.url)));

// A synthetic thumbnail: vertical stripes whose brightness depends on x + offset, so shifting the
// offset is a pure horizontal camera pan.
function stripes(offset, width = P.THUMB_WIDTH, height = P.THUMB_HEIGHT) {
  const gray = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) gray[y * width + x] = Math.round(128 + 100 * Math.sin((x + offset) / 3.7));
  }
  return gray;
}

test('toGray weights RGB like luma', () => {
  assert.deepEqual([...P.toGray(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]), 3)], [255, 0, 76]);
});

test('horizontalShift recovers a pan in either direction', () => {
  const base = P.columnProfile(stripes(0), P.THUMB_WIDTH, P.THUMB_HEIGHT);
  for (const shift of [-7, -2, 0, 3, 9]) {
    const moved = P.columnProfile(stripes(shift), P.THUMB_WIDTH, P.THUMB_HEIGHT);
    // the camera turning so content moves left by `shift` means a[x] lines up with b[x - shift]
    assert.equal(P.horizontalShift(base, moved), shift === 0 ? 0 : -shift, `shift ${shift}`);
  }
});

test('the accumulator turns frames into per-second pan speed', () => {
  const accumulator = P.createPanAccumulator();
  // 0-2 s still, 2-3 s panning 2 px every 0.1 s (20 px/s), 3-4 s still. A frame's motion is
  // measured against the frame before it and counted in the second the frame falls in.
  let offset = 0;
  for (let frame = 0; frame < 40; frame++) {
    const time = frame / 10;
    if (time >= 2 && time < 3) offset += 2;
    accumulator.add(stripes(offset), time);
  }
  assert.deepEqual(accumulator.series(4), [0, 0, 20, 0]);
});

test('the accumulator ignores seeks and repeated frames', () => {
  const accumulator = P.createPanAccumulator();
  accumulator.add(stripes(0), 1);
  accumulator.add(stripes(5), 1);     // same time: no measurement
  accumulator.add(stripes(9), 5);     // 4 s gap: a seek, not a pan
  assert.deepEqual(accumulator.series(6), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(accumulator.stats(6), {measured: 0, skipped: 2, coverage: 0});
});

test('stats report how much of the video was measured', () => {
  const accumulator = P.createPanAccumulator();
  for (let frame = 0; frame <= 20; frame++) accumulator.add(stripes(frame), frame / 4);   // seconds 0-5 measured
  accumulator.add(stripes(0), 9);                                                    // then one sparse frame
  assert.deepEqual(accumulator.stats(10), {measured: 20, skipped: 1, coverage: 0.6});
});

test('holes are the stretches nothing was measured in', () => {
  const accumulator = P.createPanAccumulator();
  for (let frame = 0; frame <= 20; frame++) accumulator.add(stripes(frame), 3 + frame / 4);   // seconds 3-8
  accumulator.add(stripes(0), 12);
  for (let frame = 1; frame <= 4; frame++) accumulator.add(stripes(frame), 12 + frame / 4);    // second 12-13
  assert.deepEqual(accumulator.holes(15.5), [[0, 3], [9, 12], [14, 16]]);
});

test('bursts start high and continue while above the lower threshold', () => {
  const pan = [0, 2, 9, 4, 3, 1, 0, 20, 20, 0];
  assert.deepEqual(P.findBursts(pan, P.DEFAULTS), [
    {start: 2, end: 4, peak: 9, total: 16},
    {start: 7, end: 8, peak: 20, total: 40},
  ]);
});

test('suggestions need a strong, long pan, and a follow-up pan is the same play', () => {
  const pan = new Array(120).fill(0);
  pan.splice(10, 4, 15, 20, 15, 10);     // pull: total 60
  pan.splice(20, 3, 12, 14, 12);         // camera re-framing 6 s later: merged away
  pan.splice(60, 6, 8, 8, 8, 8, 8, 8);   // slow drift: total 48 but peak 8
  pan.splice(100, 3, 30, 30, 30);        // another pull
  assert.deepEqual(P.suggestPulls(pan).map(s => [s.time_s, s.strength]), [[7, 1.5], [97, 2.3]]);
});

test('on real Veo footage every marked pull is suggested within 5 s', () => {
  const suggestions = P.suggestPulls(fixture.pan);
  for (const pull of fixture.marked_pulls_s) {
    const nearest = Math.min(...suggestions.map(s => Math.abs(s.time_s - pull)));
    assert.ok(nearest <= 5, `pull at ${pull}: nearest suggestion ${nearest} s away`);
  }
});

test('on real Veo footage the only extras are the late unmarked pull and one long huck', () => {
  const suggestions = P.suggestPulls(fixture.pan).map(s => s.time_s);
  const near = (time, target) => Math.abs(time - target) <= 5;
  const unexplained = suggestions.filter(time =>
    !fixture.marked_pulls_s.some(pull => near(time, pull)) && !near(time, fixture.unmarked_pull_s) && !near(time, fixture.huck_s));
  assert.deepEqual(unexplained, []);
  assert.equal(suggestions.length, 7);
});

test('sparse frames still measure a fast pan in full', () => {
  const accumulator = P.createPanAccumulator();
  // 30 px/s pan sampled every 0.6 s: 18 px between frames, beyond the dense search of +-10 px
  for (let frame = 0; frame < 10; frame++) accumulator.add(stripes(frame * 18), frame * 0.6);
  const pan = accumulator.series(6);
  for (const second of [1, 2, 3, 4, 5]) assert.equal(pan[second], 30, `second ${second}`);
});

const decoded = JSON.parse(readFileSync(new URL('./fixtures/veo_pan_decode.json', import.meta.url)));

test('estimated ends cover every hand-marked goal, well before the next pull', () => {
  for (const series of [decoded.pan, fixture.pan]) {
    decoded.marked_points_s.forEach(([pull, goal], index) => {
      const next = decoded.next_pulls_s[index];
      const end = P.estimateEnd(series, pull, next);
      assert.ok(end >= goal, `point at ${pull}: estimate ${end} cuts off the goal at ${goal}`);
      assert.ok(end - goal <= 40, `point at ${pull}: estimate ${end} runs ${Math.round(end - goal)} s past the goal`);
      assert.ok(end <= next);
    });
  }
});

test('an estimated end ignores the camera setting up for the next pull, and falls back to the pull', () => {
  const pan = Array(200).fill(0);
  pan[20] = 9;          // play just after the pull at 10
  pan[100] = 4;         // a lone twitch, not play
  pan[195] = 12;        // the camera starting to follow the next pull at 199
  assert.equal(P.estimateEnd(pan, 10, 199), 21 + 35);
  assert.equal(P.estimateEnd(Array(200).fill(0), 10, 199), 199, 'no motion at all: the next pull');
  assert.equal(P.estimateEnd(pan, 10, 40), 40, 'never past the next pull');
});

test('a dismissed real pull ends the point before it; a dismissed long throw does not', () => {
  // Pull at 0:02; 2:35 (a real pull) dismissed; 4:43 is the next open suggestion.
  const first = P.estimateEnd(decoded.pan, 1.99, 283, {through: [155]});
  assert.ok(first >= 88.99 && first < 155, `point 1 ran to ${first}, over the dismissed pull at 155`);
  // Pull at 2:31; the 4:43 huck dismissed; 6:24 is next: play runs through the huck to the goal at 4:57.
  const second = P.estimateEnd(decoded.pan, 150.99, 384, {through: [283]});
  assert.equal(second, P.estimateEnd(decoded.pan, 150.99, 384));
  assert.ok(second >= 296.99);
});
