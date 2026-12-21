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
  assert.deepEqual(summary.marks, {right: 1, wrong: 0, missing: 0, silent: 0});
  assert.equal(tracks.get('A').length, 16);
});

test('a point without a placed line starts from at most seven of the team, those on the field first', async () => {
  const {autoStart, switchTeam} = await import('../lab/replay.js');
  const white = [96, 0, 0], navy = [16, 8, -35];
  const person = (x, y, lab, score = 0.9) => ({x, y, u: x * 10, v: y * 10, lens: 0, lab, box: {x: 0, y: 0, w: 1, h: 1, score}});
  // nine in white: seven on the field, one on the sideline, one by the far end; three in navy
  const people = [person(5, 5, white), person(10, 5, white), person(15, 5, white), person(20, 5, white),
    person(25, 5, white), person(30, 5, white), person(35, 5, white), person(50, -6, white, 0.99),
    person(115, 20, white, 0.99), person(60, 20, navy), person(62, 20, navy), person(64, 20, navy)];
  const rec = {colors: {us: '#f4f4f4', them: '#112454'}, size: {length: 110, width: 40, endzone: 20}, looks: [{t: 1, people}]};
  const start = autoStart(rec, 'P');
  assert.equal(start.players.length, 7);
  assert.deepEqual(start.frames[0].players.map(p => p.u).sort((a, b) => a - b), [50, 100, 150, 200, 250, 300, 350]);
  // the other team: their three, and back again to the same seven
  const them = switchTeam({...rec, ...start});
  assert.equal(them.following, 'them');
  assert.deepEqual(them.players, ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']);
  assert.equal(them.frames[0].players.length, 3);
  const back = switchTeam(them);
  assert.equal(back.following, 'us');
  assert.deepEqual(back.players, start.players);
});

test('the start takes the team from one end only: nobody starts a point at both ends', async () => {
  const {autoStart} = await import('../lab/replay.js');
  const white = [96, 0, 0];
  const person = (x, y) => ({x, y, u: x * 10, v: y * 10, lens: 0, lab: white, box: {x: 0, y: 0, w: 1, h: 1, score: 0.9}});
  // five on the right end's goal line, two (misread, or on the sideline) at the left end
  const people = [person(90, 10), person(90, 15), person(90, 20), person(90, 25), person(90, 30), person(20, 15), person(20, 25)];
  const rec = {colors: {us: '#f4f4f4', them: '#112454'}, size: {length: 110, width: 40, endzone: 20}, looks: [{t: 0, people}]};
  const start = autoStart(rec);
  assert.deepEqual(start.frames[0].players.map(p => p.u), [900, 900, 900, 900, 900]);
});

test('a player not found at the start is listed, and a mark puts them in, even on a teammate\'s box', async () => {
  const {autoStart} = await import('../lab/replay.js');
  // two found where three stand: the third is in one of the boxes
  const looks = [0, 0.25, 0.5, 0.75].map(t => ({t, people: [personAt(90, 10), personAt(90, 20)]}));
  const rec = {kind: KIND, version: 1, fit: CAMERA, size: F.DEFAULT_FIELD, colors: {}, looks};
  const start = autoStart(rec);
  assert.equal(start.players.length, 7);
  assert.equal(start.frames[0].players.length, 2);
  // P3 placed on P2's box at the start: both are followed from there
  start.frames[0].players.push({...start.frames[0].players[1], player_id: 'P3'});
  const {tracks, summary} = replay({...rec, ...start});
  assert.equal(tracks.get('P3').length, 3);
  assert.equal(tracks.get('P2').length, 3);
  assert.equal(summary.jumps, 0);
});

test('a mark also fixes the time before it, back to halfway from the mark before', () => {
  const spot = (id, x, y) => { const p = F.fieldToPixel(CAMERA, {x, y}); return {player_id: id, u: p.u, v: p.v}; };
  // A is placed at the start; B only by a mark at 3 s, walking along at 2 yd/s all the time
  const looks = [];
  for (let t = 0; t <= 4; t += 0.25) looks.push({t, people: [personAt(20, 15), personAt(40 + 2 * t, 25)]});
  const rec = {
    kind: KIND, version: 1, fit: CAMERA, size: F.DEFAULT_FIELD, colors: {}, players: ['A', 'B'],
    frames: [{time_s: 0, players: [spot('A', 20, 15)]}, {time_s: 3, players: [spot('B', 46, 25)]}],
    looks,
  };
  const before = t => replay(rec, {}, {fill: false}).tracks.get('B').filter(p => p.t < t).length;
  assert.equal(before(3), 0);   // running forward, nobody knew where B was before the mark
  const {tracks, looks: out, summary} = replay(rec);
  const filled = tracks.get('B').filter(p => p.t < 3);
  // the looks nearer the mark at 3 s than the start: 1.75 to 2.75
  assert.deepEqual(filled.map(p => p.t), [1.75, 2, 2.25, 2.5, 2.75]);
  assert.ok(filled.every(p => p.how === 'filled' && Math.abs(p.x - (40 + 2 * p.t)) < 0.5));
  assert.equal(summary.filled, 5);
  assert.ok(out.find(l => l.t === 2).placed.get('B').filled);
  assert.equal(replay(rec, {}, {correct: false}).summary.filled, undefined);
});

test('hidden marks score the tracking between marks: each mark hidden in turn, forward and filled', () => {
  const spot = (id, x, y) => { const p = F.fieldToPixel(CAMERA, {x, y}); return {player_id: id, u: p.u, v: p.v}; };
  const looks = [];
  for (let t = 0; t <= 4; t += 0.25) looks.push({t, people: [personAt(20 + 3 * t, 15)]});
  const rec = {
    kind: KIND, version: 1, fit: CAMERA, size: F.DEFAULT_FIELD, colors: {}, players: ['A'],
    frames: [{time_s: 0, players: [spot('A', 20, 15)]}, {time_s: 2, players: [spot('A', 26, 15)]},
      {time_s: 3, players: [spot('A', 29, 15)]}],
    looks,
  };
  // the middle and last marks can't both be hidden (the last has none after it): one scored
  assert.deepEqual(replay(rec).summary.hidden, {forward: 1, filled: 1, of: 1});
});
