// Tracks a whole point at once instead of look by look, tried in the lab before the site gets it. Follow's
// tracker decides at each look and can't take it back; this looks at everything seen in the point, before and
// after, and finds each player's cheapest path through the people found: smooth, no faster than people run, in
// their own jersey colour, and passing through every place they were marked. Players who want the same person
// bargain for them (each round it costs more to share). Pure, no DOM.
import {breaks, offAfter, playing} from './subs.js';
import * as F from '../src/field_calibration.js';
import {PERSON_YARDS} from '../src/line_placement.js';
import {learnLooks} from './looks.js';
import {learnStrangers} from './jerseys.js';
import {gather, hasSeen, recognise} from './recognise.js';

// What makes a path cheap or dear. Found on one marked point, each half tuned and checked on the other.
export const SOLVER = {
  noise: 0.24,      // yards: how far off a person's place in the picture is read
  accel: 3.2,       // yards a second a second: how hard players turn and stop, before it costs
  turnMax: 16,      // the most one turn can cost
  run: 0.1,         // cost of moving, per yard a second squared, a second
  maxSpeed: 10,     // yards a second
  slack: 1.5,       // yards on top of that, for the reading
  them: 2.7,        // someone in the other team's colour (not ruled out: jerseys are misread)
  colourEdge: 0.03, // how gradually that comes in, either side of the line between the teams
  unknown: 0.6,     // someone whose colour can't be read
  other: 2.5,       // someone in neither colour
  stranger: 2.5,    // someone in a shirt like those of others in our colour when everyone of ours was marked (see learnStrangers)
  faint: 1,         // someone the finder wasn't sure of
  sure: 0.3,
  least: 0.1,
  join: 1,          // 1: a path goes on through a mark at the speed it came in with, not any way it likes
  known: 20,        // seconds either side of a mark that someone's colour is left out of it (see knownColour)
  knownWithin: 1,   // while they're within this many yards of where they were marked: standing still, so surely them
  knownStep: 0.8,   // while they're found within this many yards of the look before
  miss: 4,          // a look where the player isn't found
  gap: 6,           // looks in a row they can go unfound
  share: 1,         // two players on one person
  rounds: 16,       // of bargaining, at most
  edge: 1.6,        // yards past the field's lines
  watcher: 3,       // someone standing about at a sideline: an observer or a sub, not a player (see watching)
  watchIn: 1.5,     // yards inside the line that still counts as at it
  watchFor: 6,      // seconds either side they're looked for in the same place
  watchShare: 0.7,  // of those looks with someone there
  strollIn: 2,      // yards inside the line, for someone strolling along it (see strolling)
  strollFor: 8,     // seconds they've kept to it
  strollAlong: 4,   // yards along it they've gone
  strollPace: 3,    // yards a second at most
  before: 20,       // ways to reach each person that are considered
  tall: 1.2,        // a box this many times a person's height may hold two: one behind the other (see behind)
  back: 0.5,        // cost of being the one behind
  wait: 2,          // a look spent waiting at the line for someone marked outside it to come back (see lying)
  waitFor: 15,      // seconds after that mark, at most
  waitBefore: 2,    // and before it: until then they were playing
  broken: 30,       // a mark that can't be reached from the one before, when choosing which of the two it's on
  looks: 0.15,      // weight of what a player looks like (see looks.js)
  looksMax: 6,
  looksFor: 6,      // seconds either side of their marks that it's learned from (see looksFrom)
  seen: 6,          // weight of who they look like in the follow video, over a stretch of a path (see recognise.js)
  seenMost: 4,      // log odds that counts for, at most
  seenTimes: 3,     // times over the paths are worked out with it, each going by the ones before
};

/**
 * Where someone behind the person in a tall box stands: two in line with the camera are often found as one box,
 * from the front one's feet to the back one's head. {x, y} where a standing person's head is at its top, or null.
 */
export function behind(fit, p, tall = SOLVER.tall) {
  if (!fit || !p.box || !p.expected || p.box.h / p.expected < tall) return null;
  const [x, y, z] = fit.centre;   // the ground, raised to head height
  const at = F.pixelToField({...fit, centre: [x, y, z - PERSON_YARDS]}, p.box.x + p.box.w / 2, p.box.y);
  return at && Math.hypot(at.x - p.x, at.y - p.y) > 1 ? at : null;
}

/**
 * Who has been standing about at a sideline, or past it, for a while: observers, subs and spectators do, players
 * hardly ever. Not someone who came there from the field, or goes back onto it: a player waiting out a stoppage.
 * [look] → Set of indexes into its people.
 */
