// Field calibration for Veo's panorama: where the camera stands and how it is turned, solved from clicks on
// the field's corners, so any pixel of the panorama can be put on the field and back. Pure functions, no DOM.
//
// The panorama frame is 2048×2048: the left lens in rows 0–1023, the right lens in 1024–2047. A half maps to the
// lens's native 3840×2160 sensor by x × 1.875 and, down the rows, in two zones (1.5 native rows per row down to a
// knee near row 607, about 3 below it). The lens bends light by OpenCV's rational model (no tangential terms).
// These numbers are Veo's own and the same on every Veo game seen so far; a stats export can carry a game's own.
//
// The field frame is in yards: x along the field from end zone A's back line (A is the end on the camera's left),
// y across it from the near sideline (the camera's side), z up. The camera stands off the near sideline (y < 0).

export const PANORAMA = 2048;
const HALF = 1024;
const METRES_TO_YARDS = 1 / 0.9144;

/** Veo's lens (from its calibration file for the camera; identical across the games checked). */
export const DEFAULT_LENS = Object.freeze({
  from: 'default',
  cameraMatrices: [
    [[2248.7355957, 0, 1915.6875], [0, 2248.7355957, 1065.20935059], [0, 0, 1]],
    [[2243.36010742, 0, 1939.7824707], [0, 2243.36010742, 1066.75537109], [0, 0, 1]],
  ],
  distortions: [
    [0.80035651, 0.10934139, 0, 0, 0.00127555, 1.15515113, 0.29691845, 0.01269699],
    [0.80035651, 0.10934139, 0, 0, 0.00127555, 1.15515113, 0.29691845, 0.01269699],
  ],
  lensToRig: [
    [[0.70313418, 0.18100953, -0.68763214, -0.03899996], [0.00384591, 0.96607375, 0.25823799, 3.379e-05],
      [0.71104681, -0.18422049, 0.67858315, -4.783e-05], [0, 0, 0, 1]],
    [[0.70401341, -0.1799268, 0.68701637, 0.039], [-0.00140902, 0.96701854, 0.25470212, 0],
      [-0.71018529, -0.18028171, 0.6805405, 0], [0, 0, 0, 1]],
  ],
  horizontalScale: 1.875,
  verticalMapping: {knee_row: 606.7182234567313, top_scale: 1.5, bottom_scale: 2.9855762327623583},
});

/** A game's own lens from a stats export's Veo session (`veoSession.lens`), or null if it has none or it's malformed. */
export function lensFromStats(lens) {
  const matrix = m => Array.isArray(m) && m.length >= 3 && m.every(row => Array.isArray(row) && row.every(Number.isFinite));
  if (!lens || !Array.isArray(lens.cameraMatrices) || lens.cameraMatrices.length !== 2 || !lens.cameraMatrices.every(matrix)) return null;
  if (!Array.isArray(lens.distortions) || lens.distortions.length !== 2 || !lens.distortions.every(d => Array.isArray(d) && d.length === 8 && d.every(Number.isFinite))) return null;
  if (!Array.isArray(lens.lensToRig) || lens.lensToRig.length !== 2 || !lens.lensToRig.every(matrix)) return null;
  const mapping = lens.verticalMapping;
  if (!Number.isFinite(lens.horizontalScale) || !mapping || !['knee_row', 'top_scale', 'bottom_scale'].every(k => Number.isFinite(mapping[k]))) return null;
  return {from: 'stats', cameraMatrices: lens.cameraMatrices, distortions: lens.distortions, lensToRig: lens.lensToRig,
    horizontalScale: lens.horizontalScale, verticalMapping: {...mapping}};
}

/** USA Ultimate's field. */
export const DEFAULT_FIELD = Object.freeze({length: 110, width: 40, endzone: 20});

/** A field from the stats export's `field_yards` (yards), or null if it has none or it doesn't add up. */
export function fieldFromStats(yards) {
  const ok = yards && ['length', 'width', 'endzone'].every(k => Number.isFinite(yards[k]) && yards[k] > 0) && yards.length > 2 * yards.endzone;
  return ok ? {length: yards.length, width: yards.width, endzone: yards.endzone} : null;
}

/**
 * The field's eight corners (cones), named as in the stats export's cone clicks. A is the end on the camera's left.
 * Listed in the order to click them: once round the field, clockwise as the camera sees it, starting at end zone A's
 * near goal-line cone (back to A's back line, up it, along the far sideline, down B's back line, back to B's goal line).
 */
