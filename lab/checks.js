// How thoroughly a point has been checked, and when to stop. On two marked points of one game (94 and 27 s),
// against answers the checks didn't use: 89% and 95% of player-looks right after four checks, then hardly any
// gain. The time between checks isn't enough to go by (the short point was at 73% with checks 12 s apart);
// how many players were already right when a check was made is, as the tracking then holds by itself.
// Stopping by the rule below took 6-9 checks on the one (90-92%) and 5 on the other (94-95%). Pure, no DOM.
import {betweenChecks, isCheck, nextCheck, SOLVER} from './solver.js';
import {upToEnd} from './point_end.js';
import {breaks} from './subs.js';

export const ENOUGH = {
  share: 0.2,   // no stretch without a check longer than this much of the point (see longest),
  gap: 17,      // but never more than these seconds: players cross as often in a long point as in a short one
  least: 8,     // and no less than these: a point of 20 s doesn't need a check every 4
  last: 2,      // and in the last checks made,
  wrong: 2,     // no more players wrong than this in all
  lapse: 4,     // once enough it stays so (checks after it go where something looks wrong), until one finds this many wrong
  close: 8,     // seconds, for checks made before the lab counted who was wrong: this close together instead
};

/**
 * What a check found, kept with its frame: {n: the order it was made in, fixed: players shown wrong}.
 * before: Map id → {u, v} where players were shown before anyone was marked here; base: wrong ones already
 * counted at this look. Returns the frame's check.
 */
export function checkOf(rec, frame, before, base = 0) {
  // someone subbed on is nowhere until their first mark: not a mistake
  const cameOn = id => rec.subs?.some(sub => sub.in === id) && !rec.frames.some(f => f !== frame && f.players.some(p => p.player_id === id));
  const wrong = frame.players.filter(p => {
    if (cameOn(p.player_id)) return false;
    const shown = before.get(p.player_id);
    if (shown?.out && p.loose) return false;   // both outside the lines: they're only kept near there
    return !shown || Math.hypot(shown.u - p.u, shown.v - p.v) > (p.loose || shown.held ? 15 : 0.5);   // a spot without a box is only about right
  }).length;
  const n = frame.check?.n ?? 1 + Math.max(0, ...rec.frames.map(f => f.check?.n ?? 0));
  return {n, fixed: Math.min(frame.players.length, base + wrong)};
}

/** The longest stretch without a check that's still enough (s), for how long is played: up to the point's end, breaks for substitutions left out. */
export function longest(rec) {
  const start = rec.frames[0].time_s, end = Math.min(rec.point?.end_s ?? Infinity, rec.looks.at(-1).t);
  const played = end - start - breaks(rec).reduce((sum, {from, to}) => sum + Math.max(0, Math.min(end, to) - from), 0);
  return Math.min(ENOUGH.gap, Math.max(ENOUGH.least, ENOUGH.share * played));
}

/**
 * How far along the checks are: {count, gap: the longest stretch without one (s), stretches: [{from, to, long}],
 * last: {right, of} in the last check made (null: not known), recent: the same over the last ones, enough,
 * more: at least how many more}.
 */
