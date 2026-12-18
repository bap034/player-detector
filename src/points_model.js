// Points document model: pure functions, no DOM, so the page, node tests and any other tool can
// share it. Every function returns a NEW document; nothing is mutated in place.
//
// Conventions:
//   - Times are seconds on the VIDEO's own clock (video.currentTime), stored to the millisecond.
//   - clock.offset_s converts video time to a reference clock: ref = video + offset_s. For a clip
//     trimmed from a longer recording (e.g. a Veo game file), the offset is the source time of the
//     clip's first frame, which puts exported times on the source clock.
//   - A point starts at the pull and ends at the goal (or whenever play stops for good). A point may
//     be open (end_s null) while marking is in progress. Points never overlap.
//   - moments: when stats events happened, [{event_id, time_s}] sorted by time. event_id is the stats
//     export's own id for the event; what the event was (names, outcome) stays in the stats, so a
//     document keeps no copy of them.
//   - teams: each side's jersey colour ({us: {color, from}, them: {color, from}}, color '#rrggbb' or null,
//     from 'stats' or 'you'), for telling players apart. panorama: the matching panorama video's name, size
//     and length (or null); like the game video, the file itself is never stored.
//   - field: the field's corners clicked on the panorama, for placing players on the field (or null):
//     {corners: {A_back_near: {u, v}, …} in the 2048×2048 panorama frame, frame_s (the panorama time
//     clicked on), size: {length, width, endzone} in yards, from 'stats' or 'you'}. End zone A is the end
//     on the camera's left. The camera itself is solved from these (src/field_calibration.js).
//   - a point's line: where its players stood, placed on the panorama (or absent), at one or more moments:
//     {frames: [{time_s (the panorama time, on the video's clock), players: [{player_id, u, v, guess?}]}]},
//     earliest first. u/v are a player's feet in the 2048×2048 panorama frame and player_id the stats
//     export's id for the player (their name stays in the stats, as with moments). guess: true marks a place
//     the page carried on from a nearby moment and the user hasn't checked. Places on the field come from the
//     field's camera. An older line, {time_s, players}, reads as one frame.
//   - end_estimated: the end is a default (the next pull), not a marked goal. An estimated end gives
//     way when a point starts or moves into it, and fitEstimatedEnds keeps it at the next pull. Marking
//     or setting the end makes it a real one.

export const FORMAT = 'player-detector/points';
export const VERSION = 1;

const round3 = seconds => Math.round(seconds * 1000) / 1000;

function checkTime(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    throw Error(`Invalid time ${JSON.stringify(seconds)}`);
  }
  return round3(seconds);
}

export function createDocument({video = null, offsetSeconds = 0, clockNote = ''} = {}) {
  return {
    format: FORMAT,
    version: VERSION,
    video: video ? {name: video.name, size: video.size ?? null, duration_s: video.duration_s ?? null} : null,
    clock: {offset_s: round3(offsetSeconds), note: clockNote},
    nextId: 1,
    points: [],
    moments: [],
    teams: {us: {color: null, from: null}, them: {color: null, from: null}},
    panorama: null,
    field: null,
  };
}

const SIDES = ['us', 'them'];
const teamsOf = document => document.teams ?? {us: {color: null, from: null}, them: {color: null, from: null}};

