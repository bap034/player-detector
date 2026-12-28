import test from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../src/field_calibration.js';
import {behind, betweenChecks, createSolver, nextCheck, solved, strolling, watching} from '../lab/solver.js';
import {solving} from '../lab/solver_worker.js';
import {learnLooks, lookOf, covered, hasLooks, PATCH} from '../lab/looks.js';
import {replay, KIND} from '../lab/replay.js';
import {playing, subOff, subOn} from '../lab/subs.js';
import {PERSON_YARDS} from '../src/line_placement.js';

// the made-up camera from the calibration tests
const size = F.DEFAULT_FIELD;
const fit = {lens: F.DEFAULT_LENS, field: size, rotation: null, centre: [55, -7, 6]};
{
  const m = (a, b) => a.map(r => [0, 1, 2].map(c => r[0] * b[0][c] + r[1] * b[1][c] + r[2] * b[2][c]));
  fit.rotation = m(m(F.rotation([0, 0, 0.03]), F.rotation([-0.2, 0, 0])), [[1, 0, 0], [0, 0, 1], [0, -1, 0]]);
}

function person(x, y, team = 'us') {
  const feet = F.fieldToPixel(fit, {x, y}), lens = feet.v >= F.PANORAMA / 2 ? 1 : 0;
  const head = F.fieldToPixels(fit, {x, y, z: PERSON_YARDS}).find(v => v.lens === lens);
  const h = Math.hypot(head.u - feet.u, head.v - feet.v);
  return {x, y, u: feet.u, v: feet.v, lens, expected: h, team, box: {x: feet.u - h * 0.2, y: feet.v - h, w: h * 0.4, h, score: 0.9}};
}
/** A recording from people's paths: [[id, team, t → {x, y} or null]]; marks: [[look, [ids]]]. */
function point(paths, count, marks) {
  const looks = Array.from({length: count}, (_, l) => ({t: l / 4, people: paths.map(([, team, at]) => ({at: at(l / 4), team}))
    .filter(p => p.at).map(p => person(p.at.x, p.at.y, p.team))}));
  const spot = (id, l) => { const at = paths.find(p => p[0] === id)[2](l / 4), px = F.fieldToPixel(fit, at); return {player_id: id, u: px.u, v: px.v}; };
  return {kind: KIND, version: 1, fit, size, players: paths.filter(p => p[1] === 'us').map(p => p[0]), looks,
    frames: marks.map(([l, ids]) => ({time_s: l / 4, players: ids.map(id => spot(id, l))}))};
}
/** Looks where the solver has this player right. */
function right(rec, placed, id, at) {
  return rec.looks.filter((look, l) => {
    const mine = placed[l].get(id), truth = at(look.t);
    return mine && truth && Math.hypot(look.people[mine.index].x - truth.x, look.people[mine.index].y - truth.y) < 0.1;
  }).length;
}

test('two players whose paths cross keep their own, as neither turns', () => {
  const a = t => ({x: 40 + 4 * t, y: 18}), b = t => ({x: 60 - 4 * t, y: 18.6});
  const rec = point([['A', 'us', a], ['B', 'us', b]], 21, [[0, ['A', 'B']]]);
  const {placed} = createSolver(rec, {looks: 0}).solve(rec.frames);
  assert.ok(right(rec, placed, 'A', a) >= 20);
  assert.ok(right(rec, placed, 'B', b) >= 20);
});

test('a later mark puts right who came before it', () => {
  // A stops being found just as someone else in our colour turns up nearby
  const a = t => (t > 1 && t < 2 ? null : {x: 40 + 3 * t, y: 15}), c = t => (t > 1 ? {x: 43 + 3 * (t - 1), y: 20 + 3 * (t - 1)} : null);
  const alone = point([['A', 'us', a], ['C', 'us', c]], 17, [[0, ['A']]]);
  const marked = {...alone, frames: [...alone.frames, point([['A', 'us', a]], 17, [[16, ['A']]]).frames[0]]};
  const {placed} = createSolver(marked, {looks: 0}).solve(marked.frames);
  assert.equal(right(marked, placed, 'A', a), 14);   // every look they were found at
  const {carried} = createSolver(marked, {looks: 0}).solve(marked.frames);
  assert.ok(Math.abs(carried[6].get('A').x - 44.5) < 0.1);   // and carried on between
});

