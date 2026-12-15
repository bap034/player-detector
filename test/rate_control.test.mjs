import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRateController} from '../src/rate_control.js';

const FRAME = 1 / 30;   // a 30 fps video: frames are never closer than this

/**
 * Plays a pretend browser for wallSeconds. deliver(rate, wall) is how many frames a second it hands back;
 * the gap between them in video time follows from the speed. Returns the speed changes.
 */
function simulate(controller, deliver, wallSeconds = 60) {
  let wall = 0;
  let time = 0;
  const changes = [];
  controller.restart(0, 0);
  while (wall < wallSeconds) {
    const perSecond = deliver(controller.rate, wall);
    const wallStep = Math.max(1 / perSecond, FRAME / controller.rate);
    wall += wallStep;
    time += controller.rate * wallStep;
    const change = controller.frame(time, wall);
    if (change) {
      changes.push({wall: Math.round(wall * 10) / 10, from: time, ...change});
      if (change.rewindTo !== null) time = change.rewindTo;
    }
  }
  return changes;
}

test('a browser that keeps up stays at 16x', () => {
  const controller = createRateController();
  assert.deepEqual(simulate(controller, () => 120), []);
  assert.deepEqual(controller.summary().rates, [16]);
  assert.equal(controller.summary().gaps[16], 0.133);
});

test('a sparse moment right after starting is ignored', () => {
  const controller = createRateController();
  const changes = simulate(controller, (_rate, wall) => (wall < 1.2 ? 1 : 120));
  assert.deepEqual(changes, []);
});

test('a short stall mid-scan is not enough to slow down', () => {
  const controller = createRateController();
  assert.deepEqual(simulate(controller, (_rate, wall) => (wall > 20 && wall < 21 ? 2 : 120)), []);
});

test('a browser that cannot keep up steps down one speed at a time to the fastest that works', () => {
  const controller = createRateController();
  const changes = simulate(controller, () => 10, 120);   // 16x: 1.6 s apart, 8x: 0.8, 4x: 0.4, 2x: 0.2
  assert.deepEqual(changes.map(change => change.rate), [8, 4, 2]);
  assert.equal(changes[0].rewindTo, 0, 'the sparse start is gone over again');
  assert.ok(changes.every(change => change.rewindTo < change.from));
  assert.deepEqual(controller.summary().rates, [16, 8, 4, 2]);
  assert.equal(controller.summary().gaps[2], 0.2);
});

test('after a slow patch the scan speeds back up', () => {
  const controller = createRateController();
  const changes = simulate(controller, (_rate, wall) => (wall > 10 && wall < 15 ? 5 : 120), 40);
  assert.deepEqual(changes.map(change => change.rate), [8, 16]);
  const [down, up] = changes;
  assert.ok(down.rewindTo > 0 && down.rewindTo < down.from, 'goes back over only the sparse stretch');
  assert.equal(up.rewindTo, null, 'speeding up carries on from where it is');
  assert.deepEqual(controller.summary().rates, [16, 8, 16]);
});

test('a speed that keeps failing is not tried again', () => {
  const controller = createRateController();
  const changes = simulate(controller, rate => (rate === 16 ? 5 : 120), 200);
  assert.deepEqual(changes.map(change => change.rate), [8, 16, 8]);
  assert.equal(controller.rate, 8);
});

test('a fixed speed never changes', () => {
  const controller = createRateController({startRate: 16, adaptive: false});
  assert.deepEqual(simulate(controller, () => 2), []);
  assert.deepEqual(controller.summary().rates, [16]);
  assert.equal(controller.summary().gaps[16], 8);
});

test('forcing a speed stops it speeding up past it', () => {
  const controller = createRateController();
  controller.force(1, 0);
  assert.deepEqual(simulate(controller, () => 120), []);
  assert.deepEqual(controller.summary().rates, [16, 1]);
});

test('a rate held below 16x starts there and never goes faster', () => {
  const controller = createRateController({startRate: 4});
  assert.deepEqual(simulate(controller, () => 120), []);
  assert.equal(controller.rate, 4);
});
