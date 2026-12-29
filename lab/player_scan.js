// Looks over a whole game's panorama for where everyone stands (point_finder.js makes points of it): a look every few
// seconds, then closer ones around each pull and goal. Frames are read in place and never leave this computer; only how
// many people stood where is kept.
//
// The player finder takes a fifth of a second a look, so LANES of them work side by side, each a worker with a video
// of its own to read from: with three, about twice as fast as one.
import * as F from '../src/field_calibration.js';
import {onField, searchAreas} from '../src/line_placement.js';
import {STEP, countLook, fineTimes} from './point_finder.js';

const LANES = 3;

/** A video of its own over the file, and a worker that finds people in its frames. */
async function openLane(url, fail) {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  const worker = new Worker(Object.assign(new URL('./player_scan_worker.js', import.meta.url), {search: new URL(import.meta.url).search}), {type: 'module'});
  const close = () => {
    worker.terminate();
    video.removeAttribute('src');
    video.load();
  };
  let ready, waiting = null;
  const loaded = new Promise(resolve => { ready = resolve; });
  worker.onmessage = ({data}) => {
    if (data.type === 'ready') ready(data.backend);
    else if (data.type === 'found') waiting?.(data.boxes);
    else fail(Error(data.message));
  };
  worker.onerror = event => {
    event.preventDefault?.();
    fail(Error(event.message || 'the player finder could not start in this browser'));
  };
  const opened = new Promise(resolve => { video.onloadeddata = resolve; });
  video.onerror = () => fail(Error('the panorama can\'t be played in this browser'));
  video.src = url;
  return {
    close, opened, loaded, video,
    /** The people at a time, as boxes in the panorama's own pixels. */
    async look(t, areas) {
      if (Math.abs(video.currentTime - t) > 1e-4) {
        await new Promise(resolve => {
          video.onseeked = resolve;
          video.currentTime = t;
        });
      }
      const bitmap = await createImageBitmap(video);
      return new Promise(resolve => {
        waiting = resolve;
        worker.postMessage({id: t, bitmap, areas}, [bitmap]);
      });
    },
  };
}

/**
 * scanPlayers(file, {fit, size, onProgress, signal}) → Promise<{looks, fine, duration_s, wall_s, backend}>, looks and
 * fine as point_finder.js takes them. onProgress(fraction, {secondsLeft, closer, backend}): closer once it's on the
 * looks around pulls and goals.
 */
export async function scanPlayers(file, {fit, size, onProgress = () => {}, signal} = {}) {
  const started = performance.now();
  const url = URL.createObjectURL(file);
  const lanes = [];
  let stop;
  const stopped = new Promise((_, reject) => { stop = reject; });
  stopped.catch(() => {});
  const cancel = () => stop(new DOMException('Scan cancelled', 'AbortError'));
  signal?.addEventListener('abort', cancel);
  if (signal?.aborted) cancel();
  let over = false;
  const work = async () => {
    for (let i = 0; i < LANES; i++) lanes.push(await openLane(url, stop));
    await Promise.all(lanes.map(lane => lane.opened));
    const [backend] = await Promise.all(lanes.map(lane => lane.loaded));
    const {video} = lanes[0], k = video.videoWidth / F.PANORAMA;
    const areas = searchAreas(fit, size).map(a => ({x: a.x * k, y: a.y * k, w: a.w * k, h: a.h * k, lens: a.lens}));
    const begun = performance.now();
    let done = 0;
    /** Looks at every time, shared out between the lanes. left: about how many more looks come after these. */
    const lookAll = async (times, left, closer) => {
      const looks = [];
      let next = 0;
      await Promise.all(lanes.map(async lane => {
        while (next < times.length && !over) {
          const t = times[next++];
          const boxes = (await lane.look(t, areas)).map(b => ({...b, x: b.x / k, y: b.y / k, w: b.w / k, h: b.h / k}));
          const people = onField(boxes, fit, size).map(p => ({x: p.x, y: p.y, score: p.box.score}));
          looks.push([t, ...countLook(people, size)]);
          done++;
          const remaining = times.length - looks.length + left;
          const rate = (performance.now() - begun) / 1000 / done;
          onProgress(done / (done + remaining), {secondsLeft: done < 10 ? null : rate * remaining, closer, backend});
        }
      }));
      return looks.sort((a, b) => a[0] - b[0]);
    };
    const duration = video.duration;
    const times = Array.from({length: Math.floor(Math.max(0, duration - 0.1) / STEP) + 1}, (_, i) => i * STEP);
    const looks = await lookAll(times, Math.round(times.length * 0.2), false);
    const fine = await lookAll(fineTimes(looks).filter(t => t < duration - 0.1), 0, true);
    return {looks, fine, duration_s: duration, wall_s: (performance.now() - started) / 1000, backend};
  };
  try {
    return await Promise.race([work(), stopped]);
  } finally {
    over = true;
    signal?.removeEventListener('abort', cancel);
    lanes.forEach(lane => lane.close());
    URL.revokeObjectURL(url);
  }
}
