// The tracking lab's core: runs the tracker (src/line_placement.js) over a recording of what the player
// finder saw at each look in a point, and scores it. Pure, no DOM: the lab page (lab/lab.js) and the
// command line (scripts/replay.mjs) both use it.
//
// A recording: {kind: 'player-detector tracking recording', version: 1, fit, size, colors,
//   players: [ids], frames: [{time_s, players: [{player_id, u, v}]}], looks: [{t, people: [...]}]}
// frames: the start (the first frame) and marks: where players really were at some looks, set by hand.
// looks: the people found at each look, {x, y, u, v, lens, expected, box: {x, y, w, h, score}, lab, shirt, team}
// (lab: the jersey as the site reads it; shirt: read the new way, see jerseys.js).
import * as P from '../src/line_placement.js';
import * as F from '../src/field_calibration.js';
import {isOn} from './subs.js';
import {createHalfSplit, hasShirts, learnShirts} from './jerseys.js';

export const KIND = 'player-detector tracking recording';

/**
 * Splits each look's people into teams by jersey colour again (so colour handling can be tried too).
 * jerseys: 'new' (see jerseys.js; a recording without those readings gets the old way) or 'old', as the site does.
 * learn: 'auto' goes by the shirts of those marked instead (learnShirts) when over a third of the people on the
 * field read as neither colour picked; 'always' or 'never'. The result's unread: that's so, so it changes with the
 * marks; learned: there were marks enough to, or shirts (a reading and its half → log odds, from other points of the game, see
 * earlier.js) says it until there are: 'marks' or 'earlier'.
 */
export function withTeams(rec, {jerseys = 'new', learn = 'auto', scale = 0.03, unsure = 0.4, shirts = null} = {}) {
  const picked = byPickedColours(rec, jerseys);
  const unread = learn !== 'never' && jerseys === 'new' && hasShirts(rec) && (learn === 'always' || neither(picked) > 1 / 3);
  const marked = unread ? learnShirts(rec) : null, learned = marked ?? (unread ? shirts : null);
  if (learned) {
    const looks = rec.looks.map(look => ({...look, people: look.people.map(p => {
      if (!p.shirt) return {...p, team: null, lean: null};
      const odds = learned(p.shirt, p.lens);
      return {...p, team: Math.abs(odds) < unsure ? null : odds > 0 ? 'us' : 'them', lean: odds * scale};
    })}));
    return {...rec, looks, unread, learned: marked ? 'marks' : 'earlier'};
  }
  return unread ? {...picked, unread} : picked;
}

/** The share of the people on the field whose shirt reads as neither team's colour. */
function neither(rec) {
  let all = 0, other = 0;
  for (const look of rec.looks) {
    for (const p of look.people) {
      if (!p.team || p.x < 0 || p.x > rec.size.length || p.y < 0 || p.y > rec.size.width) continue;
      all++;
      if (p.team === 'other') other++;
    }
  }
  return all ? other / all : 0;
}

/** The teams as told by the colours picked for them. */
function byPickedColours(rec, jerseys) {
  if (!rec.colors?.us || !rec.colors?.them) return rec;
  // following the other team: their colour is the one to follow ('us' to the tracker)
  const colors = rec.following === 'them' ? {us: rec.colors.them, them: rec.colors.us} : rec.colors;
  // as Follow does: one split learned over the point as it goes, look by look
  const fresh = jerseys === 'new' && hasShirts(rec);
  const split = (fresh ? createHalfSplit : P.createTeamSplit)(colors.us, colors.them, {size: rec.size});
  const looks = rec.looks.map(look => {
    const known = look.people.map((p, i) => [p, i]).filter(([p]) => p.lab);
    const teams = split.teams(known.map(([p]) => fresh ? {...p, lab: p.shirt} : p), look.t);
    const team = new Array(look.people.length).fill(null), lean = new Array(look.people.length).fill(null);
    known.forEach(([, i], k) => { team[i] = teams[k]; lean[i] = split.leans?.[k] ?? null; });
    return {...look, people: look.people.map((p, i) => ({...p, team: team[i], lean: lean[i]}))};
  });
  return {...rec, looks};
}

/**
 * The tracker over a recording. options: TRACKING settings to try. correct: marks put players where they
 * were marked, after scoring (as fixes in the app do); false: marks only score. fill (with correct): each
 * mark also fixes the time before it, back to the mark before (see fillBack).
 * {summary, looks: [{t, placed: Map id → {index, faint, shared, behind, filled}, coasting: Map id → {x, y}}],
 *  tracks: Map id → [{t, x, y, how}], events: [{t, kind, text, ids}]}
 */