export function watching(rec, {watchIn, watchFor, watchShare, sure} = SOLVER) {
  const at = p => p.y < watchIn || p.y > rec.size.width - watchIn;
  const near = rec.looks.map(look => look.people.filter(p => at(p) && (p.box?.score ?? 1) >= sure));
  const inside = p => Math.min(p.y, rec.size.width - p.y);
  // followed from look to look, nearest first, do they come from the field (way -1) or go onto it (1)?
  const memo = rec.looks.map(() => new Map());
  const walks = (l, i, way) => {
    const been = [];
    let now = l, who = i, found = false;
    while (true) {
      const known = memo[now].get(`${who} ${way}`);
      if (known != null) { found = known; break; }
      been.push([now, who]);
      const p = rec.looks[now].people[who];
      if (inside(p) > watchIn + 2) { found = true; break; }
      let next = null;
      for (let g = 1; g <= 3 && !next && rec.looks[now + way * g]; g++) {
        let gap = 1 + 0.4 * g;
        rec.looks[now + way * g].people.forEach((q, j) => {
          const d = Math.hypot(q.x - p.x, q.y - p.y);
          if (d < gap && (q.box?.score ?? 1) >= sure) { gap = d; next = [now + way * g, j]; }
        });
      }
      if (!next) break;
      [now, who] = next;
    }
    for (const [k, j] of been) memo[k].set(`${j} ${way}`, found);
    return found;
  };
  return rec.looks.map((look, l) => new Set(look.people.flatMap((p, i) => {
    if (!at(p)) return [];
    let there = 0, of = 0;
    for (const way of [-1, 1]) {
      for (let k = l + way; rec.looks[k] && Math.abs(rec.looks[k].t - look.t) <= watchFor; k += way) {
        of++;
        if (near[k].some(q => Math.hypot(q.x - p.x, q.y - p.y) < 1)) there++;
      }
    }
    return of >= 12 && there >= watchShare * of && !walks(l, i, -1) && !walks(l, i, 1) ? [i] : [];
  })));
}

/**
 * Who strolls along a sideline: an observer keeping up with play, even one who came there from the field. Players
 * at a line stand still in a stoppage, and in play soon leave it. Followed from look to look one to one, so not
 * from one person in a crowd to the next. [look] → Set of indexes into its people.
 */
export function strolling(rec, {strollIn, strollFor, strollAlong, strollPace, sure} = SOLVER) {
  const out = rec.looks.map(() => new Set());
  const near = rec.looks.map(look => look.people.flatMap((p, i) =>
    (Math.min(p.y, rec.size.width - p.y) < strollIn && (p.box?.score ?? 1) >= sure ? [{i, x: p.x, y: p.y}] : [])));
  const nearest = (p, others) => {
    let best = null, d = Infinity;
    for (const q of others) {
      const e = Math.hypot(q.x - p.x, q.y - p.y);
      if (e < d) { d = e; best = q; }
    }
    return {best, d};
  };
  let open = [];   // walks not lost for more than a second
  const done = walk => {
    const xs = walk.map(({p}) => p.x);
    if (walk.at(-1).t - walk[0].t >= strollFor && Math.max(...xs) - Math.min(...xs) >= strollAlong) for (const {l, p} of walk) out[l].add(p.i);
  };
  near.forEach((here, l) => {
    const t = rec.looks[l].t, taken = new Set(), ends = open.map(walk => walk.at(-1).p);
    open = open.filter(walk => {
      const last = walk.at(-1);
      const {best, d} = nearest(last.p, here);
      if (best && !taken.has(best) && d <= 0.3 + strollPace * (t - last.t) && nearest(best, ends).best === last.p) {
        taken.add(best);
        walk.push({l, t, p: best});
      } else if (t - last.t > 1) {
        done(walk);
        return false;
      }
      return true;
    });
    for (const p of here) if (!taken.has(p)) open.push([{l, t, p}]);
  });
  open.forEach(done);
  return out;
}

