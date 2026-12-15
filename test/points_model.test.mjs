import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/points_model.js';

const blank = () => M.createDocument({video: {name: 'game.mp4', size: 123, duration_s: 3600}});

function marked() {
  let document = blank();
  document = M.startPoint(document, 60);
  document = M.endPoint(document, 150.25);
  document = M.startPoint(document, 240);
  document = M.endPoint(document, 400);
  return document;
}

test('pulls and goals make sorted points', () => {
  const document = marked();
  assert.deepEqual(document.points.map(p => [p.start_s, p.end_s]), [[60, 150.25], [240, 400]]);
  assert.equal(M.pointNumber(document, document.points[1].id), 2);
});

test('times are stored to the millisecond', () => {
  const document = M.startPoint(blank(), 12.3456789);
  assert.equal(document.points[0].start_s, 12.346);
});

test('marking out of order still sorts, and functions do not mutate', () => {
  const before = M.startPoint(blank(), 300);
  const after = M.startPoint(before, 100);
  assert.equal(before.points.length, 1);
  assert.deepEqual(after.points.map(p => p.start_s), [100, 300]);
});

test('a pull inside a closed point is refused', () => {
  assert.throws(() => M.startPoint(marked(), 100), /Inside point 1/);
});

test('a pull inside an open point leaves it open', () => {
  let document = M.startPoint(blank(), 10);
  document = M.startPoint(document, 50);
  assert.deepEqual(document.points.map(p => p.end_s), [null, null]);
});

test('a goal with no point before it is refused', () => {
  assert.throws(() => M.endPoint(blank(), 5), /No point starts before/);
});

test('a goal after an already-ended point means a missed pull', () => {
  assert.throws(() => M.endPoint(marked(), 500), /Point 2 already ended at 6:40; mark the pull first/);
});

test('a goal can move an end earlier', () => {
  const document = M.endPoint(marked(), 380);
  assert.equal(document.points[1].end_s, 380);
});

test('retiming refuses overlaps and backwards points', () => {
  const document = marked();
  const [first, second] = document.points;
  assert.throws(() => M.setPointTimes(document, first.id, {end_s: 250}), /Overlaps point 2/);
  assert.throws(() => M.setPointTimes(document, second.id, {start_s: 100}), /Overlaps point 1/);
  assert.throws(() => M.setPointTimes(document, second.id, {end_s: 200}), /must end after/);
  assert.equal(M.setPointTimes(document, first.id, {end_s: 240}).points[0].end_s, 240);  // touching is fine
});

test('pointAt finds closed and open spans', () => {
  let document = marked();
  assert.equal(M.pointAt(document, 100).start_s, 60);
  assert.equal(M.pointAt(document, 200), null);
  document = M.startPoint(document, 500);
  assert.equal(M.pointAt(document, 9999).start_s, 500);
});

test('delete and notes', () => {
  let document = marked();
  const id = document.points[0].id;
  document = M.setNote(document, id, 'injury stoppage, "long"');
  assert.equal(document.points[0].note, 'injury stoppage, "long"');
  document = M.deletePoint(document, id);
  assert.equal(document.points.length, 1);
  assert.throws(() => M.deletePoint(document, id), /No point/);
});

test('time text round trips', () => {
  assert.equal(M.formatTime(65.5), '1:05');
  assert.equal(M.formatTime(65.5, {millis: true}), '1:05.500');
  assert.equal(M.formatTime(3725), '1:02:05');
  assert.equal(M.formatTime(null), '');
  assert.equal(M.parseTime('1:02:05'), 3725);
  assert.equal(M.parseTime('2:03.5'), 123.5);
  assert.equal(M.parseTime('90'), 90);
  assert.throws(() => M.parseTime('1:2:3:4'), /Invalid time/);
  assert.throws(() => M.parseTime('abc'), /Invalid time/);
});

test('export carries reference-clock times through the offset', () => {
  const document = M.setOffset(marked(), 132.971, 'trimmed from Veo.mp4');
  const data = M.toExport(document, '2026-12-14T00:00:00.000Z');
  assert.equal(data.clock.meaning, 'ref_s = video_s + offset_s');
  assert.deepEqual(data.points[0], {
    number: 1, id: 'p1', start_s: 60, end_s: 150.25, duration_s: 90.25,
    start_ref_s: 192.971, end_ref_s: 283.221, note: '',
  });
});

test('export with an open point', () => {
  const data = M.toExport(M.startPoint(blank(), 5), '');
  assert.equal(data.points[0].end_s, null);
  assert.equal(data.points[0].duration_s, null);
  assert.equal(data.points[0].end_ref_s, null);
});

test('CSV quotes notes and leaves open ends empty', () => {
  let document = M.setNote(marked(), 'p1', 'stoppage, "long"');
  document = M.startPoint(document, 500);
  assert.equal(M.toCsv(document),
    'number,start,end,start_s,end_s,duration_s,start_ref_s,end_ref_s,note\n' +
    '1,1:00,2:30,60,150.25,90.25,60,150.25,"stoppage, ""long"""\n' +
    '2,4:00,6:40,240,400,160,240,400,\n' +
    '3,8:20,,500,,,500,,\n');
});

test('import rebuilds the same points through the checked setters', () => {
  const document = M.setNote(M.setOffset(marked(), 10), 'p2', 'callahan');
  const rebuilt = M.fromExport(JSON.parse(JSON.stringify(M.toExport(document, ''))));
  assert.deepEqual(M.toExport(rebuilt, ''), M.toExport(document, ''));
});

test('import refuses other files and overlapping points', () => {
  assert.throws(() => M.fromExport({format: 'righttrousers', version: 1}), /Not a player-detector/);
  const bad = M.toExport(marked(), '');
  bad.points[1].start_s = 100;
  assert.throws(() => M.fromExport(bad), /Inside point 1/);
});

test('compareVideo tells which video points belong to', () => {
  const marked = {name: 'game.mp4', size: 100, duration_s: 10};
  assert.equal(M.compareVideo(marked, {name: 'game.mp4', size: 100}), 'match');
  assert.equal(M.compareVideo({name: 'game.mp4', size: null}, {name: 'game.mp4', size: 100}), 'match');
  assert.equal(M.compareVideo(marked, {name: 'game.mp4', size: 99}), 'resized');
  assert.equal(M.compareVideo(marked, {name: 'other.mp4', size: 100}), 'different');
  assert.equal(M.compareVideo(null, {name: 'game.mp4'}), 'unknown');
});

test('videos are described by name, size and length', () => {
  assert.equal(M.describeVideo({name: 'game.mp4', size: 1234567890, duration_s: 5400}), 'game.mp4 (1.2 GB, 1:30:00)');
  assert.equal(M.describeVideo({name: 'clip.mp4', size: 512, duration_s: null}), 'clip.mp4 (512 B)');
  assert.equal(M.describeVideo({name: 'x.mp4', size: 45600000}), 'x.mp4 (46 MB)');
  assert.equal(M.describeVideo(null), 'an unnamed video');
});

test('an export names its video, so an import can ask for it', () => {
  const data = M.toExport(marked(), '');
  assert.deepEqual(data.video, {name: 'game.mp4', size: 123, duration_s: 3600});
  assert.deepEqual(M.fromExport(data).video, data.video);
});
