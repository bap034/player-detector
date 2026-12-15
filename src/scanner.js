// Scans a video for camera pan by playing it fast in its own muted <video> element and sampling each
// decoded frame. The tab must stay visible: browsers suspend media in hidden tabs.
//
// Browsers differ in how many frames they hand back at high playback rates, and frames too far apart
// (in video time) cannot measure a pan. So the scan watches the gap between the frames it gets and,
// when the gap is too wide, slows down and rewinds over the stretch it could not measure.
import {THUMB_WIDTH, THUMB_HEIGHT, toGray, createPanAccumulator} from './pull_detector.js';

export const START_RATE = 16;
const RATES = [16, 8, 4, 2, 1];
const TARGET_GAP_SECONDS = 0.35;   // wider than this, slow down
const GAP_WINDOW = 4;              // frames to judge the gap over
const HOPELESS_GAP_SECONDS = 2;    // one gap this wide is enough to slow down at once
const RETRY_COVERAGE = 0.8;        // a fast scan measuring less than this is redone at 1x

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** The fastest standard rate expected to bring the frame gap under target. */
export function slowerRate(rate, medianGap) {
  const wanted = rate * (TARGET_GAP_SECONDS * 0.7) / medianGap;
  return RATES.find(candidate => candidate < rate && candidate <= wanted) ?? (rate > 1 ? 1 : null);
}

/**
 * Estimates time left from how fast the scan has actually been moving through the video lately, not
 * from the playback rate: decoding can lag the rate, and slow-downs and rewinds change it.
 */
export function createPaceTracker({windowSeconds = 6} = {}) {
  let samples = [];   // {wall, time}: wall-clock seconds, video seconds
  return {
    record(wall, time) {
      // A jump backward (a rewind or a retry) starts a new measurement.
      if (samples.length && time < samples.at(-1).time) samples = [];
      samples.push({wall, time});
      while (samples.length > 2 && wall - samples[1].wall >= windowSeconds) samples.shift();
    },
    /** Seconds left to reach `end` in video time, or null while there is too little to go on. */
    secondsLeft(end) {
      if (samples.length < 2) return null;
      const first = samples[0];
      const last = samples.at(-1);
      const wall = last.wall - first.wall;
      if (wall < 2) return null;
      const speed = (last.time - first.time) / wall;   // video seconds per wall second
      return speed > 0 ? Math.max(0, end - last.time) / speed : null;
    },
  };
}

/**
 * scanVideo(url, {preview, onProgress, signal, startRate}) →
 *   Promise<{pan, duration_s, frames, rate, measured, skipped, coverage}>
 *   preview: an element to show the scanning video in (it must be on screen for frames to decode)
 *   onProgress(fraction, seconds, {paused, rate, slowed, retrying, coverage, secondsLeft})
 *     slowed: the scan dropped below startRate because frames came too sparsely
 *     retrying: going over the whole video again at 1x after measuring too little
 *     coverage: share of the seconds scanned so far that could be measured (null early on)
 *     secondsLeft: estimated wall-clock seconds to finish, or null
 *   signal: an AbortSignal to cancel
 *   startRate: playback speed to scan at
 *   adaptive: slow down and retry when frames come too sparsely (true), or hold startRate (false)
 */
