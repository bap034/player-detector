// Who each player is by how they look in the follow video: the person matcher (matcher.js) turns a player's picture into
// 768 numbers that come out alike for pictures of one person. Here those of a whole stretch on one path are averaged and
// compared with each player's: where they were marked in this point, and in the game's points checked before. Pure, no DOM.
//
// Each person in a recording may have `seen`: those numbers, 8 bits each, as text (packSeen). They can't be turned back
// into a picture. Tried on ten points of two games: 52 of 53 crossings of two teammates told right, and a quarter fewer
// players to put right.

const SIZE = 768;
// how alike (cosine, less the team's average look) stretches are: mean and spread, of one player's and of two players'.
// marked: with their marked stretches in the same point; before: with their look in other points
const ALIKE = {marked: {same: [0.27, 0.27], other: [-0.06, 0.2]}, before: {same: [0.37, 0.2], other: [-0.01, 0.21]}};
const FEW = 3;          // clear pictures a stretch needs
const APART = 2;        // yards: two of ours closer than this may have been swapped, so a stretch ends there
const LOST = 2;         // looks in a row not found, and a stretch ends
const MOST = 12;        // pictures a marked stretch counts for, at most
const BOTH = 0.75;      // marked and before say much the same thing: together they count this much of their sum
const WORTH = 0.5;      // log odds between the likeliest and the least likely, to say anything

/** The matcher's numbers as text, to keep in a recording. */
export function packSeen(values) {
  let most = 0;
  for (const v of values) most = Math.max(most, Math.abs(v));
  let text = '';
  for (const v of values) text += String.fromCharCode(Math.round(v / (most || 1) * 127) & 255);
  return btoa(text);
}

const read = new Map();   // text → numbers, kept while the same recording is worked on
/** Back to numbers, of length 1. */
export function readSeen(text) {
  let out = read.get(text);
  if (out) return out;
  const bytes = atob(text);
  out = new Float32Array(bytes.length);
  for (let i = 0; i < out.length; i++) out[i] = bytes.charCodeAt(i) << 24 >> 24;
  unit(out);
  if (read.size > 20000) read.clear();
  read.set(text, out);
  return out;
}

function unit(list) {
  let sum = 0;
  for (const v of list) sum += v * v;
  const long = Math.sqrt(sum) || 1;
  for (let i = 0; i < list.length; i++) list[i] /= long;
  return list;
}
const addTo = (sum, list, by = 1) => { for (let i = 0; i < sum.length; i++) sum[i] += list[i] * by; };
const dot = (a, b) => { let sum = 0; for (let i = 0; i < a.length; i++) sum += a[i] * b[i]; return sum; };

/** Whether a recording has the follow video's looks in it. */
export const hasSeen = rec => rec.looks.some(look => look.people.some(p => p.seen));

/**
 * What a finished point says each player looks like: [[id, packed]], less the average of those in it, so the light
 * falls out. pictures: [[id, [packed]]].
 */
export function looksOf(pictures) {
  const each = pictures.filter(([, list]) => list.length >= 6).map(([id, list]) => {
    const sum = new Float64Array(SIZE);
    for (const text of list) addTo(sum, readSeen(text), 1 / list.length);
    return [id, sum];
  });
  if (each.length < 2) return [];
  const middle = new Float64Array(SIZE);
  for (const [, sum] of each) addTo(middle, sum, 1 / each.length);
  return each.map(([id, sum]) => { addTo(sum, middle, -1); return [id, packSeen(unit(sum))]; });
}

/** Several points' looks (looksOf) as one: Map id → numbers. */
export function gather(points) {
  const out = new Map();
  for (const [id, text] of (points ?? []).flat()) {
    if (!out.has(id)) out.set(id, new Float64Array(SIZE));
    addTo(out.get(id), readSeen(text));
  }
  for (const sum of out.values()) unit(sum);
  return out;
}