export function replay(rec, options = {}, {correct = true, fill = true} = {}) {
  const fit = rec.fit, size = rec.size;
  const ground = at => F.pixelToField(fit, at.u, at.v);
  const first = rec.frames[0];
  if (!first?.players.length) throw Error('No moment with players placed to start from');
  const marks = new Map(rec.frames.slice(1).map(frame => [Math.round(frame.time_s * 1000), frame]));
  const tracker = P.createTracker([], {fit, ...options});
  for (const player of first.players) {
    const at = ground(player);
    if (at) P.placeTrack(tracker, {id: player.player_id, x: at.x, y: at.y, t: first.time_s});
  }
  const o = tracker.options;
  const tracks = new Map([...new Set([...(rec.players ?? []), ...tracker.tracks.keys()])].map(id => [id, []]));
  const summary = {looks: 0, seen: 0, stops: 0, lost: 0, pairs: 0, jumps: 0, outside: 0, flips: 0, marks: {right: 0, wrong: 0, missing: 0, silent: 0}};
  // how steady the jersey reads are: a person on the field (the nearest within a yard a look before) read as
  // the other team from one look to the next
  let flipsSeen = 0, flipsOf = 0, before = null;
  const onField = p => p.x >= 0 && p.x <= size.length && p.y >= 0 && p.y <= size.width;
  for (const look of rec.looks) {
    const here = look.people.filter(p => onField(p) && (p.team === 'us' || p.team === 'them'));
    if (before) {
      for (const p of here) {
        let near = null, gap = 1;
        for (const q of before) { const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < gap) { gap = d; near = q; } }
        if (near) { flipsOf++; if (near.team !== p.team) flipsSeen++; }
      }
    }
    before = here;
  }
  summary.flips = +(flipsSeen / Math.max(1, flipsOf)).toFixed(3);
  const events = [];
  const looks = [];
  const peopleOf = [];   // each look's people, beside looks
  const last = new Map();
  let wanted = 0, placedCount = 0;
  // when each player was last asked about (a stop naming them), and when the last mark was: a player found
  // wrong at a mark who wasn't asked about since the last one went wrong silently
  const askedAt = new Map();
  let markedAt = first.time_s;
  for (const look of rec.looks) {
    if (look.t <= first.time_s + 1e-6) continue;
    if (rec.subs?.length) {
      for (const id of [...tracker.tracks.keys()]) {
        if (isOn(rec, id, look.t)) continue;
        tracker.tracks.delete(id);
        P.answered(tracker.asked, id);
        last.delete(id);
      }
    }
    const {placed, lost, pairs} = P.trackStep(tracker, look.t, look.people);
    const coasting = new Map([...tracker.tracks.values()].filter(track => !placed.has(track.id)).map(track => [track.id, {x: track.x, y: track.y}]));
    looks.push({t: look.t, placed, coasting});
    peopleOf.push(look.people);
    summary.looks++;
    wanted += tracker.tracks.size;
    placedCount += placed.size;
    for (const [id, at] of placed) {
      const person = look.people[at.index];
      const prev = last.get(id);
      if (prev) {
        const d = Math.hypot(person.x - prev.x, person.y - prev.y), dt = look.t - prev.t;
        if (d > o.maxSpeed * dt + o.noise) {
          summary.jumps++;
          events.push({t: look.t, kind: 'jump', ids: [id], text: `${id} jumped ${d.toFixed(1)} yd in ${dt.toFixed(2)} s`});
        }
      }
      last.set(id, {x: person.x, y: person.y, t: look.t});
      if (person.x < -2 || person.x > size.length + 2 || person.y < -2 || person.y > size.width + 2) {
        summary.outside++;
        events.push({t: look.t, kind: 'outside', ids: [id], text: `${id} outside the field (${person.x.toFixed(1)}, ${person.y.toFixed(1)}, ${person.team ?? 'no colour'})`});
      }
    }
    if (lost.length || pairs.length) {
      summary.stops++;
      summary.lost += lost.length;
      summary.pairs += pairs.length;
      for (const id of [...lost, ...pairs.flat()]) askedAt.set(id, look.t);
      if (lost.length) events.push({t: look.t, kind: 'lost', ids: lost, text: `stop: lost ${lost.join(', ')}`});
      for (const pair of pairs) events.push({t: look.t, kind: 'pair', ids: pair, text: `stop: who's who ${pair.join(' / ')}`});
    }
    // marked here: score where the tracker had them, then (correct) put them there
    const mark = marks.get(Math.round(look.t * 1000));
    for (const player of mark?.players ?? []) {
      const at = ground(player);
      if (!at) continue;
      const mine = placed.get(player.player_id);
      const person = mine && look.people[mine.index];
      const verdict = !person ? 'missing' : Math.hypot(person.x - at.x, person.y - at.y) <= 1.5 ? 'right' : 'wrong';
      summary.marks[verdict]++;
      if (verdict !== 'right' && !(askedAt.get(player.player_id) > markedAt)) summary.marks.silent++;
      if (verdict !== 'right') events.push({t: look.t, kind: 'mark', ids: [player.player_id], text: `mark: ${player.player_id} was ${verdict === 'wrong' ? 'on someone else' : 'not placed'}`});
      if (correct || !tracker.tracks.has(player.player_id)) {   // a player first placed here starts here either way
        P.placeTrack(tracker, {id: player.player_id, x: at.x, y: at.y, t: look.t});
        P.answered(tracker.asked, player.player_id);
        last.set(player.player_id, {x: at.x, y: at.y, t: look.t});
      }
    }
    if (mark) markedAt = look.t;
  }
  summary.seen = +(placedCount / Math.max(1, wanted)).toFixed(3);
  if (correct && fill) summary.filled = fillBack(rec, looks, peopleOf, options);
  if (correct) summary.hidden = hiddenMarks(rec, looks, peopleOf, options);
  looks.forEach((entry, i) => {
    for (const [id, at] of entry.placed) {
      const person = peopleOf[i][at.index];
      tracks.get(id)?.push({t: entry.t, x: person.x, y: person.y,
        how: at.faint ? 'faint' : at.shared ? 'shared' : at.behind ? 'behind' : at.filled ? 'filled' : ''});
    }
  });
  return {summary, looks, tracks, events};
}

