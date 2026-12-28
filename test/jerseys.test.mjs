import test from 'node:test';
import assert from 'node:assert/strict';
import {canSkipGrass, createHalfSplit, hasShirts, learnShirts, learnStrangers, shirtLab} from '../lab/jerseys.js';
import {withTeams} from '../lab/replay.js';

const US = '#f4f4f4', THEM = '#112454', size = {length: 110, width: 40, endzone: 20};
const pixels = (...groups) => groups.flatMap(([n, r, g, b]) => Array.from({length: n}, () => [r, g, b, 255]).flat());
const NAVY = [17, 36, 84], GRASS = [120, 130, 70];
const person = (L, x, y = 20, more = {}) => ({x, y, lens: 0, lab: [L, 4, -18], box: {score: 0.9}, ...more});

test('a navy jersey half over grass still reads navy', () => {
  const patch = pixels([40, ...NAVY], [60, ...GRASS]);
  assert.ok(shirtLab(patch)[0] < 20);
  assert.ok(shirtLab(patch, false)[0] > 40);
  // nothing but grass: the whole patch is read rather than nothing
  assert.ok(shirtLab(pixels([3, ...NAVY], [60, ...GRASS]))[0] > 40);
});

test('grass is only left out when neither team wears its colours', () => {
  assert.equal(canSkipGrass({us: US, them: THEM}), true);
  assert.equal(canSkipGrass({us: '#000000', them: US}), true);
  assert.equal(canSkipGrass({us: '#ffd400', them: THEM}), false);
  assert.equal(canSkipGrass({us: US, them: '#1f8a3b'}), false);
  assert.equal(canSkipGrass({us: US, them: null}), false);
});

test('the line falls where half the jerseys seen are on each side, however much the white ones vary', () => {
  const split = createHalfSplit(US, THEM, {size});
  const look = shade => [...[14, 15, 16, 17, 18, 19, 20].map((L, i) => person(L, 5 + i * 14, 8)),
    ...[34, 38, 45, 60, 75, 85, 92].map((L, i) => person(L - shade, 5 + i * 14, 32))];
  let teams;
  for (let k = 0; k < 8; k++) teams = split.teams(look(k % 2 ? 6 : 0), k * 0.25);
  assert.deepEqual(teams, [...Array(7).fill('them'), ...Array(7).fill('us')]);
});

test('someone alone is remembered from look to look; in a crowd nobody is', () => {
  const learned = () => {
    const split = createHalfSplit(US, THEM, {size});
    for (let k = 0; k < 8; k++) split.teams([14, 15, 16, 17, 60, 62, 64, 66].map((L, i) => person(L, 5 + i * 13)), k * 0.25 - 10);
    return split;
  };
  const brief = 46;   // a dark jersey reading light for one look
  const alone = learned();
  alone.teams([person(14, 50)], 0);
  assert.notEqual(alone.teams([person(brief, 50.5)], 0.25)[0], 'us');
  const crowd = learned();
  crowd.teams([person(14, 50), person(15, 51)], 0);
  assert.equal(crowd.teams([person(brief, 50.5), person(15, 51.5)], 0.25)[0], 'us');
});

test('a recording uses the new readings when it has them, and the old way when asked or without them', () => {
  // the old readings call everyone light; the new ones tell them apart
  const people = shirts => [...Array(4)].flatMap((_, i) => [
    person(60, 5 + i * 25, 8, shirts ? {shirt: [15, 4, -18]} : {}), person(62, 5 + i * 25, 32, shirts ? {shirt: [62, 4, -18]} : {})]);
  const rec = shirts => ({colors: {us: US, them: THEM}, size, looks: Array.from({length: 8}, (_, k) => ({t: k / 4, people: people(shirts)}))});
  const last = r => r.looks.at(-1).people.map(p => p.team);
  assert.equal(hasShirts(rec(true)), true);
  assert.equal(hasShirts(rec(false)), false);
  assert.deepEqual(last(withTeams(rec(true))), ['them', 'us', 'them', 'us', 'them', 'us', 'them', 'us']);
  assert.deepEqual(last(withTeams(rec(true), {jerseys: 'old'})), last(withTeams(rec(false))));
});

/** Seven a side in shirts far from the colours picked (red and white, both dark in shade), some looks marked. */
function shaded(marked, more = {}) {
  const looks = Array.from({length: 12}, (_, l) => ({t: l / 4, people: Array.from({length: 14}, (_, i) => {
    const ours = i < 7, shirt = ours ? [12 + (i + l) % 4, 10, 8 + i % 3] : [26 + (i + l) % 4, 2, -5 + i % 3];
    return {x: 10 + 6 * i, y: 20, u: 50 * i, v: 100, lens: 0, lab: shirt, shirt, box: {score: 0.9}};
  })}));
  const players = Array.from({length: 7}, (_, i) => ({player_id: `id-${i}`, u: 50 * i, v: 100}));
  return {size, colors: {us: '#da4351', them: '#ffffff'}, looks, frames: marked.map(l => ({time_s: l / 4, players})), ...more};
}
const teamsOf = rec => rec.looks.flatMap(look => look.people.map((p, i) => p.team === (i < 7 ? 'us' : 'them')));

test('shirts that read as neither colour picked are learned from those marked', () => {
  const off = withTeams(shaded([0]), {learn: 'never'});
  assert.ok(teamsOf(off).filter(Boolean).length < 40);
  const rec = withTeams(shaded([0]));
  assert.ok(rec.unread && rec.learned);
  assert.ok(teamsOf(rec).every(Boolean));
  assert.ok(rec.looks[0].people[0].lean > 0 && rec.looks[0].people[9].lean < 0);
});

test('shirts are not learned from too few marks, or from a start the lab picked', () => {
  assert.equal(learnShirts(shaded([])), null);
  assert.equal(learnShirts(shaded([0], {picked: true})), null);
  const few = shaded([0]);
  few.frames[0].players = few.frames[0].players.slice(0, 2);
  assert.equal(learnShirts(few), null);
  assert.equal(withTeams(few).unread, true);
});

test('strangers in our colour are known by their shirts from a look with the whole line marked', () => {
  const RED = [15, 10, 7], ORANGE = [20, 17, 24], WHITE = [40, 1, -4];
  const at = (i, shirt, team, more) => ({x: 10 + 6 * i, y: 20, u: 50 * i, v: 100, lens: 0, shirt, team, box: {score: 0.9}, ...more});
  const people = [...Array.from({length: 7}, (_, i) => at(i, RED.map(v => v + i % 3), 'us')),
    ...Array.from({length: 7}, (_, i) => at(i + 7, WHITE.map(v => v + i % 3), 'them')), at(2, ORANGE, 'us', {u: 900, y: 39})];
  const players = Array.from({length: 7}, (_, i) => ({player_id: `id-${i}`, u: 50 * i, v: 100}));
  const frame = {time_s: 0, players}, rec = {size, players: players.map(p => p.player_id), frames: [frame], looks: [{t: 0, people}]};
  const strange = learnStrangers(rec, [frame]);
  assert.ok(strange([21, 16, 22]) > 0.6, 'orange');
  assert.ok(strange([17, 11, 8]) < 0.1, 'red');
  // nothing is learned with someone of ours unmarked (they'd be the stranger), from a start the lab picked, or with nobody left over
  assert.equal(learnStrangers(rec, [{...frame, players: players.slice(0, 6)}]), null);
  assert.equal(learnStrangers({...rec, picked: true}, [frame]), null);
  assert.equal(learnStrangers({...rec, looks: [{t: 0, people: people.slice(0, 14)}]}, [frame]), null);
});
