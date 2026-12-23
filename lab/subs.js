// Substitutions during a point (an injury, say). Going off and coming on are apart in time: the one hurt walks off,
// and the one coming on is only worth following once they're out of the crowd at the sideline and in play. In
// between, their spot is empty. Several can be empty at once.
// In the recording, subs: [{t, out, in, inT, dropped}]: out is off from t; in (null: nobody yet) is on from inT.
// dropped: marks of players while they were off, put back if it's removed. players has everyone who played.
// Pure, no DOM.

const EDGE = 1e-6;

/** When this player goes off and comes on: [{t, on}], in order. */
const changes = (rec, id) => (rec.subs ?? []).flatMap(sub => [
  ...(sub.out === id ? [{t: sub.t, on: false}] : []), ...(sub.in === id ? [{t: sub.inT, on: true}] : [])]).sort((a, b) => a.t - b.t);

/** Whether a player is on at a moment (one going off or coming on exactly then has). */
export function isOn(rec, id, t) {
  const mine = changes(rec, id);
  if (!mine.length) return true;
  return mine.findLast(change => change.t <= t + EDGE)?.on ?? !mine[0].on;   // before any: the opposite of the first
}

/** The players on at a moment, in the recording's order. */
export const playing = (rec, t) => (rec.subs?.length ? rec.players.filter(id => isOn(rec, id, t)) : rec.players);

/** When a player on at t next goes off, or Infinity. */
export const offAfter = (rec, id, t) => changes(rec, id).find(change => !change.on && change.t > t + EDGE)?.t ?? Infinity;

/** The substitutions whose spot is empty at a moment. */
export const emptySpots = (rec, t) => (rec.subs ?? []).filter(sub => sub.t <= t + EDGE && (sub.in == null || sub.inT > t + EDGE));

/**
 * When play was stopped for substitutions: from someone going off until the spot is taken (overlapping ones as one),
 * [{from, to}]. A spot nobody has taken yet doesn't count: there's no telling when play went on.
 */
export function breaks(rec) {
  const out = [];
  for (const {t, inT} of [...(rec.subs ?? [])].filter(sub => sub.in != null).sort((a, b) => a.t - b.t)) {
    const last = out.at(-1);
    if (last && t <= last.to + EDGE) last.to = Math.max(last.to, inT);
    else out.push({from: t, to: inT});
  }
  return out;
}

/** Marks of players while they're off taken out of the frames, and kept with the substitution (dropped). */
function setAside(rec, sub) {
  const dropped = [...(sub.dropped ?? [])];
  const frames = rec.frames.map(frame => {
    const keep = frame.players.filter(p => isOn(rec, p.player_id, frame.time_s));
    if (keep.length === frame.players.length) return frame;
    for (const p of frame.players) if (!keep.includes(p)) dropped.push({...p, time_s: frame.time_s});
    return {...frame, players: keep};
  }).filter((frame, k) => k === 0 || frame.players.length);
  return {...rec, frames, subs: rec.subs.map(other => (other === sub ? {...sub, dropped} : other))};
}

/** The marks set aside that hold again put back; the rest stay set aside. */
function putBack(rec, dropped) {
  const frames = rec.frames.map(frame => ({...frame, players: [...frame.players]}));
  const left = [];
  for (const mark of dropped) {
    const {time_s, ...player} = mark;
    if (!rec.players.includes(player.player_id)) continue;
    if (!isOn(rec, player.player_id, time_s)) { left.push(mark); continue; }
    const frame = frames.find(f => Math.abs(f.time_s - time_s) < EDGE);
    if (!frame) frames.push({time_s, players: [player]});
    else if (!frame.players.some(p => p.player_id === player.player_id)) frame.players.push(player);
  }
  return {rec: {...rec, frames: frames.sort((a, b) => a.time_s - b.time_s)}, left};
}

/** A player goes off at t, leaving their spot empty. Throws if they can't. */
export function subOff(rec, t, id) {
  if (t <= rec.frames[0].time_s + EDGE) throw Error('That\'s the start of the point: mark who really started instead');
  if (!rec.players.includes(id) || !isOn(rec, id, t)) throw Error('They aren\'t on at this moment');
  if (offAfter(rec, id, t) < Infinity) throw Error('They\'re already subbed off later in the point: remove that first');
  const sub = {t, out: id, in: null, inT: null};
  return setAside({...rec, subs: [...(rec.subs ?? []), sub]}, sub);
}

