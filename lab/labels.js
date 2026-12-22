// Short labels for players on the picture, the map and the list. Pure, no DOM.

/**
 * What fits in a small circle, different for each player: their number, else their initials (or the start of a
 * one-word name), else their place in the list (1, 2, …) when their name isn't known.
 * players: ids in the list's order; names: Map id → '11 Name' or 'Name'. Map id → label.
 */
export function badges(players, names) {
  const out = new Map(), used = new Set();
  const give = (id, options) => {
    const label = options.find(text => text && !used.has(text)) ?? options.at(-1);
    used.add(label);
    out.set(id, label);
  };
  const wordsOf = id => (names.get(String(id)) ?? '').split(/\s+/).filter(Boolean);
  const numbered = id => /^\d+$/.test(wordsOf(id)[0] ?? '');
  for (const id of players) if (numbered(id)) give(id, [wordsOf(id)[0]]);
  players.forEach((id, i) => {
    if (numbered(id)) return;
    const words = wordsOf(id), first = words[0] ?? '', last = words.length > 1 ? words.at(-1) : '';
    const start = text => text.slice(0, 1).toUpperCase() + text.slice(1).toLowerCase();
    // two people with the same initials: more of the first name
    give(id, first ? [last ? (first[0] + last[0]).toUpperCase() : start(first.slice(0, 2)), start(first.slice(0, 2)), start(first.slice(0, 3)),
      `${first[0].toUpperCase()}${i + 1}`] : [String(i + 1), `#${i + 1}`]);
  });
  return out;
}

/** Who is on the same person: Map person's index → [ids], in the list's order. placed: Map id → {index}. */
export function byPerson(placed, players) {
  const out = new Map();
  for (const id of players) {
    const at = placed.get(id);
    if (at) out.set(at.index, [...(out.get(at.index) ?? []), id]);
  }
  return out;
}

/**
 * Where labels go: each as close to its player as it can be without covering another. By itself a label is
 * centred right above its player (side 'above') or below ('below'); in a crowd it slides sideways or steps out a
 * level, whichever is nearer, keeping its line clear of the other labels and of the other players.
 * labels: [{x, y, w, box}]: the point it belongs to, its width, and its player's box {x, y, w, h} (optional);
 * h: the labels' height. [{x, y, moved}] in the order given: middle, top, and whether it needs a line.
 */
