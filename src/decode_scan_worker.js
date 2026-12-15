// Scans a video for camera pan by decoding its frames with WebCodecs in a worker, instead of playing it.
// No playback means no speed cap, and a worker is not tied to the page being drawn, so the scan keeps
// going while the tab is hidden. Used through decode_scanner.js.
//
// Message in: {file}. Messages out: {type: 'setup'|'progress'|'restart'|'done', ...}, {type: 'error', message}.

// Load the helpers at this worker's own version (?v=...): the page's import map doesn't reach workers.
// The message handler is set first and waits for them, so a message sent right away is not missed.
const version = self.location.search;
const helpers = Promise.all([import(`./mp4_demux.js${version}`), import(`./pull_detector.js${version}`)])
  .then(([demux, detector]) => ({...demux, ...detector}));

const ANALYZE_STEP = 0.1;           // seconds of video between analyzed frames (all are decoded)
const READ_BLOCK = 16 * 1024 * 1024; // bytes read from the file at a time
const MAX_QUEUE = 16;               // decode requests waiting at once
const MAX_STALLED_RESTARTS = 3;     // give up if the decoder keeps stopping without getting anywhere

self.onmessage = async ({data: {file}}) => {
  if (!file) return;
  try {
    self.postMessage({type: 'done', ...await scan(file, await helpers)});
  } catch (problem) {
    self.postMessage({type: 'error', message: `${problem.name ?? 'Error'}: ${problem.message ?? String(problem)}`});
  }
};

