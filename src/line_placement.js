// Placing a point's line on the field: which detected people stand on the field, where (in yards), and which
// team each one plays for. Pure functions, no DOM; the "Place the line" dialog (src/line_dialog.js) samples
// the pixels and runs the detector.
//
// A person's place is the middle of their box's bottom edge (their feet), taken onto the ground through the
// camera solved from the field's corners (src/field_calibration.js). The panorama's two halves overlap at
// midfield, so a person there can be seen twice: once per lens, merged by their place on the field.
import * as F from './field_calibration.js';

const HALF = F.PANORAMA / 2;
export const PERSON_YARDS = 1.9;   // a standing player's height, for telling players from partial boxes

/**
 * The parts of the panorama worth searching: in each half, the field (grown by `margin` yards) as that lens
 * sees it, with room above for the far side's heads. [{x, y, w, h, lens}] in panorama pixels.
 */
export function searchAreas(fit, size, {margin = 4, step = 1, head = 70, side = 30} = {}) {
  const ring = [];
  const x0 = -margin, x1 = size.length + margin, y0 = -margin, y1 = size.width + margin;
  for (let x = x0; x <= x1; x += step) ring.push({x, y: y0}, {x, y: y1});
  for (let y = y0; y <= y1; y += step) ring.push({x: x0, y}, {x: x1, y});
  const areas = [];
  for (const lens of [0, 1]) {
    const seen = ring.flatMap(point => F.fieldToPixels(fit, point)).filter(at => at.lens === lens);
    if (seen.length < 2) continue;
    const top = lens * HALF;
    const minU = Math.max(0, Math.min(...seen.map(at => at.u)) - side);
    const maxU = Math.min(F.PANORAMA, Math.max(...seen.map(at => at.u)) + side);
    const minV = Math.max(top, Math.min(...seen.map(at => at.v)) - head);
    const maxV = Math.min(top + HALF, Math.max(...seen.map(at => at.v)) + side);
    if (maxU - minU < 8 || maxV - minV < 8) continue;
    areas.push({x: Math.round(minU), y: Math.round(minV), w: Math.round(maxU - minU), h: Math.round(maxV - minV), lens});
  }
  return areas;
}

/** A box's feet in panorama pixels. */
export const feetOf = box => ({u: box.x + box.w / 2, v: box.y + box.h});

/**
 * Detected boxes → the people standing on the field (grown by `margin` yards), each
 * {box, u, v (feet), x, y (yards), lens, expected (the box height a standing player there would have, px)}.
 * Boxes much shorter or taller than a standing player at that spot (a part of someone, a crowd) are dropped, and so
 * are boxes cut off by the bottom of their half, whose feet aren't in the picture.
 */
export function onField(boxes, fit, size, {margin = 3, shortest = 0.45, tallest = 2.2} = {}) {
  const out = [];
  for (const box of boxes) {
    const lens = box.y + box.h / 2 >= HALF ? 1 : 0;
    // cut off by the bottom of its half (someone right under the camera): their feet aren't in the picture
    if (box.y + box.h >= (lens + 1) * HALF - 2) continue;
    const feet = feetOf(box);
    const at = F.pixelToField(fit, feet.u, feet.v);
    if (!at || at.x < -margin || at.x > size.length + margin || at.y < -margin || at.y > size.width + margin) continue;
    const head = F.fieldToPixels(fit, {x: at.x, y: at.y, z: PERSON_YARDS}).find(seen => seen.lens === lens);
    const expected = head ? Math.hypot(head.u - feet.u, head.v - feet.v) : null;
    if (expected && (box.h < shortest * expected || box.h > tallest * expected)) continue;
    out.push({box, u: feet.u, v: feet.v, x: at.x, y: at.y, lens, expected});
  }
  return mergeHalves(out);
}

/** People seen by both lenses (at midfield) are kept once: the bigger view. */
export function mergeHalves(people, reach = 1.5) {
  const kept = [];
  for (const person of people.slice().sort((a, b) => b.box.h - a.box.h)) {
    if (kept.some(other => other.lens !== person.lens && Math.hypot(other.x - person.x, other.y - person.y) < reach)) continue;
    kept.push(person);
  }
  return kept;
}

