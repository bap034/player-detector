import test from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../src/field_calibration.js';

// a made-up camera: 6 yards up, 7 yards off the near sideline at midfield, looking across and a little down
const TRUE = {lens: F.DEFAULT_LENS, field: F.DEFAULT_FIELD,
  rotation: [[1, 0, 0], [0, 0, 1], [0, -1, 0]].map(row => row), centre: [55, -7, 6]};
{
  const tilt = F.rotation([-0.2, 0, 0]);
  const turn = F.rotation([0, 0, 0.03]);
  const m = (a, b) => a.map(r => [0, 1, 2].map(c => r[0] * b[0][c] + r[1] * b[1][c] + r[2] * b[2][c]));
  TRUE.rotation = m(m(turn, tilt), [[1, 0, 0], [0, 0, 1], [0, -1, 0]]);
}

const clicksOf = (cal, names = F.LANDMARKS.map(l => l.name)) =>
  Object.fromEntries(names.map(n => [n, F.fieldToPixel(cal, F.landmarkPoint(n, cal.field))]));

test('landmarks sit on the field: A on the left, near at y 0', () => {
  assert.deepEqual(F.landmarkPoint('A_back_near'), {x: 0, y: 0});
  assert.deepEqual(F.landmarkPoint('A_goal_far'), {x: 20, y: 40});
  assert.deepEqual(F.landmarkPoint('B_goal_near'), {x: 90, y: 0});
  assert.deepEqual(F.landmarkPoint('B_back_far', {length: 82, width: 27.3, endzone: 16.4}), {x: 82, y: 27.3});
  assert.throws(() => F.landmarkPoint('C_back_near'));
});

test('a pixel goes to the field and back', () => {
  for (const p of [{x: 10, y: 5}, {x: 55, y: 20}, {x: 100, y: 38}, {x: 30, y: 30}]) {
    const px = F.fieldToPixel(TRUE, p);
    assert.ok(px, `sees ${p.x},${p.y}`);
    const back = F.pixelToField(TRUE, px.u, px.v);
    assert.ok(Math.hypot(back.x - p.x, back.y - p.y) < 1e-6, JSON.stringify({p, back}));
  }
});

test('the left end is in the top lens, the right end in the bottom', () => {
  assert.ok(F.fieldToPixel(TRUE, {x: 5, y: 20}).v < 1024);
  assert.ok(F.fieldToPixel(TRUE, {x: 105, y: 20}).v >= 1024);
});

test('the camera comes back from all eight corners', () => {
  const fit = F.solveCamera(clicksOf(TRUE));
  assert.ok(Math.hypot(...fit.centre.map((x, i) => x - TRUE.centre[i])) < 1e-3, JSON.stringify(fit.centre));
  assert.ok(fit.worst < 1e-3, `worst miss ${fit.worst}`);
  assert.equal(Object.keys(fit.misses).length, 8);
});

test('five corners are enough, and a small slip shows as a miss on that corner', () => {
  const five = ['A_back_near', 'A_back_far', 'B_goal_near', 'B_back_near', 'B_back_far'];
  const fit = F.solveCamera(clicksOf(TRUE, five));
  assert.ok(Math.hypot(...fit.centre.map((x, i) => x - TRUE.centre[i])) < 1e-2);

  const clicks = clicksOf(TRUE);
  clicks.A_goal_far = {u: clicks.A_goal_far.u + 12, v: clicks.A_goal_far.v};
  const slipped = F.solveCamera(clicks);
  const worst = Object.entries(slipped.misses).sort((a, b) => b[1] - a[1])[0][0];
  assert.equal(worst, 'A_goal_far');
});

test('too few corners are refused', () => {
  const clicks = clicksOf(TRUE, ['A_back_near', 'A_back_far', 'B_back_near']);
  assert.throws(() => F.solveCamera(clicks), /at least 4/);
});

test('a stats lens is read, a broken one refused; the field comes from the stats or defaults', () => {
  const lens = {cameraMatrices: F.DEFAULT_LENS.cameraMatrices, distortions: F.DEFAULT_LENS.distortions,
    lensToRig: F.DEFAULT_LENS.lensToRig, horizontalScale: 1.875, verticalMapping: {knee_row: 608, top_scale: 1.5, bottom_scale: 3}};
  assert.equal(F.lensFromStats(lens).from, 'stats');
  assert.equal(F.lensFromStats({...lens, distortions: [[1, 2]]}), null);
  assert.equal(F.lensFromStats(null), null);
  assert.deepEqual(F.fieldFromStats({unit: 'yd', length: 82, width: 27.3, endzone: 16.4}), {length: 82, width: 27.3, endzone: 16.4});
  assert.equal(F.fieldFromStats({length: 30, width: 20, endzone: 20}), null);
  assert.equal(F.fieldFromStats(undefined), null);
});

test('field lines run the sidelines, goal lines and back lines', () => {
  const lines = F.fieldLines(F.DEFAULT_FIELD, 10);
  assert.equal(lines.length, 6);
  assert.deepEqual(lines[0].at(-1), {x: 110, y: 0});
  assert.deepEqual(lines[4][0], {x: 20, y: 0});
});