/** Everyone found, and the ways to get from one to the next, with what each turn costs. */
function buildGraph(rec, o, spots = []) {
  const people = [], byLook = [], idOf = [], backOf = new Map();
  const off = (x, y) => size && Math.max(-x, x - size.length, -y, y - size.width) > o.edge;
  const size = rec.size;
  rec.looks.forEach((look, l) => {
    const here = [], ids = new Map();
    look.people.forEach((p, index) => {
      if ((p.box?.score ?? 1) < o.least) return;
      const back = o.tall ? behind(rec.fit, p, o.tall) : null;
      if (off(p.x, p.y)) return;
      ids.set(index, people.length);
      here.push(people.length);
      people.push({l, index, t: look.t, x: p.x, y: p.y, p, scale: pictureScale(rec.fit, p), two: !!back});
      if (back && !off(back.x, back.y)) {
        backOf.set(people.length - 1, people.length);
        here.push(people.length);
        people.push({l, index, t: look.t, ...back, p, scale: pictureScale(rec.fit, {...p, ...back}), two: true, back: true});
      }
    });
    byLook.push(here);
    idOf.push(ids);
  });
  // where a player with no box is said to be, waits at the line, or has a box past it: someone only they can be (see lying)
  const held = new Map();
  for (const {l, id, x, y, lens, index, wait, out} of spots) {
    const p = index == null ? {x, y, lens, team: 'us', box: null} : rec.looks[l].people[index];
    if (index == null && !wait) held.set(`${l}|${id}`, people.length);
    byLook[l].push(people.length);
    people.push({l, index: index ?? -1, t: rec.looks[l].t, x: p.x, y: p.y, p, scale: pictureScale(rec.fit, p), two: index == null, only: id, held: index == null, wait, out});
  }
  const into = people.map(() => []), from = [], to = [], vx = [], vy = [], dts = [], skipped = [], run = [];
  people.forEach((b, nb) => {
    const ways = [];
    for (let g = 1; g <= o.gap && b.l - g >= 0; g++) {
      for (const na of byLook[b.l - g]) {
        const a = people[na], dt = b.t - a.t, dx = b.x - a.x, dy = b.y - a.y;
        const d = seen(b.scale, dx, dy), reach = o.maxSpeed * dt + o.slack;
        if (d > reach || Math.hypot(dx, dy) > o.maxSpeed * dt + 3) continue;
        ways.push({order: d / reach + 0.15 * (g - 1), na, dt, dx, dy, d, g});
      }
    }
    ways.sort((p, q) => p.order - q.order);
    const near = ways.filter(way => people[way.na].only == null).slice(0, o.before);
    for (const way of spots.length ? near.concat(ways.filter(way => people[way.na].only != null)) : near) {
      into[nb].push(from.length);
      from.push(way.na); to.push(nb);
      vx.push(way.dx / way.dt); vy.push(way.dy / way.dt); dts.push(way.dt);
      skipped.push(way.g - 1); run.push(o.run * way.d * way.d / way.dt);
    }
  });
  const at = new Int32Array(from.length + 1);
  for (let e = 0; e < from.length; e++) at[e + 1] = at[e] + into[from[e]].length;
  const turn = new Float32Array(at[from.length]);
  for (let e = 0; e < from.length; e++) {
    into[from[e]].forEach((f, q) => {
      const d = seen(people[to[e]].scale, (vx[e] - vx[f]) * dts[e], (vy[e] - vy[f]) * dts[e]);
      const r = dts[e] / dts[f];
      const spread = o.noise ** 2 * (1 + (1 + r) ** 2 + r * r) + (o.accel * (dts[e] + dts[f]) / 4 * dts[e]) ** 2;
      turn[at[e] + q] = Math.min(d * d / spread, o.turnMax);
    });
  }
  // a tall box's colour is read between the two of them: it says nothing about either
  const tint = Float64Array.from(people, ({p, two}) => (two ? Math.min(o.unknown, colourCost(p, o)) : colourCost(p, o)));
  const watchers = o.watcher && size ? watching(rec, o) : null;
  const strollers = o.watcher && o.strollFor && size ? strolling(rec, o) : null;
  const idle = Float64Array.from(people, ({l, index}) => (watchers?.[l].has(index) || strollers?.[l].has(index) ? o.watcher : 0));
  const rest = Float64Array.from(people, ({p, back, wait}, n) => (wait ? o.wait : 0) + idle[n] + (back ? o.back : 0) + ((p.box?.score ?? 1) < o.sure ? o.faint : 0));
  const own = rest.map((cost, n) => cost + tint[n]);
  const mine = people.flatMap(({only}, n) => (only == null ? [] : [n]));
  return {people, byLook, idOf, backOf, held, mine, into, from, to, at, turn, skipped, run, read: tint, tint, idle, rest, own,
    cost: new Float64Array(from.length), via: new Int32Array(from.length)};
}

/** What the marks say of the shirts of strangers, on top of the teams they read as. Not of a box with two in it. */
function knowStrangers(g, o, rec, frames) {
  const strange = o.stranger ? learnStrangers(rec, frames) : null;
  g.tint = strange ? g.read.map((cost, n) => {
    const {p, two} = g.people[n];
    return two || !p.shirt ? cost : Math.max(cost, o.stranger * strange(p.shirt));
  }) : g.read;
  g.own = g.rest.map((cost, n) => cost + g.tint[n]);
}

function colourCost(p, o) {
  if (p.team === 'other') return o.other;
  if (p.lean != null) return o.them / (1 + Math.exp(p.lean / o.colourEdge));
  return p.team === 'us' ? 0 : p.team === 'them' ? o.them : o.unknown;
}

/**
 * Yards on the field near a person → yards in the picture at their height (a yard in depth on the far side is
 * a few pixels, and the feet are read no closer than that): [a, b, c, d], for (ax + by, cx + dy).
 */
function pictureScale(fit, p) {
  const spot = (x, y, z = 0) => F.fieldToPixels(fit, {x, y, z}).find(q => q.lens === p.lens);
  const feet = fit && spot(p.x, p.y), along = fit && spot(p.x + 0.5, p.y), across = fit && spot(p.x, p.y + 0.5);
  const head = fit && spot(p.x, p.y, PERSON_YARDS);
  if (!feet || !along || !across || !head) return [1, 0, 0, 1];
  const k = PERSON_YARDS / Math.max(1, Math.hypot(head.u - feet.u, head.v - feet.v)) / 0.5;
  return [(along.u - feet.u) * k, (across.u - feet.u) * k, (along.v - feet.v) * k, (across.v - feet.v) * k];
}
const seen = (s, dx, dy) => Math.hypot(s[0] * dx + s[1] * dy, s[2] * dx + s[3] * dy);

