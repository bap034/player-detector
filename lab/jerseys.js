// A new way to read jerseys, tried in the lab before the site gets it (the site reads them with medianLab and
// createTeamSplit in src/line_placement.js). Pure, no DOM. Three differences:
// - grass and skin are left out of the patch a jersey is read from: a running or leaning player moves out from
//   under it, and a dark jersey half over grass reads as a light one;
// - the line between the teams is where half of everyone seen on the field so far falls on each side (it's
//   always seven and seven), not midway between two average colours: a dark jersey hardly changes in shade,
//   a white one does, so midway is too far into the white;
// - a jersey is remembered from look to look only for someone standing alone: in a crowd the memory passes to
//   whoever is next to them.
import {hexToRgb, medianLab, rgbToLab, splitTeams} from '../src/line_placement.js';
import {emptySpots, playing} from './subs.js';

const YELLOWISH = 4;    // Lab b from here up: grass, skin (dark blue, white, grey and black jerseys are below)
const AROUND = 0.05;   // either side of half, where the line between the teams is looked for
const FEWEST = 6;       // pixels left after that, else the whole patch is read

/** Whether grass can be told from both teams' jerseys: not when one of them is yellow, orange, green or red. */
export function canSkipGrass(colors) {
  return [colors?.us, colors?.them].every(hex => hex && rgbToLab(hexToRgb(hex))[2] < 15);
}

/** A jersey's colour (Lab) from the RGBA pixels of its patch, without the grass and skin in it. */
export function shirtLab(pixels, skipGrass = true) {
  if (!skipGrass) return medianLab(pixels);
  const kept = [];
  for (let i = 0; i < pixels.length; i += 4) {
    if (rgbToLab([pixels[i], pixels[i + 1], pixels[i + 2]])[2] < YELLOWISH) kept.push(pixels[i], pixels[i + 1], pixels[i + 2], 255);
  }
  return medianLab(kept.length >= FEWEST * 4 ? kept : pixels);
}

/** Whether a recording has the new readings (`shirt`) for everyone it has the old ones (`lab`) for. */
export const hasShirts = rec => rec.looks.every(look => look.people.every(p => !p.lab || p.shirt));

/**
 * Splits jerseys into teams, as createTeamSplit does (same teams(people, t), with each person's lab): the
 * line is the middle of everyone seen on the field so far in the point. Until `enough` were seen, each look
 * is split on its own.
 */
export function createHalfSplit(usHex, themHex, {size = null, unsure = 0.02, enough = 40, keep = 0.5, alone = 3,
  reach = 2, speed = 10, sure = 0.3} = {}) {
  const seen = [];    // how far along from their colour to ours each jersey read, in order
  const onField = p => !size || (p.x >= -1 && p.x <= size.length + 1 && p.y >= -1 && p.y <= size.width + 1);
  const add = value => {
    let low = 0, high = seen.length;
    while (low < high) { const mid = (low + high) >> 1; if (seen[mid] < value) low = mid + 1; else high = mid; }
    seen.splice(low, 0, value);
  };
  const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  let before = [], beforeT = null, leans = [];
  return {
    /** The last look's jerseys, each how far to our side of the line (unremembered; null: neither colour, or no line yet). */
    get leans() { return leans; },
    get cut() {
      if (seen.length < enough) return null;
      // midway between those just either side of half: in the gap between the teams, not on someone's jersey
      const at = share => seen[Math.floor(share * (seen.length - 1))];
      return (at(0.5 - AROUND) + at(0.5 + AROUND)) / 2;
    },
    teams(people, t = null) {
      const split = people.length ? splitTeams(people.map(p => p.lab), usHex, themHex) : [];
      people.forEach((p, i) => { if (split[i].team !== 'other' && onField(p) && (p.box?.score ?? 1) >= sure) add(split[i].along); });
      const cut = this.cut;
      leans = split.map(s => (s.team === 'other' || cut == null ? null : s.along - cut));
      const now = people.map((p, i) => ({p, along: split[i].along, alone: !people.some(q => q !== p && apart(p, q) < alone)}));
      const dt = t == null || beforeT == null ? 0 : t - beforeT;
      if (dt > 0 && dt <= 1) {
        const pairs = [];
        now.forEach((a, i) => before.forEach((b, j) => {
          const d = apart(a.p, b.p);
          if (a.p.lens === b.p.lens && d <= reach + speed * dt) pairs.push([d, i, j]);
        }));
        pairs.sort((x, y) => x[0] - y[0]);
        const usedNow = new Set(), usedBefore = new Set();
        for (const [, i, j] of pairs) {
          if (usedNow.has(i) || usedBefore.has(j)) continue;
          usedNow.add(i); usedBefore.add(j);
          if (now[i].alone && before[j].alone) now[i].along = keep * before[j].along + (1 - keep) * now[i].along;
        }
      }
      if (t != null) { before = now; beforeT = t; }
      return people.map((p, i) => {
        if (split[i].team === 'other' || cut == null) return split[i].team;
        if (Math.abs(now[i].along - cut) < unsure) return null;
        return now[i].along > cut ? 'us' : 'them';
      });
    },
  };
}