// ---- jerseys

export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** sRGB 0–255 → CIE Lab (D65). */
export function rgbToLab([r, g, b]) {
  const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const R = lin(r), G = lin(g), B = lin(b);
  const X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const Y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}

/** The part of a box to read a jersey from: the upper body (20–50% down, the middle half across). */
export function torsoRect(box) {
  return {x: Math.round(box.x + box.w * 0.25), y: Math.round(box.y + box.h * 0.2),
    w: Math.max(1, Math.round(box.w * 0.5)), h: Math.max(1, Math.round(box.h * 0.3))};
}

/** Median Lab of RGBA pixels (as from getImageData). */
export function medianLab(pixels) {
  const L = [], A = [], B = [];
  for (let i = 0; i < pixels.length; i += 4) {
    const [l, a, b] = rgbToLab([pixels[i], pixels[i + 1], pixels[i + 2]]);
    L.push(l); A.push(a); B.push(b);
  }
  const median = values => values.sort((p, q) => p - q)[values.length >> 1];
  return [median(L), median(A), median(B)];
}

/**
 * Which team each jersey colour (Lab) belongs to: 'us', 'them' or 'other' (an official, a mixed box).
 * Shade and light shift every jersey the same way (a white jersey in shadow reads grey), so jerseys are
 * compared along the line from one team's colour to the other's and split into the two groups they form,
 * rather than matched to the colours themselves. Returns [{team, along}] in the same order.
 */
export function splitTeams(labs, usHex, themHex, {offAxis = 30} = {}) {
  const us = rgbToLab(hexToRgb(usHex)), them = rgbToLab(hexToRgb(themHex));
  const axis = us.map((value, i) => value - them[i]);
  const length2 = axis.reduce((sum, value) => sum + value * value, 0) || 1;
  const placed = labs.map(lab => {
    const d = lab.map((value, i) => value - them[i]);
    const along = d.reduce((sum, value, i) => sum + value * axis[i], 0) / length2;   // 0 at their colour, 1 at ours
    const off = Math.sqrt(Math.max(0, d.reduce((sum, value) => sum + value * value, 0) - along * along * length2));
    return {along, off};
  });
  // two groups along the line (1-D k-means from the extremes)
  const values = placed.filter(p => p.off <= offAxis).map(p => p.along);
  let low = Math.min(...values), high = Math.max(...values);
  for (let round = 0; round < 20 && values.length; round++) {
    const cut = (low + high) / 2;
    const lows = values.filter(v => v < cut), highs = values.filter(v => v >= cut);
    if (!lows.length || !highs.length) break;
    low = lows.reduce((a, b) => a + b) / lows.length;
    high = highs.reduce((a, b) => a + b) / highs.length;
  }
  // too close together to be two teams: fall back to the nearer colour
  const cut = values.length && high - low >= 0.12 ? (low + high) / 2 : 0.5;
  return placed.map(p => ({team: p.off > offAxis ? 'other' : p.along >= cut ? 'us' : 'them', along: p.along}));
}

/**
 * Splits jerseys into teams from everything seen so far in a point, not one look at a time: one look can
 * hold mostly one team, or the sun can light one end, and a split of a single look then puts its own line
 * somewhere else each time (a white jersey read as theirs in one look, ours in the next). Each lens keeps
 * its own line (the two halves of the panorama are lit differently), learned from the surer boxes on the
 * field; jerseys too near the line are left without a team (null) rather than guessed. Until a lens has
 * seen enough, a look is split on its own, as splitTeams does.
 *
 * A jersey is also read over the last few looks, not just this one: a dark jersey caught in the sun, or a
 * white one in shade, can read like the other team for a moment, and the same person nearby a moment ago
 * (within reach, in the same lens) carries what they read like then (keep: the share kept each look).
 * Looks more than a second apart, or going back in time, start afresh.
 *
 * split.teams(people, t) with people [{lab, lens, x, y, box: {score}}] → [team] ('us', 'them', 'other', null).
 */
