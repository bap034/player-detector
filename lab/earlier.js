// What a game's points already checked say about the start of another one: which seven are ours (by the shirts), and who
// some of them are (by their looks). Pure, no DOM. Works on recordings, so on positions, marks and average colours: no
// footage. Tried on 8 recorded points of two games, in order: the whole line picked on all 6 that weren't a game's first
// (by the colours picked for the teams, on 1), and the 10 names it was sure of all right.
import * as F from '../src/field_calibration.js';
import {learnLooks} from './looks.js';
import {upToEnd} from './point_end.js';
import {ON_FIELD, withTeams} from './replay.js';
import {createSolver} from './solver.js';
import {looksOf} from './recognise.js';
import {isOn, isUnnamed} from './subs.js';

const PER_PLAYER = 300, PER_TEAM = 400;   // looks kept of each player, shirts of each team on each half: plenty, and quick
const NEAR = 6;            // how far apart shirts of one team read (Lab)
const FIRST = 2.5;         // seconds from the start that someone's look is taken over: longer, and paths get mixed up
const SURE = 1;            // how much worse the next best line-up without a name has to be, to give that name
const FEWEST_MET = 3;      // players of the line met before, to name any: told from one other only, a name is a coin toss
const lensOf = p => (p.lens ? 1 : 0);
const mean = list => list.reduce((sum, x) => sum + x, 0) / list.length;
const thin = (list, n) => (list.length <= n ? list : Array.from({length: n}, (_, i) => list[Math.floor(i * list.length / n)]));

/** Whether a recording was checked enough to learn from: the whole line marked, by name, at a few looks. */
export const isChecked = rec => !!rec?.players?.length && !rec.players.some(isUnnamed) &&
  (rec.frames ?? []).filter((frame, i) => frame.players.length >= 6 && !(rec.picked && i === 0)).length >= 3;

/** Whether two recordings are of one game and one team: the same field in the picture, and the same colours. */
export function sameGame(a, b) {
  if ((a.following === 'them') !== (b.following === 'them')) return false;
  if (a.colors?.us !== b.colors?.us || a.colors?.them !== b.colors?.them) return false;
  const {length, width} = a.size;
  return [[0, 0], [0, width], [length, 0], [length, width], [length / 2, 0]].every(([x, y]) => {
    const p = F.fieldToPixel(a.fit, {x, y}), q = F.fieldToPixel(b.fit, {x, y});
    return !p || !q || Math.hypot(p.u - q.u, p.v - q.v) < 15;   // the corners marked again land a few pixels off
  });
}

/** Everyone's look in one point as differences from the average there, so the light that day and that half falls out. */
function centring(people) {
  const average = list => list[0].look.map((_, k) => mean(list.map(p => p.look[k])));
  const halves = [0, 1].map(lens => people.filter(p => lensOf(p) === lens)).map(list => (list.length > 4 ? average(list) : null));
  const all = halves.every(Boolean) || !people.length ? null : average(people);
  return p => ({...p, lens: 0, look: p.look.map((v, k) => v - (halves[lensOf(p)] ?? all)[k])});
}

const seenWell = (at, people) => { const p = at && !at.shared && !at.faint ? people[at.index] : null; return p?.look ? p : null; };

/**
 * What a checked recording teaches: {start_s, shirts: {us, them: [[L, a, b, lens]]}, looks: [[id, person]], seen: how they
 * look in the follow video (recognise.js)}. Plain data,
 * so it can come from a worker (it works the point's paths out: a second or more).
 */
export function lessonFrom(rec) {
  const point = upToEnd(rec), teamed = withTeams(point);
  const {placed} = createSolver(teamed).solve(point.frames);
  const {length, width} = rec.size, shirts = {us: [], them: []};
  teamed.looks.forEach((look, l) => {
    const ours = new Set([...placed[l].values()].map(at => at.index));
    if (l % 6 || ours.size < 6) return;   // with someone missing, they'd count as theirs
    const mine = [...ours].map(i => look.people[i]);
    look.people.forEach((p, i) => {
      if (!p.shirt || (p.box?.score ?? 1) < 0.5 || p.x < 0 || p.x > length || p.y < 1 || p.y > width - 1) return;
      if (ours.has(i)) shirts.us.push([...p.shirt, lensOf(p)]);
      else if (!mine.some(q => Math.hypot(q.x - p.x, q.y - p.y) < 1.2)) shirts.them.push([...p.shirt, lensOf(p)]);
    });
  });
  const seen = rec.players.map(id => [id, teamed.looks.flatMap((look, l) => {
    const p = isOn(rec, id, look.t) && seenWell(placed[l].get(id), look.people);
    return p ? [p] : [];
  })]);
  const centred = centring(seen.flatMap(([, people]) => people));
  const looks = seen.flatMap(([id, people]) => thin(people, PER_PLAYER).map(p => {
    const {look, lens, expected, box} = centred(p);
    return [id, {look, lens, expected, box: {w: box.w, h: box.h, score: box.score}}];
  }));
  // and how they look in the follow video, where that was read
  const inFollow = looksOf(rec.players.map(id => [id, thin(teamed.looks.flatMap((look, l) => {
    const at = isOn(rec, id, look.t) && placed[l].get(id), p = at && !at.shared ? look.people[at.index] : null;
    return p?.seen ? [p.seen] : [];
  }), PER_PLAYER)]));
  return {start_s: rec.point?.start_s ?? rec.looks[0].t, shirts, looks, seen: inFollow};
}

