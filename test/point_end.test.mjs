import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/points_model.js';
import {endAt, endOf, isAfter, pointOf, upToEnd, withEnd} from '../lab/point_end.js';

const looks = Array.from({length: 41}, (_, i) => ({t: 3 + i / 4, people: []}));   // 3 to 13 s
const rec = {point: {start_s: 3, end_s: 13}, looks, frames: [{time_s: 3, players: []}, {time_s: 8, players: []}, {time_s: 12, players: []}]};

test('a point ended early leaves out later looks and marks, and keeps them for undoing', () => {
  const ended = endAt(rec, 10);
  assert.equal(endOf(ended), 10);
  const kept = upToEnd(ended);
  assert.equal(kept.looks.at(-1).t, 10);
  assert.deepEqual(kept.frames.map(f => f.time_s), [3, 8]);
  assert.equal(ended.looks.length, 41);
  assert.equal(ended.frames.length, 3);
  assert.equal(isAfter(ended, 10), false);
  assert.equal(isAfter(ended, 10.25), true);
  const undone = endAt(ended, null);
  assert.equal(undone.point.end_s, 13);
  assert.equal(undone.point.end_marked, undefined);
  assert.equal(upToEnd(undone).looks.length, 41);
  assert.throws(() => endAt(rec, 3.5), /at least a second/);
});

test('recordings without an end are tracked to their last look', () => {
  assert.equal(upToEnd({...rec, point: undefined}).looks.length, 41);
  assert.equal(upToEnd({...rec, point: {start_s: 3, end_s: null}}).looks.length, 41);
});

test('the points file takes the new end, and nothing else in it changes', () => {
  let doc = M.createDocument({video: {name: 'game.mp4', size: 1, duration_s: 100}, offsetSeconds: 20});
  doc = M.startPoint(doc, 3, {estimateEnd: true});
  doc = M.startPoint(doc, 40, {estimateEnd: true});
  doc = M.fitEstimatedEnds(doc, [], undefined, 100);
  const data = {...M.toExport(doc, 'then'), extra: {kept: true}};
  data.points[0].stats = {stats_point: 1};
  const next = withEnd(data, 3, 9.75, 'now');
  assert.deepEqual(next, {...data, exportedAt: 'now', points: [
    {...data.points[0], end_s: 9.75, end_estimated: false, duration_s: 6.75, end_ref_s: 29.75}, data.points[1]]});
  assert.equal(data.points[0].end_s, 40);
  // and the site reads it as a marked end
  const read = M.fromExport(next).points[0];
  assert.deepEqual([read.end_s, read.end_estimated], [9.75, false]);
  assert.equal(pointOf(read && M.fromExport(next).points, rec).end_s, 9.75);
  assert.throws(() => withEnd(data, 3, 41), /next point/);
  assert.throws(() => withEnd(data, 5, 9), /isn't in/);
});