/**
 * The tracker run backward in time from a moment whose players are known (a mark), over the looks from
 * downTo up to it: Map look time (ms) → placed, as trackStep gives it.
 */
export function trackBack(rec, frame, downTo, options = {}) {
  const ground = at => F.pixelToField(rec.fit, at.u, at.v);
  const tracker = P.createTracker([], {fit: rec.fit, ...options});
  const T = frame.time_s;
  for (const player of frame.players) {
    const at = ground(player);
    if (at) P.placeTrack(tracker, {id: player.player_id, x: at.x, y: at.y, t: 0});
  }
  const out = new Map();
  const span = rec.looks.filter(look => look.t >= downTo - 1e-6 && look.t < T - 1e-6).reverse();
  // time runs the other way: T - t grows as the looks go back
  for (const look of span) out.set(Math.round(look.t * 1000), P.trackStep(tracker, T - look.t, look.people).placed);
  return out;
}

/** The later of the marks (the start included) that placed this player at or before t. */
function markedBefore(frames, id, t) {
  let at = frames[0].time_s;
  for (const frame of frames) {
    if (frame.time_s > t + 1e-6) break;
    if (frame.players.some(p => p.player_id === id)) at = frame.time_s;
  }
  return at;
}

/**
 * Each mark fixes the time before it too: between two marks the tracker also runs backward from the later
 * one, and each player at each look takes whichever run started from the nearer mark (a mark only knows
 * the players it placed). On a marked point this got about one more hidden mark right in six (see
 * hiddenMarks). Changes looks in place; returns how many player-looks it changed.
 */
export function fillBack(rec, looks, peopleOf, options = {}) {
  const frames = rec.frames;
  const index = new Map(looks.map((entry, i) => [Math.round(entry.t * 1000), i]));
  let changed = 0;
  for (let j = 1; j < frames.length; j++) {
    const a = frames[j - 1].time_s, b = frames[j].time_s;
    const ids = new Set(frames[j].players.map(p => p.player_id));
    for (const [key, placed] of trackBack(rec, frames[j], a, options)) {
      const i = index.get(key);
      if (i == null) continue;
      const t = looks[i].t;
      for (const [id, at] of placed) {
        if (!ids.has(id) || !isOn(rec, id, t) || b - t >= t - markedBefore(frames, id, t)) continue;
        const before = looks[i].placed.get(id);
        const person = peopleOf[i][at.index], was = before && peopleOf[i][before.index];
        if (!was || Math.hypot(person.x - was.x, person.y - was.y) > 1.5) changed++;
        looks[i].placed.set(id, {...at, filled: true});
        looks[i].coasting.delete(id);
      }
    }
  }
  return changed;
}

