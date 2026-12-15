// Scans a video for camera pan by playing it fast in its own muted <video> element and sampling each
// decoded frame. The tab must stay visible: browsers suspend media in hidden tabs.
import {THUMB_WIDTH, THUMB_HEIGHT, toGray, createPanAccumulator} from './pull_detector.js';

const SCAN_RATE = 16;   // playback speed while scanning

/**
 * scanVideo(url, {preview, onProgress, signal}) → Promise<{pan, duration_s, frames, rate}>
 *   preview: an element to show the scanning video in (it must be on screen for frames to decode)
 *   onProgress(fraction, seconds)
 *   signal: an AbortSignal to cancel
 */
export function scanVideo(url, {preview, onProgress = () => {}, signal} = {}) {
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
    let frames = 0;
    let finished = false;
    let lastProgress = 0;

    const sample = time => {
      context.drawImage(video, 0, 0, THUMB_WIDTH, THUMB_HEIGHT);
      const rgba = context.getImageData(0, 0, THUMB_WIDTH, THUMB_HEIGHT).data;
      accumulator.add(toGray(rgba, THUMB_WIDTH * THUMB_HEIGHT), time);
      frames++;
      const now = performance.now();
      if (now - lastProgress > 250) {
        lastProgress = now;
        onProgress(time / video.duration, time);
      }
    };

    const cleanUp = () => {
      finished = true;
      video.pause();
      video.removeAttribute('src');
      video.load();
      preview.replaceChildren();
    };

    const finish = () => {
      if (finished) return;
      const duration = video.duration;
      cleanUp();
      resolve({pan: accumulator.series(duration), duration_s: duration, frames, rate: SCAN_RATE});
    };

    const fail = problem => {
      if (finished) return;
      cleanUp();
      reject(problem);
    };

    signal?.addEventListener('abort', () => fail(new DOMException('Scan cancelled', 'AbortError')));

    // requestVideoFrameCallback gives every decoded frame with its exact media time. Without it
    // (older browsers), timeupdate gives about 4 samples a second of playback: coarser, still usable.
    const hasFrameCallback = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
    const onFrame = (_now, metadata) => {
      if (finished) return;
      sample(metadata.mediaTime);
      video.requestVideoFrameCallback(onFrame);
    };

    video.addEventListener('loadedmetadata', async () => {
      if (hasFrameCallback) video.requestVideoFrameCallback(onFrame);
      else video.addEventListener('timeupdate', () => !finished && sample(video.currentTime));
      video.playbackRate = SCAN_RATE;
      try {
        await video.play();
      } catch (problem) {
        fail(problem);
      }
    }, {once: true});
    video.addEventListener('ended', finish, {once: true});
    video.addEventListener('error', () => fail(new Error('This browser cannot decode the video for scanning')), {once: true});

    // A hidden tab suspends playback; say so rather than appearing stuck.
    const onVisibility = () => {
      if (document.visibilityState === 'hidden' && !finished) onProgress(video.currentTime / video.duration, video.currentTime, {paused: true});
      else if (!finished && video.paused) video.play().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisibility);
    const detach = () => document.removeEventListener('visibilitychange', onVisibility);
    video.addEventListener('emptied', detach, {once: true});
  });
}
