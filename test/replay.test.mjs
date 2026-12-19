import test from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../src/field_calibration.js';
import * as P from '../src/line_placement.js';
import {replay, KIND} from '../lab/replay.js';

// the made-up camera from the calibration tests
const CAMERA = {lens: F.DEFAULT_LENS, field: F.DEFAULT_FIELD, rotation: null, centre: [55, -7, 6]};
{
  const m = (a, b) => a.map(r => [0, 1, 2].map(c => r[0] * b[0][c] + r[1] * b[1][c] + r[2] * b[2][c]));
  CAMERA.rotation = m(m(F.rotation([0, 0, 0.03]), F.rotation([-0.2, 0, 0])), [[1, 0, 0], [0, 0, 1], [0, -1, 0]]);
}

function personAt(x, y) {
  const feet = F.fieldToPixel(CAMERA, {x, y});
  const lens = feet.v >= 1024 ? 1 : 0;
  const head = F.fieldToPixels(CAMERA, {x, y, z: P.PERSON_YARDS}).find(v => v.lens === lens);
  const h = Math.hypot(head.u - feet.u, head.v - feet.v);
  return {x, y, u: feet.u, v: feet.v, lens, expected: h, team: 'us', box: {x: feet.u - h * 0.2, y: feet.v - h, w: h * 0.4, h, score: 0.9}};
}

test('a recording replays: stops, marks, and players that left the field are counted', () => {
  const spot = (id, x, y, guess = false) => { const p = F.fieldToPixel(CAMERA, {x, y}); return {player_id: id, u: p.u, v: p.v, guess}; };
  const looks = [];
  for (let t = 0; t <= 4; t += 0.25) {
    // A runs along at 4 yd/s; B stands still, then is gone from 2 s on
    looks.push({t, people: [personAt(20 + 4 * t, 15), ...(t < 2 ? [personAt(60, 25)] : [])]});
  }
  const rec = {
    kind: KIND, version: 1, fit: CAMERA, size: F.DEFAULT_FIELD, colors: {}, players: ['A', 'B'],
    frames: [
      {time_s: 0, players: [spot('A', 20, 15), spot('B', 60, 25)]},
      // placed by hand at 3 s: A right where the tracker has them
      {time_s: 3, players: [spot('A', 32, 15)]},
    ],
    looks,
  };
  const {summary, tracks} = replay(rec);
  assert.equal(summary.looks, 16);
  assert.equal(summary.lost, 1);      // B, 2 s after last being seen
  assert.equal(summary.jumps, 0);
  assert.equal(summary.outside, 0);
  assert.deepEqual(summary.marks, {right: 1, wrong: 0, missing: 0});
  assert.equal(tracks.get('A').length, 16);
});