export const LANDMARKS = Object.freeze([
  {name: 'A_goal_near', label: 'End zone A, goal line, near sideline', short: 'A goal line, near'},
  {name: 'A_back_near', label: 'End zone A, back line, near corner', short: 'A back line, near'},
  {name: 'A_back_far', label: 'End zone A, back line, far corner', short: 'A back line, far'},
  {name: 'A_goal_far', label: 'End zone A, goal line, far sideline', short: 'A goal line, far'},
  {name: 'B_goal_far', label: 'End zone B, goal line, far sideline', short: 'B goal line, far'},
  {name: 'B_back_far', label: 'End zone B, back line, far corner', short: 'B back line, far'},
  {name: 'B_back_near', label: 'End zone B, back line, near corner', short: 'B back line, near'},
  {name: 'B_goal_near', label: 'End zone B, goal line, near sideline', short: 'B goal line, near'},
]);

/** A landmark's place on the field (yards). */
export function landmarkPoint(name, field = DEFAULT_FIELD) {
  const [end, line, side] = name.split('_');
  const along = {A: {back: 0, goal: field.endzone}, B: {goal: field.length - field.endzone, back: field.length}}[end]?.[line];
  const across = {near: 0, far: field.width}[side];
  if (along === undefined || across === undefined) throw Error(`Unknown field landmark ${name}`);
  return {x: along, y: across};
}

// ---- small linear algebra

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const norm = a => Math.hypot(a[0], a[1], a[2]);
const unit = a => scale(a, 1 / norm(a));
const apply = (m, v) => [dot(m[0], v), dot(m[1], v), dot(m[2], v)];
const applyT = (m, v) => [0, 1, 2].map(c => m[0][c] * v[0] + m[1][c] * v[1] + m[2][c] * v[2]);
const matmul = (a, b) => a.map(row => [0, 1, 2].map(c => row[0] * b[0][c] + row[1] * b[1][c] + row[2] * b[2][c]));
const block = t => t.slice(0, 3).map(row => row.slice(0, 3));
const shift = t => t.slice(0, 3).map(row => row[3] * METRES_TO_YARDS);
function inverse(m) {  // 3×3; the lens turns are rounded in the files, so their transpose isn't quite their inverse
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [[A / det, (c * h - b * i) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, (c * d - a * f) / det],
    [C / det, (b * g - a * h) / det, (a * e - b * d) / det]];
}

