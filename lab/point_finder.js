// Points from where everyone stands: pure functions, no DOM.
//
// Before a pull the receiving team stands on its goal line and the pulling team steps up to its own, with nobody
// in between; at the pull both run. At a goal the sidelines come onto the field, about 20 people becoming 40. Between
// a goal and the next pull there is always a line-up, so a crowd that play goes on after without one was a stoppage
// (an injury, a timeout). The rules were set on one Veo game (27 points: every pull, no false ones, every goal within
// a few seconds) and then tried on the start of another (all 6 pulls, 4 of 5 goals: at the fifth the crowd came 24 s
// before the marked goal). Like any suggestion, for a person to check.
//
// A look is [t, left, right, middle, all]: how many people stand at each goal line, between the lines, and on the
// field altogether (see countLook). Looks come every STEP seconds; `fine` ones, closer together, place the times.

import * as M from '../src/points_model.js';

export const STEP = 4;   // seconds between looks over the whole game (2 finds the same, in twice the time)

const LINE = 5;          // people at a goal line that count as lined up
const OTHERS = 2;        // people at the other line too, in the last few seconds (4 or more at every real pull so far)
const CLEAR = 1;         // people in the middle that still count as nobody
const RUNNING = 7;       // people in the middle once the pull is off
const WITHIN = 12;       // s after the last still look that they must be running, and that a crowd must not follow
const APART = 20;        // s: line-ups closer than this are one
const CROWD = 28;        // people on the field that count as a crowd: both lines are 14, and observers
const PLAY = 32;         // s of play after a crowd that make it a stoppage (measured: 48 or more; between points under 20)
const PLAYERS = 18;      // people on the field at most while it's play: 14 players and up to 4 observers
const SLOW = 100;        // s from a crowd to the next line-up from which the end is worth checking (usually 50 to 80)
const LEAD = 3.5;        // s before the last still look that a point starts: they stand still, about to go

/** How many people stand where, of [{x, y, score}] in field yards: [left line, right line, middle, on the field]. */
export function countLook(people, size, sure = 0.3) {
  const {length, width, endzone} = size;
  const here = people.filter(p => (p.score ?? 1) >= sure && p.y >= 0 && p.y <= width);
  const between = (from, to) => here.filter(p => p.x >= from && p.x <= to).length;
  return [between(endzone - 4, endzone + 2.5), between(length - endzone - 2.5, length - endzone + 4),
    between(endzone + 5, length - endzone - 5), between(-3, length + 3)];
}

const SWARM = 2;         // s from a goal to the crowd: ending later would have the tracker follow players through it
const SAME = 10;          // s: a point starting this close to a suggested one is the same point

const linedUp = ([, left, right, middle]) => Math.max(left, right) >= LINE && middle <= CLEAR;

/** The last look before each pull at which they still stood, in time order. */
export function findPulls(looks, fine = []) {
  const pulls = [];
  looks.forEach((look, i) => {
    if (!linedUp(look)) return;
    const t = look[0], next = [];
    for (let k = i + 1; k < looks.length && looks[k][0] <= t + WITHIN; k++) next.push(looks[k]);
    if (!next.some(after => after[3] >= RUNNING)) return;
    if (next.some(after => after[4] >= CROWD)) return;   // a pile-up at the line just before a goal
    if (pulls.length && t - pulls.at(-1) < APART) pulls[pulls.length - 1] = t;
    else pulls.push(t);
  });
  const placed = pulls.map(t => fine.filter(look => look[0] > t && look[0] < t + STEP && linedUp(look)).at(-1)?.[0] ?? t);
  if (!fine.length) return placed;
  // Both teams: players bunched at one line only are play near a goal. Told by the closer looks, as the pulling team may
  // step up to its line for the last second or two only.
  const all = [...looks, ...fine];
  return placed.filter(t => all.some(l => l[0] <= t && l[0] > t - 9 && Math.min(l[1], l[2]) >= OTHERS));
}

/** When a point starts, for the last look they stood still. */
export const startFor = pull => Math.max(0, pull - LEAD);

/** The crowds that came onto the field from one time to another: when each did. */
function crowds(looks, from, to) {
  const here = looks.filter(look => look[0] >= from && look[0] < to);
  return here.filter((look, i) => look[4] >= CROWD && here[i + 1]?.[4] >= CROWD && !(here[i - 1]?.[4] >= CROWD)).map(look => look[0]);
}