export function scanVideo(url, {preview, onProgress = () => {}, signal, startRate = START_RATE, adaptive = true} = {}) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = url;
    preview.replaceChildren(video);

    const canvas = document.createElement('canvas');
    canvas.width = THUMB_WIDTH;
    canvas.height = THUMB_HEIGHT;
    const context = canvas.getContext('2d', {willReadFrequently: true});
    const accumulator = createPanAccumulator();
    let rate = startRate;
    let frames = 0;
    let finished = false;
    let lastProgress = 0;
    let lastTime = null;
    let recent = [];   // recent frame gaps in video seconds, with the time of each frame
    let furthest = 0;
    let retried = false;
    const pace = createPaceTracker();

    const report = (time, extra = {}) => {
      furthest = Math.max(furthest, time);
      const duration = video.duration;
      const coverage = furthest >= 20 ? accumulator.stats(furthest).coverage : null;
      onProgress(time / duration, time, {
        rate,
        adaptive,
        slowed: rate < startRate,
        retrying: retried,
        coverage,
        secondsLeft: pace.secondsLeft(duration),
        ...extra,
      });
    };

    const adapt = time => {
      if (lastTime !== null && time > lastTime) recent.push({gap: time - lastTime, time});
      lastTime = time;
      const lastGap = recent.at(-1)?.gap ?? 0;
      if (recent.length < GAP_WINDOW && lastGap < HOPELESS_GAP_SECONDS) return;
      const gap = recent.length < GAP_WINDOW ? lastGap : median(recent.map(entry => entry.gap));
      const windowStart = recent[0].time - recent[0].gap;
      recent = recent.slice(-GAP_WINDOW);
      if (gap <= TARGET_GAP_SECONDS || !adaptive) return;
      const next = slowerRate(rate, gap);
      if (next === null) return;   // already at 1x: take what the browser gives
      rate = next;
      video.playbackRate = rate;
      recent = [];
      lastTime = null;
      // Go back over the stretch that came in too sparsely to measure.
      video.currentTime = Math.max(0, windowStart);
    };

    const sample = time => {
      context.drawImage(video, 0, 0, THUMB_WIDTH, THUMB_HEIGHT);
      const rgba = context.getImageData(0, 0, THUMB_WIDTH, THUMB_HEIGHT).data;
      accumulator.add(toGray(rgba, THUMB_WIDTH * THUMB_HEIGHT), time);
      frames++;
      adapt(time);
      const now = performance.now();
      pace.record(now / 1000, time);
      if (now - lastProgress > 250) {
        lastProgress = now;
        report(time);
      }
    };

    const cleanUp = () => {
      finished = true;
      document.removeEventListener('visibilitychange', onVisibility);
      video.pause();
      video.removeAttribute('src');
      video.load();
      preview.replaceChildren();
    };

    const finish = () => {
      if (finished) return;
      const duration = video.duration;
      // Too few frames came back to measure at speed: go over it once more at normal speed.
      if (adaptive && !retried && rate > 1 && accumulator.stats(duration).coverage < RETRY_COVERAGE) {
        retried = true;
        rate = 1;
        video.playbackRate = 1;
        recent = [];
        lastTime = null;
        video.currentTime = 0;
        video.play().catch(fail);
        report(0);
        return;
      }
      cleanUp();
      resolve({pan: accumulator.series(duration), duration_s: duration, frames, rate, ...accumulator.stats(duration)});
    };

    const fail = problem => {
      if (finished) return;
      cleanUp();
      reject(problem);
    };

    // A hidden tab suspends playback; say so rather than appearing stuck.
    const onVisibility = () => {
      if (finished) return;
      if (document.visibilityState === 'hidden') report(video.currentTime, {paused: true, secondsLeft: null});
      else if (video.paused) video.play().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisibility);

    signal?.addEventListener('abort', () => fail(new DOMException('Scan cancelled', 'AbortError')));

    // requestVideoFrameCallback gives every presented frame with its exact media time. Without it
    // (older browsers), timeupdate gives about 4 samples a second of playback, so start slower.
    const hasFrameCallback = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
    if (!hasFrameCallback) rate = Math.min(rate, 1);
    const onFrame = (_now, metadata) => {
      if (finished) return;
      sample(metadata.mediaTime);
      video.requestVideoFrameCallback(onFrame);
    };

    video.addEventListener('loadedmetadata', async () => {
      if (hasFrameCallback) video.requestVideoFrameCallback(onFrame);
      else video.addEventListener('timeupdate', () => !finished && sample(video.currentTime));
      video.playbackRate = rate;
      try {
        await video.play();
      } catch (problem) {
        fail(problem);
      }
    }, {once: true});
    video.addEventListener('ended', finish);
    video.addEventListener('error', () => fail(new Error('This browser cannot decode the video for scanning')), {once: true});
  });
}
