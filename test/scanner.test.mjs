import {test} from 'node:test';
import assert from 'node:assert/strict';
import {slowerRate} from '../src/scanner.js';

test('slowerRate steps down far enough to close the frame gap', () => {
  assert.equal(slowerRate(16, 0.4), 8);     // a bit too sparse: halve
  assert.equal(slowerRate(16, 1.6), 2);     // 4x too sparse and more: jump down
  assert.equal(slowerRate(16, 4), 1);
  assert.equal(slowerRate(2, 0.5), 1);
  assert.equal(slowerRate(1, 0.5), null);   // nothing slower to try
});

test('time left comes from recent actual progress, not the playback rate', async () => {
  const {createPaceTracker} = await import('../src/scanner.js');
  const pace = createPaceTracker();
  assert.equal(pace.secondsLeft(100), null);            // nothing yet
  pace.record(0, 0);
  pace.record(1, 10);
  assert.equal(pace.secondsLeft(100), null);            // under 2 s of wall time: too early
  for (let wall = 2; wall <= 4; wall++) pace.record(wall, wall * 10);
  assert.equal(pace.secondsLeft(100), 6);               // 10 video s per s, 60 to go
  // the scan slows to 2 video s per s: after the window rolls over, the estimate follows
  for (let wall = 5; wall <= 12; wall++) pace.record(wall, 40 + (wall - 4) * 2);
  assert.equal(pace.secondsLeft(100), 22);              // at 56, 44 to go at 2/s
});

test('a rewind restarts the pace measurement', async () => {
  const {createPaceTracker} = await import('../src/scanner.js');
  const pace = createPaceTracker();
  for (let wall = 0; wall <= 4; wall++) pace.record(wall, wall * 10);
  pace.record(5, 30);                                   // rewound from 40 to 30
  assert.equal(pace.secondsLeft(100), null);
  pace.record(7, 34);
  assert.equal(pace.secondsLeft(100), 33);              // 2 per s from 34: 66 / 2
});
