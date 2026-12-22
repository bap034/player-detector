// Where a point really ended: the tracking stops there (after a goal both teams walk on, and following seven
// players through that crowd is only noise), and the points file can take the new end. Pure, no DOM.

const SAME = 0.01;   // seconds: a recording's point and the file's are the same one if they start together
const round3 = seconds => Math.round(seconds * 1000) / 1000;

/** When a recording's point ends (seconds on the video's clock), or null if that isn't known. */
export const endOf = rec => rec.point?.end_s ?? null;

/** Whether a moment is after the point's end. */
export const isAfter = (rec, t) => endOf(rec) != null && t > endOf(rec) + 1e-6;

/** The recording up to its point's end: later looks and marks left out (they stay in the recording itself). */
export function upToEnd(rec) {
  if (endOf(rec) == null) return rec;
  return {...rec, looks: rec.looks.filter(look => !isAfter(rec, look.t)),
    frames: rec.frames?.filter((frame, i) => i === 0 || !isAfter(rec, frame.time_s))};
}

/** The recording with its point ending at t (marked by the user), or at its last look again (null). */
export function endAt(rec, t) {
  const start = rec.frames?.[0]?.time_s ?? rec.looks[0].t;
  if (t != null && t < start + 1) throw Error('The point has to last at least a second');
  const point = {start_s: rec.looks[0].t, ...rec.point, end_s: round3(t ?? rec.looks.at(-1).t), end_marked: true};
  if (t == null) delete point.end_marked;
  return {...rec, point};
}

/** The point of a points file (or document) that starts when this recording's does, or null. */
export const pointOf = (points, rec) => rec?.point?.start_s == null ? null
  : (points ?? []).find(point => Math.abs(point.start_s - rec.point.start_s) < SAME) ?? null;

/**
 * A points file's data with the end of the point starting at start_s moved to end_s, as an end the user marked
 * (not an estimate). Everything else in the file stays as it was.
 */
export function withEnd(data, start_s, end_s, exportedAt = new Date().toISOString()) {
  const point = data.points.find(p => Math.abs(p.start_s - start_s) < SAME);
  if (!point) throw Error('That point isn\'t in the points file');
  if (end_s <= point.start_s) throw Error('A point must end after it starts');
  const next = data.points.filter(p => p.start_s > point.start_s).sort((a, b) => a.start_s - b.start_s)[0];
  if (next && end_s > next.start_s) throw Error('The next point starts before that');
  const end = round3(end_s);
  return {...data, exportedAt, points: data.points.map(p => p !== point ? p : {...p, end_s: end, end_estimated: false,
    ...('duration_s' in p && {duration_s: round3(end - p.start_s)}),
    ...('end_ref_s' in p && {end_ref_s: round3(end + (data.clock?.offset_s ?? 0))})})};
}