export function createTeamSplit(usHex, themHex, {size = null, unsure = 0.04, enough = 40, keep = 0.7, reach = 2,
  speed = 10, samplesKept = 4000, sure = 0.3} = {}) {
  const samples = [[], []];
  const cuts = [null, null];
  const onField = p => !size || (p.x >= -1 && p.x <= size.length + 1 && p.y >= -1 && p.y <= size.width + 1);
  let before = [], beforeT = null;
  return {
    cuts,
    teams(people, t = null) {
      const split = people.length ? splitTeams(people.map(p => p.lab), usHex, themHex) : [];
      people.forEach((p, i) => {
        if (split[i].team === 'other' || !onField(p) || (p.box?.score ?? 1) < sure) return;
        const list = samples[p.lens ? 1 : 0];
        list.push(split[i].along);
        if (list.length > samplesKept) list.shift();
      });
      for (const lens of [0, 1]) cuts[lens] = samples[lens].length >= enough ? twoMeansCut(samples[lens]) : null;
      // the same people a moment ago: nearest first, each once
      const now = people.map((p, i) => ({p, along: split[i].along}));
      const dt = t == null || beforeT == null ? null : t - beforeT;
      if (dt != null && dt > 0 && dt <= 1) {
        const pairs = [];
        now.forEach((a, i) => before.forEach((b, j) => {
          if (a.p.lens !== b.p.lens || a.p.x == null || b.p.x == null) return;
          const d = Math.hypot(a.p.x - b.p.x, a.p.y - b.p.y);
          if (d <= reach + speed * dt) pairs.push([d, i, j]);
        }));
        pairs.sort((x, y) => x[0] - y[0]);
        const usedNow = new Set(), usedBefore = new Set();
        for (const [, i, j] of pairs) {
          if (usedNow.has(i) || usedBefore.has(j)) continue;
          usedNow.add(i); usedBefore.add(j);
          now[i].along = keep * before[j].along + (1 - keep) * now[i].along;
        }
      }
      if (t != null) { before = now; beforeT = t; }
      return people.map((p, i) => {
        if (split[i].team === 'other') return 'other';
        const cut = cuts[p.lens ? 1 : 0];
        if (cut == null) return split[i].team;
        if (Math.abs(now[i].along - cut) < unsure) return null;
        return now[i].along >= cut ? 'us' : 'them';
      });
    },
  };
}

/** The middle between two groups of values (1-D k-means from the extremes); 0.5 if they aren't two groups. */
function twoMeansCut(values) {
  let low = Math.min(...values), high = Math.max(...values);
  for (let round = 0; round < 30; round++) {
    const cut = (low + high) / 2;
    let lowSum = 0, lowN = 0, highSum = 0, highN = 0;
    for (const v of values) { if (v < cut) { lowSum += v; lowN++; } else { highSum += v; highN++; } }
    if (!lowN || !highN) break;
    const nextLow = lowSum / lowN, nextHigh = highSum / highN;
    if (nextLow === low && nextHigh === high) break;
    low = nextLow; high = nextHigh;
  }
  return high - low >= 0.12 ? (low + high) / 2 : 0.5;
}

/** The person whose box holds a click (the smallest, if boxes overlap), or null. */
export function personAt(people, u, v, pad = 3) {
  let best = null;
  for (const person of people) {
    const b = person.box;
    if (u < b.x - pad || u > b.x + b.w + pad || v < b.y - pad || v > b.y + b.h + pad) continue;
    if (!best || b.w * b.h < best.box.w * best.box.h) best = person;
  }
  return best;
}

// ---- following players from moment to moment

/**
 * Where a player should be at time t, from where they were placed nearby: history is [{t, x, y}] in seconds
 * and yards. The nearest moment within maxGap seconds gives the start; a second moment on the same side of t,
 * also within maxGap, gives a speed to carry them on by (at most maxSpeed yards a second).
 * {x, y, dt} (dt: seconds from the nearest moment) or null when nothing is near enough.
 */