/** The cheapest path from person a to person b (null: wherever is cheapest) by look last: [people]. */
function cheapest(g, o, a, b, last, price, looks, enter = -1) {
  const {people, byLook, into, from, at, turn, cost, via} = g;
  const start = people[a].l;
  let best = o.miss * (last - start), end = -1;
  for (let l = start + 1; l <= last; l++) {
    for (const n of byLook[l]) {
      if (b != null && l === last && n !== b) continue;
      const here = g.own[n] + price[n] + (looks ? looks[n] : 0);
      for (const e of into[n]) {
        const f = from[e];
        let least = Infinity, way = -1;
        if (f === a) least = enter >= 0 ? turn[at[e] + into[a].indexOf(enter)] : 0;
        else if (people[f].l > start) {
          const before = into[f], z = at[e];
          for (let q = 0; q < before.length; q++) {
            const c = cost[before[q]] + turn[z + q];
            if (c < least) { least = c; way = before[q]; }
          }
        }
        cost[e] = least + here + g.skipped[e] * o.miss + g.run[e];
        via[e] = way;
        const total = cost[e] + o.miss * (last - l) - (n === b ? 1e6 : 0);   // it has to reach the mark if it can
        if (total < best) { best = total; end = e; }
      }
    }
  }
  const path = [];
  for (let e = end; e >= 0; e = via[e]) path.push(g.to[e]);
  path.last = end;
  path.cost = b == null ? best : path[0] === b ? best + 1e6 : best + o.broken;
  return path.reverse();
}

/** Puts a price on the spots and boxes kept for other players, so that nobody else is taken to be there. */
function keepOff(g, price, id) {
  for (const n of g.mine) if (g.people[n].only !== id) price[n] = 1e5;
  return price;
}

/** Marks on a tall box: which of its two each is on, by what's cheapest with the marks either side. */
function settle(g, o, pins, last) {
  if (!g.backOf.size) return pins;
  const taken = new Set(), out = new Map();
  for (const [id, list] of pins) {
    if (!list.some(n => g.backOf.has(n))) { out.set(id, list); continue; }
    const free = keepOff(g, new Float64Array(g.people.length), id);
    let ways = null;
    list.forEach((n, k) => {
      const back = g.backOf.get(n);
      ways = (back == null ? [n] : [n, back]).map(to => {
        const extra = (taken.has(to) ? 2 * o.share + o.unknown : 0) + (to === back ? o.back : 0);
        if (!ways) return {cost: extra, path: [to]};
        return ways.map(w => ({cost: w.cost + extra + cheapest(g, o, w.path[k - 1], to, g.people[to].l, free, null).cost, path: [...w.path, to]}))
          .reduce((a, b) => (b.cost < a.cost ? b : a));
      });
    });
    // and what comes after the last one
    const end = ways.length > 1 && last > g.people[list.at(-1)].l
      ? ways.map(w => ({...w, cost: w.cost + cheapest(g, o, w.path.at(-1), null, Math.min(last, g.people[list.at(-1)].l + 40), free, null).cost})) : ways;
    const best = end.reduce((a, b) => (b.cost < a.cost ? b : a)).path;
    for (const n of best) taken.add(n);
    out.set(id, best);
  }
  return out;
}

/**
 * A mark says whose shirt it is, whatever its colour was read as: that person's colour then costs its player
 * nothing, before and after, for as long as they stand where they were marked. Nor does standing about at a sideline. Adds to looks (Map id → each person's cost).
 */
function knownColour(g, o, pins, looks) {
  const out = new Map(looks ?? []);
  for (const [id, list] of pins) {
    const mine = Float64Array.from(looks?.get(id) ?? new Float64Array(g.people.length)), done = new Set(), here = new Set();
    const free = (n, pin) => {
      if (!here.has(n)) { here.add(n); mine[n] -= g.idle[n]; }
      if (!done.has(n) && o.known && Math.abs(g.people[n].t - g.people[pin].t) <= o.known) { done.add(n); mine[n] -= g.tint[n]; }
    };
    for (const pin of list) {
      if (g.people[pin].held) continue;   // no box, no shirt
      free(pin, pin);
      for (const way of [-1, 1]) {
        let at = g.people[pin];
        for (let l = at.l + way, missed = 0; g.byLook[l] && missed < 3; l += way) {
          let best = null, gap = o.knownStep;
          for (const n of g.byLook[l]) {
            const d = Math.hypot(g.people[n].x - at.x, g.people[n].y - at.y);
            if (d < gap && !g.people[n].back && (g.people[n].only ?? id) === id && !g.people[n].held) { gap = d; best = n; }
          }
          if (best == null) { missed++; continue; }
          if (Math.hypot(g.people[best].x - g.people[pin].x, g.people[best].y - g.people[pin].y) > o.knownWithin) break;
          missed = 0;
          at = g.people[best];
          free(best, pin);
        }
      }
    }
    out.set(id, mine);
  }
  return out;
}

