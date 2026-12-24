import test from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../src/field_calibration.js';
import {fieldInView, pixelToView, viewToPixel, viewToPixels} from '../lab/joined.js';
import {outOfView, viewOf} from '../lab/joined_stage.js';

// a camera 8 yd off the sideline, 6 yd up, looking across and a little down
const LOOK = [[1, 0, 0], [0, 0, 1], [0, -1, 0]];
const fit = {lens: F.DEFAULT_LENS, rotation: LOOK, centre: [54, -8, 6]};

test('a panorama pixel and its place in the joined picture go both ways', () => {
  let n = 0;
  for (let u = 40; u < 2048; u += 167) for (let v = 330; v < 2048; v += 97) {
    if (v % 1024 < 300) continue;
    const at = pixelToView(fit, u, v), back = viewToPixels(fit, at.x, at.y).find(p => p.lens === (v >= 1024 ? 1 : 0));
    assert.ok(back && Math.hypot(back.u - u, back.v - v) < 0.1, `${u},${v} → ${JSON.stringify(back)}`);
    n++;
  }
  assert.ok(n > 80);
});

test('someone at midfield seen by both lenses is in one place in the joined picture', () => {
  for (const [x, y] of [[54, 10], [53, 20], [55, 35]]) {
    const feet = F.fieldToPixels(fit, {x, y}), head = F.fieldToPixels(fit, {x, y, z: 2});
    assert.equal(feet.length, 2);
    for (const seen of [feet, head]) {
      const [a, b] = seen.map(p => pixelToView(fit, p.u, p.v));
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 3, `${x},${y}: ${Math.hypot(a.x - b.x, a.y - b.y)}`);
    }
  }
});

test('the field runs left to right, all of it in view, and nobody is drawn outside the panorama', () => {
  const at = (x, y) => { const p = F.fieldToPixel(fit, {x, y}); return pixelToView(fit, p.u, p.v); };
  const all = fieldInView(fit, {length: 110, width: 40});
  let last = -Infinity;
  for (let x = 2; x <= 108; x += 4) {
    const p = at(x, 20);
    assert.ok(p.x > last && p.x > all.x && p.x < all.x + all.w && p.y > all.y && p.y < all.y + all.h);
    last = p.x;
  }
  assert.equal(viewToPixel(fit, 1e4, 0), null);
});

test('the view brought to people has them all in, middled, and no closer than leaves some field around', () => {
  const screen = {width: 900, height: 600};
  const far = [{x: -900, y: 150, w: 20, h: 50}, {x: 700, y: 400, w: 40, h: 110}], one = [{x: 100, y: 200, w: 20, h: 50}];
  for (const boxes of [far, one]) {
    const view = viewOf(boxes, screen);
    assert.equal(outOfView(boxes, view, screen), false);
    const mid = Math.min(...boxes.map(b => b.x)) / 2 + Math.max(...boxes.map(b => b.x + b.w)) / 2;
    assert.ok(Math.abs(view.x + screen.width / view.scale / 2 - mid) < 1e-6);
  }
  assert.ok(viewOf(one, screen).scale <= 900 / 420);
  assert.ok(viewOf(far, screen, {floor: 0.6}).scale >= 0.6);
  assert.equal(outOfView([...one, far[0]], viewOf(one, screen), screen), true);
});