export function predict(history, t, {maxGap = 3, maxSpeed = 10} = {}) {
  const near = history.filter(at => at.t !== t && Math.abs(at.t - t) <= maxGap)
    .sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t));
  if (!near.length) return null;
  const last = near[0];
  const dt = Math.abs(last.t - t);
  const before = near.find(at => at !== last && Math.sign(at.t - t) === Math.sign(last.t - t));
  if (!before) return {x: last.x, y: last.y, dt};
  let vx = (last.x - before.x) / (last.t - before.t), vy = (last.y - before.y) / (last.t - before.t);
  const speed = Math.hypot(vx, vy);
  if (speed > maxSpeed) { vx *= maxSpeed / speed; vy *= maxSpeed / speed; }
  return {x: last.x + vx * (t - last.t), y: last.y + vy * (t - last.t), dt};
}

/**
 * Matches players to the people found at a moment. wanted: [{id, x, y, dt}] (from predict); people: as
 * onField gives them, with a team. A player can move to someone within slack + speed·dt yards of where they
 * were expected, never to the other team; someone not in our colour costs offTeam yards more. The matching
 * is the one with the least distance in all, so two players side by side aren't swapped for being greedy.
 * [{id, index}]: index into people; players with nobody near enough are left out.
 */
export function follow(wanted, people, {speed = 10, slack = 1.5, offTeam = 2} = {}) {
  if (!wanted.length || !people.length) return [];
  const reach = wanted.map(want => slack + speed * want.dt);
  const d = (i, person) => followCost(wanted[i], person, reach[i], offTeam);
  // one column per person, then one "nobody" column per player, costing their reach
  const cost = wanted.map((want, i) => [...people.map(person => d(i, person)), ...wanted.map((_, j) => j === i ? reach[i] : FAR)]);
  return assign(cost).flatMap((column, i) => column < people.length && cost[i][column] < FAR ? [{id: wanted[i].id, index: column}] : []);
}

const FAR = 1e6;
function followCost(want, person, reach, offTeam) {
  if (person.team === 'them') return FAR;
  const d = Math.hypot(person.x - want.x, person.y - want.y) + (person.team === 'us' || person.team == null ? 0 : offTeam);
  return d <= reach ? d : FAR;
}