/** All the players' paths between their marks: Map id → [people], in order. pins: Map id → [people]. */
function bargain(g, o, pins, looks, first, last) {
  // a player's path stops where they're subbed off, and starts again from their next mark
  const users = new Int16Array(g.people.length), grudge = new Float64Array(g.people.length), price = new Float64Array(g.people.length);
  const around = g.byLook.slice(first, last + 1).flat();
  const legs = [];
  for (const [id, list] of pins) {
    list.forEach((a, k) => {
      const off = g.lastOn(id, g.people[a].l), next = list[k + 1] != null && g.people[list[k + 1]].l <= off ? list[k + 1] : null;
      const to = next != null ? g.people[next].l : Math.min(last, off);
      if (to > g.people[a].l) legs.push({id, a, b: next, last: to, path: [], before: k && legs.at(-1)?.id === id ? legs.at(-1) : null});
      users[a]++;
    });
  }
  for (let round = 1; round <= o.rounds; round++) {
    let moved = false, clash = false;
    for (const leg of legs) {
      const mine = leg.b == null ? leg.path : leg.path.filter(n => n !== leg.b);   // a mark counts as used throughout
      for (const n of mine) users[n]--;
      for (const n of around) price[n] = users[n] * o.share * round / o.rounds + grudge[n];
      keepOff(g, price, leg.id);
      if (leg.b != null) price[leg.b] = 0;
      const path = cheapest(g, o, leg.a, leg.b, leg.last, price, looks?.get(leg.id), o.join && leg.before?.path.at(-1) === leg.a ? leg.before.path.last : -1);
      if (path.length !== leg.path.length || path.some((n, k) => n !== leg.path[k])) moved = true;
      leg.path = path;
      for (const n of path) if (n !== leg.b) users[n]++;
    }
    for (const n of around) if (users[n] > 1) { grudge[n] += o.share * 0.15 * (users[n] - 1); clash = true; }
    if (!clash && !moved) break;
  }
  const paths = new Map([...pins].map(([id, list]) => [id, new Set(list)]));
  for (const leg of legs) for (const n of leg.path) paths.get(leg.id).add(n);
  return new Map([...paths].map(([id, set]) => [id, [...set].sort((a, b) => g.people[a].l - g.people[b].l || a - b)]));
}

/**
 * What each player looks like, learned from the paths so far: Map id → each person's cost, or null. Only from where
 * the paths are near the player's own marks (pins): further off they may be on someone else, whose look would then
 * be learned as theirs and keep them there.
 */
function looksFrom(g, o, paths, pins) {
  const uses = new Map();
  for (const path of paths.values()) for (const n of path) uses.set(n, (uses.get(n) ?? 0) + 1);
  const examples = [];
  for (const [id, path] of paths) {
    const marks = pins.get(id).map(n => g.people[n].t);
    for (const n of path) {
      const {t, two, p} = g.people[n];
      if (uses.get(n) !== 1 || two || p.team === 'them') continue;
      if (marks.some(mark => Math.abs(mark - t) <= o.looksFor)) examples.push({id, person: p});
    }
  }
  const costs = learnLooks(examples, [...paths.keys()]);
  if (!costs) return null;
  const out = new Map([...paths.keys()].map(id => [id, new Float64Array(g.people.length)]));
  g.people.forEach(({p, two}, n) => {
    const each = two ? null : costs(p);
    if (each) for (const [id, c] of each) out.get(id)[n] = o.looks * Math.min(o.looksMax, c);
  });
  return out;
}

/** Two sets of costs (Map id → [cost per person]) as one; either may be null. */
function added(a, b) {
  if (!a || !b) return a ?? b;
  return new Map([...a].map(([id, costs]) => [id, costs.map((c, n) => c + b.get(id)[n])]));
}

const LINE = 1;       // yards past the line: where someone outside the field is kept, as they aren't followed there
const STAYED = 2;     // yards: marked this close together, with no box at one of them, they were down in between
const SHORT = 0.75;   // of a standing player's height: the box of someone who's down

/**
 * Where players are said to be without a box: [{l, id, x, y, lens, index?, between?}]. A mark made on the spot
 * (loose), or nowhere near anyone found, is that player whatever the boxes say. Marked twice in about one place, with no
 * box at one of them, they were down there. Marked outside the lines, a player is kept at the line (wait) until
 * they're found again: the finder hardly sees anyone out there. between is each look in that time, with the index of a low box there if one was found.
 */