test('a player misread as the other team for a moment is kept; an opponent alongside is not taken', () => {
  const a = t => ({x: 40 + 3 * t, y: 15}), d = t => ({x: 40 + 3 * t, y: 17.5});
  const rec = point([['A', 'us', a], ['D', 'them', d]], 17, [[0, ['A']]]);
  for (const l of [6, 7]) rec.looks[l].people[0].team = 'them';
  const {placed} = createSolver(rec, {looks: 0}).solve(rec.frames);
  assert.equal(right(rec, placed, 'A', a), 17);
});

test('marks of only some players hold for those players only', () => {
  const a = t => ({x: 30 + 3 * t, y: 10}), b = t => ({x: 30 + 3 * t, y: 25});
  const rec = point([['A', 'us', a], ['B', 'us', b]], 25, [[0, ['A', 'B']], [12, ['A']]]);
  const {placed} = createSolver(rec, {looks: 0}).solve(rec.frames);
  assert.equal(right(rec, placed, 'A', a), 25);
  assert.equal(right(rec, placed, 'B', b), 25);
});

test('hidden marks are scored without knowing them, a mark at a time', () => {
  const a = t => ({x: 30 + 3 * t, y: 10}), b = t => ({x: 30 + 3 * t, y: 25});
  const rec = point([['A', 'us', a], ['B', 'us', b]], 25, [[0, ['A', 'B']], [8, ['A', 'B']], [16, ['A']], [24, ['A', 'B']]]);
  const solver = createSolver(rec, {looks: 0});
  solver.solve(rec.frames);
  const scores = [...solver.hidden(rec.frames)].map(s => s);
  assert.equal(scores.length, 2);
  assert.deepEqual(scores.at(-1), {right: 3, of: 3, done: 1});
  // a mark on the wrong person is not found there
  const wrong = structuredClone(rec);
  [wrong.frames[1].players[0].u, wrong.frames[1].players[0].v] = [rec.frames[1].players[1].u, rec.frames[1].players[1].v];
  assert.equal([...solver.hidden(wrong.frames)].at(-1).right, 2);
});

test('the lab shows the solver\'s paths, and where the tracker disagrees as doubts', () => {
  const a = t => ({x: 30 + 3 * t, y: 10}), b = t => ({x: 30 + 3 * t, y: 25});
  const rec = point([['A', 'us', a], ['B', 'us', b]], 17, [[0, ['A', 'B']]]);
  const live = replay(rec), solver = createSolver(rec, {looks: 0});
  const agreed = solved(rec, live, solver, rec.frames);
  assert.equal(agreed.events.length, 0);
  assert.equal(agreed.tracks.get('A').length, 16);
  // the tracker on B's person instead of A's for a second
  for (const entry of live.looks.slice(4, 8)) entry.placed.set('A', entry.placed.get('B'));
  const shown = solved(rec, live, solver, rec.frames);
  assert.deepEqual(shown.events.map(e => [e.kind, e.t, e.ids]), [['doubt', live.looks[4].t, ['A']]]);
  assert.equal(shown.looks[5].placed.get('A').doubt, true);
  assert.equal(shown.looks[9].placed.get('A').doubt, false);
});

test('the next check is in the middle of the longest stretch without one', () => {
  const looks = Array.from({length: 81}, (_, l) => ({t: l / 4, people: []}));
  const everyone = ['1', '2', '3', '4', '5', '6', '7'].map(player_id => ({player_id}));
  const rec = frames => ({players: everyone.map(p => p.player_id), looks, frames});
  assert.deepEqual(nextCheck(rec([{time_s: 0, players: everyone}])), {gap: 20, t: 12});
  const two = nextCheck(rec([{time_s: 0, players: everyone}, {time_s: 12, players: everyone}]));
  assert.deepEqual(two, {gap: 12, t: 6});
  // one player put right isn't a check
  assert.equal(nextCheck(rec([{time_s: 0, players: everyone}, {time_s: 12, players: everyone.slice(0, 1)}])).gap, 20);
});