/** The least-cost matching of rows to columns (rows ≤ columns; Hungarian method): the column for each row. */
export function assign(cost) {
  const n = cost.length, m = cost[0].length;
  const u = new Array(n + 1).fill(0), v = new Array(m + 1).fill(0), p = new Array(m + 1).fill(0), way = new Array(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array(m + 1).fill(Infinity), used = new Array(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const result = new Array(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) result[p[j] - 1] = j - 1;
  return result;
}

/**
 * Where each placed player is at time t, between the moments they were placed at (a line's frames, earliest
 * first): moving in a straight line between two moments up to maxGap seconds apart (in one lens's half),
 * held for `hold` seconds either side of a moment otherwise. [{player_id, u, v, guess}]; empty outside them.
 */
export function playersAt(frames, t, {hold = 0.6, maxGap = 3} = {}) {
  if (!frames?.length || t < frames[0].time_s - hold || t > frames[frames.length - 1].time_s + hold) return [];
  const ids = [...new Set(frames.flatMap(frame => frame.players.map(player => player.player_id)))];
  const found = [];
  for (const id of ids) {
    let before = null, after = null;
    for (const frame of frames) {
      const at = frame.players.find(player => player.player_id === id);
      if (!at) continue;
      if (frame.time_s <= t) before = {t: frame.time_s, ...at};
      else if (!after) after = {t: frame.time_s, ...at};
    }
    const sameHalf = before && after && (before.v >= HALF) === (after.v >= HALF);
    if (before && after && after.t - before.t <= maxGap && sameHalf) {
      const k = (t - before.t) / (after.t - before.t);
      found.push({player_id: id, u: before.u + (after.u - before.u) * k, v: before.v + (after.v - before.v) * k,
        guess: Boolean(before.guess || after.guess)});
      continue;
    }
    const near = [before, after].filter(at => at && Math.abs(at.t - t) <= hold).sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
    if (near) found.push({player_id: id, u: near.u, v: near.v, guess: Boolean(near.guess)});
  }
  return found;
}

// ---- following players through a point, several times a second

/**
 * A tracker for following players through a point (as multi-person trackers like ByteTrack do): it looks
 * several times a second, so players move a yard or two between looks; it tries the boxes the finder was
 * less sure of for players with no sure box; it keeps a player it can't see on their path for a while and
 * picks them up again near it; and it lets two players share one box while they stand together.
 * players: [{id, x, y, t}] (yards, seconds), with optional vx, vy (yards a second). options: TRACKING's,
 * and fit: the camera solved from the field's corners (to compare places in the picture: see apart). Returns the state that
 * trackStep carries on. Time can run backwards as well as forwards.
 */
export function createTracker(players, options = {}) {
  const tracks = new Map();
  for (const player of players) addTrack({tracks}, player);
  return {tracks, options: {...TRACKING, ...options}, asked: new Map()};
}

/**
 * How far a person is from where a player is expected, in yards at a standing player's scale in the picture:
 * the camera sees across the field, so a few pixels' error in where the feet are is a yard or more in depth
 * on the far side, and comparing in the picture weighs that fairly. The scale is a player's height where
 * the player is expected, not where the person is: someone near the camera is tall in the picture, and
 * measured by their height they'd look near a player far across the field. Yards on the field without a fit.
 */
function apart(state, want, person) {
  const fit = state.options.fit;
  if (fit && person.u != null) {
    const feet = F.fieldToPixels(fit, {x: want.x, y: want.y}).find(at => at.lens === person.lens);
    const head = feet && F.fieldToPixels(fit, {x: want.x, y: want.y, z: PERSON_YARDS}).find(at => at.lens === person.lens);
    const tall = head && Math.hypot(head.u - feet.u, head.v - feet.v);
    if (tall > 1) return Math.hypot(feet.u - person.u, feet.v - person.v) / tall * PERSON_YARDS;
  }
  return Math.hypot(person.x - want.x, person.y - want.y);
}

/**
 * Could the player have got there? On the field, in yards: no further from where they were last seen than
 * maxSpeed for the time since, plus `noise` for where the feet are read to be (worst across the field).
 */
function reachable(state, track, person, t) {
  const o = state.options;
  const since = Math.max(Math.abs(t - track.seen), 0.25);
  return Math.hypot(person.x - track.seenX, person.y - track.seenY) <= o.maxSpeed * since + o.noise;
}

export const TRACKING = {
  slack: 1.5,       // yards: a sure box this far from where a player is expected is still them
  grow: 4,          // yards a second the reach grows while a player isn't seen
  maxReach: 8,      // yards: the most it grows to
  maxSpeed: 10,     // yards a second: nobody is matched further from where they were last seen than this allows
  noise: 3,         // yards: on top of that, for where the feet are read to be
  edge: 1.5,        // yards past the field's lines a player can still be matched (on the line: 0)
  behindFor: 0,     // seconds a player hidden behind their marker may be put on the marker's box (0: never)
  smooth: 0.7,      // how far a match moves a player from where expected to where seen (1: all the way)
  steer: 0.35,      // how much of what's left changes their speed
  fade: 0.85,       // a player not seen keeps this much of their speed each look
  sure: 0.3,        // a box at least this sure is a sure box
  faint: 0.1,       // boxes from here up are tried for players with no sure box
  faintSlack: 1,    // and only this close (plus grow)
  unknown: 1,       // yards a box of neither colour costs
  together: 1.5,    // yards: players this close can share one box
  lostAfter: 2,     // seconds unseen before a player is reported lost
  forgetAfter: 4,   // seconds unseen before they're no longer looked for
  doubt: 0.4,       // yards: two players whose swap would cost less than this more are reported
  close: 2,         // yards: and only when they were expected this close together
  askAgain: 3,      // seconds before the same pair is reported again
  askOnSplit: 1,    // 1: two players who shared one box (or were put on one spot) and now have one each are reported (0: not)
};

function addTrack(state, {id, x, y, t, vx = 0, vy = 0}) {
  state.tracks.set(id, {id, x, y, vx, vy, t, seen: t, seenX: x, seenY: y, lostSaid: false});
}

/** Puts a player where the user placed them (restarting their speed from `from`, {x, y, t}, if given). */
export function placeTrack(state, {id, x, y, t}, from = null) {
  const dt = from ? t - from.t : 0;
  let vx = dt > 0 ? (x - from.x) / dt : 0, vy = dt > 0 ? (y - from.y) / dt : 0;
  const speed = Math.hypot(vx, vy), max = state.options.maxSpeed;
  if (speed > max) { vx *= max / speed; vy *= max / speed; }
  addTrack(state, {id, x, y, t, vx, vy});
}

/**
 * The user has put this player right: a new doubt about them is worth asking straight away, not only once
 * askAgain has passed since the last (two standing as one, fixed by the user, who then move apart).
 */
export function answered(asked, id) {
  for (const key of [...asked.keys()]) if (key.split(',').includes(id)) asked.delete(key);
}

/** Takes a player out of the tracker (the user took them off the picture). */
export function dropTrack(state, id) {
  state.tracks.delete(id);
}

/**
 * One look at time t: people as onField gives them, each with a team and box.score.
 * Returns {placed: Map id → {index, faint, shared, behind}, lost: [ids lost for lostAfter seconds, once each],
 * pairs: [[id, id]] that could as well have swapped}. Players not placed are carried on along their path.
 */
export function trackStep(state, t, people, {only = null} = {}) {
  const o = state.options;
  const live = [...state.tracks.values()].filter(track => Math.abs(t - track.seen) <= o.forgetAfter && (!only || only.has(track.id)));
  // where each is expected now
  const expected = live.map(track => {
    const dt = t - track.t;
    return {track, x: track.x + track.vx * dt, y: track.y + track.vy * dt, unseen: Math.abs(t - track.seen)};
  });
  const placed = new Map();
  const used = new Set();
  const teamCost = person => person.team === 'us' || person.team === 'them' ? 0 : o.unknown;
  // nobody further than edge past the field's lines (the sideline's bench and observers)
  const field = o.fit?.field;
  const near = person => !field || person.x == null ||
    Math.max(-person.x, person.x - field.length, -person.y, person.y - field.width) <= o.edge;
  const match = (rows, slack, pick) => {
    const columns = people.map((person, index) => index).filter(index => !used.has(index) && near(people[index]) && pick(people[index]));
    if (!rows.length || !columns.length) return [];
    const cost = rows.map((want, i) => [
      ...columns.map(index => {
        const person = people[index];
        const reach = Math.min(o.maxReach, slack + o.grow * want.unseen);
        if (!reachable(state, want.track, person, t)) return FAR;
        const d = apart(state, want, person);
        return d <= reach ? d + teamCost(person) : FAR;
      }),
      ...rows.map((_, j) => j === i ? Math.min(o.maxReach, slack + o.grow * want.unseen) + o.unknown : FAR),
    ]);
    return assign(cost).flatMap((column, i) => column < columns.length && cost[i][column] < FAR
      ? [{want: rows[i], index: columns[column], cost: cost[i][column]}] : []);
  };
  const ours = person => person.team !== 'them';
  const score = person => person.box?.score ?? 1;
  const take = (matches, how) => {
    for (const m of matches) { placed.set(m.want.track.id, {index: m.index, faint: false, shared: false, ...how}); used.add(m.index); }
  };
  const waiting = () => expected.filter(want => !placed.has(want.track.id));
  // 1: sure boxes not in the other team's colour; 2: the less sure ones, closer in
  take(match(expected, o.slack, person => ours(person) && score(person) >= o.sure), {});
  take(match(waiting(), o.faintSlack, person => ours(person) && score(person) >= o.faint), {faint: true});
  // 3: two players standing together in one box: share it
  for (const want of expected) {
    if (placed.has(want.track.id)) continue;
    let best = null;
    for (const other of expected) {
      const at = placed.get(other.track.id);
      if (!at || at.shared || at.behind) continue;
      const person = people[at.index];
      const gap = Math.hypot(other.x - want.x, other.y - want.y);
      const d = apart(state, want, person);
      if (!reachable(state, want.track, person, t)) continue;
      if (gap <= o.together && d <= o.together && (!best || d < best.d)) best = {d, index: at.index};
    }
    if (best) placed.set(want.track.id, {index: best.index, faint: false, shared: true});
  }
  // 4: hidden behind the player marking them: that player's box, close in, for at most behindFor seconds
  // since last seen in their own colour (it isn't seeing them, so it doesn't count as seen: after that they
  // carry on unseen, and are asked about once lost, rather than following an opponent about)
  take(match(waiting().filter(want => want.unseen < o.behindFor), o.faintSlack,
    person => !ours(person) && score(person) >= o.sure), {behind: true});
  // move everyone on
  for (const want of expected) {
    const track = want.track;
    const dt = t - track.t;
    const at = placed.get(track.id);
    if (at) {
      const person = people[at.index];
      const rx = person.x - want.x, ry = person.y - want.y;
      track.x = want.x + o.smooth * rx;
      track.y = want.y + o.smooth * ry;
      if (dt !== 0) {
        track.vx += o.steer * rx / dt;
        track.vy += o.steer * ry / dt;
        const speed = Math.hypot(track.vx, track.vy);
        if (speed > o.maxSpeed) { track.vx *= o.maxSpeed / speed; track.vy *= o.maxSpeed / speed; }
      }
      if (!at.behind) {
        track.seen = t;
        track.seenX = person.x;
        track.seenY = person.y;
        track.lostSaid = false;
      }
    } else {
      track.x = want.x;
      track.y = want.y;
      track.vx *= o.fade;
      track.vy *= o.fade;
    }
    track.t = t;
  }
  const lost = [];
  for (const want of expected) {
    const track = want.track;
    if (!placed.has(track.id) && Math.abs(t - track.seen) >= o.lostAfter && !track.lostSaid) {
      track.lostSaid = true;
      lost.push(track.id);
    }
  }
  // could two have swapped? (only sure, separate boxes; each pair once in askAgain seconds)
  const pairs = [];
  // two who shared a box last look and have one each now: which went which way is a guess
  const sharing = new Set();
  for (const a of expected) for (const b of expected) {
    if (a.track.id >= b.track.id) continue;
    const pa = placed.get(a.track.id), pb = placed.get(b.track.id);
    if (pa && pb && pa.index === pb.index) sharing.add(a.track.id + '\n' + b.track.id);
  }
  if (o.askOnSplit) {
    // and two put on one spot (by the user: two standing as one)
    const twins = new Set(state.sharing ?? []);
    for (const a of expected) for (const b of expected) {
      if (a.track.id < b.track.id && Math.hypot(a.x - b.x, a.y - b.y) < 0.3) twins.add(a.track.id + '\n' + b.track.id);
    }
    for (const key of twins) {
      const [a, b] = key.split('\n');
      const pa = placed.get(a), pb = placed.get(b);
      if (!pa || !pb || pa.index === pb.index) continue;
      if (state.asked.get([a, b].sort().join()) > t - o.askAgain) continue;
      state.asked.set([a, b].sort().join(), t);
      pairs.push([a, b]);
    }
  }
  state.sharing = sharing;
  const sure = expected.filter(want => { const at = placed.get(want.track.id); return at && !at.shared && !at.behind && !at.faint; });
  for (let a = 0; a < sure.length; a++) {
    for (let b = a + 1; b < sure.length; b++) {
      const wa = sure[a], wb = sure[b];
      if (Math.hypot(wa.x - wb.x, wa.y - wb.y) > o.close) continue;
      const pa = people[placed.get(wa.track.id).index], pb = people[placed.get(wb.track.id).index];
      const d = (want, person) => apart(state, want, person);
      if (d(wa, pb) + d(wb, pa) - (d(wa, pa) + d(wb, pb)) >= o.doubt) continue;
      const key = [wa.track.id, wb.track.id].sort().join();
      if (state.asked.get(key) > t - o.askAgain) continue;
      state.asked.set(key, t);
      pairs.push([wa.track.id, wb.track.id]);
    }
  }
  return {placed, lost, pairs};
}