async function scan(file, {readVideoTrack, THUMB_WIDTH, THUMB_HEIGHT, toGray, createPanAccumulator}) {
  const started = performance.now();
  const read = async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
  const track = await readVideoTrack(read, file.size);
  const config = {codec: track.codec, codedWidth: track.codedWidth, codedHeight: track.codedHeight,
    description: track.description, hardwareAcceleration: 'prefer-hardware', optimizeForLatency: false};
  const support = await VideoDecoder.isConfigSupported(config);
  if (!support.supported) throw Error(`This browser cannot decode ${track.codec}`);
  const waits = 'ondequeue' in VideoDecoder.prototype ? 'dequeue event' : 'polling every 2 ms';
  self.postMessage({type: 'setup', codec: track.codec, width: track.codedWidth, height: track.codedHeight,
    duration: track.duration_s, samples: track.samples.length, keyframes: track.samples.filter(s => s.key).length,
    waits, offscreen2d: typeof OffscreenCanvas === 'function'});

  const canvas = new OffscreenCanvas(THUMB_WIDTH, THUMB_HEIGHT);
  const context = canvas.getContext('2d', {willReadFrequently: true});
  const accumulator = createPanAccumulator();
  const duration = track.duration_s;
  const samples = track.samples;
  const timeOf = sample => sample.cts / track.timescale;
  let decoded = 0;
  let analyzed = 0;
  let nextAnalyze = 0;
  let lastAnalyzed = -Infinity;   // media time of the last frame measured
  let latest = 0;
  let lastProgress = 0;
  const restarts = [];            // why the decoder had to be started again, e.g. reclaimed in the background
  let stalled = 0;                // restarts in a row with no new frame measured

  const progress = () => {
    const now = performance.now();
    if (now - lastProgress < 250) return;
    lastProgress = now;
    self.postMessage({type: 'progress', time: latest, duration, decoded, restarts: restarts.length,
      wall_s: (now - started) / 1000, at: performance.timeOrigin + now});
  };

  // One decoder at a time. A browser can stop one (Safari reclaims decoders in background tabs); then the
  // scan starts a new one from the last keyframe before what was already measured, and carries on.
  let decoder = null;
  let failure = null;
  let generation = 0;
  const startDecoder = () => {
    const mine = ++generation;
    failure = null;
    decoder = new VideoDecoder({
      output(frame) {
        try {
          if (mine !== generation) return;   // a late frame from a decoder already replaced
          const time = frame.timestamp / 1e6;
          decoded++;
          latest = Math.max(latest, time);
          // After a restart, frames up to what was already measured are decoded again only to rebuild the picture.
          if (time > lastAnalyzed + 1e-3 && time >= nextAnalyze - 1e-3) {
            context.drawImage(frame, 0, 0, THUMB_WIDTH, THUMB_HEIGHT);
            accumulator.add(toGray(context.getImageData(0, 0, THUMB_WIDTH, THUMB_HEIGHT).data, THUMB_WIDTH * THUMB_HEIGHT), time);
            analyzed++;
            lastAnalyzed = time;
            nextAnalyze = time + ANALYZE_STEP;
            stalled = 0;
          }
          progress();
        } catch (problem) {
          if (mine === generation) failure ??= problem;
        } finally {
          frame.close();
        }
      },
      error(problem) {
        if (mine === generation) failure ??= problem;
      },
    });
    decoder.configure(config);
  };
  const broken = () => failure || decoder.state === 'closed';

  // Wait for the decoder to catch up: its 'dequeue' event where supported, but never longer than 250 ms,
  // so a decoder that was stopped meanwhile is noticed instead of waited on forever.
  const drain = () => new Promise(resolve => {
    const timer = setTimeout(resolve, 'ondequeue' in VideoDecoder.prototype ? 250 : 2);
    decoder.addEventListener?.('dequeue', () => { clearTimeout(timer); resolve(); }, {once: true});
  });

  /** Index to resume decoding from: the last keyframe at or before the last measured frame. */
  const resumeIndex = () => {
    let index = 0;
    for (let i = 0; i < samples.length; i++) {
      if (timeOf(samples[i]) > lastAnalyzed) break;
      if (samples[i].key) index = i;
    }
    return index;
  };

  const restart = problem => {
    restarts.push(`${problem?.name ?? 'Error'}: ${problem?.message ?? 'decoder closed'}`);
    if (++stalled > MAX_STALLED_RESTARTS) throw problem ?? Error('the decoder kept stopping');
    try { decoder.close(); } catch { /* already closed */ }
    startDecoder();
    self.postMessage({type: 'restart', reason: restarts.at(-1), time: lastAnalyzed});
    return resumeIndex();
  };

  self.onmessage = ({data}) => {
    // Test hook: act as if the browser reclaimed the decoder (as Safari can in a background tab).
    if (data?.type === 'simulate-reclaim' && decoder?.state === 'configured') {
      failure ??= new DOMException('Codec reclaimed (simulated)', 'QuotaExceededError');
      decoder.close();
    }
  };

  startDecoder();
  let block = {start: 0, bytes: new Uint8Array(0)};
  let index = 0;
  for (;;) {
    while (index < samples.length) {
      if (broken()) {
        index = restart(failure);
        continue;
      }
      const sample = samples[index];
      const end = sample.offset + sample.size;
      if (sample.offset < block.start || end > block.start + block.bytes.length) {
        block = {start: sample.offset, bytes: await read(sample.offset, Math.max(READ_BLOCK, sample.size))};
      }
      while (!broken() && decoder.decodeQueueSize >= MAX_QUEUE) await drain();
      if (broken()) continue;
      try {
        decoder.decode(new EncodedVideoChunk({
          type: sample.key ? 'key' : 'delta',
          timestamp: Math.round(timeOf(sample) * 1e6),
          duration: 0,
          data: block.bytes.subarray(sample.offset - block.start, end - block.start),
        }));
        index++;
      } catch (problem) {
        failure ??= problem;
      }
    }
    try {
      await decoder.flush();
    } catch (problem) {
      failure ??= problem;
    }
    if (!broken()) break;
    index = restart(failure);   // stopped during the final flush: pick up the tail again
  }
  decoder.close();

  return {
    pan: accumulator.series(duration),
    duration_s: duration,
    codec: track.codec,
    frames: decoded,
    analyzed,
    wall_s: (performance.now() - started) / 1000,
    at: performance.timeOrigin + performance.now(),
    restarts,
    ...accumulator.stats(duration),
  };
}
