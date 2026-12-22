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
 * A place for a label w wide and h tall, centred on x with its top at y, clear of those already placed (taken):
 * moved by whole steps (up: negative, down: positive) until it is, 8 at most. Its top; adds it to taken.
 */
export function clearSpot(taken, x, y, w, h, step) {
  const hits = top => taken.some(t => Math.abs(t.x - x) < (t.w + w) / 2 && top < t.y + t.h && t.y < top + h);
  let top = y;
  for (let i = 0; i < 8 && hits(top); i++) top += step;
  if (hits(top)) top = y;   // too crowded: where it belongs
  taken.push({x, y: top, w, h});
  return top;
}

/** '#rrggbb' → the text colour that reads on it. */
export function inkOn(color) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 125 ? '#0b0d10' : '#ffffff';
}