test('players who look different are told apart, whichever half of the panorama they are in', () => {
  const patch = (shirt, shorts) => Array.from({length: PATCH.width * PATCH.height}, (_, i) => [...(i < 64 ? shirt : shorts), 255]).flat();
  const examples = [];
  const wobble = i => (i * 7) % 11 - 5;
  const some = (id, shorts, lens, i) => ({id, person: {lens, expected: 40, box: {x: 0, y: 0, w: 16, h: 40, score: 0.9},
    look: lookOf(patch([200 + wobble(i) - lens * 40, 200 + wobble(i + 3) - lens * 40, 200 - lens * 40], shorts.map(v => v + wobble(i + 5) - lens * 20)))}});
  for (let i = 0; i < 40; i++) examples.push(some('A', [40, 40, 40], i % 2, i), some('B', [150, 60, 60], i % 2, i));
  const costs = learnLooks(examples, ['A', 'B']);
  for (const lens of [0, 1]) {
    const seen = costs(some('B', [150, 60, 60], lens, 77).person);
    assert.ok(seen.get('B') < 0.1 && seen.get('A') > 2);
  }
  assert.equal(costs({lens: 0, box: {}}), null);
  assert.equal(learnLooks(examples.slice(0, 20), ['A', 'B']), null);
});

test('looks are learned near the marks only, not from where the paths may be on someone else', () => {
  // they meet at 8 s and at 32 s and both turn back: by their movement alone they'd have changed places in between
  const off = t => 3 * Math.min(Math.abs(t - 8), Math.abs(t - 32));
  const a = t => ({x: 49.8 - off(t), y: 18}), b = t => ({x: 50.2 + off(t), y: 18.1});
  const c = t => ({x: 30 + t, y: 5}), d = t => ({x: 70 - t, y: 33}), all = ['A', 'B', 'C', 'D'];
  const rec = point([['A', 'us', a], ['B', 'us', b], ['C', 'us', c], ['D', 'us', d]], 161, [[0, all], [160, all]]);
  const looks = [40, 70, 55, 85].map(shade => Array.from({length: 48}, (_, k) => shade + k % 5));
  rec.looks.forEach((look, l) => look.people.forEach((p, i) => { p.look = looks[i].map((v, k) => v + ((l * 7 + k * 3) % 11) - 5); }));
  const share = o => { const {placed} = createSolver(rec, o).solve(rec.frames); return right(rec, placed, 'A', a) / 161; };
  assert.ok(share({looksFor: Infinity}) < 0.6, 'learned from the whole path, the swap teaches itself');
  assert.ok(share({}) > 0.95);
});

test('an observer whose shirt reads as ours is not followed, once a look with the whole line marked shows them', () => {
  // A turns back as they meet; the observer strolls on along the line A was on
  const a = t => ({x: t < 5 ? 40 + 3 * t : 55 - 3 * (t - 5), y: 18}), o = t => ({x: 40.3 + 3 * t, y: t < 5 ? 24 - 1.2 * t : 18});
  const others = Array.from({length: 6}, (_, i) => [`O${i}`, 'us', () => ({x: 5 + 15 * i, y: 35})]);
  const rec = point([['A', 'us', a], ...others, ['observer', 'us', o]], 41, [[0, ['A', ...others.map(p => p[0])]]]);
  rec.players = rec.players.filter(id => id !== 'observer');
  rec.looks.forEach(look => look.people.forEach((p, i) => { p.shirt = i === 7 ? [20, 17, 24] : [15, 10, 7]; }));
  const share = options => right(rec, createSolver(rec, options).solve(rec.frames).placed, 'A', a) / 41;
  assert.ok(share({stranger: 0}) < 0.7);
  assert.ok(share({}) > 0.95);
});

test('overlapped people get no look, and recordings say whether they have any', () => {
  const box = (x, y) => ({box: {x, y, w: 16, h: 40}});
  const people = [box(0, 0), box(10, 5), box(100, 0)];
  assert.deepEqual(people.map(p => covered(p, people)), [true, true, false]);
  assert.equal(hasLooks({looks: [{people}]}), false);
  assert.equal(hasLooks({looks: [{people: [{...people[2], look: [1]}]}]}), true);
});

