// Which clips to cut, what to call them, and the manifest that goes with them. Pure: no DOM, no video.
//
// A point clip runs from a little before the pull to a little after its end. A moment clip runs from a few
// seconds before the moment (to see the throw that led to a catch) to a moment after it. The manifest
// (clips.json) lists every clip with its times and, for moments, the stats event id, so another tool (such
// as the stats website) can show each stat with its clip.

import {pointAt, formatTime} from './points_model.js';

export const MANIFEST_FORMAT = 'player-detector/clips';
export const MANIFEST_VERSION = 1;
export const PADDING = {point: {before: 2, after: 3}, moment: {before: 5, after: 2}};

const round3 = seconds => Math.round(seconds * 1000) / 1000;
const two = number => String(number).padStart(2, '0');

/** "robyn-fennig-sean-treacy-goal" (ASCII, at most `length` characters, cut at a word). */
export function slug(text, length = 60) {
  return String(text).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(new RegExp(`^(.{0,${length}})(-.*)?$`), '$1').slice(0, length);
}

/**
 * The clips for a document.
 *   points / moments: which kinds to include; onlyPointId: just that point's clips.
 *   padding: seconds before and after ({point: {before, after}, moment: {before, after}}).
 *   duration_s: the video's length (clips stop there). describe(eventId): {kind, text} for a moment, or null.
 * Returns {clips: [{key, file, kind, point, start_s, end_s, moment_s?, event_id?, describe?}], skipped: [reasons]}.
 * key ('point:<point id>' or 'moment:<event id>') stays the same as marks change, for remembering choices.
 */
export function planClips(document, {points = true, moments = true, onlyPointId = null, padding = PADDING,
  duration_s = Infinity, describe = () => null} = {}) {
  const sorted = document.points.slice().sort((a, b) => a.start_s - b.start_s);
  const numberOf = point => sorted.indexOf(point) + 1;
  const clamp = (from, to) => ({start_s: round3(Math.max(0, from)), end_s: round3(Math.min(duration_s, to))});
  const clips = [];
  const skipped = [];
  if (points) {
    for (const point of sorted) {
      if (onlyPointId && point.id !== onlyPointId) continue;
      if (point.end_s === null) {
        skipped.push(`point ${numberOf(point)} has no end yet`);
        continue;
      }
      clips.push({key: `point:${point.id}`, file: `p${two(numberOf(point))}.mp4`, kind: 'point', point: numberOf(point),
        ...clamp(point.start_s - padding.point.before, point.end_s + padding.point.after)});
    }
  }
  if (moments) {
    const perPoint = new Map();
    for (const moment of (document.moments ?? []).slice().sort((a, b) => a.time_s - b.time_s)) {
      const point = pointAt(document, moment.time_s) ?? nearestBefore(sorted, moment.time_s);
      if (onlyPointId && point?.id !== onlyPointId) continue;
      const number = point ? numberOf(point) : null;
      const index = (perPoint.get(number) ?? 0) + 1;
      perPoint.set(number, index);
      const about = describe(moment.event_id);
      // A moment between points is named by its time instead of its place in a point.
      const name = [number ? `p${two(number)}-m${two(index)}` : `at-${formatTime(moment.time_s).replace(/:/g, 'm')}s`,
        about ? slug(`${about.kind} ${about.text}`) : ''].filter(Boolean).join('-');
      clips.push({key: `moment:${moment.event_id}`, file: `${name}.mp4`, kind: 'moment', point: number, moment_s: moment.time_s, event_id: moment.event_id,
        ...(about && {describe: about}),
        ...clamp(moment.time_s - padding.moment.before, moment.time_s + padding.moment.after)});
    }
  }
  const valid = clips.filter(clip => {
    if (clip.end_s > clip.start_s) return true;
    skipped.push(`${clip.file} would be empty`);
    return false;
  });
  return {clips: uniqueNames(valid), skipped};
}

/** A moment just after its point's end (within the few seconds marking allows) belongs to that point. */
function nearestBefore(sorted, seconds) {
  return sorted.filter(point => point.start_s <= seconds && point.end_s !== null && seconds - point.end_s <= 5).at(-1) ?? null;
}

function uniqueNames(clips) {
  const used = new Map();
  return clips.map(clip => {
    const count = used.get(clip.file) ?? 0;
    used.set(clip.file, count + 1);
    return count ? {...clip, file: clip.file.replace(/\.mp4$/, `-${count + 1}.mp4`)} : clip;
  });
}

/**
 * clips.json: the clips with times on the video's clock and the reference clock (see points_model), and
 * for moments the stats event id. stats: extra details for moments, by event id (only when the stats are
 * loaded), and statsGame: its description.
 */
export function manifest(document, clips, {video = document.video, statsGame = null, exportedAt = new Date().toISOString()} = {}) {
  const offset = document.clock.offset_s;
  return {
    format: MANIFEST_FORMAT,
    version: MANIFEST_VERSION,
    exportedAt,
    video,
    clock: {...document.clock, meaning: 'ref_s = video_s + offset_s; a clip file starts at its start_s'},
    stats: statsGame,
    clips: clips.map(clip => ({
      file: clip.file,
      kind: clip.kind,
      point: clip.point,
      start_s: clip.start_s,
      end_s: clip.end_s,
      start_ref_s: round3(clip.start_s + offset),
      end_ref_s: round3(clip.end_s + offset),
      ...(clip.kind === 'moment' && {
        event_id: clip.event_id,
        moment_s: clip.moment_s,
        moment_ref_s: round3(clip.moment_s + offset),
        moment_in_clip_s: round3(clip.moment_s - clip.start_s),
        stats: clip.describe ?? null,
      }),
    })),
  };
}
