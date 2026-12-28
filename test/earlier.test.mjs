import test from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../src/field_calibration.js';
import {isChecked, lessonFrom, pickLine, sameGame, shirtsFrom, suggestStart} from '../lab/earlier.js';
import {withTeams} from '../lab/replay.js';

// made-up points: seven of ours in a red that reads nearly black, as in shade, seven of theirs in grey, and an observer
const size = F.DEFAULT_FIELD;
const m = (a, b) => a.map(r => [0, 1, 2].map(c => r[0] * b[0][c] + r[1] * b[1][c] + r[2] * b[2][c]));
const fit = {lens: F.DEFAULT_LENS, field: size, centre: [55, -7, 6],
  rotation: m(m(F.rotation([0, 0, 0.03]), F.rotation([-0.2, 0, 0])), [[1, 0, 0], [0, 0, 1], [0, -1, 0]])};
const RED = [22, 16, 6], GREY = [30, 0, -2], ORANGE = [60, 40, 50];
const OURS = ['ann', 'bo', 'cy', 'di', 'ed', 'flo', 'gus'];
let seed = 1;
const noise = by => ((seed = seed * 16807 % 2147483647) / 2147483647 - 0.5) * 2 * by;
/** A look all of one shade, but for the band that sets this player apart. */
const lookLike = who => Array.from({length: 48}, (_, k) => 40 + (who >= 0 && Math.floor(k / 6) === who ? 25 : 0) + noise(4));

function person(x, y, shirt, who = -1) {
  const at = F.fieldToPixel(fit, {x, y}), read = shirt.map(v => v + noise(1.5));
  return {x, y, u: at.u, v: at.v, lens: at.v >= F.PANORAMA / 2 ? 1 : 0, expected: 40, shirt: read, lab: read, look: lookLike(who),
    box: {x: at.u - 8, y: at.v - 40, w: 16, h: 40, score: 0.9}};
}

/** order: who stands where along our goal line, walking out from it. */
function point(start_s, order, {marks = 4, colors = {us: '#ff0000', them: '#ffffff'}} = {}) {
  const looks = Array.from({length: 60}, (_, l) => ({t: start_s + l * 0.25, people: [
    ...order.map((id, i) => person(20 + l * 0.2, 5 + i * 5, RED, OURS.indexOf(id))),
    ...order.map((_, i) => person(90 - l * 0.2, 5 + i * 5, GREY)), person(55, 1.5, ORANGE)]}));
  const frames = Array.from({length: marks}, (_, k) => looks[k * 15]).map(look => ({time_s: look.t,
    players: order.map((id, i) => ({player_id: id, u: look.people[i].u, v: look.people[i].v}))}));
  return {fit, size, colors, players: [...order], frames, looks, point: {start_s, end_s: looks.at(-1).t}, picked: false};
}
const nameAt = (rec, spot) => rec.players[rec.looks[0].people.findIndex(p => p.u === spot.u && p.v === spot.v)];

const lesson = lessonFrom(point(0, OURS));
const next = point(100, ['gus', 'cy', 'ann', 'flo', 'bo', 'ed', 'di'], {marks: 1});

test('the next point starts with our seven, each named by their look', () => {
  const {spots} = suggestStart(next, [lesson], OURS);
  assert.deepEqual(spots.map(spot => nameAt(next, spot)).sort(), [...OURS].sort());
  assert.ok(spots.every(spot => spot.id === nameAt(next, spot)));
});

test('someone new is left without a name, and so is everyone when fewer than three were seen before', () => {
  const someNew = suggestStart(next, [{...lesson, looks: lesson.looks.filter(([id]) => id !== 'cy')}], OURS).spots;
  assert.ok(someNew.every(spot => !spot.id || spot.id === nameAt(next, spot)));
  assert.equal(someNew.find(spot => nameAt(next, spot) === 'cy').id, null);
  const few = {...lesson, looks: lesson.looks.filter(([id]) => id === 'ann' || id === 'bo')};
  const {spots} = suggestStart(next, [few], OURS);
  assert.ok(spots.length === 7 && spots.every(spot => spot.id === null));
});

test('two who look the same are not named', () => {
  const twins = point(0, OURS);
  for (const look of twins.looks) look.people[1].look = lookLike(0);   // bo looks like ann
  const later = point(100, OURS, {marks: 1});
  for (const look of later.looks) look.people[1].look = lookLike(0);
  const {spots} = suggestStart(later, [lessonFrom(twins)], OURS);
  assert.deepEqual(spots.filter(spot => !spot.id).map(spot => nameAt(later, spot)).sort(), ['ann', 'bo']);
});

test('without the stats line there are only spots, and without shirts nothing', () => {
  assert.ok(suggestStart(next, [lesson]).spots.every(spot => spot.id === null));
  assert.equal(suggestStart(next, [], OURS), null);
  assert.equal(shirtsFrom([{shirts: {us: [], them: []}, looks: []}]), null);
  assert.equal(pickLine(next, shirtsFrom([lesson])).length, 7);
});

test('only recordings of the same game and team, checked by name, are learned from', () => {
  const rec = point(0, OURS);
  assert.ok(isChecked(rec));
  assert.ok(!isChecked(point(0, OURS, {marks: 2})));
  assert.ok(!isChecked({...rec, players: ['P1', ...OURS.slice(1)]}));
  assert.ok(!isChecked({...rec, frames: rec.frames.slice(0, 3), picked: true}));   // a start the lab picked isn't a check
  assert.ok(sameGame(rec, next));
  assert.ok(!sameGame(rec, {...next, following: 'them'}));
  assert.ok(!sameGame(rec, {...next, colors: {us: '#0000ff', them: '#ffffff'}}));
  assert.ok(!sameGame(rec, {...next, fit: {...fit, centre: [50, -7, 6]}}));
});

test('shirts from earlier points tell the teams apart until the marks do', () => {
  const colors = {us: '#00ff00', them: '#ffff00'};   // neither is what they read as
  const start = {...next, colors, frames: [], picked: true}, shirts = shirtsFrom([lesson]);
  assert.ok(!withTeams(start).learned);
  const told = withTeams(start, {shirts});
  assert.equal(told.learned, 'earlier');
  assert.deepEqual(told.looks[0].people.slice(0, 14).map(p => p.team), [...Array(7).fill('us'), ...Array(7).fill('them')]);
  assert.equal(withTeams({...point(100, OURS), colors}, {shirts}).learned, 'marks');
});