/** Front and back stand in line with the camera; from look a to b they are found as one box, feet to head. */
function inLine(count, a, b, marks) {
  const front = {x: 45, y: 12}, away = {x: front.x - fit.centre[0], y: front.y - fit.centre[1]};
  const back = {x: front.x + away.x * 0.35, y: front.y + away.y * 0.35};
  const rec = point([['A', 'us', () => front], ['B', 'us', () => back], ['O', 'them', t => ({x: back.x + 4 + t / 4, y: back.y + 1})]], count, marks);
  for (let l = a; l <= b; l++) {
    const [one, two, other] = rec.looks[l].people;
    const top = Math.min(one.box.y, two.box.y), foot = one.box.y + one.box.h;
    rec.looks[l].people = [{...one, team: 'them', box: {...one.box, y: top, h: foot - top}}, other];   // read between the two
  }
  for (const frame of rec.frames) {   // a mark on the box is at its feet, whoever it's for
    const l = Math.round(frame.time_s * 4);
    if (l >= a && l <= b) for (const p of frame.players) if (p.player_id === 'B') Object.assign(p, {u: rec.looks[l].people[0].u, v: rec.looks[l].people[0].v});
  }
  return {rec, front, back};
}

test('a tall box says where the one behind stands; a person by themselves has nobody behind', () => {
  const {rec, back} = inLine(8, 4, 6, [[0, ['A', 'B']]]);
  const at = behind(fit, rec.looks[5].people[0]);
  assert.ok(Math.hypot(at.x - back.x, at.y - back.y) < 1, JSON.stringify(at));
  assert.equal(behind(fit, rec.looks[0].people[0]), null);
});

test('two found as one tall box both keep their place, and a mark on it holds for the one behind', () => {
  const {rec, front, back} = inLine(33, 8, 24, [[0, ['A', 'B']], [16, ['B']]]);
  const {placed} = createSolver(rec, {looks: 0}).solve(rec.frames);
  assert.equal(right(rec, placed, 'A', () => front), 33);
  rec.looks.forEach((look, l) => {
    const mine = placed[l].get('B');
    assert.ok(mine, `B is lost at look ${l}`);
    assert.equal(mine.index, l >= 8 && l <= 24 ? 0 : 1, `B is on someone else at look ${l}`);
    assert.equal(mine.shared, l >= 8 && l <= 24);
  });
});

test('a mark on someone read as the other team is believed, for as long as they stand there', () => {
  // A stands still, read as theirs from the second look on; someone in our colour stands beside them
  const a = () => ({x: 40, y: 15}), s = () => ({x: 41.5, y: 15.3});
  const rec = point([['A', 'us', a], ['S', 'us', s]], 41, [[0, ['A']]]);
  for (const look of rec.looks.slice(1)) look.people[0].team = 'them';
  const run = options => right(rec, createSolver(rec, {looks: 0, ...options}).solve(rec.frames).placed, 'A', a);
  assert.ok(run({known: 0}) < 10);   // the colour alone moves them over
  assert.equal(run({}), 41);
});

test('a path does not hop aside straight after a mark', () => {
  const a = () => ({x: 40, y: 15}), s = () => ({x: 41.5, y: 15.3});
  const rec = point([['A', 'us', a], ['S', 'us', s]], 25, [[0, ['A']], [12, ['A']]]);
  for (const look of rec.looks.slice(13, 15)) look.people[0].team = 'them';
  const run = options => right(rec, createSolver(rec, {looks: 0, known: 0, ...options}).solve(rec.frames).placed, 'A', a);
  assert.ok(run({join: 0}) < 25);   // free to go anywhere from the mark, they do
  assert.equal(run({join: 1}), 25);
});

test('once the person marked walks off, their jersey counts again', () => {
  const a = l => ({x: 40 + 0.5 * l, y: 15}), s = l => ({x: 41.5 + 0.5 * l, y: 15.3});
  const rec = point([['A', 'us', a], ['S', 'us', s]], 41, [[0, ['A']]]);
  for (const look of rec.looks.slice(1)) look.people[0].team = 'them';
  const run = options => right(rec, createSolver(rec, {looks: 0, ...options}).solve(rec.frames).placed, 'A', a);
  assert.equal(run({knownWithin: Infinity}), 41);
  assert.ok(run({}) < 10);
});

test('someone standing about at a sideline is taken for an observer; a player running past is not', () => {
  const observer = () => ({x: 90, y: 39.5}), runner = t => ({x: 20 + 4 * t, y: 39.3}), still = () => ({x: 30, y: 20});
  const rec = point([['O', 'us', observer], ['R', 'us', runner], ['S', 'us', still]], 60, [[0, ['R']]]);
  const idle = watching(rec);
  assert.ok(idle.every(set => set.has(0) && !set.has(2)));
  assert.equal(idle.filter(set => set.has(1)).length, 0);
});

