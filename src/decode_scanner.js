// Scans a video for camera pan by decoding its frames in a worker (see decode_scan_worker.js). Nothing
// plays, so there is no speed cap, and it keeps going while the tab is hidden (Chrome at full speed;
// Safari slows hidden tabs down but continues).
//
// When this browser or file can't be decoded this way, it rejects with DecodeUnsupported, and the caller
// falls back to the playback scan (scanner.js).
import {createPaceTracker} from './scanner.js';

export class DecodeUnsupported extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'DecodeUnsupported';
  }
}

/**
 * decodeScan(file, {onProgress, signal}) →
 *   Promise<{pan, duration_s, frames, analyzed, wall_s, restarts, measured, skipped, coverage, engine: 'decode'}>
 *     restarts: why the decoder had to be started again, if the browser stopped it (Safari can, in a
 *     background tab); the scan picks up where it was each time
 *   onProgress(fraction, seconds, {speed, secondsLeft}): speed is video seconds per wall second lately
 */
export function decodeScan(file, {onProgress = () => {}, signal} = {}) {
  return new Promise((resolve, reject) => {
    if (typeof Worker !== 'function' || !('VideoDecoder' in globalThis)) {
      reject(new DecodeUnsupported('this browser cannot decode video frames directly (no WebCodecs)'));
      return;
    }
    // Same version as this module, so the worker and its imports never mix cached and new files.
    const url = new URL('./decode_scan_worker.js', import.meta.url);
    url.search = new URL(import.meta.url).search;
    const worker = new Worker(url, {type: 'module'});
    const pace = createPaceTracker();
    let started = false;
    let settled = false;

    const end = (outcome, value) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      outcome(value);
    };

    signal?.addEventListener('abort', () => end(reject, new DOMException('Scan cancelled', 'AbortError')));
    worker.onerror = event => {
      event.preventDefault?.();
      end(reject, new DecodeUnsupported(`the decoder could not start (${event.message || 'module workers unsupported?'})`));
    };
    worker.onmessage = ({data}) => {
      if (data.type === 'setup') {
        started = true;
      } else if (data.type === 'restart') {
        console.info(`Scan: decoder restarted at ${data.time.toFixed(1)} s (${data.reason})`);
      } else if (data.type === 'progress') {
        pace.record(data.at / 1000, data.time);
        const recent = pace.secondsLeft(data.duration);
        onProgress(data.time / data.duration, data.time, {
          secondsLeft: recent,
          speed: data.time / data.wall_s,
        });
      } else if (data.type === 'done') {
        end(resolve, {...data, engine: 'decode'});
      } else if (data.type === 'error') {
        // Before decoding starts this means the file or codec isn't supported; later, a decode failure.
        const problem = new DecodeUnsupported(started ? `decoding failed part-way (${data.message})` : data.message);
        problem.partWay = started;
        end(reject, problem);
      }
    };
    worker.postMessage({file});
  });
}
