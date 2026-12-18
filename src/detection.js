// Person detection maths: which parts of a frame to run the model on, and reading the model's output back
// into boxes. Pure functions, no DOM, so node tests can check them; src/person_detector.js runs the model.
//
// The model is YOLOX (Megvii, Apache-2.0) exported to ONNX with its raw head: one row per grid cell of the
// 8, 16 and 32 pixel strides, [cx, cy, log w, log h, objectness, 80 class scores], class 0 being a person.
// Its input is a square of `size` pixels, BGR, 0–255, the picture scaled to fit and padded with grey 114.

export const STRIDES = [8, 16, 32];

/**
 * Square tiles of `tile` source pixels covering a rectangle {x, y, w, h}, overlapping by at least `overlap`
 * of a tile so a person cut by one tile's edge is whole in its neighbour. A side shorter than a tile gets
 * one tile, kept inside `bounds` ({x, y, w, h}) where it can be.
 */
export function tilesOver(area, tile, bounds = area, overlap = 0.2) {
  const along = (start, length, lo, hi) => {
    if (length <= tile) {
      const at = Math.max(lo, Math.min(hi - tile, start + length / 2 - tile / 2));
      return [Math.round(Math.max(lo, at))];
    }
    const count = Math.ceil((length - tile * overlap) / (tile * (1 - overlap)));
    const step = (length - tile) / (count - 1);
    return Array.from({length: count}, (_, index) => Math.round(start + index * step));
  };
  const xs = along(area.x, area.w, bounds.x, bounds.x + bounds.w);
  const ys = along(area.y, area.h, bounds.y, bounds.y + bounds.h);
  const out = [];
  for (const y of ys) for (const x of xs) {
    out.push({x, y, w: Math.min(tile, bounds.x + bounds.w - x), h: Math.min(tile, bounds.y + bounds.h - y)});
  }
  return out;
}

/** The scale that fits a region into the model's square input (never enlarging past `maxScale`). */
export const inputScale = (region, size, maxScale = 1) => Math.min(maxScale, size / region.w, size / region.h);

/**
 * The model's raw output for one region → person boxes in frame pixels, {x, y, w, h, score}.
 * values: the output's numbers (rows × width), width: numbers per row (85 for 80 classes),
 * size: the input square's side, region: where the input came from, scale: input px per frame px.
 */
export function decodeOutput(values, width, size, region, scale, threshold = 0.3) {
  const boxes = [];
  let row = 0;
  for (const stride of STRIDES) {
    const cells = size / stride;
    for (let gy = 0; gy < cells; gy++) {
      for (let gx = 0; gx < cells; gx++, row++) {
        const o = row * width;
        const score = values[o + 4] * values[o + 5];   // objectness × person
        if (score < threshold) continue;
        const cx = (values[o] + gx) * stride, cy = (values[o + 1] + gy) * stride;
        const w = Math.exp(values[o + 2]) * stride, h = Math.exp(values[o + 3]) * stride;
        boxes.push({x: region.x + (cx - w / 2) / scale, y: region.y + (cy - h / 2) / scale, w: w / scale, h: h / scale, score});
      }
    }
  }
  return boxes;
}

export function iou(a, b) {
  const inter = overlapArea(a, b);
  return inter / (a.w * a.h + b.w * b.h - inter);
}

function overlapArea(a, b) {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  return Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
}

/**
 * Keeps the best of overlapping boxes. Across tiles, a person cut by a tile's edge also shows up as a box
 * mostly inside a bigger one: that goes too.
 */
export function suppress(boxes, limit = 0.45, inside = 0.7) {
  const kept = [];
  for (const box of boxes.slice().sort((a, b) => b.score - a.score)) {
    if (kept.some(other => iou(box, other) > limit || overlapArea(box, other) / (box.w * box.h) > inside)) continue;
    kept.push(box);
  }
  return kept;
}