export function lying(rec, frames, lookAt, lastOn = () => Infinity, o = SOLVER) {
  const {length, width} = rec.size ?? {length: Infinity, width: Infinity};
  const past = ({x, y}) => Math.max(-x, x - length, -y, y - width);
  const toLine = ({x, y}) => ({x: Math.max(-LINE, Math.min(length + LINE, x)), y: Math.max(-LINE, Math.min(width + LINE, y))});
  const marks = new Map(), out = [];
  for (const frame of [...frames].sort((a, b) => a.time_s - b.time_s)) {
    const l = lookAt.get(Math.round(frame.time_s * 1000));
    if (l == null) continue;
    for (const {player_id: id, u, v, loose} of frame.players) {
      const spot = F.pixelToField(rec.fit, u, v);
      if (!spot) continue;
      const none = !!loose || !rec.looks[l].people.some(p => Math.hypot(p.x - spot.x, p.y - spot.y) <= 1.5);
      const out = past(spot) > o.edge;
      marks.set(id, [...(marks.get(id) ?? []), {l, ...(none && out ? toLine(spot) : spot), none, out, lens: v >= F.PANORAMA / 2 ? 1 : 0}]);
    }
  }
  for (const [id, list] of marks) {
    list.forEach((a, k) => {
      if (a.none) out.push({l: a.l, id, x: a.x, y: a.y, lens: a.lens, ...(a.out && {out: true})});
      const b = list[k + 1];
      if (!b || !(a.none || b.none) || b.l > lastOn(id, a.l) || Math.hypot(b.x - a.x, b.y - a.y) > STAYED) return;
      for (let l = a.l + 1; l < b.l; l++) {
        const share = (l - a.l) / (b.l - a.l), x = a.x + share * (b.x - a.x), y = a.y + share * (b.y - a.y);
        let low = null, gap = 1.5;
        rec.looks[l].people.forEach((p, index) => {
          const d = Math.hypot(p.x - x, p.y - y);
          if (d < gap && p.team !== 'them' && (p.box?.score ?? 1) >= SOLVER.sure && p.box?.h < SHORT * p.expected) { gap = d; low = index; }
        });
        out.push({l, id, x, y, lens: a.lens, between: true, ...(low == null ? {} : {index: low})});
      }
    });
    outside(id, list);
  }
  return out;

  /** Around each mark outside the lines, up to the marks either side: the boxes past the line, and waiting at it. */
  function outside(id, list) {
    const seen = new Set(out.filter(spot => spot.id === id).map(spot => spot.l)), boxes = new Set();
    list.forEach((a, k) => {
      if (!a.out) return;
      const at = toLine(a), from = list[k - 1]?.l ?? 0, to = Math.min(list[k + 1]?.l ?? Infinity, lastOn(id, a.l), rec.looks.length - 1);
      for (let l = from; l <= to; l++) {
        const after = rec.looks[l].t - rec.looks[a.l].t, away = Math.abs(after);
        if (after > o.waitFor || after < -o.waitBefore) continue;
        rec.looks[l].people.forEach((p, index) => {
          if (past(p) <= o.edge || (p.box?.score ?? 1) < o.least || boxes.has(`${l}|${index}`) || Math.hypot(p.x - a.x, p.y - a.y) > o.maxSpeed * away + 3) return;
          boxes.add(`${l}|${index}`);
          out.push({l, id, index, out: true});
        });
        if (l === from || l === to || l === a.l || seen.has(l)) continue;
        seen.add(l);
        out.push({l, id, ...at, lens: a.lens, wait: true, out: true});
      }
    });
  }
}

/**
 * A recording ready to be solved again and again as marks change. rec: with each person's team (withTeams).
 * solve(frames): the start and the marks → {placed: per look, Map id → {index, shared}, carried: per look,
 * Map id → {x, y} where a player wasn't found}. hidden(frames): scores it, each mark hidden in turn (after a solve).
 */