/** How much likelier one player than two, from how alike: log odds. */
function odds(alike, {same, other}) {
  const x = Math.max(-0.6, Math.min(0.9, alike));
  return ((x - other[0]) ** 2 / other[1] ** 2 - (x - same[0]) ** 2 / same[1] ** 2) / 2 + Math.log(other[1] / same[1]);
}

/** The team's average look over a graph's people (see solver.js), to take off. */
export function middleOf(people) {
  const middle = new Float64Array(SIZE);
  let n = 0;
  for (const {p, two} of people) if (p.seen && !two && p.team === 'us') { n++; addTo(middle, readSeen(p.seen)); }
  return n ? middle.map(v => v / n) : middle;
}

/** The paths cut where two of ours come close or one is lost: [{id, people: [n], marked}]. */
export function stretches(g, paths, pins) {
  const at = new Map([...paths].map(([id, path]) => {
    const list = new Array(g.byLook.length).fill(null);
    for (const n of path) list[g.people[n].l] = n;
    return [id, list];
  }));
  const out = [];
  for (const [id, list] of at) {
    const pinned = new Set(pins.get(id));
    let now = null, lost = 0;
    list.forEach((n, l) => {
      if (n == null) { if (++lost > LOST) now = null; return; }
      lost = 0;
      const p = g.people[n];
      const close = [...at].some(([other, theirs]) => {
        const q = other !== id && theirs[l] != null ? g.people[theirs[l]] : null;
        return q && (theirs[l] === n || Math.hypot(q.x - p.x, q.y - p.y) < APART);
      });
      if (close && !pinned.has(n)) { now = null; return; }
      if (!now) out.push(now = {id, people: [], marked: false});
      now.people.push(n);
      if (pinned.has(n)) now.marked = true;
      if (close) now = null;   // marked there, but no telling who is who either side
    });
  }
  return out;
}

/**
 * What each player's path should cost on each person, going by how they look: Map id → [cost per person in the graph], or
 * null with nothing to say. before: the players' looks in other points (gather). A player not seen yet counts as
 * "can't say", so somebody else's stretch isn't given to the best of a bad lot.
 */
export function recognise(g, paths, pins, {before = new Map(), middle = middleOf(g.people), weight = 6, most = 4} = {}) {
  const ids = [...paths.keys()], all = stretches(g, paths, pins);
  for (const stretch of all) {
    const seen = stretch.people.filter(n => !g.people[n].two && g.people[n].p.seen);
    stretch.count = seen.length;
    if (seen.length < FEW) continue;
    const sum = new Float64Array(SIZE);
    for (const n of seen) addTo(sum, readSeen(g.people[n].p.seen), 1 / seen.length);
    addTo(sum, middle, -1);
    stretch.look = unit(sum);
  }
  const marked = new Map();
  for (const {id, look, count, marked: yes} of all) {
    if (!yes || !look) continue;
    if (!marked.has(id)) marked.set(id, new Float64Array(SIZE));
    addTo(marked.get(id), look, Math.min(MOST, count));
  }
  for (const sum of marked.values()) unit(sum);
  const out = new Map(ids.map(id => [id, new Float64Array(g.people.length)]));
  let said = false;
  for (const {people, look, marked: yes} of all) {
    if (yes || !look) continue;
    const scores = ids.map(id => {
      const here = marked.has(id) ? odds(dot(marked.get(id), look), ALIKE.marked) : null;
      const then = before.has(id) ? odds(dot(before.get(id), look), ALIKE.before) : null;
      return here != null && then != null ? BOTH * (here + then) : here ?? then ?? 0;
    });
    const top = Math.max(...scores);
    if (top - Math.min(...scores) < WORTH) continue;
    said = true;
    ids.forEach((id, i) => {
      const cost = weight * Math.min(most, top - scores[i]) / people.length, mine = out.get(id);
      for (const n of people) mine[n] += cost;
    });
  }
  return said ? out : null;
}
