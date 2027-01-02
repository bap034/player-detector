// A look at a time of the follow video, off the page's own thread, for follow.js: where it was pointing, who is in it, and
// what our players look like there.
// In: {fit}, then {id, pano, seen, people: [{x, y, ours}]} (the two pictures of a moment, and who the panorama has).
// Out: {type: 'ready'}, then {type: 'read', id, match, people: [[index, packed look]]} for each, or {type: 'error', message}.
import {detectPeople, loadDetector} from '../src/person_detector.js';
import {FRAME, GOOD, PANO, SEEN, createMap, createPair, findPose, pairUp} from './follow_view.js';
import {loadMatcher, seePeople} from './matcher.js';
import {packSeen} from './recognise.js';

const canvas = (w, h) => new OffscreenCanvas(w, h).getContext('2d', {willReadFrequently: true});
let fit = null, map = null, big = null, small = null, frame = null, before = null;

/** A picture's greys at a canvas's size. */
function greys(ctx, picture) {
  const {width, height} = ctx.canvas;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(picture, 0, 0, width, height);
  const {data} = ctx.getImageData(0, 0, width, height), out = new Float32Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  return out;
}

async function start(data) {
  fit = data.fit;
  map = createMap(fit.lens);
  big = canvas(PANO, PANO);
  small = canvas(SEEN.width, SEEN.height);
  frame = canvas(FRAME.width, FRAME.height);
  await loadDetector();
  await loadMatcher();
  postMessage({type: 'ready'});
}

async function read({id, pano, seen, people}) {
  const {pose, match} = findPose(createPair(map, greys(big, pano), greys(small, seen)), before);
  before = match >= GOOD ? pose : null;
  if (!before) return postMessage({type: 'read', id, match, people: []});
  frame.drawImage(seen, 0, 0, FRAME.width, FRAME.height);
  // the top is all trees and sky; boxes may overlap more than in the panorama, as it looks at people from lower down
  const boxes = await detectPeople(frame.canvas, [{x: 0, y: 100, w: FRAME.width, h: FRAME.height - 100}], {threshold: 0.1, overlap: [0.6, 0.85]});
  const found = [...pairUp(fit, pose, people, boxes)].filter(([i]) => people[i].ours);
  const k = seen.width / FRAME.width;   // cut from the picture itself, in case it's sharper than the finder needs
  const looks = await seePeople(seen, found.map(([, b]) => ({x: b.x * k, y: b.y * k, w: b.w * k, h: b.h * k})));
  postMessage({type: 'read', id, match, people: found.map(([i], n) => [i, packSeen(looks[n])])});
}

onmessage = async ({data}) => {
  try {
    await (data.fit ? start(data) : read(data));
  } catch (error) {
    postMessage({type: 'error', message: error.message});
  } finally {
    data.pano?.close();
    data.seen?.close();
  }
};