export function createSolver(rec, options = {}) {
  const o = {...SOLVER, ...options};
  let g = buildGraph(rec, o), spots = '[]', lies = [];
  const recognising = o.seen && hasSeen(rec), before = recognising ? gather(rec.before) : null;
  const lookAt = new Map(rec.looks.map((look, l) => [Math.round(look.t * 1000), l]));
  const last = rec.looks.length - 1;
  /** The last look a player on at look l is on for. */
  const lastOn = (id, l) => {
    const off = rec.subs?.length ? offAfter(rec, id, rec.looks[l].t) : Infinity;
    if (off === Infinity) return last;
    const first = rec.looks.findIndex(look => look.t >= off - 1e-6);
    return first < 0 ? last : first - 1;
  };
  g.lastOn = lastOn;
  /** The marks taken in: spots without a box (the graph is built again only when those change) and strangers' shirts. */
  const takeIn = frames => {
    const found = lying(rec, frames, lookAt, lastOn, o), now = JSON.stringify(found);
    if (now !== spots) {
      spots = now;
      lies = found;
      g = buildGraph(rec, o, found.filter(spot => spot.index == null || spot.out));
      g.lastOn = lastOn;
      looks = null;
    }
    knowStrangers(g, o, rec, frames);
  };
  /** Who each mark is on: the nearest person found, within 1.5 yd; or the spot itself, for one without a box. */
  const pinOf = (frame, player) => {
    const l = lookAt.get(Math.round(frame.time_s * 1000));
    const spot = l != null && F.pixelToField(rec.fit, player.u, player.v);
    if (!spot) return null;
    const own = g.held.get(`${l}|${player.player_id}`);
    if (own != null) return own;
    let best = null, gap = 1.5;
    for (const n of g.byLook[l]) {
      if (g.people[n].back || g.people[n].held || (g.people[n].only ?? player.player_id) !== player.player_id) continue;   // marks are at the box's feet (see settle)
      const d = Math.hypot(g.people[n].x - spot.x, g.people[n].y - spot.y);
      if (d <= gap) { gap = d; best = n; }
    }
    return best;
  };
  const pinsFrom = frames => {
    const pins = new Map();
    for (const frame of [...frames].sort((a, b) => a.time_s - b.time_s)) {
      for (const player of frame.players) {
        const n = pinOf(frame, player);
        if (n != null) pins.set(player.player_id, [...(pins.get(player.player_id) ?? []), n]);
      }
    }
    return pins;
  };
  /** With where they stayed in between, for those who were down (see lying). */
  const withLying = pins => {
    for (const {l, id, index, between} of lies) {
      if (!between || !pins.has(id)) continue;
      const n = index == null ? g.held.get(`${l}|${id}`) : g.idOf[l].get(index);
      if (n != null) pins.get(id).push(n);
    }
    for (const list of pins.values()) list.sort((a, b) => g.people[a].l - g.people[b].l);
    return pins;
  };
  let looks = null;
  return {
    solve(frames) {
      takeIn(frames);
      const pins = settle(g, o, withLying(pinsFrom(frames)), last);
      let paths = bargain(g, o, pins, knownColour(g, o, pins, null), 0, last);
      for (let k = 0; k < (recognising ? o.seenTimes : 1); k++) {
        looks = o.looks ? looksFrom(g, o, paths, pins) : null;
        if (recognising) looks = added(looks, recognise(g, paths, pins, {before, weight: o.seen, most: o.seenMost}));
        if (looks) paths = bargain(g, o, pins, knownColour(g, o, pins, looks), 0, last);
      }
      const placed = rec.looks.map(() => new Map()), carried = rec.looks.map(() => new Map());
      const uses = new Map();
      const box = n => g.people[n].l * 1000 + g.people[n].index;   // two in one tall box share it as well
      for (const path of paths.values()) for (const n of path) uses.set(box(n), (uses.get(box(n)) ?? 0) + 1);
      for (const [id, path] of paths) {
        path.forEach((n, k) => {
          const a = g.people[n], next = g.people[path[k + 1]], b = next && next.l <= g.lastOn(id, a.l) ? next : null;
          if (a.held) carried[a.l].set(id, {x: a.x, y: a.y, held: true, ...(a.out && {out: true})});
          else placed[a.l].set(id, {index: a.index, faint: (a.p.box?.score ?? 1) < o.sure, shared: uses.get(box(n)) > 1, behind: false});
          // not found in between: carried on in a straight line
          for (let l = a.l + 1; b && l < b.l; l++) {
            const share = (rec.looks[l].t - a.t) / (b.t - a.t);
            carried[l].set(id, {x: a.x + share * (b.x - a.x), y: a.y + share * (b.y - a.y)});
          }
        });
      }
      return {placed, carried};
    },
    /** How well it does between marks: each hidden in turn, solved again from the marks either side. Slow with many
     * marks, so it goes a mark at a time: yields the score so far, {right, of, done: 0–1}. */
    * hidden(frames) {
      takeIn(frames);
      const sorted = [...frames].sort((a, b) => a.time_s - b.time_s);
      const score = {right: 0, of: 0, done: 0};
      const all = sorted.map(frame => pinsFrom([frame]));
      for (let k = 1; k < sorted.length - 1; k++) {
        const pins = new Map();
        let from = last, upTo = 0;
        for (const id of new Set(all.flatMap(m => [...m.keys()]))) {
          const before = all.slice(0, k).findLast(m => m.has(id))?.get(id), after = all.slice(k + 1).find(m => m.has(id))?.get(id);
          if (!before) continue;
          pins.set(id, [...before, ...(after ?? [])]);
          from = Math.min(from, g.people[before[0]].l);
          upTo = Math.max(upTo, after ? g.people[after[0]].l : 0);
        }
        const l = lookAt.get(Math.round(sorted[k].time_s * 1000));
        if (l == null) continue;
        const settled = settle(g, o, pins, Math.max(l, upTo));
        const paths = bargain(g, o, settled, knownColour(g, o, settled, looks), from, Math.max(l, upTo));
        for (const player of sorted[k].players) {
          const spot = F.pixelToField(rec.fit, player.u, player.v);
          if (!spot || g.held.has(`${l}|${player.player_id}`)) continue;   // no box to find them by
          score.of++;
          const n = paths.get(player.player_id)?.find(q => g.people[q].l === l);
          if (n != null && Math.hypot(g.people[n].p.x - spot.x, g.people[n].p.y - spot.y) <= 1.5) score.right++;
        }
        score.done = k / Math.max(1, sorted.length - 2);
        yield score;
      }
    },
  };
}