export function progress(whole) {
  const rec = upToEnd(whole);
  const checks = rec.frames.slice(1).filter(f => isCheck(rec, f));
  const known = checks.filter(f => f.check).sort((a, b) => a.check.n - b.check.n);
  const sum = list => list.reduce((s, f) => ({right: s.right + f.players.length - f.check.fixed, of: s.of + f.players.length}), {right: 0, of: 0});
  const wrong = list => { const {right, of} = sum(list); return of - right; };
  const recent = known.slice(-ENOUGH.last);
  const gap = nextCheck(rec)?.gap ?? 0, limit = longest(rec);
  const holds = recent.length === ENOUGH.last && wrong(recent) <= ENOUGH.wrong;
  const counted = known.length >= ENOUGH.last || known.length === checks.length;
  const enough = checks.length > 0 && (counted ? (gap <= limit && holds) || held() : gap <= ENOUGH.close);

  /** Whether it was enough after an earlier check, in the order they were made, and has stayed so. */
  function held() {
    let was = false;
    for (let k = ENOUGH.last; k <= known.length; k++) {
      if (was && known[k - 1].check.fixed < ENOUGH.lapse) continue;
      const later = new Set(known.slice(k));
      was = wrong(known.slice(k - ENOUGH.last, k)) <= ENOUGH.wrong && (nextCheck({...rec, frames: rec.frames.filter(f => !later.has(f))})?.gap ?? 0) <= limit;
    }
    return was;
  }

  // the checks still to make for no long stretch, and for the last ones to come out right
  let far = 0;
  for (const frames = [...rec.frames]; far < 99; far++) {
    const next = nextCheck({...rec, frames});
    if (!next || next.gap <= limit) break;
    frames.push({time_s: next.t, players: Array(7)});
    frames.sort((a, b) => a.time_s - b.time_s);
  }
  const proof = holds ? 0 : recent.length && wrong(recent.slice(-1)) <= ENOUGH.wrong ? ENOUGH.last - 1 : ENOUGH.last;

  const stretches = betweenChecks(rec).map(({from, to}) => ({from, to, long: to - from > limit}));
  return {count: checks.length, gap, stretches, last: known.length ? sum(known.slice(-1)) : null,
    recent: known.length ? sum(recent) : null, enough, more: enough ? 0 : Math.max(1, far, proof)};
}

/**
 * Who's on whom at a look while marks made there wait to be worked out: players marked are where they were
 * marked, and anyone shown on a person someone else was just put on is left out (moved), so that Everyone's
 * right doesn't fix them there. Two already shown sharing that person still do.
 * entry: the look's result; marks: Map id → the person's index (null: on nobody found).
 */
export function whileMarking(entry, marks) {
  const placed = new Map(entry.placed), moved = [];
  for (const [id, at] of entry.placed) {
    const taken = [...marks].some(([other, index]) => index === at.index && entry.placed.get(other)?.index !== index);
    if (!marks.has(id) && taken) { placed.delete(id); moved.push(id); }
  }
  for (const [id, index] of marks) {
    if (index == null) placed.delete(id);
    else if (placed.get(id)?.index !== index) placed.set(id, {index});
  }
  return {...entry, placed, moved};
}

const NEAR = 10;   // yards

/**
 * Marks to look at again: two or more players marked on one person. Often right (two together are found as
 * one), so only a note: boxes tall enough for two are left out, as are those said to be right (frame.fine).
 * near: how far away (yards) someone in our colour stands with nobody's name, the sign of a slip, or null.
 * rec: with teams; shownAt: t → Map id → {index} of who's shown there. [{t, index, ids, near}], slips first.
 */
export function doubled(rec, shownAt = () => null) {
  const out = [], looks = new Map(rec.looks.map(look => [Math.round(look.t * 1000), look]));
  const inside = p => p.x > -1 && p.y > -1 && p.x < rec.size.length + 1 && p.y < rec.size.width + 1;
  for (const frame of upToEnd(rec).frames) {
    const look = looks.get(Math.round(frame.time_s * 1000));
    if (!look) continue;
    const on = new Map();
    for (const p of frame.players) {
      const index = look.people.findIndex(q => Math.hypot(q.u - p.u, q.v - p.v) < 0.1);
      if (index >= 0) on.set(index, [...(on.get(index) ?? []), p.player_id]);
    }
    const named = new Set([...on.keys(), ...[...shownAt(frame.time_s)?.values() ?? []].map(at => at.index)]);
    for (const [index, ids] of on) {
      const p = look.people[index];
      if (ids.length < 2 || ids.every(id => frame.fine?.includes(id)) || p.box.h >= SOLVER.tall * (p.expected ?? Infinity)) continue;
      const gaps = look.people.filter((q, i) => !named.has(i) && q.team === 'us' && (q.box.score ?? 1) >= SOLVER.sure && inside(q))
        .map(q => Math.hypot(q.x - p.x, q.y - p.y)).filter(d => d <= NEAR);
      out.push({t: frame.time_s, index, ids, near: gaps.length ? Math.min(...gaps) : null});
    }
  }
  return out.sort((a, b) => (b.near != null) - (a.near != null) || a.t - b.t);
}
