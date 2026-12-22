import test from 'node:test';
import assert from 'node:assert/strict';
import {badges, byPerson, inkOn, place} from '../lab/labels.js';

test('a badge is the number, else initials, else the place in the list, and never the same twice', () => {
  const names = new Map([['a', '11 Cody Kirk'], ['b', 'Beth Dav'], ['c', 'Bo Dunn'], ['d', 'Lupa'], ['f', 'Bob Day']]);
  const labels = badges(['a', 'b', 'c', 'd', 'e', 'f'], names);
  assert.deepEqual([...['a', 'b', 'c', 'd', 'e', 'f'].map(id => labels.get(id))], ['11', 'BD', 'Bo', 'Lu', '5', 'Bob']);
  // someone unnamed at place 1 beside a number 1
  assert.deepEqual([...badges(['x', 'y'], new Map([['y', '1 Ann']])).entries()], [['y', '1'], ['x', '#1']]);
});

test('players on one person are grouped, in the list\'s order', () => {
  const placed = new Map([['c', {index: 4}], ['a', {index: 4}], ['b', {index: 2}]]);
  assert.deepEqual([...byPerson(placed, ['a', 'b', 'c', 'd'])], [[4, ['a', 'c']], [2, ['b']]]);
});

test('text on a badge is dark on light colours and light on dark ones', () => {
  assert.equal(inkOn('#ffe119'), '#0b0d10');
  assert.equal(inkOn('#911eb4'), '#ffffff');
});

const covers = (a, b, w, h) => Math.abs(a.x - b.x) < w - 1 && Math.abs(a.y - b.y) < h - 0.01;

test('a label with room sits right on its player, without a line', () => {
  assert.deepEqual(place([{x: 100, y: 50, w: 20}, {x: 160, y: 50, w: 20}], 16, 'above', 2),
    [{x: 100, y: 32, moved: false}, {x: 160, y: 32, moved: false}]);
  assert.deepEqual(place([{x: 100, y: 50, w: 20}], 16, 'below', 2), [{x: 100, y: 52, moved: false}]);
  assert.deepEqual(place([], 16, 'above'), []);
});

test('in a crowd each stays near its own player, none covered, with a line if it moved', () => {
  const players = [0, 13, 25, 33, 46, 57].map((x, i) => ({x: 100 + x, y: 50 + i * 2, w: 18}));
  for (const side of ['above', 'below']) {
    const at = place(players, 14, side, 2);
    at.forEach((a, i) => {
      for (let j = 0; j < i; j++) assert.ok(!covers(a, at[j], 18, 14), `${side} ${j} and ${i}`);
      const near = side === 'above' ? players[i].y - (a.y + 14) : a.y - players[i].y;
      assert.ok(Math.hypot(a.x - players[i].x, near) < 40, `${side} ${i} is ${Math.hypot(a.x - players[i].x, near)} away`);
      assert.equal(a.moved, Math.abs(a.x - players[i].x) > 3.5 || near > 2.01);
    });
    assert.ok(at.some(a => !a.moved));
  }
});

test('two marked on one spot sit side by side', () => {
  const [a, b] = place([{x: 100, y: 50, w: 20}, {x: 100, y: 50, w: 20}], 20, 'below', 1);
  assert.ok(!covers(a, b, 20, 20));
  assert.ok(Math.abs(a.x - 100) <= 21 && Math.abs(b.x - 100) <= 21);
});
