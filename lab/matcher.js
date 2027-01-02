// The person matcher: a picture of a player in, 768 numbers out that are alike for pictures of one person (recognise.js
// compares them). YouTu Lab's re-identification model (models/README.md), run on this computer by the same runtime as the
// player finder. Only on the graphics chip: on the processor it takes half a second a person.
import {loadDetector} from '../src/person_detector.js';
import {unpack} from './packed_model.js';

const MODEL_URL = new URL('../models/person_matcher.bin', import.meta.url).href;
const W = 128, H = 256, AT_ONCE = 8;
const MEAN = [0.485, 0.456, 0.406], SPREAD = [0.229, 0.224, 0.225];

let loading = null;

function load() {
  loading ??= (async () => {
    const {ort, backend} = await loadDetector();
    if (backend !== 'webgpu') throw Error('recognising players needs a browser that can use the graphics chip (WebGPU), such as Chrome or Edge');
    const answer = await fetch(MODEL_URL);
    if (!answer.ok) throw Error(`the person matcher couldn't be fetched (${answer.status})`);
    const session = await ort.InferenceSession.create(unpack(new Uint8Array(await answer.arrayBuffer())), {executionProviders: ['webgpu']});
    return {ort, session, ctx: new OffscreenCanvas(W, H).getContext('2d', {willReadFrequently: true})};
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

export const loadMatcher = () => load().then(() => {});

/** The numbers for each box ({x, y, w, h}, in the picture's pixels): [Float32Array]. */
export async function seePeople(picture, boxes) {
  const {ort, session, ctx} = await load(), out = [];
  ctx.imageSmoothingQuality = 'high';
  for (let from = 0; from < boxes.length; from += AT_ONCE) {
    const some = boxes.slice(from, from + AT_ONCE), data = new Float32Array(some.length * 3 * W * H);
    some.forEach((box, b) => {
      ctx.drawImage(picture, box.x, box.y, box.w, box.h, 0, 0, W, H);
      const pixels = ctx.getImageData(0, 0, W, H).data;
      for (let c = 0; c < 3; c++) {
        const to = (b * 3 + c) * W * H;
        for (let i = 0; i < W * H; i++) data[to + i] = (pixels[i * 4 + c] / 255 - MEAN[c]) / SPREAD[c];
      }
    });
    const tensor = new ort.Tensor('float32', data, [some.length, 3, H, W]);
    const result = (await session.run({[session.inputNames[0]]: tensor}))[session.outputNames[0]];
    tensor.dispose?.();
    const size = result.data.length / some.length;
    some.forEach((_, b) => out.push(result.data.slice(b * size, (b + 1) * size)));
  }
  return out;
}