// A runs to the sideline, stands there through a stoppage (5 to 35 s), and runs back on; S, theirs, is nearby
const stoppage = t => (t < 5 ? {x: 60, y: 19.5 + 4 * t} : t < 35 ? {x: 60, y: 39.5} : {x: 60, y: 39.5 - 4 * (t - 35)});
const nearby = t => ({x: 62.5, y: t < 5 ? 17 + 4 * t : t < 35 ? 37 : 37 - 4 * (t - 35)});

test('a player who runs to the sideline and stands there is not taken for an observer', () => {
  const observer = () => ({x: 90, y: 39.5});
  const rec = point([['A', 'us', stoppage], ['S', 'us', nearby], ['O', 'us', observer]], 160, [[0, ['A']]]);
  const idle = watching(rec);
  assert.equal(idle.filter(set => set.has(0)).length, 0);
  assert.ok(idle.filter(set => set.has(2)).length > 150);
  assert.equal(right(rec, createSolver(rec, {looks: 0}).solve(rec.frames).placed, 'A', stoppage), 160);
});

test('a player marked where they stand at the sideline is believed, for as long as they stand there', () => {
  const a = () => ({x: 60, y: 39.5}), s = () => ({x: 61.5, y: 38});   // there from the first look: no telling from an observer
  const rec = point([['A', 'us', a], ['S', 'us', s]], 160, [[0, ['A']]]);
  assert.ok(watching(rec)[80].has(0));
  assert.equal(right(rec, createSolver(rec, {looks: 0}).solve(rec.frames).placed, 'A', a), 160);
});

test('two swapped mid-point: those off are followed no further, those on only from where they are marked', () => {
  const still = (x, y) => () => ({x, y});
  // A and B wait in the crowd at the sideline, then come on
  const on = (x, from) => t => ({x, y: t < from ? 39 : Math.max(25, 39 - 3 * (t - from))});
  const people = [['K', 'us', still(40, 20)], ['J', 'us', still(50, 12)], ['C', 'us', still(60, 15)], ['A', 'us', on(42, 12)], ['B', 'us', on(52, 13)]];
  let rec = point(people, 120, [[0, ['K', 'J', 'C']], [20, ['K', 'J', 'C']], [100, ['C']]]);
  rec = subOff(subOff({...rec, players: ['K', 'J', 'C']}, 10, 'K'), 11, 'J');
  rec = subOn(subOn(rec, 15, 'A'), 16, 'B');
  for (const [t, i, id] of [[15, 3, 'A'], [16, 4, 'B']]) {
    const spot = rec.looks[t * 4].people[i];
    rec.frames.push({time_s: t, players: [{player_id: id, u: spot.u, v: spot.v}]});
  }
  rec.frames.sort((x, y) => x.time_s - y.time_s);
  const result = solved(rec, replay(rec), createSolver(rec, {looks: 0}), rec.frames);
  const span = {K: [0, 10], J: [0, 11], C: [0, 99], A: [15, 99], B: [16, 99]};
  for (const {t, placed, coasting} of result.looks) {
    for (const [i, [id]] of people.entries()) {
      const should = t >= span[id][0] && t < span[id][1];
      assert.equal(placed.has(id) || coasting.has(id), should, `${id} at ${t}`);
      if (should) assert.equal(placed.get(id).index, i, `${id} at ${t}`);
    }
  }
});

test('no check is asked for while play is stopped for a substitution, and one is as it goes on', () => {
  const line = ['1', '2', '3', '4', '5', '6', '7'], all = ids => ids.map((player_id, i) => ({player_id, u: i * 50, v: 10}));
  const base = {players: line, looks: Array.from({length: 401}, (_, l) => ({t: l / 4, people: []})), frames: [{time_s: 0, players: all(line)}, {time_s: 30, players: all(line)}]};
  const r = subOn(subOff(base, 40, '7'), 75, '8');
  assert.deepEqual(betweenChecks(r).map(({from, to}) => [from, to]), [[0, 30], [30, 40], [75, 100]]);
  assert.equal(nextCheck(base).t, 72);
  let checked = {...r, frames: [...r.frames, {time_s: 15, players: all(line)}]};
  checked.frames.sort((a, b) => a.time_s - b.time_s);
  assert.deepEqual([nextCheck(checked).t, nextCheck(checked).gap], [75, 25]);
  // however many are made, never in the break
  for (let n = 0; n < 12; n++) {
    const {t} = nextCheck(checked);
    assert.ok(t <= 40 || t >= 75, `asked at ${t}`);
    checked = {...checked, frames: [...checked.frames, {time_s: t, players: all(playing(checked, t))}].sort((a, b) => a.time_s - b.time_s)};
  }
});

