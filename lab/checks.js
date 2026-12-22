// How thoroughly a point has been checked, and when to stop. On two marked points of one game (94 and 27 s),
// against answers the checks didn't use: 89% and 95% of player-looks right after four checks, then hardly any
// gain. The time between checks isn't enough to go by (the short point was at 73% with checks 12 s apart);
// how many players were already right when a check was made is, as the tracking then holds by itself.
// Stopping by the rule below took 6-9 checks on the one (90-92%) and 5 on the other (94-95%). Pure, no DOM.
import {nextCheck} from './solver.js';
import {upToEnd} from './point_end.js';

export const ENOUGH = {
  gap: 17,      // seconds: no stretch without a check longer than this
  last: 2,      // and in the last checks made,
  wrong: 2,     // no more players wrong than this in all
  close: 8,     // or checks this close together (those made before the lab counted who was wrong)
};

/** Players a check needs to count as one (as nextCheck has it). */
const most = rec => Math.ceil((rec.players?.length ?? 7) * 0.6);

/**
 * What a check found, kept with its frame: {n: the order it was made in, fixed: players shown wrong}.
 * before: Map id → {u, v} where players were shown before anyone was marked here; base: wrong ones already
 * counted at this look. Returns the frame's check.
 */
export function checkOf(rec, frame, before, base = 0) {
  const wrong = frame.players.filter(p => {
    const shown = before.get(p.player_id);
    return !shown || Math.hypot(shown.u - p.u, shown.v - p.v) > 0.5;
  }).length;
  const n = frame.check?.n ?? 1 + Math.max(0, ...rec.frames.map(f => f.check?.n ?? 0));
  return {n, fixed: Math.min(frame.players.length, base + wrong)};
}

/**
 * How far along the checks are: {count, gap: the longest stretch without one (s), stretches: [{from, to, long}],
 * last: {right, of} in the last check made (null: not known), recent: the same over the last ones, enough,
 * more: at least how many more}.
 */
export function progress(whole) {
  const rec = upToEnd(whole);
  const checks = rec.frames.slice(1).filter(f => f.players.length >= most(rec));
  const known = checks.filter(f => f.check).sort((a, b) => a.check.n - b.check.n);
  const sum = list => list.reduce((s, f) => ({right: s.right + f.players.length - f.check.fixed, of: s.of + f.players.length}), {right: 0, of: 0});
  const wrong = list => { const {right, of} = sum(list); return of - right; };
  const recent = known.slice(-ENOUGH.last);
  const gap = nextCheck(rec)?.gap ?? 0;
  const holds = recent.length === ENOUGH.last && wrong(recent) <= ENOUGH.wrong;
  const enough = checks.length > 0 && (gap <= ENOUGH.close || (gap <= ENOUGH.gap && holds));

  // the checks still to make for no long stretch, and for the last ones to come out right
  let far = 0;
  for (const frames = [...rec.frames]; far < 99; far++) {
    const next = nextCheck({...rec, frames});
    if (!next || next.gap <= ENOUGH.gap) break;
    frames.push({time_s: next.t, players: Array(most(rec))});
    frames.sort((a, b) => a.time_s - b.time_s);
  }
  const proof = holds ? 0 : recent.length && wrong(recent.slice(-1)) <= ENOUGH.wrong ? ENOUGH.last - 1 : ENOUGH.last;

  const end = Math.min(rec.point?.end_s ?? Infinity, rec.looks.at(-1).t);
  const times = [rec.frames[0].time_s, ...checks.map(f => f.time_s).filter(t => t < end), end];
  const stretches = times.slice(1).map((to, k) => ({from: times[k], to, long: to - times[k] > ENOUGH.gap}));
  return {count: checks.length, gap, stretches, last: known.length ? sum(known.slice(-1)) : null,
    recent: known.length ? sum(recent) : null, enough, more: enough ? 0 : Math.max(1, far, proof)};
}