/**
 * How a point starting at start_s ends, with the next one at next_s: {end_s, check, others: [time]}, or null with no
 * crowd seen. check: the end is worth a look, as it took long to line up again (a stoppage, halftime or a long break) or
 * nobody did (the last point); others: the other times it may have been, stoppages included.
 */
export function findEnd(looks, start_s, next_s, fine = []) {
  const from = start_s + LEAD + 6;
  const found = crowds(looks, from, next_s);
  if (!found.length) return null;
  // stretches of play after the first crowd
  const play = [];
  let since = null, last = null;
  for (const look of looks) {
    if (look[0] <= found[0] || look[0] >= next_s) continue;
    if (look[3] >= RUNNING && look[4] <= PLAYERS) {
      since ??= look[0];
      last = look[0];
      if (last - since >= PLAY && play.at(-1) !== since) play.push(since);
    } else since = null;
  }
  const end = found.find(t => !play.some(began => began >= t)) ?? found.at(-1);
  // a pull that never got away isn't a line-up: only the stillness counts here
  const lineUp = looks.find(look => look[0] > found[0] && look[0] <= next_s + LEAD + STEP && linedUp(look))?.[0];
  const place = t => {
    const first = fine.find(look => look[0] > t - STEP && look[0] < t && look[4] >= CROWD)?.[0] ?? t;
    return Math.max(start_s + 1, first - SWARM);
  };
  const times = found.map(place);
  return {end_s: place(end), check: lineUp == null || lineUp - found[0] > SLOW, others: times.filter(t => t !== place(end)).slice(0, 4)};
}

/** The times between the looks that are worth looking at too: just after each pull's last still look, and before each crowd. */
export function fineTimes(looks) {
  const pulls = findPulls(looks), times = new Set();
  const add = (from, to, step) => { for (let t = from + step; t < to - 1e-6; t += step) times.add(Math.round(t * 1000) / 1000); };
  pulls.forEach((t, i) => {
    add(t, t + STEP, 0.5);
    for (const crowd of crowds(looks, t + 6, pulls[i + 1] ?? Infinity).slice(0, 4)) add(crowd - STEP, crowd, 1);
  });
  return [...times].sort((a, b) => a - b);
}

/** A game's points: [{start_s, end_s (null with no crowd seen), check, others}] (see findEnd), in time order. */
export function suggestPoints({looks, fine, duration_s}) {
  const starts = findPulls(looks, fine).map(startFor);
  return starts.map((start_s, i) => ({start_s, ...(findEnd(looks, start_s, starts[i + 1] ?? duration_s, fine) ?? {end_s: null, check: true, others: []})}));
}

/** The point already marked that a suggested one is, or starts inside of, or null. */
export function markedPoint(points, {start_s}) {
  return points.find(p => Math.abs(p.start_s - start_s) <= SAME || (start_s > p.start_s && p.end_s != null && !p.end_estimated && start_s < p.end_s)) ?? null;
}

/**
 * The points document with the suggested points not marked yet added, those marked left as they are. Their ends count as
 * marked, as the site moves estimated ones to the next pull; those worth a look say so in their note.
 */
export function addSuggested(doc, suggestions) {
  let next = doc;
  for (const suggestion of suggestions.filter(s => !markedPoint(doc.points, s))) {
    const {start_s, end_s, check} = suggestion;
    next = M.startPoint(next, start_s);
    const {id} = next.points.find(p => p.start_s === start_s);
    const following = Math.min(...next.points.map(p => p.start_s).filter(t => t > start_s));
    if (end_s != null) next = M.setPointTimes(next, id, {end_s: Math.min(end_s, following)});
    if (check) next = M.setNote(next, id, 'check the end');
  }
  return next;
}

/** Why a suggested point can't be moved to {start_s} or {end_s} (it would overlap another, or be over before it starts), or ''. */
export function cantMove(items, item, change) {
  const {start_s, end_s} = {...item, ...change};
  if (end_s != null && end_s < start_s + 1) return 'A point has to end after it starts';
  const others = items.filter(other => other !== item && !other.out);
  if (others.some(other => start_s >= other.start_s && start_s < (other.end_s ?? other.start_s + 1))) return 'That\'s inside another point';
  if (others.some(other => other.start_s > start_s && end_s != null && end_s > other.start_s)) return 'The next point starts before that';
  return '';
}