/**
 * What the two teams' shirts really read as in this footage, learned from the marks: those marked are ours, and
 * the others on the field at the same looks are nearly all theirs. The colours picked for the teams are what the
 * shirts are in good light; a red one in shade can read nearly black and a white one dark grey, too far from both to
 * be told apart that way. Only looks with a whole line marked count. Returns a shirt's reading (Lab) → how much
 * more likely it's ours than theirs (log odds; under 0: theirs), or null with too little to go on.
 */
export function learnShirts(rec, {line = 6, fewest = 5, ridge = 15, sure = 0.3} = {}) {
  const ours = [], theirs = [], {size} = rec;
  for (const frame of rec.frames ?? []) {
    if (frame.players.length < line || (rec.picked && frame === rec.frames[0]) || emptySpots(rec, frame.time_s).length) continue;   // not a start the lab picked, nor while someone of ours is going off or coming on
    const look = rec.looks.reduce((a, b) => (Math.abs(b.t - frame.time_s) < Math.abs(a.t - frame.time_s) ? b : a), rec.looks[0]);
    if (!look || Math.abs(look.t - frame.time_s) > 0.13) continue;
    const taken = new Set(frame.players.map(m => look.people.findIndex(p => Math.hypot(p.u - m.u, p.v - m.v) < 0.6)));
    look.people.forEach((p, i) => {
      if (!p.shirt || (p.box?.score ?? 1) < sure) return;
      if (taken.has(i)) ours.push(p.shirt);
      else if (p.x > 1 && p.x < size.length - 1 && p.y > 1 && p.y < size.width - 1) theirs.push(p.shirt);
    });
  }
  if (ours.length < fewest || theirs.length < fewest) return null;
  const middle = list => [0, 1, 2].map(i => list.reduce((sum, x) => sum + x[i], 0) / list.length);
  const a = middle(ours), b = middle(theirs), of = ours.length + theirs.length;
  // how much readings vary within a team, the same for both; ridge keeps a few samples from looking too certain
  const spread = [0, 1, 2].map(i => [0, 1, 2].map(j => (i === j ? ridge : 0) +
    (ours.reduce((sum, x) => sum + (x[i] - a[i]) * (x[j] - a[j]), 0) + theirs.reduce((sum, x) => sum + (x[i] - b[i]) * (x[j] - b[j]), 0)) / of));
  const weights = solve3(spread, a.map((value, i) => value - b[i]));
  return shirt => weights.reduce((sum, w, i) => sum + w * (shirt[i] - (a[i] + b[i]) / 2), 0);
}

/**
 * Whose shirt is neither team's though it reads as ours, learned from the marks: with the whole line marked at a look,
 * anyone else there in our colour is an observer (orange reads as red), a sub or a misread opponent. Shirts near
 * theirs are strangers', shirts near those of the players marked are ours. frames: the marks; people need their
 * team (withTeams). Returns a shirt's reading (Lab) → how surely it's a stranger's, 0–1, or null with none seen.
 */
export function learnStrangers(rec, frames, {line = 6, fewest = 5, near = 6, doubt = 0.15, edge = 1.5, sure = 0.3} = {}) {
  const ours = [], strangers = [], {size} = rec;
  if (!size) return null;
  for (const frame of frames) {
    if (frame.players.length < Math.max(line, playing(rec, frame.time_s).length) || emptySpots(rec, frame.time_s).length) continue;
    if (rec.picked && frame.time_s === rec.frames[0]?.time_s) continue;   // a start the lab picked, not marked by hand
    const look = rec.looks.find(l => Math.abs(l.t - frame.time_s) <= 0.13);
    if (!look) continue;
    const marked = frame.players.map(m => look.people.find(p => Math.hypot(p.u - m.u, p.v - m.v) < 0.6)).filter(Boolean);
    for (const p of look.people) {
      if (!p.shirt || (p.box?.score ?? 1) < sure) continue;
      if (marked.includes(p)) ours.push(p.shirt);
      else if (p.team !== 'them' && p.x > -edge && p.x < size.length + edge && p.y > -edge && p.y < size.width + edge &&
        !marked.some(q => Math.hypot(q.x - p.x, q.y - p.y) < 1)) strangers.push(p.shirt);   // that close it's a second box of theirs
    }
  }
  if (ours.length < fewest || !strangers.length) return null;
  // lightness counts half: it changes with the light, the tint hardly does
  const like = (shirt, list) => list.reduce((sum, x) =>
    sum + Math.exp(-(((shirt[0] - x[0]) / 2) ** 2 + (shirt[1] - x[1]) ** 2 + (shirt[2] - x[2]) ** 2) / (2 * near * near)), 0);
  return shirt => { const s = like(shirt, strangers); return s / (s + like(shirt, ours) + doubt); };
}

/** x where m·x = y, for a 3 × 3 m (Cramer's rule). */
function solve3(m, y) {
  const det = q => q[0][0] * (q[1][1] * q[2][2] - q[1][2] * q[2][1]) - q[0][1] * (q[1][0] * q[2][2] - q[1][2] * q[2][0]) +
    q[0][2] * (q[1][0] * q[2][1] - q[1][1] * q[2][0]);
  const whole = det(m);
  return [0, 1, 2].map(i => det(m.map((row, r) => row.map((value, c) => (c === i ? y[r] : value)))) / whole);
}
