// Scans a video for camera pan by playing it fast in its own muted <video> element and sampling each
// decoded frame. The tab must stay visible: browsers suspend media in hidden tabs.
//
// Browsers differ in how many frames they hand back at high playback rates, and frames too far apart
// (in video time) cannot measure a pan. The rate controller watches the frames that come back and moves
// the speed down (going back over what it missed) or up again; see rate_control.js. Whatever still could
// not be measured at the end (a hiccup when playback starts, a stall) is gone back over at 1x.
import {THUMB_WIDTH, THUMB_HEIGHT, toGray, createPanAccumulator} from './pull_detector.js';
import {RATES, createRateController} from './rate_control.js';

export const START_RATE = RATES[0];
const FILL_RATE = 1;   // speed for going back over what could not be measured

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
 *   Promise<{pan, duration_s, frames, rate, rates, gaps, filled_s, measured, skipped, coverage}>
 *     rates: the speeds the main pass used, in order (e.g. [16, 8, 16])
 *     gaps: median frame gap in video seconds at each speed used, e.g. {16: 0.13}
 *     filled_s: seconds of video gone back over at 1x afterwards because they could not be measured
 *   preview: an element to show the scanning video in (it must be on screen for frames to decode)
 *   onProgress(fraction, seconds, {paused, rate, rates, slowed, filling, coverage, secondsLeft})
 *     rates: the speeds used so far, in order (e.g. [16, 8, 16])
 *     slowed: the scan is below startRate because frames came too sparsely
 *     filling: {done, total} seconds, while going back over what could not be measured; else null
 *     coverage: share of the seconds scanned so far that could be measured (null early on)
 *     secondsLeft: estimated wall-clock seconds to finish, or null
 *   signal: an AbortSignal to cancel
 *   startRate: playback speed to scan at
 *   adaptive: adjust the speed and go back over what was missed (true), or hold startRate (false)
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
    const control = createRateController({startRate, adaptive});
    const wallNow = () => performance.now() / 1000;
    let frames = 0;
    let finished = false;
    let lastProgress = 0;
    let furthest = 0;
    let filling = null;   // going back over holes: {holes, index, total, done, arrived, rates}
    const pace = createPaceTracker();

    const report = (time, extra = {}) => {
      furthest = Math.max(furthest, time);
      const duration = video.duration;
      const coverage = furthest >= 20 ? accumulator.stats(furthest).coverage : null;
      const fill = filling && {done: fillDone(time), total: filling.total};
      onProgress(fill ? fill.done / fill.total : time / duration, time, {
        rate: control.rate,
        rates: filling ? filling.rates : control.summary().rates,
        adaptive,
        slowed: control.rate < startRate,
        filling: fill,
        coverage,
        // While filling, at 1x: what is left, plus about a second to seek to each remaining hole.
        secondsLeft: fill ? fill.total - fill.done + (filling.holes.length - filling.index) : pace.secondsLeft(duration),
        ...extra,
      });
    };

    /** Seconds of the holes gone back over so far. */
    const fillDone = time => {
      const [start, end] = filling.holes[filling.index] ?? [0, 0];
      return filling.done + (filling.arrived ? Math.min(Math.max(time - start, 0), end - start) : 0);
    };

    const goToHole = () => {
      const [start] = filling.holes[filling.index];
      const from = Math.max(0, start - 1);   // a second early, so the hole's first second has a frame to compare to
      filling.arrived = false;
      control.restart(wallNow(), from);
      video.currentTime = from;
      if (video.paused) video.play().catch(fail);
    };

    /** While filling: move on when the current hole is done. Returns true when the last one is. */
    const advanceFill = time => {
      const [start, end] = filling.holes[filling.index];
      // Frames from before the seek can still arrive: wait for one inside the hole's stretch.
      if (!filling.arrived) {
        filling.arrived = time >= start - 1.5 && time < end;
        return false;
      }
      if (time < end) return false;
      filling.done += end - start;
      filling.index++;
      if (filling.index >= filling.holes.length) return true;
      goToHole();
      return false;
    };

    const adapt = time => {
      const change = control.frame(time, wallNow());
      if (!change) return;
      video.playbackRate = change.rate;
      // Slowing down goes back over the stretch that came in too sparsely to measure.
      if (change.rewindTo !== null) video.currentTime = change.rewindTo;
    };

    const sample = time => {
      context.drawImage(video, 0, 0, THUMB_WIDTH, THUMB_HEIGHT);
      const rgba = context.getImageData(0, 0, THUMB_WIDTH, THUMB_HEIGHT).data;
      accumulator.add(toGray(rgba, THUMB_WIDTH * THUMB_HEIGHT), time);
      frames++;
      adapt(time);
      if (filling && advanceFill(time)) return done();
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

    const done = () => {
      if (finished) return;
      const duration = video.duration;
      const summary = control.summary();
      cleanUp();
      resolve({pan: accumulator.series(duration), duration_s: duration, frames,
        rate: filling ? filling.rates.at(-1) : control.rate,
        rates: filling ? filling.rates : summary.rates,
        gaps: summary.gaps,
        filled_s: filling ? filling.total : 0,
        ...accumulator.stats(duration)});
    };

    // The end of the video: go back over whatever could not be measured, once, at normal speed.
    const finish = () => {
      if (finished) return;
      if (filling) return done();   // the last hole ran to the end of the video
      const holes = adaptive ? accumulator.holes(video.duration) : [];
      if (!holes.length) return done();
      filling = {holes, index: 0, done: 0, arrived: false, rates: control.summary().rates,
        total: holes.reduce((sum, [start, end]) => sum + end - start, 0)};
      control.force(FILL_RATE, wallNow(), Math.max(0, holes[0][0] - 1));
      video.playbackRate = FILL_RATE;
      goToHole();
      report(holes[0][0]);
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
      else if (video.paused) {
        control.restart(wallNow(), video.currentTime);   // playback is uneven again for a moment
        video.play().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    signal?.addEventListener('abort', () => fail(new DOMException('Scan cancelled', 'AbortError')));

    // requestVideoFrameCallback gives every presented frame with its exact media time. Without it
    // (older browsers), timeupdate gives about 4 samples a second of playback, so start slower.
    const hasFrameCallback = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
    if (!hasFrameCallback) control.force(1, 0, 0);
    const onFrame = (_now, metadata) => {
      if (finished) return;
      sample(metadata.mediaTime);
      video.requestVideoFrameCallback(onFrame);
    };

    video.addEventListener('loadedmetadata', async () => {
      if (hasFrameCallback) video.requestVideoFrameCallback(onFrame);
      else video.addEventListener('timeupdate', () => !finished && sample(video.currentTime));
      video.playbackRate = control.rate;
      try {
        await video.play();
        control.restart(wallNow(), video.currentTime);
      } catch (problem) {
        fail(problem);
      }
    }, {once: true});
    video.addEventListener('ended', finish);
    video.addEventListener('error', () => fail(new Error('This browser cannot decode the video for scanning')), {once: true});
  });
}
