import test from 'node:test';
import assert from 'node:assert/strict';
import {checkOf, progress} from '../lab/checks.js';

const ids = ['1', '2', '3', '4', '5', '6', '7'];
const all = ids.map((player_id, i) => ({player_id, u: i * 50, v: 10}));
const looks = Array.from({length: 241}, (_, l) => ({t: l / 4, people: []}));   // 60 s
/** checks: [[t, players wrong or null (not known)]], in the order they were made */
const rec = (checks, more = {}) => ({players: ids, looks, ...more, frames: [{time_s: 0, players: all},
  ...checks.map(([t, fixed], n) => ({time_s: t, players: all, ...(fixed == null ? {} : {check: {n: n + 1, fixed}})}))].sort((a, b) => a.time_s - b.time_s)});

test('a check counts the players shown wrong before it, and keeps its order', () => {
  const r = rec([[30, 0]]);
  const shown = new Map(all.map(p => [p.player_id, {u: p.u, v: p.v}]));
  shown.set('2', {u: 100, v: 10});   // on someone else
  shown.delete('5');                 // not shown at all
  assert.deepEqual(checkOf(r, {time_s: 45, players: all}, shown), {n: 2, fixed: 2});
  assert.deepEqual(checkOf(r, {time_s: 45, players: all, check: {n: 1, fixed: 1}}, shown, 1), {n: 1, fixed: 3});
});

test('close checks are not enough while players keep turning out wrong', () => {
  const p = progress(rec([[36, 5], [18, 4], [48, 3], [27, 3], [9, 2]]));
  assert.equal(p.count, 5);
  assert.ok(p.gap <= 15);
  assert.equal(p.enough, false);
  assert.equal(p.more, 1);   // the last was good: one more like it
  assert.deepEqual(p.last, {right: 5, of: 7});
});

test('enough once the last two came out right and no stretch is long', () => {
  const p = progress(rec([[36, 5], [18, 1], [48, 0], [27, 1], [9, 1]]));
  assert.equal(p.enough, true);
  assert.equal(p.more, 0);
  assert.deepEqual(p.recent, {right: 12, of: 14});
  // right so far, but a long stretch left
  const far = progress(rec([[36, 0], [48, 0]]));
  assert.equal(far.enough, false);
  assert.deepEqual(far.stretches.map(s => s.long), [true, false, false]);
});

test('the last made count, not the last in the video', () => {
  assert.equal(progress(rec([[48, 0], [36, 0], [27, 4], [18, 4], [9, 4]])).enough, false);
  assert.equal(progress(rec([[9, 4], [18, 4], [27, 4], [36, 0], [48, 0]])).enough, true);
});

test('checks from before wrong ones were counted go by the time between them', () => {
  assert.equal(progress(rec([[12, null], [24, null], [36, null], [48, null]])).enough, false);
  assert.equal(progress(rec([7, 14, 21, 28, 35, 42, 49, 55].map(t => [t, null]))).enough, true);
  assert.equal(progress(rec([[12, null]])).last, null);
});

test('nothing checked yet; one player put right is not a check; nothing after the end counts', () => {
  const none = progress(rec([]));
  assert.deepEqual([none.count, none.enough], [0, false]);
  assert.ok(none.more >= 4);
  const one = rec([]);
  one.frames.push({time_s: 30, players: all.slice(0, 1), check: {n: 1, fixed: 1}});
  assert.equal(progress(one).count, 0);
  assert.equal(progress(rec([[10, 0], [50, 0]], {point: {end_s: 20}})).count, 1);
});