/** A side's jersey colour ('#rrggbb', or null to clear); from: 'stats' (a default) or 'you'. */
export function setTeamColor(document, side, color, from = 'you') {
  if (!SIDES.includes(side)) throw Error(`Unknown side ${JSON.stringify(side)}`);
  if (color !== null && !/^#[0-9a-f]{6}$/i.test(color)) throw Error(`Invalid colour ${JSON.stringify(color)}`);
  if (!['stats', 'you'].includes(from)) throw Error(`Invalid colour source ${JSON.stringify(from)}`);
  const teams = teamsOf(document);
  return {...document, teams: {...teams, [side]: {color: color && color.toLowerCase(), from: color ? from : null}}};
}

export function teamColors(document) {
  const teams = teamsOf(document);
  return {us: {...teams.us}, them: {...teams.them}};
}

/** The panorama video that goes with this one ({name, size, duration_s}), or null to forget it. */
const CORNERS = ['A_back_near', 'A_back_far', 'A_goal_near', 'A_goal_far', 'B_goal_near', 'B_goal_far', 'B_back_near', 'B_back_far'];

/** The field's corners on the panorama ({corners, frame_s, size, from}), or null to forget them. */
export function setField(document, field) {
  if (field === null) return {...document, field: null};
  const corners = {};
  for (const [name, at] of Object.entries(field?.corners ?? {})) {
    if (!CORNERS.includes(name)) throw Error(`Unknown field corner ${JSON.stringify(name)}`);
    if (!at) continue;
    if (![at.u, at.v].every(x => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 2048)) {
      throw Error(`Invalid place for ${name}`);
    }
    corners[name] = {u: Math.round(at.u * 100) / 100, v: Math.round(at.v * 100) / 100};
  }
  const size = field.size;
  if (!size || !['length', 'width', 'endzone'].every(k => typeof size[k] === 'number' && size[k] > 0) || size.length <= 2 * size.endzone) {
    throw Error('Invalid field size');
  }
  if (!['stats', 'you'].includes(field.from)) throw Error(`Invalid field source ${JSON.stringify(field.from)}`);
  return {...document, field: {corners, frame_s: field.frame_s == null ? null : checkTime(field.frame_s),
    size: {length: size.length, width: size.width, endzone: size.endzone}, from: field.from}};
}

export function setPanorama(document, panorama) {
  if (panorama === null) return {...document, panorama: null};
  if (!panorama?.name) throw Error('A panorama needs a name');
  return {...document, panorama: {name: String(panorama.name), size: panorama.size ?? null, duration_s: panorama.duration_s ?? null}};
}

function sorted(points) {
  return points.slice().sort((a, b) => a.start_s - b.start_s);
}

/** The point whose span covers t (open points cover up to the next point's start). */
export function pointAt(document, seconds) {
  const points = sorted(document.points);
  for (let index = points.length - 1; index >= 0; index--) {
    const point = points[index];
    if (point.start_s > seconds) continue;
    const next = points[index + 1];
    const end = point.end_s ?? (next ? next.start_s : Infinity);
    return seconds <= end ? point : null;
  }
  return null;
}

/** Estimated ends of other points that reach past t are cut back to t: a real pull there wins. */
function yieldEstimatedEnds(points, t, exceptId = null) {
  return points.map(point => point.id !== exceptId && point.end_estimated && point.start_s < t && point.end_s > t
    ? {...point, end_s: t} : point);
}

/**
 * Start a point at t (the pull). Refused inside a point with a marked end; inside an estimated end,
 * that end gives way. estimateEnd: give the new point an estimated end (see fitEstimatedEnds).
 */
export function startPoint(document, seconds, {estimateEnd = false} = {}) {
  const t = checkTime(seconds);
  if (document.points.some(point => point.start_s === t)) throw Error('A point already starts here');
  const yielded = {...document, points: yieldEstimatedEnds(document.points, t)};
  const inside = pointAt(yielded, t);
  if (inside && inside.end_s !== null && t < inside.end_s) throw Error(`Inside point ${pointNumber(document, inside.id)}`);
  // Starting inside an OPEN point leaves that point open: its end was not marked yet, and inventing
  // one would be a guess.
  const point = {id: `p${document.nextId}`, start_s: t, end_s: null, end_estimated: estimateEnd, note: ''};
  return {...yielded, nextId: document.nextId + 1, points: sorted([...yielded.points, point])};
}

/**
 * End a point at t (the goal), earlier or later than any end it had (an overshoot being corrected, or
 * an estimated end). id: that point, which may end anywhere after its start and up to the next point's
 * start. Without id: the latest point starting before t.
 */
export function endPoint(document, seconds, {id = null} = {}) {
  const t = checkTime(seconds);
  const points = sorted(document.points);
  if (id === null) {
    const before = points.filter(point => point.start_s < t);
    if (!before.length) throw Error('No point starts before this time');
    return setPointTimes(document, before[before.length - 1].id, {end_s: t});
  }
  const index = points.findIndex(point => point.id === id);
  if (index < 0) throw Error(`No point ${id}`);
  const point = points[index];
  const next = points[index + 1];
  if (t <= point.start_s) throw Error(`Point ${index + 1} starts at ${formatTime(point.start_s)}: its goal must come after that`);
  if (next && t > next.start_s) {
    throw Error(`Point ${index + 2} starts at ${formatTime(next.start_s)}: point ${index + 1}'s goal must come before that`);
  }
  return setPointTimes(document, id, {end_s: t});
}

/**
 * Sets a point's start and/or end. Setting the end makes it a marked end unless estimated is true.
 * Moving a start into another point's estimated end cuts that end back.
 */
export function setPointTimes(document, id, {start_s, end_s, estimated = false} = {}) {
  const current = document.points.find(point => point.id === id);
  if (!current) throw Error(`No point ${id}`);
  const start = start_s === undefined ? current.start_s : checkTime(start_s);
  let end = end_s === undefined ? current.end_s : end_s === null ? null : checkTime(end_s);
  const endEstimated = end_s === undefined ? Boolean(current.end_estimated) : end_s !== null && estimated;
  // A start moved past its own estimated end drops that end; fitEstimatedEnds finds the next one.
  if (end_s === undefined && endEstimated && end !== null && end <= start) end = null;
  if (end !== null && end <= start) throw Error('A point must end after it starts');
  if (start_s !== undefined) document = {...document, points: yieldEstimatedEnds(document.points, start, id)};
  for (const other of document.points) {
    if (other.id === id) continue;
    if (other.start_s === start) throw Error('A point already starts here');
    const otherEnd = other.end_s ?? other.start_s;
    const thisEnd = end ?? start;
    // An open point occupies only its start instant.
    if (start < otherEnd && other.start_s < thisEnd) {
      throw Error(`Overlaps point ${pointNumber(document, other.id)}`);
    }
  }
  return {
    ...document,
    points: sorted(document.points.map(point => point.id === id
      ? {...point, start_s: start, end_s: end, end_estimated: end_s === undefined ? Boolean(current.end_estimated) : endEstimated}
      : point)),
  };
}

/**
 * Fits every estimated end before the next pull: the next point's start or the next of `pulls`
 * (suggested pull times), whichever comes first. guess(start_s, nextPull_s) may place it earlier (the
 * end of play, from camera motion); without one, the end is the next pull. With no next pull, lastSeconds
 * (the video's end) stands in for it, and without that the point stays open.
 */
export function fitEstimatedEnds(document, pulls = [], guess = (start, next) => next, lastSeconds = null) {
  const points = sorted(document.points);
  let changed = false;
  const fitted = points.map((point, index) => {
    if (!point.end_estimated) return point;
    let next = Math.min(points[index + 1]?.start_s ?? Infinity, ...pulls.filter(t => t > point.start_s));
    if (!Number.isFinite(next) && lastSeconds > point.start_s) next = lastSeconds;
    const end = Number.isFinite(next)
      ? round3(Math.min(next, Math.max(point.start_s + 1, guess(point.start_s, next))))
      : null;
    if (end === point.end_s) return point;
    changed = true;
    return {...point, end_s: end};
  });
  return changed ? {...document, points: fitted} : document;
}

/**
 * What review mode plays: each point as [start, end) in time order. An open point runs to the next
 * point's start, or to the end of the video (duration_s).
 */
export function reviewSpans(document, duration_s) {
  const points = sorted(document.points);
  return points.map((point, index) => ({
    id: point.id,
    start_s: point.start_s,
    end_s: point.end_s ?? points[index + 1]?.start_s ?? duration_s,
  })).filter(span => span.end_s > span.start_s);
}

/** In review mode at t: null to keep playing, the next span's start to jump to, or 'end' after the last. */
export function reviewJump(spans, t) {
  if (spans.some(span => t >= span.start_s && t < span.end_s)) return null;
  return spans.find(span => span.start_s > t)?.start_s ?? 'end';
}

/**
 * Index of the latest of `times` (ascending) already reached at t, counting each as reached `lead`
 * seconds early; -1 before the first. Each one runs until the next is reached, with no gaps: which
 * suggestion or point you are at.
 */
export function latestReached(times, t, lead = 0) {
  let found = -1;
  times.forEach((time, index) => {
    if (time - lead <= t) found = index;
  });
  return found;
}

// ---- moments ----

const momentsOf = document => document.moments ?? [];

/** Records when a stats event happened (replacing any earlier time for it). */
export function setMoment(document, eventId, seconds) {
  if (typeof eventId !== 'string' || !eventId) throw Error('A moment needs a stats event id');
  const time_s = checkTime(seconds);
  const moments = momentsOf(document).filter(moment => moment.event_id !== eventId);
  moments.push({event_id: eventId, time_s});
  return {...document, moments: moments.sort((a, b) => a.time_s - b.time_s)};
}

export function clearMoment(document, eventId) {
  if (!momentsOf(document).some(moment => moment.event_id === eventId)) throw Error('That moment is not marked');
  return {...document, moments: momentsOf(document).filter(moment => moment.event_id !== eventId)};
}

/** event id → time_s */
export function momentTimes(document) {
  return new Map(momentsOf(document).map(moment => [moment.event_id, moment.time_s]));
}

/** A line's frames, checked and sorted; an older {time_s, players} line reads as one frame. */
function checkFrames(line) {
  const frames = Array.isArray(line?.frames) ? line.frames : line && 'players' in line ? [line] : [];
  const times = new Set();
  return frames.map(frame => {
    const time_s = checkTime(frame?.time_s);
    if (times.has(time_s)) throw Error(`Two frames at ${time_s} s`);
    times.add(time_s);
    const seen = new Set();
    const players = (frame?.players ?? []).map(player => {
      if (typeof player?.player_id !== 'string' || !player.player_id) throw Error('A placed player needs a player id');
      if (seen.has(player.player_id)) throw Error(`Player ${player.player_id} is placed twice at ${time_s} s`);
      seen.add(player.player_id);
      if (![player.u, player.v].every(x => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 2048)) {
        throw Error(`Invalid place for player ${player.player_id}`);
      }
      const at = {player_id: player.player_id, u: Math.round(player.u * 100) / 100, v: Math.round(player.v * 100) / 100};
      return player.guess ? {...at, guess: true} : at;
    });
    return {time_s, players};
  }).filter(frame => frame.players.length).sort((a, b) => a.time_s - b.time_s);
}

/** Where a point's players stood ({frames: [{time_s, players: [{player_id, u, v, guess?}]}]}), or null to forget it. */
export function setLine(document, id, line) {
  if (!document.points.some(point => point.id === id)) throw Error(`No point ${id}`);
  const frames = line === null ? [] : checkFrames(line);
  return {...document, points: document.points.map(point => {
    if (point.id !== id) return point;
    const {line: _, ...rest} = point;
    return frames.length ? {...rest, line: {frames}} : rest;
  })};
}

export function setNote(document, id, note) {
  if (!document.points.some(point => point.id === id)) throw Error(`No point ${id}`);
  return {...document, points: document.points.map(point => point.id === id ? {...point, note: String(note)} : point)};
}

export function deletePoint(document, id) {
  if (!document.points.some(point => point.id === id)) throw Error(`No point ${id}`);
  return {...document, points: document.points.filter(point => point.id !== id)};
}

export function setOffset(document, offsetSeconds, note = document.clock.note) {
  if (typeof offsetSeconds !== 'number' || !Number.isFinite(offsetSeconds)) throw Error('Invalid offset');
  return {...document, clock: {offset_s: round3(offsetSeconds), note: String(note)}};
}

export function pointNumber(document, id) {
  return sorted(document.points).findIndex(point => point.id === id) + 1;
}

// ---- which video a document belongs to ----

/**
 * Compare the video a document was marked on with the one open now.
 *   'match'     same name, and same size when both sizes are known
 *   'resized'   same name, different size (re-exported or a different cut)
 *   'different' different name
 *   'unknown'   the document names no video
 */
export function compareVideo(expected, actual) {
  if (!expected?.name) return 'unknown';
  if (!actual?.name || expected.name !== actual.name) return 'different';
  if (expected.size == null || actual.size == null || expected.size === actual.size) return 'match';
  return 'resized';
}

export function formatBytes(bytes) {
  if (bytes == null || !Number.isFinite(bytes)) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${unit ? value.toFixed(value < 10 ? 1 : 0) : value} ${units[unit]}`;
}

/** "game.mp4 (1.2 GB, 1:30:00)" */
export function describeVideo(video) {
  if (!video?.name) return 'an unnamed video';
  const details = [formatBytes(video.size), video.duration_s ? formatTime(video.duration_s) : ''].filter(Boolean);
  return details.length ? `${video.name} (${details.join(', ')})` : video.name;
}

// ---- time text ----

export function formatTime(seconds, {millis = false} = {}) {
  if (seconds === null || seconds === undefined) return '';
  const negative = seconds < 0;
  let rest = Math.abs(seconds);
  const hours = Math.floor(rest / 3600);
  rest -= hours * 3600;
  const minutes = Math.floor(rest / 60);
  rest -= minutes * 60;
  const secondsText = millis ? rest.toFixed(3).padStart(6, '0') : String(Math.floor(rest)).padStart(2, '0');
  const body = hours ? `${hours}:${String(minutes).padStart(2, '0')}:${secondsText}` : `${minutes}:${secondsText}`;
  return negative ? `-${body}` : body;
}

/** "1:02:03.5", "2:03", "123.5" → seconds. */
export function parseTime(text) {
  const trimmed = String(text).trim();
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(trimmed)) throw Error(`Invalid time ${JSON.stringify(text)}`);
  return trimmed.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

// ---- export / import ----

export function toExport(document, exportedAt = new Date().toISOString()) {
  const offset = document.clock.offset_s;
  return {
    format: FORMAT,
    version: VERSION,
    exportedAt,
    video: document.video,
    clock: {...document.clock, meaning: 'ref_s = video_s + offset_s'},
    points: sorted(document.points).map((point, index) => ({
      number: index + 1,
      id: point.id,
      start_s: point.start_s,
      end_s: point.end_s,
      duration_s: point.end_s === null ? null : round3(point.end_s - point.start_s),
      start_ref_s: round3(point.start_s + offset),
      end_ref_s: point.end_s === null ? null : round3(point.end_s + offset),
      end_estimated: Boolean(point.end_estimated && point.end_s !== null),
      note: point.note,
      line: point.line ?? null,
    })),
    moments: momentsOf(document).map(moment => ({...moment, time_ref_s: round3(moment.time_s + offset)})),
    teams: teamColors(document),
    panorama: document.panorama ?? null,
    field: document.field ?? null,
  };
}

/** Accepts an export (or a saved document) and rebuilds a document through the checked setters. */
export function fromExport(data) {
  if (!data || data.format !== FORMAT || data.version !== VERSION) throw Error('Not a player-detector points v1 file');
  let document = createDocument({video: data.video, offsetSeconds: data.clock?.offset_s ?? 0, clockNote: data.clock?.note ?? ''});
  for (const point of data.points ?? []) {
    document = startPoint(document, point.start_s, {estimateEnd: Boolean(point.end_estimated)});
    const id = `p${document.nextId - 1}`;
    if (point.end_s !== null && point.end_s !== undefined) {
      document = setPointTimes(document, id, {end_s: point.end_s, estimated: Boolean(point.end_estimated)});
    }
    if (point.note) document = setNote(document, id, point.note);
    if (point.line) document = setLine(document, id, point.line);
  }
  for (const moment of data.moments ?? []) document = setMoment(document, moment.event_id, moment.time_s);
  for (const side of SIDES) {
    const team = data.teams?.[side];
    if (team?.color) document = setTeamColor(document, side, team.color, team.from === 'stats' ? 'stats' : 'you');
  }
  if (data.panorama) document = setPanorama(document, data.panorama);
  if (data.field) document = setField(document, data.field);
  return document;
}
