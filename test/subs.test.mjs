import test from 'node:test';
import assert from 'node:assert/strict';
import {breaks, changeOff, changeOn, emptySpots, isOn, isUnnamed, nameSlot, offAfter, playing, subOff, subOn, removeOff, removeOn} from '../lab/subs.js';

const at = (...ids) => ids.map((id, i) => ({player_id: id, u: i * 10, v: 5}));
const rec = () => ({players: ['K', 'C', 'R'], frames: [
  {time_s: 0, players: at('K', 'C', 'R')}, {time_s: 10, players: at('K', 'C')}, {time_s: 30, players: at('K')}, {time_s: 40, players: at('K', 'C')}]});
const marks = r => r.frames.map(f => `${f.time_s}:${f.players.map(p => p.player_id).sort().join('')}`).join(' ');

test('a spot is empty from someone going off until someone comes on', () => {
  let r = subOff(rec(), 20, 'K');
  assert.deepEqual([19.75, 20, 99].map(t => playing(r, t).join('')), ['KCR', 'CR', 'CR']);
  assert.equal(offAfter(r, 'K', 0), 20);
  assert.equal(marks(r), '0:CKR 10:CK 40:C');   // their marks while off are set aside
  r = subOn(r, 32, 'A');
  assert.deepEqual([20, 31.75, 32].map(t => playing(r, t).join('')), ['CR', 'CR', 'CRA']);
  assert.deepEqual([19, 20, 31, 32].map(t => emptySpots(r, t).length), [0, 1, 1, 0]);
  // they were in play sooner than that
  r = subOn(r, 26, 'A');
  assert.equal(r.subs.length, 1);
  assert.equal(isOn(r, 'A', 26), true);
});

test('two off and two on, in any order', () => {
  let r = subOff(subOff(rec(), 20, 'K'), 22, 'C');
  assert.equal(emptySpots(r, 23).length, 2);
  r = subOn(subOn(r, 28, 'A'), 30, 'B');
  assert.deepEqual([19, 21, 23, 28, 30].map(t => playing(r, t).join('')), ['KCR', 'CR', 'R', 'RA', 'RAB']);
  assert.throws(() => subOn(r, 31, 'D'), /Nobody has been subbed off/);
  assert.throws(() => subOn(r, 29, 'D'), /takes that spot later/);
});

test('removing: the one who came on, or the whole substitution with the marks set aside', () => {
  const before = rec();
  let r = subOn(subOff(before, 20, 'K'), 35, 'A');
  r.frames.at(-1).players.push(...at('A'));
  const empty = removeOn(r, r.subs[0]);
  assert.deepEqual(empty.players, ['K', 'C', 'R']);
  assert.equal(emptySpots(empty, 40).length, 1);
  assert.equal(marks(empty), '0:CKR 10:CK 40:C');
  for (const back of [removeOff(r, r.subs[0]), removeOff(empty, empty.subs[0])]) {
    assert.deepEqual([back.players, back.subs], [before.players, []]);
    assert.equal(marks(back), marks(before));
  }
});

test('someone can come back on, and what cannot be is refused', () => {
  let r = subOn(subOff(rec(), 20, 'K'), 25, 'A');
  r = subOn(subOff(r, 35, 'A'), 38, 'K');
  assert.deepEqual([10, 22, 36, 38].map(t => isOn(r, 'K', t)), [true, false, false, true]);
  assert.deepEqual([10, 25, 36].map(t => isOn(r, 'A', t)), [false, true, false]);
  assert.throws(() => removeOff(r, r.subs[0]), /remove that first/);
  assert.throws(() => removeOn(r, r.subs[0]), /remove that first/);
  assert.throws(() => subOff(rec(), 0, 'K'), /start/);
  assert.throws(() => subOff(r, 22, 'K'), /aren't on/);
  assert.throws(() => subOff(r, 10, 'K'), /already subbed off later/);
  assert.throws(() => subOn(subOff(rec(), 20, 'K'), 25, 'C'), /on already/);
});

test('a place in the line without a name can be given one, for the whole point', () => {
  let r = subOff({players: ['P1', 'C'], frames: [{time_s: 0, players: at('P1', 'C')}, {time_s: 30, players: at('P1')}], picked: true}, 20, 'P1');
  r = nameSlot(r, 'P1', 'K');
  assert.ok(isUnnamed('P1') && !isUnnamed('K'));
  assert.deepEqual([r.players, r.subs[0].out, r.picked], [['K', 'C'], 'K', false]);
  assert.equal(marks(r), '0:CK');
  assert.equal(marks(removeOff(r, r.subs[0])), '0:CK 30:K');
  assert.throws(() => nameSlot(r, 'C', 'K'), /already/);
});

test('changing who came on keeps the time and their marks', () => {
  let r = subOn(subOff(rec(), 20, 'K'), 35, 'A');
  r.frames.at(-1).players.push(...at('A'));
  r = changeOn(r, r.subs[0], 'B');
  assert.deepEqual(r.players, ['K', 'C', 'R', 'B']);
  assert.deepEqual([r.subs[0].in, r.subs[0].inT], ['B', 35]);
  assert.equal(marks(r), '0:CKR 10:CK 40:BC');
  assert.throws(() => changeOn(r, r.subs[0], 'C'), /already/);
});

test('changing who went off keeps the time and whoever came on, and gives the first their marks back', () => {
  const before = rec();   // K was said to go off; it was C
  let r = subOn(subOff(before, 20, 'K'), 35, 'A');
  r.frames.at(-1).players.push(...at('A'));
  r = changeOff(r, r.subs[0], 'C');
  assert.equal(marks(r), '0:CKR 10:CK 30:K 40:AK');
  assert.deepEqual([playing(r, 25), playing(r, 36)], [['K', 'R'], ['K', 'R', 'A']]);
  // and back again, nothing lost
  assert.equal(marks(changeOff(r, r.subs[0], 'K')), '0:CKR 10:CK 40:AC');
  assert.equal(marks(removeOff(r, r.subs[0])), marks(before));
  assert.throws(() => changeOff(r, r.subs[0], 'A'), /subbed later/);
});

test('a break runs from someone going off until the spot is taken, overlapping ones as one', () => {
  let r = subOff(rec(), 20, 'K');
  assert.deepEqual(breaks(r), []);   // nobody on yet: no telling when play went on
  r = subOn(r, 28, 'A');
  assert.deepEqual(breaks(r), [{from: 20, to: 28}]);
  r = subOn(subOff(r, 24, 'C'), 31, 'B');
  assert.deepEqual(breaks(r), [{from: 20, to: 31}]);
});