/** A shirt's reading and half of the panorama → how much more likely ours than theirs (log odds), or null with too few. */
export function shirtsFrom(lessons) {
  const [us, them] = ['us', 'them'].map(team => {
    const all = lessons.flatMap(lesson => lesson.shirts[team]);
    if (all.length < 30) return null;
    return [0, 1].map(lens => { const here = all.filter(x => x[3] === lens); return thin(here.length > 50 ? here : all, PER_TEAM); });
  });
  if (!us || !them) return null;
  // lightness counts half: it changes with the light, the tint hardly does
  const like = (s, list) => mean(list.map(x => Math.exp(-(((s[0] - x[0]) / 2) ** 2 + (s[1] - x[1]) ** 2 + (s[2] - x[2]) ** 2) / (2 * NEAR * NEAR))));
  const known = new Map();
  return (shirt, lens = 0) => {
    const half = lens ? 1 : 0, key = `${half}|${shirt}`;
    if (!known.has(key)) known.set(key, Math.log((like(shirt, us[half]) + 1e-4) / (like(shirt, them[half]) + 1e-4)));
    return known.get(key);
  };
}

/** The seven of ours at the first look: those at one end whose shirts read most as ours, near its goal line: [person]. */
export function pickLine(rec, shirts) {
  const {length, width, endzone} = rec.size;
  const people = rec.looks[0].people.filter(p => p.shirt && (p.box?.score ?? 1) > 0.3 && p.x > -1 && p.x < length + 1 && p.y > -1 && p.y < width + 1);
  const ends = [endzone, length - endzone].map((line, end) => {
    const best = people.filter(p => (p.x >= length / 2) === !!end)
      .map(p => ({p, value: shirts(p.shirt, p.lens) - Math.abs(p.x - line) / 4}))
      .sort((a, b) => b.value - a.value).slice(0, ON_FIELD);
    return {best, value: best.reduce((sum, one) => sum + one.value, 0) - 5 * (ON_FIELD - best.length)};
  });
  return (ends[0].value >= ends[1].value ? ends[0] : ends[1]).best.map(one => one.p);
}

/** The cheapest way to give each row a column of its own: {cost, at: [column of each row]}. Columns: at least as many. */
function match(costs) {
  const known = new Map(), columns = costs[0].length;
  const from = (row, taken) => {
    if (row === costs.length) return {cost: 0, at: []};
    if (known.has(taken)) return known.get(taken);
    let best = {cost: Infinity, at: []};
    for (let c = 0; c < columns; c++) {
      if (taken >> c & 1) continue;
      const rest = from(row + 1, taken | 1 << c);
      if (rest.cost + costs[row][c] < best.cost) best = {cost: rest.cost + costs[row][c], at: [c, ...rest.at]};
    }
    known.set(taken, best);   // the row follows from how many are taken
    return best;
  };
  return from(0, 0);
}

/**
 * Where a point nobody has marked yet starts, going by lessons from others of its game. line: the ids of who plays it
 * (from the stats), or null. {spots: [{u, v, id}]}: one per player of ours found, id only for those it's sure of.
 * Null when the lessons say too little.
 */
export function suggestStart(rec, lessons, line = null) {
  const shirts = shirtsFrom(lessons);
  if (!shirts || !rec.looks[0]) return null;
  const picked = pickLine(rec, shirts);
  if (!picked.length) return null;
  const spots = picked.map(p => ({u: p.u, v: p.v, id: null}));
  if (!line?.length) return {spots};
  const taught = lessons.flatMap(lesson => lesson.looks).filter(([id]) => line.includes(id));
  const met = [...new Set(taught.map(([id]) => id))];
  // everyone the lessons have, not only those on now: what sets someone apart is learned from them all
  const examples = lessons.flatMap(lesson => lesson.looks).map(([id, person]) => ({id, person}));
  const costOf = met.length >= FEWEST_MET ? learnLooks(examples, [...new Set(examples.map(e => e.id))]) : null;
  if (!costOf) return {spots};
  // followed without names from the start for a few seconds
  const t0 = rec.looks[0].t, slot = i => `P${i + 1}`;
  const looks = rec.looks.filter(look => look.t <= t0 + 8).map(look => ({...look, people: look.people.map(p => {
    const odds = p.shirt ? shirts(p.shirt, p.lens) : null;
    return {...p, team: odds == null ? null : odds > 0 ? 'us' : 'them', lean: odds == null ? null : odds * 0.03};
  })}));
  const frames = [{time_s: t0, players: spots.map((spot, i) => ({player_id: slot(i), u: spot.u, v: spot.v}))}];
  const short = {...rec, looks, frames, players: spots.map((_, i) => slot(i)), subs: [], picked: true, point: {start_s: t0, end_s: looks.at(-1).t}};
  const {placed} = createSolver(short, {seen: 0}).solve(frames);
  const seen = spots.map((_, i) => looks.flatMap((look, l) => {
    const p = look.t <= t0 + FIRST && seenWell(placed[l].get(slot(i)), look.people);
    return p ? [p] : [];
  }));
  if (!seen.flat().length) return {spots};
  const centred = centring(seen.flat());
  // how unlike each name each is, against the other names; nobody known yet (or a place to spare): no better, no worse
  const names = [...line, ...Array(Math.max(0, spots.length - line.length)).fill(null)];
  const costs = seen.map(people => {
    const row = names.map(id => (met.includes(id) && people.length ? mean(people.map(p => Math.min(6, costOf(centred(p)).get(id)))) : null));
    const known = row.filter(x => x != null), middle = known.length ? mean(known) : 0;
    return row.map(x => (x ?? middle) - middle);
  });
  const best = match(costs);
  best.at.forEach((c, i) => {
    if (!met.includes(names[c])) return;
    const without = match(costs.map((row, r) => row.map((x, k) => (r === i && k === c ? 1e3 : x))));
    if (without.cost - best.cost > SURE) spots[i].id = names[c];
  });
  return {spots};
}
