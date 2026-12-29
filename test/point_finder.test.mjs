import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/points_model.js';
import {STEP, addSuggested, cantMove, countLook, fineTimes, findEnd, findPulls, startFor, suggestPoints} from '../lab/point_finder.js';

const size = {length: 110, width: 40, endzone: 20};
// what a look shows: [left line, right line, middle, on the field]
const LINED = [7, 6, 0, 13], PLAY = [1, 0, 12, 15], CROWD = [6, 4, 25, 40], BREAK = [5, 5, 14, 24], WALKING = [6, 5, 6, 18];

/** Looks from [[seconds, what]], one every STEP. */
function looks(...parts) {
  const out = [];
  let t = 0;
  for (const [seconds, what] of parts) for (const until = t + seconds; t < until; t += STEP) out.push([t, ...what]);
  return out;
}
const point = [[8, LINED], [60, PLAY], [40, CROWD], [20, WALKING]];   // 128 s: pull at 4, crowd at 68

test('counts who stands at each goal line, between them and on the field', () => {
  const at = (x, y = 20, score = 0.9) => ({x, y, score});
  const people = [at(20), at(18), at(22), at(90), at(55), at(24), at(105), at(20, -1), at(55, 41), at(115), at(60, 20, 0.1)];
  assert.deepEqual(countLook(people, size), [3, 1, 1, 7]);
});

test('a pull is the last look they stood still, whichever end they stand at', () => {
  assert.deepEqual(findPulls(looks(...point, ...point)), [4, 132]);
  assert.deepEqual(findPulls(looks([20, WALKING], [12, [0, 7, 1, 9]], [40, PLAY])), [28]);
  assert.equal(startFor(4), 0.5);
  assert.equal(startFor(2), 0);
});

test('lining up and not pulling, or a pile-up at the line just before a goal, is no pull', () => {
  assert.deepEqual(findPulls(looks([12, LINED], [40, WALKING])), []);
  assert.deepEqual(findPulls(looks([40, PLAY], [8, LINED], [40, CROWD])), []);
});

test('players bunched at one goal line in the middle of a point are no pull', () => {
  const bunched = [7, 0, 1, 15], coarse = looks([20, PLAY], [12, bunched], [40, PLAY]);
  const closer = what => fineTimes(coarse).map(t => [t, ...(t < 30 ? what : PLAY)]);
  assert.deepEqual(findPulls(coarse, closer(bunched)), []);
  assert.deepEqual(findPulls(coarse, closer([7, 6, 0, 14])), [29.5]);   // the others stepped up at the last moment
});

test('closer looks place the pull and the goal', () => {
  const coarse = looks(...point, ...point), times = fineTimes(coarse);
  assert.ok(times.includes(4.5) && times.includes(7.5) && times.includes(65) && times.includes(67) && !times.includes(8));
  const fine = times.map(t => [t, ...(t < 6.5 || (t >= 128 && t < 135) ? LINED : t >= 66 && t < 68 ? CROWD : PLAY)]);
  assert.deepEqual(findPulls(coarse, fine), [6, 134.5]);
  assert.equal(findEnd(coarse, 2.5, 131, fine).end_s, 64);
});

test('a point ends as the crowd comes on', () => {
  assert.deepEqual(findEnd(looks(...point, ...point), 0.5, 128.5), {end_s: 66, check: false, others: []});
  assert.equal(findEnd(looks([8, LINED], [60, PLAY]), 0.5, 1e9), null);
  assert.equal(findEnd(looks([8, LINED], [60, PLAY], [4, CROWD], [40, PLAY]), 0.5, 1e9), null);   // one look only: no crowd
});

test('a crowd that play goes on after is a stoppage: the point ends at the next one, to be checked', () => {
  const stopped = looks([8, LINED], [60, PLAY], [60, CROWD], [52, PLAY], [40, CROWD], [20, WALKING], [8, LINED], [40, PLAY]);
  const {end_s, check, others} = findEnd(stopped, 0.5, 240.5);
  assert.equal(end_s, 178);
  assert.ok(check);
  assert.deepEqual(others, [66]);
});

test('halftime, with people about, leaves the end at the goal, to be checked', () => {
  const half = looks([8, LINED], [60, PLAY], [40, CROWD], [20, PLAY], [200, BREAK], [16, CROWD], [20, PLAY], [40, BREAK], [8, LINED], [40, PLAY]);
  const {end_s, check, others} = findEnd(half, 0.5, 404.5);
  assert.equal(end_s, 66);
  assert.ok(check);
  assert.deepEqual(others, [326]);
});

test('the last point, with no line-up after it, is to be checked', () => {
  assert.equal(findEnd(looks([8, LINED], [60, PLAY], [40, CROWD]), 0.5, 1e9).check, true);
});

test('points found are added beside those marked, which stay as they are', () => {
  const found = suggestPoints({looks: looks(...point, ...point, [8, LINED], [40, PLAY]), fine: [], duration_s: 304});
  assert.deepEqual(found.map(p => [p.start_s, p.end_s, p.check]), [[0.5, 66, false], [128.5, 194, false], [256.5, null, true]]);
  let doc = M.startPoint(M.createDocument(), 131);
  doc = M.setPointTimes(doc, doc.points[0].id, {end_s: 190});
  const {points} = M.fromExport(M.toExport(addSuggested(doc, found)));
  assert.deepEqual(points.map(p => [p.start_s, p.end_s, p.note]), [[0.5, 66, ''], [131, 190, ''], [256.5, null, 'check the end']]);
  assert.ok(points.every(p => !p.end_estimated));
  // one that starts inside a point already marked isn't added
  assert.equal(addSuggested(M.setPointTimes(doc, doc.points[0].id, {end_s: 270}), found).points.length, 2);
});

test('a suggested point can be moved, but not over another or to end before it starts', () => {
  const items = [{start_s: 10, end_s: 60}, {start_s: 100, end_s: 150}, {start_s: 200, end_s: null}];
  assert.equal(cantMove(items, items[1], {start_s: 90}), '');
  assert.equal(cantMove(items, items[1], {end_s: 200}), '');
  assert.equal(cantMove(items, items[2], {end_s: 260}), '');
  assert.match(cantMove(items, items[1], {end_s: 99}), /after it starts/);
  assert.match(cantMove(items, items[1], {start_s: 50}), /inside another/);
  assert.match(cantMove(items, items[1], {end_s: 201}), /next point/);
  assert.equal(cantMove([items[0], items[1], {...items[2], out: true}], items[1], {end_s: 201}), '');
});