/** A player takes an empty spot from t (or takes it sooner than they had). Throws if there's none, or they're on. */
export function subOn(rec, t, id) {
  if (rec.players.includes(id) && isOn(rec, id, t)) throw Error('They\'re on already');
  const empty = emptySpots(rec, t);
  const spot = empty.find(sub => sub.in === id) ?? empty.find(sub => sub.in == null);
  if (!spot) throw Error(empty.length ? 'Someone else takes that spot later: remove that first' : 'Nobody has been subbed off here');
  if (spot.in !== id && changes(rec, id).some(change => change.t > t + EDGE)) throw Error('They\'re subbed later in the point: remove that first');
  const players = rec.players.includes(id) ? rec.players : [...rec.players, id];
  return {...rec, players, subs: rec.subs.map(sub => (sub === spot ? {...sub, in: id, inT: t} : sub))};
}

/** The one who came on taken off again: the spot is empty, and their marks from then go. */
export function removeOn(rec, sub) {
  if (changes(rec, sub.in).some(change => !change.on && change.t > sub.inT + EDGE)) throw Error('They\'re subbed off later in the point: remove that first');
  const subs = rec.subs.map(other => (other === sub ? {...sub, in: null, inT: null} : other));
  const stays = subs.some(other => other.out === sub.in || other.in === sub.in);
  const next = {...rec, subs, players: rec.players.filter(id => id !== sub.in || stays)};
  const frames = rec.frames.map(frame => ({...frame, players: frame.players.filter(p => p.player_id !== sub.in || (stays && isOn(next, sub.in, frame.time_s)))}));
  return {...next, frames: frames.filter((frame, k) => k === 0 || frame.players.length)};
}

/** The one who went off never did: whoever took the spot goes, and marks set aside come back. */
export function removeOff(rec, sub) {
  if (changes(rec, sub.out).some(change => change.t > sub.t + EDGE)) throw Error('They come back on later in the point: remove that first');
  const was = rec.subs.indexOf(sub), next = sub.in == null ? rec : removeOn(rec, sub);
  return putBack({...next, subs: next.subs.filter((_, i) => i !== was)}, sub.dropped ?? []).rec;
}

/**
 * Someone else came on than was said: the time stays, and all marked of them since is the right one's. Throws if
 * that one is in the point already.
 */
export function changeOn(rec, sub, id) {
  const was = sub.in;
  if (id === was) return rec;
  if (rec.players.includes(id)) throw Error('They\'re in this point already');
  const since = t => t >= sub.inT - EDGE;
  const subs = rec.subs.map(other => (other === sub ? {...sub, in: id} : other.out === was && since(other.t) ? {...other, out: id,
    dropped: (other.dropped ?? []).map(p => (p.player_id === was ? {...p, player_id: id} : p))} : other));
  const frames = rec.frames.map(frame => (since(frame.time_s) ? {...frame, players: frame.players.map(p => (p.player_id === was ? {...p, player_id: id} : p))} : frame));
  const stays = subs.some(other => other.out === was || other.in === was);
  return {...rec, subs, frames, players: stays ? [...rec.players, id] : rec.players.map(other => (other === was ? id : other))};
}

/**
 * Someone else went off than was said: the time and whoever took the spot stay. The one who hadn't is on again,
 * their marks back; the right one's marks since are set aside. Throws if that one can't have gone off then.
 */
export function changeOff(rec, sub, id) {
  if (id === sub.out) return rec;
  const without = {...rec, subs: rec.subs.filter(other => other !== sub)};
  if (!rec.players.includes(id) || !isOn(without, id, sub.t)) throw Error('They aren\'t on at that moment');
  if (changes(rec, id).some(change => change.t > sub.t + EDGE)) throw Error('They\'re subbed later in the point: remove that first');
  if (changes(rec, sub.out).some(change => change.t > sub.t + EDGE)) throw Error('They come back on later in the point: remove that first');
  const next = {...sub, out: id, dropped: []};
  const back = putBack({...rec, subs: rec.subs.map(other => (other === sub ? next : other))}, sub.dropped ?? []);
  return setAside(back.rec, next);
}

/** A place in the line nobody's name is known for yet: P1…, T1… for the other team. */
export const isUnnamed = id => /^[PT]\d+$/.test(id);

/** The recording with a place in the line given to someone: everything of it is theirs, all through the point. */
export function nameSlot(rec, slot, id) {
  if (rec.players.includes(id)) throw Error('They\'re in the line already');
  const to = other => (other === slot ? id : other);
  const mark = p => (p.player_id === slot ? {...p, player_id: id} : p);
  return {...rec, picked: false, players: rec.players.map(to), frames: rec.frames.map(frame => ({...frame, players: frame.players.map(mark)})),
    ...(rec.subs && {subs: rec.subs.map(sub => ({...sub, out: to(sub.out), in: to(sub.in), dropped: (sub.dropped ?? []).map(mark)}))})};
}