test('an observer strolling along the sideline is told from players there, even coming from the field', () => {
  // people: [x, y] at t; one look in ten the finder misses them
  const look = (...who) => ({size: {length: 110, width: 40, endzone: 20}, looks: Array.from({length: 161}, (_, l) => ({t: l / 4,
    people: who.map((at, i) => ({...at(l / 4), n: i})).filter((p, i) => (l + 3 * i) % 10 !== 9)}))});
  const observer = t => (t < 6 ? {x: 12, y: 13 - 2 * t} : {x: 12 + 0.9 * (t - 6), y: 1});
  const waiting = t => ({x: 60 + 0.4 * Math.sin(t), y: Math.max(1, 20 - 2 * t)});                // a stoppage
  const cutter = t => ({x: 40 + 6 * Math.sin(t / 2), y: 12 + 11.5 * Math.cos(t)});                // down the line and back
  const crowd = [70, 71.5, 73, 74.5, 76, 77.5].map(x => t => ({x: x + 0.3 * Math.sin(t + x), y: 39.5}));   // side by side
  const rec = look(observer, waiting, cutter, ...crowd), idle = strolling(rec);
  const seen = new Map();
  rec.looks.forEach(({people}, l) => idle[l].forEach(i => seen.set(people[i].n, (seen.get(people[i].n) ?? 0) + 1)));
  assert.deepEqual([...seen.keys()], [0]);
  assert.ok(seen.get(0) > 110);
});

/** 1 runs, is down from 2 to 6 s with no box, and runs on; 2, of ours, stands beside them all that time. */
function downed() {
  const one = t => (t < 2 ? {x: 30 + 5 * t, y: 20} : t <= 6 ? {x: 40, y: 20} : {x: 40 + 5 * (t - 6), y: 20});
  const two = t => (t < 2 ? {x: 46.2 - 2.5 * t, y: 25 - 2 * t} : {x: 41.2, y: 21});
  const rec = point([['1', 'us', one], ['2', 'us', two], ['3', 'them', () => ({x: 38.5, y: 19})]], 37, [[0, ['1', '2']], [36, ['1', '2']]]);
  rec.looks.forEach((look, l) => { if (l >= 8 && l <= 24) look.people.splice(0, 1); });
  const px = F.fieldToPixel(fit, {x: 40.2, y: 20.2});
  return {rec, one, loose: l => ({time_s: l / 4, players: [{player_id: '1', u: px.u, v: px.v, loose: true}]})};
}

test('someone down without a box, marked on the spot as they go down and before they get up, is held there', () => {
  const {rec, one, loose} = downed();
  const frames = [rec.frames[0], loose(9), loose(23), rec.frames[1]];
  const solver = createSolver(rec), {placed, carried} = solver.solve(frames);
  for (let l = 9; l <= 23; l++) {
    assert.equal(placed[l].has('1'), false, `look ${l}`);
    assert.ok(carried[l].get('1').held);
    assert.ok(Math.hypot(carried[l].get('1').x - 40.2, carried[l].get('1').y - 20.2) < 0.1);
    assert.equal(carried[l].has('2'), false);   // nobody else is taken to be there
  }
  assert.equal(right({...rec, looks: rec.looks.slice(0, 8)}, placed, '1', one), 8);
  assert.ok(placed.slice(26).every((m, k) => rec.looks[k + 26].people[m.get('1').index].x > 41.5));
  // taking the marks away again takes the spots away
  assert.ok(solver.solve(rec.frames).carried.every(m => !m.get('1')?.held));
  // and these aren't scored: there's no box to find them by
  assert.equal([...solver.hidden(frames)].at(-1)?.of ?? 0, 0);
});