const APART = 1.5;       // yards: closer than this, two answers agree
const DOUBT_LOOKS = 2;   // shorter disagreements aren't worth showing

/**
 * A replay's result (see replay.js) with the solver's paths in place of the tracker's: looks and tracks are
 * the solver's; where the two put a player on different people, that's a doubt (on the first marked point,
 * two mistakes in three or more were among them): placed[id].doubt, and an event for each stretch.
 */
export function solved(rec, result, solver, frames) {
  const {placed, carried} = solver.solve(frames);
  const lookAt = new Map(rec.looks.map((look, l) => [Math.round(look.t * 1000), l]));
  const tracks = new Map([...result.tracks.keys()].map(id => [id, []]));
  const events = [], open = new Map();
  const close = id => {
    const run = open.get(id);
    open.delete(id);
    if (run?.looks >= DOUBT_LOOKS) {
      events.push({t: run.t, kind: 'doubt', ids: [id], text: `not sure: ${id} (${(run.until - run.t + 0.25).toFixed(1)} s)`});
    }
  };
  const looks = result.looks.map(entry => {
    const l = lookAt.get(Math.round(entry.t * 1000)), people = rec.looks[l].people;
    const mine = new Map(), coasting = new Map(carried[l]);
    for (const id of result.tracks.keys()) {
      const at = placed[l].get(id), was = entry.placed.get(id);
      // not solved from here (no mark of them yet): as the tracker had it
      if (!at) {
        if (!coasting.has(id) && was && !placed.slice(0, l).some(m => m.has(id))) mine.set(id, was);
        close(id);
        continue;
      }
      const p = people[at.index], q = was && people[was.index];
      const doubt = !q || Math.hypot(p.x - q.x, p.y - q.y) > APART;
      mine.set(id, {...at, doubt});
      tracks.get(id).push({t: entry.t, x: p.x, y: p.y, how: doubt ? 'doubt' : at.shared ? 'shared' : ''});
      if (!doubt) close(id);
      else open.set(id, {t: open.get(id)?.t ?? entry.t, until: entry.t, looks: (open.get(id)?.looks ?? 0) + 1});
    }
    return {t: entry.t, placed: mine, coasting};
  });
  for (const id of [...open.keys()]) close(id);
  events.sort((a, b) => a.t - b.t);
  return {...result, looks, tracks, events};
}

/** Whether a moment has enough marked to count as a check: most of the players on then. */
export const isCheck = (rec, frame) => frame.players.length >= Math.ceil((rec.players ? playing(rec, frame.time_s).length : 7) * 0.6);

/**
 * The stretches between checks: [{from, to, open, last}], leaving out breaks in play for a substitution. open: it
 * starts as play goes on after one, with no check there; last: it runs to the point's end.
 */
export function betweenChecks(rec) {
  const start = rec.frames[0].time_s, end = Math.min(rec.point?.end_s ?? Infinity, rec.looks.at(-1).t);
  const times = [start, ...rec.frames.slice(1).filter(f => isCheck(rec, f) && f.time_s < end).map(f => f.time_s), end];
  const stops = breaks(rec), out = [];
  for (let k = 1; k < times.length; k++) {
    const to = times[k], last = k === times.length - 1;
    let from = times[k - 1], open = false;
    for (const stop of stops) {
      if (stop.to <= from || stop.from >= to) continue;
      if (stop.from > from) out.push({from, to: stop.from, open, last: false});
      from = Math.min(to, stop.to);
      open = stop.to < to;
    }
    if (to > from) out.push({from, to, open, last});
  }
  return out;
}

/**
 * Where to check next: the middle of the longest stretch without a check (a moment with most of the players
 * marked); or its start, if that's play going on after a substitution, as everyone has moved about since the last.
 * Evenly spread checks did as well as ones placed where the tracking looked doubtful.
 * {t, gap: seconds without a check}, or null.
 */
export function nextCheck(rec) {
  let best = null;
  for (const {from, to, open, last} of betweenChecks(rec)) {
    const gap = to - from;
    // the last stretch has nothing after it to lean on: a bit past its middle
    if (!best || gap > best.gap) best = {gap, t: open ? from : from + gap * (last ? 0.6 : 0.5)};
  }
  if (!best || best.gap < 1) return null;
  return {...best, t: rec.looks.reduce((a, b) => (Math.abs(b.t - best.t) < Math.abs(a.t - best.t) ? b : a)).t};
}
