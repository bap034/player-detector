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
  };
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

/** Start a point at t (the pull). Refused inside a closed point. */
export function startPoint(document, seconds) {
  const t = checkTime(seconds);
  if (document.points.some(point => point.start_s === t)) throw Error('A point already starts here');
  const inside = pointAt(document, t);
  if (inside && inside.end_s !== null) throw Error(`Inside point ${pointNumber(document, inside.id)}`);
  // Starting inside an OPEN point leaves that point open: its end was not marked yet, and inventing
  // one would be a guess.
  const point = {id: `p${document.nextId}`, start_s: t, end_s: null, note: ''};
  return {...document, nextId: document.nextId + 1, points: sorted([...document.points, point])};
}

/**
 * End the latest point starting before t at t (the goal). Moving an end EARLIER is allowed; a point
 * that already ended before t is refused, since a later goal with no pull in between almost always
 * means a missed pull. Use setPointTimes to move an end later on purpose.
 */
export function endPoint(document, seconds) {
  const t = checkTime(seconds);
  const before = sorted(document.points).filter(point => point.start_s < t);
  if (!before.length) throw Error('No point starts before this time');
  const point = before[before.length - 1];
  if (point.end_s !== null && point.end_s < t) {
    throw Error(`Point ${pointNumber(document, point.id)} already ended at ${formatTime(point.end_s)}; mark the pull first`);
  }
  return setPointTimes(document, point.id, {end_s: t});
}

export function setPointTimes(document, id, {start_s, end_s} = {}) {
  const current = document.points.find(point => point.id === id);
  if (!current) throw Error(`No point ${id}`);
  const start = start_s === undefined ? current.start_s : checkTime(start_s);
  const end = end_s === undefined ? current.end_s : end_s === null ? null : checkTime(end_s);
  if (end !== null && end <= start) throw Error('A point must end after it starts');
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
    points: sorted(document.points.map(point => point.id === id ? {...point, start_s: start, end_s: end} : point)),
  };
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
      note: point.note,
    })),
  };
}

function csvField(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(document) {
  const rows = [['number', 'start', 'end', 'start_s', 'end_s', 'duration_s', 'start_ref_s', 'end_ref_s', 'note']];
  for (const point of toExport(document, '').points) {
    rows.push([point.number, formatTime(point.start_s), formatTime(point.end_s), point.start_s, point.end_s,
      point.duration_s, point.start_ref_s, point.end_ref_s, point.note]);
  }
  return rows.map(row => row.map(csvField).join(',')).join('\n') + '\n';
}

/** Accepts an export (or a saved document) and rebuilds a document through the checked setters. */
export function fromExport(data) {
  if (!data || data.format !== FORMAT || data.version !== VERSION) throw Error('Not a player-detector points v1 file');
  let document = createDocument({video: data.video, offsetSeconds: data.clock?.offset_s ?? 0, clockNote: data.clock?.note ?? ''});
  for (const point of data.points ?? []) {
    document = startPoint(document, point.start_s);
    const id = `p${document.nextId - 1}`;
    if (point.end_s !== null && point.end_s !== undefined) document = setPointTimes(document, id, {end_s: point.end_s});
    if (point.note) document = setNote(document, id, point.note);
  }
  return document;
}
