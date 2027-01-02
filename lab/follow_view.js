// Where the follow video (Veo's moving picture) was pointing at a look, and where someone in it stands on the field.
// Veo cuts it out of the same two lenses as the panorama, so it is a plain camera at the panorama's own place: turn
// (yaw), tilt (pitch), roll and how wide it sees are all there is to find, by matching the two pictures. Pure, no DOM.
//
// A pose: [yaw, pitch, roll, fov], in degrees. Tried on 3,500 looks of two games: all found, and everyone in both pictures
// within 0.3 yd (the median) of where the panorama has them.
import * as F from '../src/field_calibration.js';

export const PANO = 2048;                          // the panorama is read this big (grey), and the follow video this big:
export const SEEN = {width: 320, height: 180};
export const FRAME = {width: 1920, height: 1080};  // boxes in the follow video are in these pixels
export const GOOD = 0.75;                          // a match (correlation) under this isn't trusted
const RAD = Math.PI / 180;
const STEP = 0.12, YAW0 = -105, PITCH0 = -35, W = 1750, H = 834;   // the panorama by angle
// grain: each picture less itself blurred more; coarse to fine. s: every s-th pixel is compared
const GRAINS = [{pano: [6, 24], seen: [3, 12], s: 4}, {pano: [2, 10], seen: [1, 5], s: 3}, {pano: [1, 5], seen: [0, 3], s: 2}];

/** For a lens: which panorama pixel each direction is in (−1: none). */
export function createMap(lens) {
  const map = new Int32Array(W * H).fill(-1);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const yaw = (YAW0 + i * STEP) * RAD, pitch = (PITCH0 + j * STEP) * RAD;
      const at = F.rigPointToPixel(lens, [Math.sin(yaw) * Math.cos(pitch) * 3e3, Math.sin(pitch) * 3e3, Math.cos(yaw) * Math.cos(pitch) * 3e3]);
      const u = at && Math.round(at.u), v = at && Math.round(at.v);
      if (at && u >= 0 && v >= 0 && u < PANO && v < PANO) map[j * W + i] = v * PANO + u;
    }
  }
  return map;
}

/** Averages over (2r+1) squares; the edges over what there is. */
function blur(from, w, h, r) {
  if (!r) return from;
  const mid = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0, n = 0;
    for (let x = 0; x < r; x++) { sum += from[row + x]; n++; }
    for (let x = 0; x < w; x++) {
      if (x + r < w) { sum += from[row + x + r]; n++; }
      if (x > r) { sum -= from[row + x - r - 1]; n--; }
      mid[row + x] = sum / n;
    }
  }
  const sums = new Float32Array(w);
  let n = 0;
  for (let y = 0; y < r; y++) { n++; for (let x = 0; x < w; x++) sums[x] += mid[y * w + x]; }
  for (let y = 0; y < h; y++) {
    if (y + r < h) { n++; for (let x = 0, row = (y + r) * w; x < w; x++) sums[x] += mid[row + x]; }
    if (y > r) { n--; for (let x = 0, row = (y - r - 1) * w; x < w; x++) sums[x] -= mid[row + x]; }
    for (let x = 0, row = y * w; x < w; x++) out[row + x] = sums[x] / n;
  }
  return out;
}

const grain = (from, w, h, [fine, rough]) => {
  const a = blur(from, w, h, fine), b = blur(from, w, h, rough), out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = a[i] - b[i];
  return out;
};

/** The two pictures of a moment (grey, one number a pixel) ready to compare; each grain worked out when first needed. */
export function createPair(map, pano, seen) {
  const around = new Float32Array(W * H);
  for (let i = 0; i < around.length; i++) around[i] = map[i] < 0 ? 110 : pano[map[i]];
  const made = [];
  return {map, at: k => made[k] ??= {pano: grain(around, W, H, GRAINS[k].pano), seen: grain(seen, SEEN.width, SEEN.height, GRAINS[k].seen), s: GRAINS[k].s}};
}

/** How well the follow picture matches what a camera posed so would see (correlation, −1 to 1). */
export function score(pair, k, [yaw, pitch, roll, fov]) {
  const {pano, seen, s} = pair.at(k), {map} = pair, {width, height} = SEEN;
  const f = width / 2 / Math.tan(fov / 2 * RAD);
  const cy = Math.cos(yaw * RAD), sy = Math.sin(yaw * RAD), cp = Math.cos(pitch * RAD), sp = Math.sin(pitch * RAD), cr = Math.cos(roll * RAD), sr = Math.sin(roll * RAD);
  let n = 0, a = 0, b = 0, aa = 0, bb = 0, ab = 0, all = 0;
  for (let y = s; y < height - s; y += s) {
    for (let x = s; x < width - s; x += s) {
      if (x > 280 && y > 155) continue;   // Veo's mark
      all++;
      const X = (x + 0.5 - width / 2) / f, Y = (y + 0.5 - height / 2) / f;
      const x1 = cr * X - sr * Y, y1 = sr * X + cr * Y, y2 = cp * y1 + sp, z2 = cp - sp * y1, x3 = cy * x1 + sy * z2, z3 = cy * z2 - sy * x1;
      const i = Math.round((Math.atan2(x3, z3) / RAD - YAW0) / STEP), j = Math.round((Math.atan2(y2, Math.sqrt(x3 * x3 + z3 * z3)) / RAD - PITCH0) / STEP);
      if (i < 0 || j < 0 || i >= W || j >= H || map[j * W + i] < 0) continue;
      const p = pano[j * W + i], q = seen[y * width + x];
      n++; a += p; b += q; aa += p * p; bb += q * q; ab += p * q;
    }
  }
  return n < all / 2 ? -1 : (ab - a * b / n) / Math.sqrt((aa - a * a / n) * (bb - b * b / n) || 1);
}

