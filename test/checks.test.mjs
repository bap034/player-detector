import test from 'node:test';
import assert from 'node:assert/strict';
import {checkOf, doubled, longest, progress, whileMarking} from '../lab/checks.js';

const ids = ['1', '2', '3', '4', '5', '6', '7'];
const all = ids.map((player_id, i) => ({player_id, u: i * 50, v: 10}));
const looks = Array.from({length: 241}, (_, l) => ({t: l / 4, people: []}));   // 60 s
/** checks: [[t, players wrong or null (not known)]], in the order they were made */
const rec = (checks, more = {}) => ({players: ids, looks, ...more, frames: [{time_s: 0, players: all},
  ...checks.map(([t, fixed], n) => ({time_s: t, players: all, ...(fixed == null ? {} : {check: {n: n + 1, fixed}})}))].sort((a, b) => a.time_s - b.time_s)});

test('a check counts the players shown wrong before it, and keeps its order', () => {
  const r = rec([[30, 0]]);
  const shown = new Map(all.map(p => [p.player_id, {u: p.u, v: p.v}]));
  shown.set('2', {u: 100, v: 10});   // on someone else
  shown.delete('5');                 // not shown at all
  assert.deepEqual(checkOf(r, {time_s: 45, players: all}, shown), {n: 2, fixed: 2});
  assert.deepEqual(checkOf(r, {time_s: 45, players: all, check: {n: 1, fixed: 1}}, shown, 1), {n: 1, fixed: 3});
});

test('a mark on the spot, without a box, is right if they were shown about there', () => {
  const p = {player_id: '1', u: 500, v: 300, loose: true}, r = rec([[30, 0]]);
  const fixed = shown => checkOf(r, {time_s: 45, players: [p]}, new Map([['1', shown]])).fixed;
  assert.deepEqual([fixed({u: 508, v: 304, held: true}), fixed({u: 540, v: 300}), fixed({u: 640, v: 200, held: true, out: true})], [0, 1, 0]);
});

test('close checks are not enough while players keep turning out wrong', () => {
  const p = progress(rec([[36, 5], [18, 4], [48, 3], [27, 3], [9, 2]]));
  assert.equal(p.count, 5);
  assert.ok(p.gap <= 15);
  assert.equal(p.enough, false);
  assert.equal(p.more, 1);   // the last was good: one more like it
  assert.deepEqual(p.last, {right: 5, of: 7});
});

test('enough once the last two came out right and no stretch is long', () => {
  const p = progress(rec([[36, 5], [18, 1], [48, 0], [27, 1], [9, 1]]));
  assert.equal(p.enough, true);
  assert.equal(p.more, 0);
  assert.deepEqual(p.recent, {right: 12, of: 14});
  // right so far, but a long stretch left
  const far = progress(rec([[36, 0], [48, 0]]));
  assert.equal(far.enough, false);
  assert.deepEqual(far.stretches.map(s => s.long), [true, false, false]);
});

test('how long a stretch may be goes by the time played, within limits', () => {
  const of = (seconds, more) => longest({frames: [{time_s: 0, players: all}], looks: [{t: 0}, {t: seconds}], ...more});
  assert.deepEqual([19, 60, 141].map(s => of(s)), [8, 12, 17]);
  assert.equal(of(141, {point: {end_s: 60}}), 12);
  assert.equal(of(90, {subs: [{t: 20, inT: 50, out: '1', in: '8'}]}), 12);   // a break for a substitution isn't played
});

test('a short point is not enough just because its checks are close together', () => {
  const short = checks => ({...rec(checks), looks: looks.slice(0, 77)});   // 19 s
  const two = progress(short([[11, 4], [5.5, 1]]));
  assert.ok(two.gap <= 8.1);
  assert.deepEqual([two.enough, two.more], [false, 1]);
  assert.equal(progress(short([[11, 4], [5.5, 1], [15, 1]])).enough, true);
});

test('once enough it stays so while slips are put right, until a check finds most players wrong', () => {
  const upTo = [[36, 5], [18, 1], [48, 0], [27, 1], [9, 1]];
  assert.equal(progress(rec([...upTo, [40, 2], [22, 3], [31, 2]])).enough, true);
  assert.equal(progress(rec([...upTo, [40, 2], [22, 5]])).enough, false);
  assert.equal(progress(rec([...upTo, [40, 5], [22, 1], [31, 1]])).enough, true);
});