export function place(labels, h, side, gap = h / 8) {
  const out = side === 'above' ? -1 : 1, step = h / 8;
  const spot = (label, dx, level) => {
    const edge = label.y + out * (gap + level * (h + gap));   // the side facing the player
    return {x: label.x + dx, top: out < 0 ? edge - h : edge, edge, w: label.w, dx, level, label};
  };
  const overlap = (a, b) => Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2) > 1e-6 - step / 2 &&
    a.top < b.top + h && b.top < a.top + h;
  // how much of a spot's line (from its near edge to its player) runs behind another label
  const lineHits = (a, b) => {
    for (let k = 0; k <= 8; k++) {
      const x = a.x + (a.label.x - a.x) * k / 8, y = a.edge + (a.label.y - a.edge) * k / 8;
      if (Math.abs(x - b.x) < b.w / 2 && y > b.top && y < b.top + h) return true;
    }
    return false;
  };
  const side3 = (p, q, r) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  const cross = (a, b) => {
    const [p, q, r, t] = [{x: a.x, y: a.edge}, a.label, {x: b.x, y: b.edge}, b.label];
    return side3(p, q, r) * side3(p, q, t) < 0 && side3(r, t, p) * side3(r, t, q) < 0;
  };
  const alone = a => {
    const far = Math.hypot(a.dx, a.level * (h + gap));
    let cost = far + far * far / (2 * h);   // two a little off rather than one far off
    for (const {box} of labels) {
      if (box && box !== a.label.box && Math.abs(box.x + box.w / 2 - a.x) < (box.w + a.w) / 2 && box.y < a.top + h && a.top < box.y + box.h) cost += h / 2;
    }
    return cost;
  };
  const between = (a, b) => (overlap(a, b) ? 50 * h : 0) + (lineHits(a, b) ? h : 0) + (lineHits(b, a) ? h : 0) + (cross(a, b) ? 2 * h : 0);
  const LEVELS = 4, REACH = 24;
  const grid = labels.map(label => Array.from({length: LEVELS}, (_, level) => Array.from({length: 2 * REACH + 1}, (__, i) => {
    const a = {...spot(label, (i - REACH) * step, level), i};
    return {...a, cost: alone(a)};
  })));
  const choices = grid.map(levels => levels.flat().sort((a, b) => a.cost - b.cost));
  const totalOf = at => at.reduce((sum, a, i) => {
    for (let j = 0; j < i; j++) sum += between(a, at[j]);
    return sum + a.cost;
  }, 0);
  const order = labels.map((_, i) => i).sort((a, b) => labels[a].x - labels[b].x || a - b);
  const starts = [order, [...order].reverse(), [...order.filter((_, k) => k % 2 === 0), ...order.filter((_, k) => k % 2)],
    [...order.filter((_, k) => k % 2), ...order.filter((_, k) => k % 2 === 0)]];
  // side by side: those that would overlap in one row, centred on their players
  const row = () => {
    const at = [];
    let runs = order.map(i => [i]);
    const width = run => run.reduce((sum, i) => sum + labels[i].w + step / 2, 0);
    const left = run => run.reduce((sum, i) => sum + labels[i].x, 0) / run.length - width(run) / 2;
    for (let k = 0; k + 1 < runs.length;) {
      if (left(runs[k]) + width(runs[k]) <= left(runs[k + 1])) { k++; continue; }
      runs.splice(k, 2, [...runs[k], ...runs[k + 1]]);
      k = Math.max(0, k - 1);
    }
    for (const run of runs) {
      let x = left(run);
      for (const i of run) {
        const k = Math.ceil((x + labels[i].w / 2 - labels[i].x) / step - 1e-6);
        at[i] = grid[i][0][Math.max(0, Math.min(2 * REACH, k + REACH))];
        x = at[i].x + labels[i].w / 2 + step / 2;
      }
    }
    return at;
  };
  // neighbours that hold each other in place: slide them together while that helps
  const slide = (at, total) => {
    for (let again = true, n = 0; again && n < 30; n++) {
      again = false;
      for (let from = 0; from < order.length; from++) {
        for (let to = from + 1; to < order.length; to++) {
          for (const by of [-1, 1]) {
            const next = [...at];
            for (let k = from; k <= to; k++) next[order[k]] = grid[order[k]][at[order[k]].level][at[order[k]].i + by];
            if (next.some(a => !a)) continue;
            const cost = totalOf(next);
            if (cost < total - 1e-9) { at = next; total = cost; again = true; }
          }
        }
      }
    }
    return {at, total};
  };
  let best = null;
  for (const [turn, start] of [...starts.map(turn => [turn, null]), [order, row()]]) {
    const at = start ?? new Array(labels.length).fill(null);
    for (let round = 0; round < 5; round++) {
      let changed = false;
      for (const i of turn) {
        let pick = null, least = Infinity;
        for (const a of choices[i]) {
          if (a.cost >= least) break;
          let cost = a.cost;
          for (let j = 0; j < at.length && cost < least; j++) if (j !== i && at[j]) cost += between(a, at[j]);
          if (cost < least) { least = cost; pick = a; }
        }
        if (pick !== at[i]) { at[i] = pick; changed = true; }
      }
      if (!changed) break;
    }
    const done = slide(at, totalOf(at));
    if (!best || done.total < best.total - 1e-9) best = done;
  }
  return best.at.map(a => ({x: a.x, y: a.top, moved: a.level > 0 || Math.abs(a.dx) > h / 4}));
}

/** '#rrggbb' → the text colour that reads on it. */
export function inkOn(color) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 125 ? '#0b0d10' : '#ffffff';
}
