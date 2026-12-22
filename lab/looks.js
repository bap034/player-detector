// Telling teammates apart by what they look like (shorts, hair, hat, sleeves, build), learned from the paths
// the solver has them on: a hint over a whole path, not enough to name someone from one look. Pure, no DOM.
// (On the first marked point, learned from one half: the right name for 4 looks in 10 in the other half, of 7.)
import {rgbToLab} from '../src/line_placement.js';

export const PATCH = {width: 8, height: 16};   // a box is shrunk to this many pixels first
const BANDS = 8, SIDES = 2;

/** A shrunk box's RGBA pixels → its look: the average colour (Lab) of 8 bands, left and right, middle half only. */
export function lookOf(pixels) {
  const out = [];
  for (let band = 0; band < BANDS; band++) {
    for (let side = 0; side < SIDES; side++) {
      const sum = [0, 0, 0];
      for (let y = band * 2; y < band * 2 + 2; y++) {
        for (let x = 2 + side * 2; x < 4 + side * 2; x++) {
          const i = (y * PATCH.width + x) * 4;
          rgbToLab([pixels[i], pixels[i + 1], pixels[i + 2]]).forEach((v, k) => { sum[k] += v / 4; });
        }
      }
      out.push(...sum.map(Math.round));
    }
  }
  return out;
}

const KEEP = 0.05;    // shrinks the spread towards even in all directions, for few examples
const PRIOR = 5;      // examples' worth of "looks like the average" each player starts with
const ENOUGH = 60;    // examples before it says anything

/**
 * Learns each player's look from examples ([{id, person}], person.look from lookOf): person → Map id → cost of
 * it being them (0: surely them), null for a person without a look. Null if there's too little to learn from.
 * (Linear discriminant: how each player differs from the average, weighed by how much everyone varies.)
 */
export function learnLooks(examples, ids) {
  const usable = examples.filter(e => e.person.look && (e.person.box?.score ?? 1) >= 0.4);
  if (usable.length < ENOUGH) return null;
  const shape = p => [...p.look, p.expected > 1 ? Math.min(2, p.box.h / p.expected) * 20 : 20, p.box.w / p.box.h * 20];
  const size = shape(usable[0].person).length;
  const mean = rows => Array.from({length: size}, (_, k) => rows.reduce((a, r) => a + r[k], 0) / rows.length);
  // each half of the panorama has its own colours: measured from its own average
  const centres = [0, 1].map(lens => {
    const rows = usable.filter(e => (e.person.lens ? 1 : 0) === lens).map(e => shape(e.person));
    return rows.length ? mean(rows) : null;
  });
  const centred = p => { const c = centres[p.lens ? 1 : 0] ?? centres[p.lens ? 0 : 1]; return shape(p).map((v, k) => v - c[k]); };
  const rows = usable.map(e => ({who: ids.indexOf(e.id), f: centred(e.person)}));
  const typical = ids.map((_, who) => {
    const mine = rows.filter(r => r.who === who);
    return Array.from({length: size}, (_, k) => mine.reduce((a, r) => a + r.f[k], 0) / (mine.length + PRIOR));
  });
  const spread = Array.from({length: size}, () => new Float64Array(size));
  for (const {who, f} of rows) {
    const d = f.map((v, k) => v - typical[who][k]);
    for (let a = 0; a < size; a++) for (let b = 0; b < size; b++) spread[a][b] += d[a] * d[b] / rows.length;
  }
  const average = spread.reduce((sum, row, k) => sum + row[k], 0) / size || 1;
  const system = spread.map((row, a) => [...row.map((v, b) => v * (1 - KEEP) + (a === b ? KEEP * average : 0)), ...typical.map(m => m[a])]);
  for (let i = 0; i < size; i++) {
    const pivot = system[i][i];
    for (let j = i; j < system[i].length; j++) system[i][j] /= pivot;
    for (let r = 0; r < size; r++) {
      const q = system[r][i];
      if (r !== i && q) for (let j = i; j < system[i].length; j++) system[r][j] -= q * system[i][j];
    }
  }
  const weights = ids.map((_, who) => system.map(row => row[size + who]));
  const offset = typical.map((m, who) => -0.5 * m.reduce((a, v, k) => a + v * weights[who][k], 0));
  return person => {
    if (!person.look) return null;
    const f = centred(person);
    const score = weights.map((w, who) => offset[who] + w.reduce((a, v, k) => a + v * f[k], 0));
    const top = Math.max(...score), all = top + Math.log(score.reduce((a, s) => a + Math.exp(s - top), 0));
    return new Map(ids.map((id, who) => [id, all - score[who]]));
  };
}

/** Whether someone's box is overlapped by another's (it would have both in it). */
export const covered = (p, people) => people.some(q => q !== p &&
  Math.abs(q.box.x + q.box.w / 2 - p.box.x - p.box.w / 2) < (q.box.w + p.box.w) / 2 && Math.abs(q.box.y - p.box.y) < p.box.h * 0.8);

/** Whether a recording has everyone's look (recordings made before this have none). */
export const hasLooks = rec => rec.looks.some(look => look.people.some(p => p.look));