/** Rotation matrix of a rotation vector (Rodrigues). */
export function rotation(vector) {
  const angle = norm(vector);
  if (angle < 1e-15) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const [x, y, z] = scale(vector, 1 / angle);
  const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  return [[t * x * x + c, t * x * y - s * z, t * x * z + s * y],
    [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
    [t * x * z - s * y, t * y * z + s * x, t * z * z + c]];
}

// ---- the lens: panorama pixel <-> ray in the rig's frame (x right, y down, z ahead)

function toNative(mapping, row) {
  return row <= mapping.knee_row ? row * mapping.top_scale
    : mapping.knee_row * mapping.top_scale + (row - mapping.knee_row) * mapping.bottom_scale;
}

function toRow(mapping, native) {
  const knee = mapping.knee_row * mapping.top_scale;
  return native <= knee ? native / mapping.top_scale : mapping.knee_row + (native - knee) / mapping.bottom_scale;
}

function radial(d, r2) {
  const [k1, k2, , , k3, k4, k5, k6] = d;
  return (1 + r2 * (k1 + r2 * (k2 + r2 * k3))) / (1 + r2 * (k4 + r2 * (k5 + r2 * k6)));
}

/** A panorama pixel (2048 frame) as a ray from its lens: {origin, direction} in the rig's frame (yards). */
export function pixelToRay(lens, u, v) {
  const which = v >= HALF ? 1 : 0;
  const k = lens.cameraMatrices[which];
  const dx = (u * lens.horizontalScale - k[0][2]) / k[0][0];
  const dy = (toNative(lens.verticalMapping, v - which * HALF) - k[1][2]) / k[1][1];
  // undo the bending: it is radial only, so find the undistorted radius r with r·f(r²) = the seen radius (Newton)
  const seen = Math.hypot(dx, dy);
  const d = lens.distortions[which];
  let r = seen;
  for (let i = 0; i < 50 && seen > 0; i++) {
    const g = r * radial(d, r * r) - seen;
    const h = 1e-7 * Math.max(r, 1e-3);
    const slope = ((r + h) * radial(d, (r + h) ** 2) - r * radial(d, r * r)) / h;
    const next = r - g / slope;
    if (!(next > 0)) { r /= 2; continue; }
    if (Math.abs(next - r) < 1e-14) { r = next; break; }
    r = next;
  }
  const x = seen > 0 ? dx * r / seen : 0, y = seen > 0 ? dy * r / seen : 0;
  return {lens: which, origin: shift(lens.lensToRig[which]), direction: apply(block(lens.lensToRig[which]), [x, y, 1])};
}

/** A point in the rig's frame (yards) as a panorama pixel, through whichever lens sees it nearer its middle; or null. */
export function rigPointToPixel(lens, point) {
  let best = null;
  for (const seen of rigPointToPixels(lens, point)) if (!best || seen.centred > best.centred) best = seen;
  return best && {u: best.u, v: best.v};
}

/** Every place a rig point shows in the panorama: once per lens that sees it, [{u, v, lens, centred}]. */
export function rigPointToPixels(lens, point) {
  const out = [];
  for (const which of [0, 1]) {
    const inLens = apply(inverse(block(lens.lensToRig[which])), sub(point, shift(lens.lensToRig[which])));
    if (inLens[2] <= 0) continue;
    const x = inLens[0] / inLens[2], y = inLens[1] / inLens[2];
    const f = radial(lens.distortions[which], x * x + y * y);
    const k = lens.cameraMatrices[which];
    const u = (k[0][0] * x * f + k[0][2]) / lens.horizontalScale;
    const row = toRow(lens.verticalMapping, k[1][1] * y * f + k[1][2]);
    if (u >= 0 && u < PANORAMA && row >= 0 && row < HALF) out.push({u, v: row + which * HALF, lens: which, centred: inLens[2] / norm(inLens)});
  }
  return out;
}

// ---- the pose: rig -> field (rotation R, rig centre C), field = R·rig + C

/** A panorama pixel on the ground (field yards), or null if its ray doesn't reach the ground. */
export function pixelToField(calibration, u, v) {
  const {lens, rotation: r, centre} = calibration;
  const ray = pixelToRay(lens, u, v);
  const origin = add(apply(r, ray.origin), centre);
  const direction = apply(r, ray.direction);
  if (direction[2] >= -1e-9 * norm(direction)) return null;
  const t = -origin[2] / direction[2];
  return {x: origin[0] + t * direction[0], y: origin[1] + t * direction[1]};
}

/** A field point (yards, z up, 0 on the ground) as a panorama pixel, or null if neither lens sees it. */
export function fieldToPixel(calibration, {x, y, z = 0}) {
  const {lens, rotation: r, centre} = calibration;
  return rigPointToPixel(lens, applyT(r, sub([x, y, z], centre)));
}

/** Every place a field point shows in the panorama (once per lens that sees it): [{u, v, lens}]. */
export function fieldToPixels(calibration, {x, y, z = 0}) {
  const {lens, rotation: r, centre} = calibration;
  return rigPointToPixels(lens, applyT(r, sub([x, y, z], centre))).map(({u, v, lens: which}) => ({u, v, lens: which}));
}

// the rig looking across the field from the near sideline: rig x -> field x, rig y (down) -> -z, rig z -> field y
const LOOKING_ACROSS = [[1, 0, 0], [0, 0, 1], [0, -1, 0]];

function residuals(lens, rays, points, params, base) {
  const r = matmul(base, rotation(params.slice(0, 3)));
  const centre = params.slice(3, 6);
  const out = [];
  rays.forEach((ray, i) => {
    const seen = unit(apply(r, ray.direction));
    const from = add(apply(r, ray.origin), centre);
    const toward = unit(sub([points[i].x, points[i].y, 0], from));
    out.push(...sub(seen, toward));
  });
  return out;
}

function solveLinear(a, b) {  // Gaussian elimination with partial pivoting; a is n×n
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    [m[c], m[p]] = [m[p], m[c]];
    if (Math.abs(m[c][c]) < 1e-300) return null;
    for (let r = c + 1; r < n; r++) {
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = m[r][n];
    for (let k = r + 1; k < n; k++) s -= m[r][k] * x[k];
    x[r] = s / m[r][r];
  }
  return x;
}

function levenbergMarquardt(f, start, iterations = 200) {
  let p = [...start];
  let res = f(p);
  let cost = res.reduce((s, x) => s + x * x, 0);
  let lambda = 1e-3;
  for (let it = 0; it < iterations; it++) {
    const jac = p.map((_, j) => {
      const h = 1e-7 * Math.max(1, Math.abs(p[j]));
      const q = [...p];
      q[j] += h;
      return f(q).map((x, i) => (x - res[i]) / h);
    });
    const n = p.length;
    const jtj = Array.from({length: n}, (_, a) => Array.from({length: n}, (_, b) => jac[a].reduce((s, x, i) => s + x * jac[b][i], 0)));
    const jtr = jac.map(col => col.reduce((s, x, i) => s + x * res[i], 0));
    let improved = false;
    for (let tries = 0; tries < 10 && !improved; tries++) {
      const step = solveLinear(jtj.map((row, a) => row.map((x, b) => a === b ? x * (1 + lambda) + 1e-12 : x)), jtr.map(x => -x));
      if (!step) { lambda *= 10; continue; }
      const q = p.map((x, i) => x + step[i]);
      const r2 = f(q);
      const c2 = r2.reduce((s, x) => s + x * x, 0);
      if (Number.isFinite(c2) && c2 < cost) {
        const done = cost - c2 < 1e-15 * Math.max(cost, 1e-30) || Math.max(...step.map(Math.abs)) < 1e-10;
        p = q; res = r2; cost = c2; lambda = Math.max(lambda / 10, 1e-12); improved = true;
        if (done) return {params: p, cost};
      } else lambda *= 10;
    }
    if (!improved) break;
  }
  return {params: p, cost};
}

/** Fewest corners that pin the camera down (six unknowns, two per click; a fifth guards against one slip). */
export const MIN_CLICKS = 4;

/**
 * Where the camera stands and how it's turned, from clicks on the field's corners.
 * clicks: {A_back_near: {u, v}, …} in the 2048 panorama frame (any subset of LANDMARKS, at least MIN_CLICKS).
 * Returns {lens, field, rotation, centre, height, misses: {name: yards}, worst, rms} or throws when it can't.
 */
export function solveCamera(clicks, {lens = DEFAULT_LENS, field = DEFAULT_FIELD} = {}) {
  const names = LANDMARKS.map(l => l.name).filter(n => clicks[n] && Number.isFinite(clicks[n].u) && Number.isFinite(clicks[n].v));
  if (names.length < MIN_CLICKS) throw Error(`Click at least ${MIN_CLICKS} corners (${names.length} so far)`);
  const rays = names.map(n => pixelToRay(lens, clicks[n].u, clicks[n].v));
  const points = names.map(n => landmarkPoint(n, field));
  let best = null;
  // start from a few plausible stands (off the near sideline, a few yards up) and turns; keep the closest fit
  for (const back of [6, 15]) for (const up of [4, 10]) for (const yaw of [-0.4, 0, 0.4]) for (const pitch of [0.15, 0.45]) {
    const base = matmul(matmul(rotation([0, 0, yaw]), rotation([-pitch, 0, 0])), LOOKING_ACROSS);
    const fit = levenbergMarquardt(p => residuals(lens, rays, points, p, base), [0, 0, 0, field.length / 2, -back, up]);
    if (fit.params[5] > 0 && (!best || fit.cost < best.cost)) best = {...fit, base};
  }
  if (!best) throw Error('No camera position fits these clicks: check each corner is the one named');
  const calibration = {lens, field, rotation: matmul(best.base, rotation(best.params.slice(0, 3))), centre: best.params.slice(3, 6)};
  const misses = {};
  names.forEach((n, i) => {
    const hit = pixelToField(calibration, clicks[n].u, clicks[n].v);
    misses[n] = hit ? Math.hypot(hit.x - points[i].x, hit.y - points[i].y) : Infinity;
  });
  const values = Object.values(misses);
  return {...calibration, height: calibration.centre[2], misses, worst: Math.max(...values),
    rms: Math.sqrt(values.reduce((s, x) => s + x * x, 0) / values.length)};
}

/** Points along the field's lines (sidelines, goal lines, back lines, brick marks) for drawing over the panorama. */
export function fieldLines(field = DEFAULT_FIELD, step = 1) {
  const {length: L, width: W, endzone: E} = field;
  const line = (a, b) => {
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
    return Array.from({length: n + 1}, (_, i) => ({x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n}));
  };
  return [
    line({x: 0, y: 0}, {x: L, y: 0}), line({x: 0, y: W}, {x: L, y: W}),
    line({x: 0, y: 0}, {x: 0, y: W}), line({x: L, y: 0}, {x: L, y: W}),
    line({x: E, y: 0}, {x: E, y: W}), line({x: L - E, y: 0}, {x: L - E, y: W}),
  ];
}