test('the last made count, not the last in the video', () => {
  assert.equal(progress(rec([[48, 0], [36, 0], [27, 4], [18, 4], [9, 4]])).enough, false);
  assert.equal(progress(rec([[9, 4], [18, 4], [27, 4], [36, 0], [48, 0]])).enough, true);
});

test('checks from before wrong ones were counted go by the time between them', () => {
  assert.equal(progress(rec([[12, null], [24, null], [36, null], [48, null]])).enough, false);
  assert.equal(progress(rec([7, 14, 21, 28, 35, 42, 49, 55].map(t => [t, null]))).enough, true);
  assert.equal(progress(rec([[12, null]])).last, null);
});

test('nothing checked yet; one player put right is not a check; nothing after the end counts', () => {
  const none = progress(rec([]));
  assert.deepEqual([none.count, none.enough], [0, false]);
  assert.ok(none.more >= 4);
  const one = rec([]);
  one.frames.push({time_s: 30, players: all.slice(0, 1), check: {n: 1, fixed: 1}});
  assert.equal(progress(one).count, 0);
  assert.equal(progress(rec([[10, 0], [50, 0]], {point: {end_s: 20}})).count, 1);
});

test('while marking: marks show at once, and whoever was shown there is left out rather than confirmed', () => {
  const entry = {t: 5, coasting: new Map(), placed: new Map([['1', {index: 0}], ['2', {index: 1, doubt: true}], ['3', {index: 2}], ['4', {index: 2}]])};
  // 1 is really where 2 is shown
  const one = whileMarking(entry, new Map([['1', 1]]));
  assert.deepEqual([...one.placed].map(([id, at]) => [id, at.index]), [['1', 1], ['3', 2], ['4', 2]]);
  assert.deepEqual(one.moved, ['2']);
  // then 2 is put right too
  const two = whileMarking(entry, new Map([['1', 1], ['2', 0]]));
  assert.deepEqual([two.placed.get('1').index, two.placed.get('2').index, two.moved], [1, 0, []]);
  // marked where they already are, sharing: the other one stays
  assert.deepEqual(whileMarking(entry, new Map([['3', 2]])).moved, []);
  assert.equal(whileMarking(entry, new Map([['1', null]])).placed.has('1'), false);
  assert.equal(entry.placed.get('1').index, 0);   // the result itself isn't changed
});

test('two marked on one person are noted, slips first; tall boxes and those said to be right are not', () => {
  const at = (x, y, h = 40, team = 'us') => ({x, y, u: x * 10, v: y * 10, team, expected: 40, box: {h, score: 0.9}});
  const on = (id, p) => ({player_id: id, u: p.u, v: p.v});
  const people = [at(20, 10), at(26, 10), at(80, 30), at(50, 20, 56), at(22, 12, 40, 'them')];
  const rec = frames => ({size: {length: 110, width: 40}, looks: [0, 1, 2, 3].map(t => ({t, people})), frames});
  const list = doubled(rec([
    {time_s: 0, players: [on('1', people[0]), on('2', people[1])]},                          // each on their own
    {time_s: 1, players: [on('1', people[2]), on('2', people[2])]},                          // nobody else near
    {time_s: 2, players: [on('1', people[0]), on('2', people[0])]},                          // someone 6 yd away has no name
    {time_s: 3, players: [on('1', people[3]), on('2', people[3])]},                          // a box for two
  ]));
  assert.deepEqual(list.map(d => [d.t, d.ids, d.near]), [[2, ['1', '2'], 6], [1, ['1', '2'], null]]);
  const again = {time_s: 2, players: [on('1', people[0]), on('2', people[0])]};
  assert.equal(doubled(rec([again]), () => new Map([['3', {index: 1}]]))[0].near, null);   // that one is 3
  assert.deepEqual(doubled(rec([{...again, fine: ['1', '2']}])), []);
  assert.equal(doubled(rec([{...again, fine: ['1']}])).length, 1);   // 2 was put there since
});
