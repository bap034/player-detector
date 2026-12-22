import test from 'node:test';
import assert from 'node:assert/strict';
import {badges, byPerson, clearSpot, inkOn} from '../lab/labels.js';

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

test('a label moves clear of those already placed, but not away from everything', () => {
  const taken = [];
  assert.equal(clearSpot(taken, 100, 50, 30, 16, -17), 50);
  assert.equal(clearSpot(taken, 110, 52, 30, 16, -17), 18);   // 35 still touches the first by a pixel
  assert.equal(clearSpot(taken, 200, 50, 30, 16, -17), 50);
  const packed = [{x: 0, y: -1000, w: 10, h: 2000}];
  assert.equal(clearSpot(packed, 0, 5, 10, 16, 21), 5);
});
