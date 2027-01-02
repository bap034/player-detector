// Finds people in a frame on this computer: YOLOX-s (models/yolox_s.onnx, served with the page) run by
// ONNX Runtime Web, loaded from jsDelivr the first time it's needed; WebGPU where the browser has it, else
// WebAssembly. Frames never leave the page. The maths (tiles, decoding) is in src/detection.js.
import * as D from './detection.js';

const ORT_VERSION = '1.31.1';
const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const MODEL_URL = new URL('../models/yolox_s.onnx', import.meta.url).href;
const SIZE = 640;   // the model's input square

let loading = null;

/** The runtime and the model, loaded once: {ort, session, backend}. */
export function loadDetector() {
  loading ??= (async () => {
    const ort = await import(/* webpackIgnore: true */ `${ORT_BASE}ort.webgpu.min.mjs`);
    ort.env.wasm.wasmPaths = ORT_BASE;
    ort.env.wasm.numThreads = 1;   // threads need cross-origin isolation, which GitHub Pages can't turn on
    const backends = 'gpu' in navigator ? ['webgpu', 'wasm'] : ['wasm'];
    let session = null, backend = null, lastError = null;
    for (const name of backends) {
      try {
        session = await ort.InferenceSession.create(MODEL_URL, {executionProviders: [name]});
        backend = name;
        break;
      } catch (error) {
        lastError = error;
      }
    }
    if (!session) throw lastError ?? Error('No way to run the model in this browser');
    return {ort, session, backend};
  })();
  loading.catch(() => { loading = null; });   // a failed load can be tried again
  return loading;
}

/** One model input from a region of the frame: scaled to fit (never enlarged), padded grey, BGR 0–255. */
function inputFor(ort, frame, region) {
  const scale = D.inputScale(region, SIZE);
  const canvas = new OffscreenCanvas(SIZE, SIZE);
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  ctx.fillStyle = 'rgb(114,114,114)';
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.drawImage(frame, region.x, region.y, region.w, region.h, 0, 0, region.w * scale, region.h * scale);
  const pixels = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const plane = SIZE * SIZE;
  const data = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    data[i] = pixels[4 * i + 2];
    data[plane + i] = pixels[4 * i + 1];
    data[2 * plane + i] = pixels[4 * i];
  }
  return {tensor: new ort.Tensor('float32', data, [1, 3, SIZE, SIZE]), scale};
}

/**
 * People in `frame` (a canvas) inside `areas` ([{x, y, w, h}]), each covered by overlapping tiles of the
 * model's size: [{x, y, w, h, score}] in frame pixels. onProgress(done, total) after each tile.
 * overlap: how much two boxes may overlap and both stay (suppress's limit and inside), if not as usual.
 */
export async function detectPeople(frame, areas, {threshold = 0.3, overlap = [], onProgress = () => {}} = {}) {
  const {ort, session} = await loadDetector();
  const bounds = {x: 0, y: 0, w: frame.width, h: frame.height};
  const tiles = areas.flatMap(area => D.tilesOver(area, SIZE, {
    // keep a tile inside the half of the panorama its area is in, when the area says which
    ...(area.lens === undefined ? bounds : {x: 0, y: area.lens * frame.height / 2, w: frame.width, h: frame.height / 2}),
  }));
  const boxes = [];
  for (const [index, tile] of tiles.entries()) {
    const {tensor, scale} = inputFor(ort, frame, tile);
    const result = await session.run({[session.inputNames[0]]: tensor});
    const output = result[session.outputNames[0]];
    boxes.push(...D.decodeOutput(output.data, output.dims[2], SIZE, tile, scale, threshold));
    tensor.dispose?.();
    onProgress(index + 1, tiles.length);
  }
  return D.suppress(boxes, ...overlap);
}
