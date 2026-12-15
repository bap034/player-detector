import {test} from 'node:test';
import assert from 'node:assert/strict';
import {speedNote, speedTable, SPEEDS} from '../src/scan_speeds.js';

test('every speed has a note, with a time for the open video or a typical game', () => {
  for (const speed of SPEEDS) {
    assert.match(speedNote(speed), /for a 90-min game/, speed);
    assert.match(speedNote(speed, 826), /for this video/, speed);
  }
});

test('notes are short and give the right times', () => {
  assert.equal(speedNote('auto', 826), 'Adjusts to your browser. About 52 s for this video, longer if it slows down.');
  assert.equal(speedNote('16', 826), 'Fastest. About 52 s for this video. May miss pulls in some browsers.');
  assert.equal(speedNote('4'), 'Fixed speed. About 23 min for a 90-min game.');
  assert.equal(speedNote('1'), 'Normal speed. About 1:30 h for a 90-min game. Most thorough.');
  for (const speed of SPEEDS) assert.ok(speedNote(speed, 826).length <= 90, speed);
});

test('the comparison table covers every speed, with this video when open', () => {
  const rows = speedTable(826);
  assert.deepEqual(rows.map(row => row.label), ['Auto', '16×', '8×', '4×', '2×', '1×']);
  assert.equal(rows[1].time, 'about 6 min (about 52 s here)');
  assert.equal(speedTable()[1].time, 'about 6 min');
});
