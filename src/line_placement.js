// Placing a point's line on the field: which detected people stand on the field, where (in yards), and which
// team each one plays for. Pure functions, no DOM; the "Place the line" dialog (src/line_dialog.js) samples
// the pixels and runs the detector.
//
// A person's place is the middle of their box's bottom edge (their feet), taken onto the ground through the
// camera solved from the field's corners (src/field_calibration.js). The panorama's two halves overlap at
// midfield, so a person there can be seen twice: once per lens, merged by their place on the field.
import * as F from './field_calibration.js';

const HALF = F.PANORAMA / 2;
export const PERSON_YARDS = 1.9;   // a standing player's height, for telling players from partial boxes

/**
 * The parts of the panorama worth searching: in each half, the field (grown by `margin` yards) as that lens
 * sees it, with room above for the far side's heads. [{x, y, w, h, lens}] in panorama pixels.
 */
export function searchAreas(fit, size, {margin = 4, step = 1, head = 70, side = 30} = {}) {
  const ring = [];
  const x0 = -margin, x1 = size.length + margin, y0 = -margin, y1 = size.width + margin;
  for (let x = x0; x <= x1; x += step) ring.push({x, y: y0}, {x, y: y1});
  for (let y = y0; y <= y1; y += step) ring.push({x: x0, y}, {x: x1, y});
  const areas = [];
  for (const lens of [0, 1]) {
    const seen = ring.flatMap(point => F.fieldToPixels(fit, point)).filter(at => at.lens === lens);
    if (seen.length < 2) continue;
    const top = lens * HALF;
    const minU = Math.max(0, Math.min(...seen.map(at => at.u)) - side);
    const maxU = Math.min(F.PANORAMA, Math.max(...seen.map(at => at.u)) + side);
    const minV = Math.max(top, Math.min(...seen.map(at => at.v)) - head);
    const maxV = Math.min(top + HALF, Math.max(...seen.map(at => at.v)) + side);
    if (maxU - minU < 8 || maxV - minV < 8) continue;
    areas.push({x: Math.round(minU), y: Math.round(minV), w: Math.round(maxU - minU), h: Math.round(maxV - minV), lens});
  }
  return areas;
}

/** A box's feet in panorama pixels. */
export const feetOf = box => ({u: box.x + box.w / 2, v: box.y + box.h});

/**
 * Detected boxes → the people standing on the field (grown by `margin` yards), each
 * {box, u, v (feet), x, y (yards), lens, expected (the box height a standing player there would have, px)}.
 * Boxes much shorter or taller than a standing player at that spot (a part of someone, a crowd) are dropped, and so
 * are boxes cut off by the bottom of their half, whose feet aren't in the picture.
 */
export function onField(boxes, fit, size, {margin = 3, shortest = 0.45, tallest = 2.2} = {}) {
  const out = [];
  for (const box of boxes) {
    const lens = box.y + box.h / 2 >= HALF ? 1 : 0;
    // cut off by the bottom of its half (someone right under the camera): their feet aren't in the picture
    if (box.y + box.h >= (lens + 1) * HALF - 2) continue;
    const feet = feetOf(box);
    const at = F.pixelToField(fit, feet.u, feet.v);
    if (!at || at.x < -margin || at.x > size.length + margin || at.y < -margin || at.y > size.width + margin) continue;
    const head = F.fieldToPixels(fit, {x: at.x, y: at.y, z: PERSON_YARDS}).find(seen => seen.lens === lens);
    const expected = head ? Math.hypot(head.u - feet.u, head.v - feet.v) : null;
    if (expected && (box.h < shortest * expected || box.h > tallest * expected)) continue;
    out.push({box, u: feet.u, v: feet.v, x: at.x, y: at.y, lens, expected});
  }
  return mergeHalves(out);
}

/** People seen by both lenses (at midfield) are kept once: the bigger view. */
export function mergeHalves(people, reach = 1.5) {
  const kept = [];
  for (const person of people.slice().sort((a, b) => b.box.h - a.box.h)) {
    if (kept.some(other => other.lens !== person.lens && Math.hypot(other.x - person.x, other.y - person.y) < reach)) continue;
    kept.push(person);
  }
  return kept;
}

// ---- jerseys

export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** sRGB 0–255 → CIE Lab (D65). */
export function rgbToLab([r, g, b]) {
  const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const R = lin(r), G = lin(g), B = lin(b);
  const X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const Y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}

/** The part of a box to read a jersey from: the upper body (20–50% down, the middle half across). */
export function torsoRect(box) {
  return {x: Math.round(box.x + box.w * 0.25), y: Math.round(box.y + box.h * 0.2),
    w: Math.max(1, Math.round(box.w * 0.5)), h: Math.max(1, Math.round(box.h * 0.3))};
}

/** Median Lab of RGBA pixels (as from getImageData). */
export function medianLab(pixels) {
  const L = [], A = [], B = [];
  for (let i = 0; i < pixels.length; i += 4) {
    const [l, a, b] = rgbToLab([pixels[i], pixels[i + 1], pixels[i + 2]]);
    L.push(l); A.push(a); B.push(b);
  }
  const median = values => values.sort((p, q) => p - q)[values.length >> 1];
  return [median(L), median(A), median(B)];
}

/**
 * Which team each jersey colour (Lab) belongs to: 'us', 'them' or 'other' (an official, a mixed box).
 * Shade and light shift every jersey the same way (a white jersey in shadow reads grey), so jerseys are
 * compared along the line from one team's colour to the other's and split into the two groups they form,
 * rather than matched to the colours themselves. Returns [{team, along}] in the same order.
 */
export function splitTeams(labs, usHex, themHex, {offAxis = 30} = {}) {
  const us = rgbToLab(hexToRgb(usHex)), them = rgbToLab(hexToRgb(themHex));
  const axis = us.map((value, i) => value - them[i]);
  const length2 = axis.reduce((sum, value) => sum + value * value, 0) || 1;
  const placed = labs.map(lab => {
    const d = lab.map((value, i) => value - them[i]);
    const along = d.reduce((sum, value, i) => sum + value * axis[i], 0) / length2;   // 0 at their colour, 1 at ours
    const off = Math.sqrt(Math.max(0, d.reduce((sum, value) => sum + value * value, 0) - along * along * length2));
    return {along, off};
  });
  // two groups along the line (1-D k-means from the extremes)
  const values = placed.filter(p => p.off <= offAxis).map(p => p.along);
  let low = Math.min(...values), high = Math.max(...values);
  for (let round = 0; round < 20 && values.length; round++) {
    const cut = (low + high) / 2;
    const lows = values.filter(v => v < cut), highs = values.filter(v => v >= cut);
    if (!lows.length || !highs.length) break;
    low = lows.reduce((a, b) => a + b) / lows.length;
    high = highs.reduce((a, b) => a + b) / highs.length;
  }
  // too close together to be two teams: fall back to the nearer colour
  const cut = values.length && high - low >= 0.12 ? (low + high) / 2 : 0.5;
  return placed.map(p => ({team: p.off > offAxis ? 'other' : p.along >= cut ? 'us' : 'them', along: p.along}));
}

/** The person whose box holds a click (the smallest, if boxes overlap), or null. */
export function personAt(people, u, v, pad = 3) {
  let best = null;
  for (const person of people) {
    const b = person.box;
    if (u < b.x - pad || u > b.x + b.w + pad || v < b.y - pad || v > b.y + b.h + pad) continue;
    if (!best || b.w * b.h < best.box.w * best.box.h) best = person;
  }
  return best;
}
