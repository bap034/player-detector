// Scans a video for camera pan by decoding its frames with WebCodecs in a worker, instead of playing it.
// No playback means no speed cap, and a worker is not tied to the page being drawn, so the scan keeps
// going while the tab is hidden. Used through decode_scanner.js.
//
// Message in: {file}. Messages out: {type: 'setup'|'progress'|'done', ...}, {type: 'error', message}.

// Load the helpers at this worker's own version (?v=...): the page's import map doesn't reach workers.
// The message handler is set first and waits for them, so a message sent right away is not missed.
const version = self.location.search;
const helpers = Promise.all([import(`./mp4_demux.js${version}`), import(`./pull_detector.js${version}`)])
  .then(([demux, detector]) => ({...demux, ...detector}));

const ANALYZE_STEP = 0.1;           // seconds of video between analyzed frames (all are decoded)
const READ_BLOCK = 16 * 1024 * 1024; // bytes read from the file at a time
const MAX_QUEUE = 16;               // decode requests waiting at once

self.onmessage = async ({data: {file}}) => {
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
  let decoded = 0;
  let analyzed = 0;
  let nextAnalyze = 0;
  let latest = 0;
  let lastProgress = 0;
  let failure = null;

  const decoder = new VideoDecoder({
    output(frame) {
      const time = frame.timestamp / 1e6;
      decoded++;
      latest = Math.max(latest, time);
      if (time >= nextAnalyze - 1e-3) {
        context.drawImage(frame, 0, 0, THUMB_WIDTH, THUMB_HEIGHT);
        accumulator.add(toGray(context.getImageData(0, 0, THUMB_WIDTH, THUMB_HEIGHT).data, THUMB_WIDTH * THUMB_HEIGHT), time);
        analyzed++;
        nextAnalyze = time + ANALYZE_STEP;
      }
      frame.close();
      const now = performance.now();
      if (now - lastProgress > 250) {
        lastProgress = now;
        self.postMessage({type: 'progress', time: latest, duration, decoded, wall_s: (now - started) / 1000,
          at: performance.timeOrigin + now});
      }
    },
    error(problem) {
      failure = problem;
    },
  });
  decoder.configure(config);

  // Wait for the decoder to catch up; 'dequeue' where supported, else a short poll.
  const drain = () => new Promise(resolve => {
    if ('ondequeue' in VideoDecoder.prototype) decoder.addEventListener('dequeue', resolve, {once: true});
    else setTimeout(resolve, 2);
  });

  let block = {start: 0, bytes: new Uint8Array(0)};
  for (const sample of track.samples) {
    if (failure) throw failure;
    const end = sample.offset + sample.size;
    if (sample.offset < block.start || end > block.start + block.bytes.length) {
      block = {start: sample.offset, bytes: await read(sample.offset, Math.max(READ_BLOCK, sample.size))};
    }
    while (decoder.decodeQueueSize >= MAX_QUEUE) await drain();
    decoder.decode(new EncodedVideoChunk({
      type: sample.key ? 'key' : 'delta',
      timestamp: Math.round((sample.cts / track.timescale) * 1e6),
      duration: 0,
      data: block.bytes.subarray(sample.offset - block.start, end - block.start),
    }));
  }
  await decoder.flush();
  if (failure) throw failure;
  decoder.close();

  return {
    pan: accumulator.series(duration),
    duration_s: duration,
    codec: track.codec,
    frames: decoded,
    analyzed,
    wall_s: (performance.now() - started) / 1000,
    at: performance.timeOrigin + performance.now(),
    ...accumulator.stats(duration),
  };
}