/**
 * How well the tracking between marks does, scored by hiding each mark in turn: where the tracker had its
 * players running forward from the mark before (as the lab shows it without the hidden one), and with the
 * fill from the mark after. {forward, filled, of}: players right within 1.5 yd, of those marked.
 */
export function hiddenMarks(rec, looks, peopleOf, options = {}) {
  const frames = rec.frames;
  const ground = at => F.pixelToField(rec.fit, at.u, at.v);
  const score = {forward: 0, filled: 0, of: 0};
  for (let k = 1; k < frames.length - 1; k++) {
    const t = frames[k].time_s, key = Math.round(t * 1000);
    const i = looks.findIndex(entry => Math.round(entry.t * 1000) === key);
    if (i < 0) continue;
    const back = trackBack(rec, frames[k + 1], frames[k - 1].time_s, options).get(key);
    const ids = new Set(frames[k + 1].players.map(p => p.player_id));
    const hidden = frames.filter((_, n) => n !== k);
    for (const player of frames[k].players) {
      const g = ground(player);
      if (!g) continue;
      const right = at => !!at && Math.hypot(peopleOf[i][at.index].x - g.x, peopleOf[i][at.index].y - g.y) <= 1.5;
      // the forward run here is before this mark's own fix, so it already doesn't know it
      const forward = looks[i].placed.get(player.player_id);
      const fromBack = ids.has(player.player_id) && back?.get(player.player_id);
      const useBack = fromBack && frames[k + 1].time_s - t < t - markedBefore(hidden, player.player_id, t);
      score.of++;
      score.forward += right(forward);
      score.filled += right(useBack ? fromBack : forward);
    }
  }
  return score;
}

export const ON_FIELD = 7;

/**
 * Where to start when no line was placed: the team's players at the first look, all at one end (a point
 * starts with each team's seven on its own end), at most seven, those on the field before anyone past its
 * lines, then the surest. The end is the one with more of the team; on a tie, the one whose people stand
 * closer to its goal line. Ids are prefix + 1, 2, …
 */
export function autoStart(rec, prefix = 'P') {
  const first = withTeams({...rec, looks: [rec.looks[0]]}).looks[0];
  const size = rec.size;
  const outside = p => size ? Math.max(0, -p.x, p.x - size.length, -p.y, p.y - size.width) : 0;
  const team = first.people.filter(p => p.team === 'us' && (p.box?.score ?? 1) >= P.TRACKING.sure);
  let ours = team;
  if (size) {
    const ends = [team.filter(p => p.x < size.length / 2), team.filter(p => p.x >= size.length / 2)];
    const lineGap = (list, line) => list.reduce((sum, p) => sum + Math.abs(p.x - line), 0) / Math.max(1, list.length);
    const pick = ends[0].length !== ends[1].length ? (ends[0].length > ends[1].length ? 0 : 1)
      : lineGap(ends[0], size.endzone) <= lineGap(ends[1], size.length - size.endzone) ? 0 : 1;
    ours = ends[pick];
  }
  ours = ours.sort((a, b) => outside(a) - outside(b) || (b.box?.score ?? 1) - (a.box?.score ?? 1))
    .slice(0, ON_FIELD);
  // always a whole line: those not found (two standing as one, say) are listed, to be placed by a mark
  const frame = {time_s: rec.looks[0].t, players: ours.map((p, i) => ({player_id: `${prefix}${i + 1}`, u: p.u, v: p.v}))};
  const players = Array.from({length: ON_FIELD}, (_, i) => `${prefix}${i + 1}`);
  return {players, frames: [frame], picked: true};
}

/**
 * The recording following the other team: its players and marks swap with those kept for the other side
 * (started at the first look the first time).
 */
export function switchTeam(rec) {
  const following = rec.following === 'them' ? 'us' : 'them';
  const next = {...rec, following, players: null, frames: null,
    subs: null, other: {players: rec.players, frames: rec.frames, subs: rec.subs}};
  const kept = rec.other ?? autoStart(next, following === 'them' ? 'T' : 'P');
  return {...next, players: kept.players, frames: kept.frames, subs: kept.subs ?? []};
}