test('while down, a low box where they lie is theirs; one mark says nothing about later', () => {
  const {rec, loose} = downed();
  const low = person(40.3, 20);
  low.box = {...low.box, y: low.box.y + low.box.h * 0.5, h: low.box.h * 0.5};
  rec.looks[15].people.push(low);
  const {placed, carried} = createSolver(rec).solve([rec.frames[0], loose(9), loose(23), rec.frames[1]]);
  assert.equal(placed[15].get('1').index, 2);
  assert.ok(carried[16].get('1').held);
  const once = createSolver(rec).solve([rec.frames[0], loose(9), rec.frames[1]]);
  assert.deepEqual(once.carried.map((m, l) => (m.get('1')?.held ? l : null)).filter(l => l != null), [9]);
});

test('worked out beside the page: the same paths, then the score; dropped when newer marks come', async () => {
  const {rec, loose} = downed();
  const frames = [rec.frames[0], loose(9), loose(23), rec.frames[1]], got = [];
  const work = solving(answer => got.push(answer));
  await work({job: 1, rec, frames, all: frames});
  const {placed, carried} = createSolver(rec).solve(frames);
  assert.deepEqual(got[0], {job: 1, placed, carried});
  assert.equal(got.at(-1).score.done, 2 / 2);
  got.length = 0;
  // two at once: only the later is answered, with the recording it has
  await Promise.all([work({job: 2, frames, all: frames}), work({job: 3, frames: rec.frames, all: rec.frames})]);
  assert.deepEqual([...new Set(got.map(answer => answer.job))], [3]);
  assert.deepEqual(got[0].placed, createSolver(rec).solve(rec.frames).placed);
  got.length = 0;
  await solving(answer => got.push(answer))({job: 4, frames, all: frames});
  assert.ok(got[0].error);
});

/** 1 runs out over the near sideline at 2 s, is seen just past it once, then not until back on at 6 s; 2 plays on. */
function ranOut() {
  const one = t => (t < 2 ? {x: 40 + t, y: 9 - 4.5 * t} : t < 2.2 ? {x: 42, y: -1} : t < 2.4 ? {x: 42, y: -2.2} : t < 6 ? null : {x: 43, y: 2.5 * (t - 6)});
  const two = t => ({x: 48 - 0.5 * t, y: 8});
  const rec = point([['1', 'us', one], ['2', 'us', two], ['3', 'them', () => ({x: 41, y: 1})]], 37, [[0, ['1', '2']]]);
  const mark = (l, x, y, more) => { const px = F.fieldToPixel(fit, {x, y}); return {time_s: l / 4, players: [{player_id: '1', u: px.u, v: px.v, ...more}]}; };
  return {rec, one, mark};
}

test('marked outside the lines, a player is kept at the line till they are back on, and nobody else is taken for them', () => {
  const {rec, one, mark} = ranOut();
  for (const out of [mark(9, 42, -2.2), mark(16, 42.5, -2.8, {loose: true})]) {
    const {placed, carried} = createSolver(rec).solve([rec.frames[0], out]);
    for (let l = 11; l <= 20; l++) {   // on their way back on after that
      const at = carried[l].get('1');
      assert.ok(at?.held && at.out, `look ${l}`);
      assert.ok(at.y >= -1.01 && at.y < 0.5 && Math.abs(at.x - 42.3) < 0.6);
    }
    assert.equal(right({...rec, looks: rec.looks.slice(0, 7)}, placed, '1', one), 7);
    for (let l = 27; l < 37; l++) assert.ok(Math.hypot(rec.looks[l].people[placed[l].get('1').index].x - 43, 0) < 0.1, `look ${l}`);
    assert.ok(placed.every((m, l) => rec.looks[l].people[m.get('2').index].y > 7));
  }
  // a mark on their box out there is kept
  assert.equal(createSolver(rec).solve([rec.frames[0], mark(9, 42, -2.2)]).placed[9].get('1').index, 0);
});

test('a mark at the far side of a long run does not have them waiting there before it', () => {
  const run = t => ({x: 50, y: 5 + 4.8 * t}), rec = point([['1', 'us', run], ['2', 'us', () => ({x: 20, y: 20})]], 33, [[0, ['1', '2']], [32, ['1']]]);
  const {placed} = createSolver(rec).solve(rec.frames);
  assert.ok(right(rec, placed, '1', run) >= 30);
});