/** Climbs to the best pose near one: {pose, match}. */
export function refine(pair, k, pose, steps, tries = 60) {
  let match = score(pair, k, pose), at = [...pose], step = [...steps];
  for (let i = 0; i < tries; i++) {
    let moved = false;
    for (let d = 0; d < 4; d++) {
      for (const way of [1, -1]) {
        const next = [...at];
        next[d] += way * step[d];
        const m = score(pair, k, next);
        if (m > match) { match = m; at = next; moved = true; break; }
      }
    }
    if (moved) continue;
    step = step.map(v => v / 2);
    if (step[0] < 0.01) break;
  }
  return {pose: at, match};
}

/** Looks everywhere (or around `near`), coarse to fine. */
function search(pair, near = null) {
  const from = [];
  if (near) from.push({pose: near, match: 0});
  else {
    for (let fov = 35; fov <= 95; fov += 10) for (let yaw = -75; yaw <= 75; yaw += 3) for (let pitch = -6; pitch <= 30; pitch += 3) {
      const pose = [yaw, pitch, 0, fov];
      from.push({pose, match: score(pair, 0, pose)});
    }
    from.sort((a, b) => b.match - a.match);
  }
  let best = {pose: null, match: -1};
  for (const {pose} of from.slice(0, 12)) {
    const rough = refine(pair, 0, pose, [1.5, 1.5, 1, 4]), closer = refine(pair, 1, rough.pose, [0.5, 0.5, 0.4, 1]);
    const found = refine(pair, 2, closer.pose, [0.15, 0.15, 0.15, 0.3]);
    if (found.match > best.match) best = found;
  }
  return best;
}

/** The pose at a look: near the one a moment before where there is one, else looked for everywhere. {pose, match}. */
export function findPose(pair, before = null) {
  let best = {pose: null, match: -1};
  if (before) {
    best = refine(pair, 2, refine(pair, 1, before, [0.8, 0.3, 0.2, 0.3]).pose, [0.15, 0.1, 0.1, 0.15]);
    if (best.match >= 0.8) return best;
    // swung round faster than that: along its sweep
    let swept = null;
    for (let turn = -14; turn <= 14; turn += 2) {
      const pose = [before[0] + turn, ...before.slice(1)], match = score(pair, 0, pose);
      if (!swept || match > swept.match) swept = {pose, match};
    }
    const again = search(pair, swept.pose);
    if (again.match > best.match) best = again;
  }
  if (best.match < GOOD) {
    const anywhere = search(pair);
    if (anywhere.match > best.match) best = anywhere;
  }
  return best;
}

/** Where on the field something on the ground at a spot of the follow picture is: {x, y}, or null above the horizon. */
export function seenToField(fit, [yaw, pitch, roll, fov], u, v) {
  const f = FRAME.width / 2 / Math.tan(fov / 2 * RAD), X = (u - FRAME.width / 2) / f, Y = (v - FRAME.height / 2) / f;
  const cy = Math.cos(yaw * RAD), sy = Math.sin(yaw * RAD), cp = Math.cos(pitch * RAD), sp = Math.sin(pitch * RAD), cr = Math.cos(roll * RAD), sr = Math.sin(roll * RAD);
  const x1 = cr * X - sr * Y, y1 = sr * X + cr * Y, y2 = cp * y1 + sp, z2 = cp - sp * y1;
  const ray = [cy * x1 + sy * z2, y2, cy * z2 - sy * x1];
  const [dx, dy, dz] = fit.rotation.map(row => row[0] * ray[0] + row[1] * ray[1] + row[2] * ray[2]);
  if (dz >= -1e-3) return null;
  const far = -fit.centre[2] / dz;
  return {x: fit.centre[0] + far * dx, y: fit.centre[1] + far * dy};
}

const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const NEAR = 1.3;   // yards between where the two pictures have someone

/**
 * Who is who between the two pictures: people (the panorama's, {x, y}) and boxes (the follow video's, {x, y, w, h,
 * score}) → Map person's index → the box, nearest first, only whole boxes with nobody else in them.
 */
export function pairUp(fit, pose, people, boxes) {
  const stands = boxes.map(box => (box.score >= 0.35 && box.h > 24 ? seenToField(fit, pose, box.x + box.w / 2, box.y + box.h) : null));
  const close = [];
  people.forEach((p, i) => stands.forEach((at, j) => {
    const gap = at ? Math.hypot(at.x - p.x, at.y - p.y) : Infinity;
    if (gap < NEAR) close.push({gap, i, j});
  }));
  close.sort((a, b) => a.gap - b.gap);
  const out = new Map(), taken = new Set();
  for (const {i, j} of close) {
    if (out.has(i) || taken.has(j)) continue;
    taken.add(j);
    out.set(i, boxes[j]);
  }
  for (const [i, box] of out) {
    const whole = box.x > 2 && box.x + box.w < FRAME.width - 2 && box.y + box.h < FRAME.height - 2;
    if (!whole || boxes.some(other => other !== box && other.score > 0.25 && overlap(box, other) > 0.15 * box.w * box.h)) out.delete(i);
  }
  return out;
}
