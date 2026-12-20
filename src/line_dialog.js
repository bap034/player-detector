// The "Place the line" dialog: a frame of the panorama at a point's pull, the people found on the field
// (src/person_detector.js, run here on this computer), each team told apart by jersey colour, and the
// point's line from the stats to match to them. The user picks a name and clicks that player; the page
// keeps only where each player's feet were (panorama pixels) and the stats' id for them.
//
// The user can step through the point a second at a time: at each new moment, every player is carried on to
// whoever is found nearest where they were heading (src/line_placement.js: predict, follow), as a guess to
// check. A player nobody is near enough is left for the user to click. Each moment worked on is a frame.
// Follow does the stepping itself, four looks a second, to the point's end, with a tracker that keeps players
// it can't see for a moment (src/line_placement.js: createTracker, trackStep), and stops to ask when it has
// lost a player for 2 s or two players could have swapped.
import * as F from './field_calibration.js';
import * as P from './line_placement.js';
import {detectPeople} from './person_detector.js';
import {createPanoramaStage, drawFieldLines, fieldMapBase, mapPoint, clock} from './panorama_stage.js';

const $ = id => document.getElementById(id);
const THEM = 'rgba(170,180,195,0.6)';
const OTHER = 'rgba(255,255,255,0.3)';

let s = null;            // the open dialog's state
let loadedOnce = false;  // the detector has loaded in this page (later runs need no download)

const keyOf = seconds => Math.round(seconds * 1000);
const NONE = new Map();

/**
 * Opens the dialog.
 * file: the panorama File. fit: the camera solved from the field's corners. size: the field's size.
 * colors: {us, them} jersey colours ('#rrggbb' or null). players: the point's line [{id, name, number}].
 * saved: the point's line as saved ({frames: [{time_s, players: [{player_id, u, v, guess?}]}]}) or null.
 * at_s: the pull; until_s: the point's end (Follow stops there). title: the dialog's heading.
 * onSave({frames}) is called on Save.
 */
export function openLineDialog({file, fit, size, colors, players, saved, at_s, until_s = Infinity, title, onSave}) {
  stopFollowing();
  s?.stage?.close();
  const known = new Set(players.map(player => player.id));
  // frames: time (ms) → {time_s, players: Map id → {u, v, guess}, carried (players were carried on to it)}
  const frames = new Map((saved?.frames ?? []).map(frame => [keyOf(frame.time_s), {
    time_s: frame.time_s, carried: true,
    players: new Map(frame.players.filter(p => known.has(p.player_id)).map(p => [p.player_id, {u: p.u, v: p.v, guess: Boolean(p.guess)}])),
  }]));
  s = {
    fit, size, colors, players, onSave, frames, until_s, following: null, tracker: null, doubts: new Set(), asked: new Map(), onFound: null,
    selected: null, changed: false, people: [], cache: new Map(), token: 0, areas: P.searchAreas(fit, size),
  };
  $('line-title').textContent = title;
  s.stage = createPanoramaStage({
    stage: $('line-stage'), canvas: $('line-canvas'), loupe: $('line-loupe'), seekInput: $('line-seek'), timeLabel: $('line-time'),
    file, at_s: duration => Math.min(saved?.frames?.[0]?.time_s ?? at_s ?? 0, duration - 0.1),
    overlay: drawOverlay,
    loupeFocus: () => (s?.selected && placedHere().get(s.selected)) ?? null,
    loupeMarks: () => [...placedHere()].filter(([id]) => !(s.stage.hover == null && id === s.selected))
      .map(([id, at]) => ({...at, color: id === s.selected ? '#3d8bfd' : '#ffffff'})),
    onClick: ({u, v}) => {
      if (!s.selected) return;
      const person = P.personAt(s.people, u, v);
      place(s.selected, person ? {u: person.u, v: person.v} : {u, v});
    },
    onFrame: find,
  });
  s.selected = nextUnplaced(null);
  $('line-dialog').showModal();
  s.stage.fitView();
  render();
}

/** The frame at the moment shown (made when `create`), and the players placed in it. */
function here(create = false) {
  const key = keyOf(s.stage.time);
  let frame = s.frames.get(key);
  if (!frame && create) {
    frame = {time_s: key / 1000, players: new Map(), carried: false};
    s.frames.set(key, frame);
  }
  return frame ?? null;
}
const placedHere = () => here()?.players ?? NONE;

function nextUnplaced(after) {
  const ids = s.players.map(player => player.id);
  const placed = placedHere();
  const start = after ? ids.indexOf(after) + 1 : 0;
  return ids.slice(start).concat(ids.slice(0, start)).find(id => !placed.has(id)) ?? after ?? ids[0] ?? null;
}

/** A change at a moment makes the guesses after it stale: they're carried on again when next shown. */
function forgetGuessesAfter(time_s) {
  for (const [key, frame] of s.frames) {
    if (frame.time_s <= time_s) continue;
    for (const [id, at] of frame.players) if (at.guess) frame.players.delete(id);
    frame.carried = false;
    if (!frame.players.size) s.frames.delete(key);
  }
}

function changedHere(frame) {
  if (s.tracker) s.tracker.stale = true;
  forgetGuessesAfter(frame.time_s);
  if (!frame.players.size && frame.carried === false) s.frames.delete(keyOf(frame.time_s));
  s.changed = true;
}

function place(id, at) {
  stopFollowing();
  const frame = here(true);
  s.doubts.delete(id);
  // one player per spot: whoever stood here before is taken off it
  for (const [other, spot] of frame.players) {
    if (other !== id && Math.hypot(spot.u - at.u, spot.v - at.v) < 0.5) frame.players.delete(other);
  }
  frame.players.set(id, {u: at.u, v: at.v, guess: false});
  changedHere(frame);
  s.selected = nextUnplaced(id);
  render();
}

function unplace(id) {
  stopFollowing();
  const frame = here();
  if (!frame?.players.delete(id)) return;
  changedHere(frame);
  s.selected = id;
  render();
}

/** Accepts every guess at this moment as right. */
function acceptGuesses() {
  const frame = here();
  const guesses = [...(frame?.players.values() ?? [])].filter(at => at.guess);
  if (!guesses.length) return;
  for (const at of guesses) at.guess = false;
  s.doubts.clear();
  changedHere(frame);
  render();
}

/** Moves to another moment; the players are carried on to it once its people are found. */
function goTo(seconds) {
  if (keyOf(seconds) !== keyOf(s.stage.time)) s.doubts = new Set();
  s.people = [];
  s.stage.seek(Math.max(0, seconds));
  if (placedHere().has(s.selected)) s.selected = nextUnplaced(s.selected);
  render();
}

/**
 * Carries the players not placed at this moment on from the nearest moments they were placed at, each to
 * whoever was found nearest where they were heading. Once per moment, until a change earlier makes it stale.
 */
function carry() {
  const frame = here(true);
  if (!frame.carried) carryTo(frame);
  if (!frame.players.size) s.frames.delete(keyOf(frame.time_s));
  if (placedHere().has(s.selected)) s.selected = nextUnplaced(s.selected);
}

function carryTo(frame) {
  frame.carried = true;
  const t = frame.time_s;
  const wanted = [];
  for (const player of s.players) {
    if (frame.players.has(player.id)) continue;
    const history = [];
    for (const other of s.frames.values()) {
      const at = other !== frame && other.players.get(player.id);
      const ground = at && F.pixelToField(s.fit, at.u, at.v);
      if (ground) history.push({t: other.time_s, x: ground.x, y: ground.y});
    }
    const expected = P.predict(history, t);
    if (expected) wanted.push({id: player.id, ...expected});
  }
  const taken = [...frame.players.values()];
  const free = s.people.filter(person => !taken.some(spot => Math.hypot(spot.u - person.u, spot.v - person.v) < 0.5));
  for (const {id, index} of P.follow(wanted, free)) {
    frame.players.set(id, {u: free[index].u, v: free[index].v, guess: true});
    s.changed = true;
  }
}

// ---- following on its own

const STEP = 0.25;   // seconds between looks while following (players move a yard or two)
const KEEP = 0.45;   // seconds between the moments kept from following (the rest are between them)

/**
 * The tracker (src/line_placement.js: createTracker), started from the moments worked on so far: each player
 * from where they were last placed, up to 4 s before t, and how fast they were going then.
 */
function trackerFrom(t) {
  const tracker = P.createTracker([], {fit: s.fit});
  tracker.asked = s.asked;
  const sorted = [...s.frames.values()].filter(frame => frame.time_s <= t + 1e-6).sort((a, b) => a.time_s - b.time_s);
  for (const player of s.players) {
    const spots = [];
    for (const frame of sorted) {
      const at = frame.players.get(player.id);
      const ground = at && F.pixelToField(s.fit, at.u, at.v);
      if (ground && frame.time_s >= t - tracker.options.forgetAfter) spots.push({t: frame.time_s, x: ground.x, y: ground.y});
    }
    const last = spots[spots.length - 1];
    if (!last) continue;
    const from = spots.slice().reverse().find(spot => last.t - spot.t >= 0.4 && last.t - spot.t <= 1.5) ?? null;
    P.placeTrack(tracker, {id: player.id, ...last}, from);
    // already missing when Follow starts again: not asked about a second time
    if (t - last.t >= 1) tracker.tracks.get(player.id).lostSaid = true;
  }
  return tracker;
}

/**
 * Follows the players through the point on its own, several looks a second, until the point ends, or it
 * loses a player or isn't sure who's who: then it stops at that moment and says so.
 */
async function startFollowing() {
  if (!s || s.following) return;
  // carrying on from where it stopped, with nothing changed: the same tracker, which knows how fast everyone was going
  const same = s.tracker && !s.tracker.stale && keyOf(s.tracker.at) === keyOf(s.stage.time);
  const tracker = s.tracker = same ? s.tracker : trackerFrom(s.stage.time);
  if (!tracker.tracks.size) { setFindState('Place the players first, then Follow.'); return; }
  const run = s.following = {};
  let lastKept = s.stage.time;
  const between = [];   // moments looked at but not kept (shown while following, dropped after)
  render();
  let why = null;
  while (s && s.following === run) {
    const next = Math.round((s.stage.time + STEP) * 1000) / 1000;
    if (next > Math.min(s.until_s, s.stage.video.duration - 0.1)) { why = `Followed to the end of the point (${clock(s.stage.time)}).`; break; }
    const found = new Promise(resolve => { s.onFound = resolve; });
    goTo(next);
    const result = await found;
    if (!s || s.following !== run) {
      if (s) { dropBetween(between); render(); }
      return;
    }
    if (result.error) { why = `Stopped: couldn't find the players (${result.error}).`; break; }
    const t = s.stage.time;
    const {placed, lost, pairs} = P.trackStep(tracker, t, s.people);
    tracker.at = t;
    const frame = here(true);
    frame.carried = true;
    for (const [id, at] of placed) {
      if (frame.players.get(id)?.guess === false) continue;   // placed here by the user before
      const person = s.people[at.index];
      frame.players.set(id, {u: person.u, v: person.v, guess: true});
    }
    const doubtful = [...new Set(pairs.flat())];
    const ask = [...new Set([...lost, ...doubtful])];
    // keep a moment every half second or so, and every moment it stops at
    if (!ask.length && t - lastKept < KEEP && ![...frame.players.values()].some(at => !at.guess)) {
      between.push(keyOf(frame.time_s));
    } else if (frame.players.size) {
      lastKept = t;
      s.changed = true;
    } else {
      s.frames.delete(keyOf(frame.time_s));
    }
    s.lastShown = frame.players;
    setFindState(`Following… ${clock(t)} (F to stop)`);
    render();
    if (ask.length) {
      s.doubts = new Set(ask);
      const names = ids => s.players.filter(player => ids.includes(player.id))
        .map(player => player.number ? `${player.number} ${player.name}` : player.name).join(', ');
      why = `Stopped at ${clock(t)}.` + (lost.length ? ` Lost: ${names(lost)}.` : '') +
        (doubtful.length ? ` Not sure who's who: ${names(doubtful)}.` : '') +
        ' Click each where they are (pick them in the list first), then Follow to carry on.';
      s.selected = s.players.find(player => ask.includes(player.id))?.id ?? s.selected;
      break;
    }
  }
  if (s?.following === run) {
    s.following = null;
    dropBetween(between);
    if (why) setFindState(why);
    render();
  } else if (s) {
    dropBetween(between);
  }
}

/** Drops the moments Follow looked at between the ones it keeps (all but the one shown, and any changed since). */
function dropBetween(keys) {
  const shown = keyOf(s.stage.time);
  for (const key of keys) {
    const frame = s.frames.get(key);
    if (key !== shown && frame && ![...frame.players.values()].some(at => !at.guess)) s.frames.delete(key);
  }
}

function stopFollowing() {
  if (!s?.following) return;
  s.following = null;
  s.onFound?.({stopped: true});
  s.onFound = null;
  setFindState(`Stopped following at ${clock(s.stage.time)}.`);
  render();
}

/** Tells a waiting Follow what this moment's find came to. */
function reportFound(result) {
  const done = s?.onFound;
  if (!done) return;
  s.onFound = null;
  done(result ?? {});
}

// ---- finding the people on the field

async function find() {
  if (!s) return;
  const key = Math.round(s.stage.time * 1000);
  const token = ++s.token;
  if (s.cache.has(key)) {
    s.people = s.cache.get(key);
    if (!s.following) carry();
    render();
    reportFound({});
    return;
  }
  s.people = [];
  const frame = s.stage.frame;
  const k = frame.width / F.PANORAMA;   // frame pixels per panorama pixel (1 for Veo's 2048 panorama)
  if (!s.following) setFindState(loadedOnce ? 'Finding the players…' : 'Loading the player finder (about 65 MB the first time; your browser keeps it)…');
  render();
  try {
    const areas = s.areas.map(a => ({x: a.x * k, y: a.y * k, w: a.w * k, h: a.h * k, lens: a.lens}));
    const found = await detectPeople(frame, areas, {
      onProgress: (done, total) => {
        loadedOnce = true;
        if (s && token === s.token && !s.following) setFindState(`Finding the players… ${Math.round(done / total * 100)}%`);
      },
    });
    if (!s || token !== s.token) return;
    const boxes = found.map(b => ({...b, x: b.x / k, y: b.y / k, w: b.w / k, h: b.h / k}));
    const people = P.onField(boxes, s.fit, s.size);
    const ctx = frame.getContext('2d', {willReadFrequently: true});
    const labs = people.map(person => {
      const r = P.torsoRect(person.box);
      return P.medianLab(ctx.getImageData(r.x * k, r.y * k, Math.max(1, r.w * k), Math.max(1, r.h * k)).data);
    });
    // one split learned over the point, not one per look (which moves with the light and who's in view)
    if (s.colors.us && s.colors.them) s.teamSplit ??= P.createTeamSplit(s.colors.us, s.colors.them, {size: s.size});
    const teams = s.teamSplit ? s.teamSplit.teams(people.map((person, index) => ({...person, lab: labs[index]}))) : labs.map(() => null);
    people.forEach((person, index) => { person.team = teams[index]; });
    s.cache.set(key, people);
    s.people = people;
    if (!s.following) carry();
    const ours = people.filter(person => person.team === 'us').length;
    if (!s.following) setFindState(s.colors.us && s.colors.them
      ? `Found ${ours} of your team's players and ${people.length - ours} others on the field.`
      : `Found ${people.length} people on the field. Set both team colours in the setup to tell the teams apart.`);
    render();
    reportFound({});
  } catch (error) {
    if (s && token === s.token) {
      setFindState(`Couldn't find the players: ${error.message}. You can still click each player where they stand.`);
      reportFound({error: error.message});
    }
  }
}

function setFindState(text) {
  $('line-find-state').textContent = text;
}

// ---- drawing

const label = player => player.number ? String(player.number) : player.name.split(/\s+/).map(word => word[0]).join('').slice(0, 2);

function drawOverlay(ctx, stage) {
  if (!s) return;
  if ($('line-lines').checked) drawFieldLines(ctx, stage, s.fit, s.size, 'rgba(61,139,253,0.45)');
  // while Follow looks at the next moment, the players stay where it last put them
  const placed = s.following && !here() ? (s.lastShown ?? NONE) : placedHere();
  const taken = [...placed.values()];
  if ($('line-boxes').checked) {
    for (const person of s.people) {
      const b = person.box;
      const at = stage.toScreen(b.x, b.y);
      const w = b.w * stage.view.scale, h = b.h * stage.view.scale;
      const mine = taken.some(spot => Math.hypot(spot.u - person.u, spot.v - person.v) < 0.5);
      if (person.team === 'us') {
        ctx.lineWidth = mine ? 1 : 3;
        ctx.strokeStyle = 'rgba(0,0,0,0.8)';
        ctx.strokeRect(at.x - 1, at.y - 1, w + 2, h + 2);
        ctx.lineWidth = mine ? 1 : 2;
        ctx.strokeStyle = s.colors.us;
      } else {
        ctx.lineWidth = 1;
        ctx.strokeStyle = person.team === 'them' ? THEM : OTHER;
      }
      ctx.setLineDash(person.team === 'us' || person.team === 'them' ? [] : [3, 3]);
      ctx.strokeRect(at.x, at.y, w, h);
      ctx.setLineDash([]);
    }
  }
  for (const player of s.players) {
    const spot = placed.get(player.id);
    if (!spot) continue;
    const person = s.people.find(p => Math.hypot(p.u - spot.u, p.v - spot.v) < 0.5);
    const feet = stage.toScreen(spot.u, spot.v);
    const top = person ? stage.toScreen(person.u, person.box.y) : {x: feet.x, y: feet.y - 24};
    const selected = player.id === s.selected;
    const doubt = s.doubts.has(player.id);
    ctx.fillStyle = selected ? '#3d8bfd' : '#ffffff';
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(feet.x, feet.y, 3.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fill();
    ctx.font = '600 12px system-ui, sans-serif';
    const text = label(player) + (spot.guess ? '?' : '');
    const w = ctx.measureText(text).width + 8;
    ctx.fillStyle = selected ? '#3d8bfd' : doubt ? '#d9822b' : spot.guess ? 'rgba(0,0,0,0.45)' : 'rgba(0,0,0,0.75)';
    ctx.fillRect(top.x - w / 2, top.y - 20, w, 17);
    if (spot.guess) {
      // a guess is outlined with dashes until the user accepts it
      ctx.setLineDash([3, 2]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#ffffff';
      ctx.strokeRect(top.x - w / 2 + 0.5, top.y - 19.5, w - 1, 16);
      ctx.setLineDash([]);
    }
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText(text, top.x, top.y - 7);
    ctx.textAlign = 'start';
  }
}

function render() {
  if (!s) return;
  const size = s.size;
  const placed = placedHere();
  const placedSpots = [...placed.values()];
  // the map: people found, then the placed players on top
  const people = s.people.map((person, index) => {
    if (placedSpots.some(spot => Math.hypot(spot.u - person.u, spot.v - person.v) < 0.5)) return '';
    const m = mapPoint(size, person);
    const style = person.team === 'us' && s.colors.us ? ` style="fill:${s.colors.us}"` : '';
    return `<g class="person ${person.team ?? ''}" data-person="${index}"><circle cx="${m.x}" cy="${m.y}" r="1.6"${style}/></g>`;
  }).join('');
  const players = s.players.map(player => {
    const spot = placed.get(player.id);
    const at = spot && F.pixelToField(s.fit, spot.u, spot.v);
    if (!at) return '';
    const m = mapPoint(size, at);
    const fill = player.id === s.selected ? 'var(--accent)' : s.colors.us ?? '#ffffff';
    return `<g class="player${player.id === s.selected ? ' selected' : ''}${spot.guess ? ' guess' : ''}" data-player="${player.id}">` +
      `<circle cx="${m.x}" cy="${m.y}" r="2.8" style="fill:${fill}"/><text x="${m.x}" y="${m.y + 1.2}">${escape(label(player))}</text></g>`;
  }).join('');
  $('line-map').innerHTML = fieldMapBase(size) + people + players;

  const elsewhere = new Set([...s.frames.values()].flatMap(frame => [...frame.players.keys()]));
  const list = $('line-players');
  list.replaceChildren();
  for (const player of s.players) {
    const spot = placed.get(player.id);
    const item = document.createElement('li');
    item.dataset.player = player.id;
    item.classList.toggle('selected', player.id === s.selected);
    item.classList.toggle('doubt', s.doubts.has(player.id));
    item.innerHTML = '<span class="num"></span><span class="what"></span><span class="state"></span>' +
      (spot ? '<button class="remove" title="Take this player off the picture, at this moment" aria-label="Remove">×</button>' : '');
    item.querySelector('.num').textContent = player.number ? String(player.number) : '';
    item.querySelector('.what').textContent = player.name;
    const state = item.querySelector('.state');
    const doubt = s.doubts.has(player.id);
    state.textContent = doubt ? (spot ? 'check' : 'lost') : spot ? (spot.guess ? 'guess' : 'placed') : elsewhere.has(player.id) ? 'not found' : '';
    state.title = doubt ? (spot ? 'Could have swapped with someone nearby: click them where they are, or Follow if right' : 'Lost here: click them where they are')
      : spot?.guess ? 'Carried on from a nearby moment: click them to confirm, or pick them and click the right person'
      : !spot && elsewhere.has(player.id) ? 'Placed at another moment, but nobody here was near enough: click them where they are' : '';
    list.append(item);
  }

  const count = s.players.filter(player => placed.has(player.id)).length;
  const guesses = placedSpots.filter(spot => spot.guess).length;
  const times = [...s.frames.values()].filter(frame => frame.players.size).map(frame => frame.time_s).sort((a, b) => a - b);
  const state = $('line-state');
  const all = count === s.players.length && count > 0 && !guesses;
  state.classList.toggle('good', all);
  state.textContent = (all ? `All ${count} placed at ${clock(s.stage.time)}.` : `${count} of ${s.players.length} placed at ${clock(s.stage.time)}.`) +
    (guesses ? ` ${guesses} ${guesses === 1 ? 'is a guess' : 'are guesses'} (dashed): click to fix, or Enter if right.` : '') +
    (times.length > 1 ? ` Followed ${clock(times[0])}–${clock(times[times.length - 1])}.` : count ? ' Follow (F) carries them through the point.' : '');
  $('line-save').disabled = !s.changed || Boolean(s.following);
  const follow = $('line-follow');
  follow.textContent = s.following ? 'Stop' : 'Follow';
  follow.title = s.following ? 'Stop following (F)' : 'Follow the players through the point on their own, stopping to ask when unsure (F)';
  follow.classList.toggle('active', Boolean(s.following));
  follow.disabled = !s.following && !count;
  for (const id of ['line-back', 'line-forward', 'line-seek', 'line-clear']) $(id).disabled = Boolean(s.following);
  s.stage.draw();
}

const escape = text => text.replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]);

// ---- wiring

let wired = false;
export function wireLineDialog() {
  if (wired) return;
  wired = true;
  $('line-players').addEventListener('click', event => {
    const item = event.target.closest('[data-player]');
    if (!item || !s) return;
    if (event.target.closest('.remove')) return unplace(item.dataset.player);
    s.selected = item.dataset.player;
    render();
  });
  $('line-map').addEventListener('click', event => {
    if (!s) return;
    const player = event.target.closest('[data-player]');
    if (player) {
      s.selected = player.dataset.player;
      render();
      return;
    }
    const person = event.target.closest('[data-person]');
    if (person && s.selected) {
      const found = s.people[Number(person.dataset.person)];
      if (found) place(s.selected, {u: found.u, v: found.v});
    }
  });
  $('line-seek').addEventListener('change', event => s && goTo(Number(event.target.value)));
  $('line-follow').addEventListener('click', () => s && (s.following ? stopFollowing() : startFollowing()));
  $('line-back').addEventListener('click', () => s && goTo(s.stage.time - 1));
  $('line-forward').addEventListener('click', () => s && goTo(s.stage.time + 1));
  $('line-lines').addEventListener('change', () => s?.stage.draw());
  $('line-boxes').addEventListener('change', () => s?.stage.draw());
  $('line-fit').addEventListener('click', () => s?.stage.fitView());
  $('line-clear').addEventListener('click', () => {
    const frame = s && here();
    if (!frame?.players.size) return;
    frame.players.clear();
    changedHere(frame);
    s.selected = nextUnplaced(null);
    render();
  });
  $('line-save').addEventListener('click', () => {
    stopFollowing();
    const frames = [...s.frames.values()].filter(frame => frame.players.size).sort((a, b) => a.time_s - b.time_s)
      .map(frame => ({time_s: frame.time_s, players: s.players.filter(player => frame.players.has(player.id)).map(player => {
        const {u, v, guess} = frame.players.get(player.id);
        return guess ? {player_id: player.id, u, v, guess} : {player_id: player.id, u, v};
      })}));
    s.onSave({frames});
    s.changed = false;
    $('line-dialog').close();
  });
  const ask = 'Close without saving the players you placed?';
  $('line-close').addEventListener('click', () => {
    const dialog = $('line-dialog');
    if (dialog.requestClose) dialog.requestClose();
    else if (!s?.changed || window.confirm(ask)) dialog.close();
  });
  $('line-dialog').addEventListener('cancel', event => {
    if (s?.changed && !window.confirm(ask)) event.preventDefault();
  });
  $('line-dialog').addEventListener('close', () => {
    stopFollowing();
    s?.stage.close();
    s = null;
  });
  $('line-dialog').addEventListener('keydown', event => {
    if (!s || event.target.closest('input')) return;
    if (/^[1-9]$/.test(event.key) && s.players[Number(event.key) - 1]) {
      s.selected = s.players[Number(event.key) - 1].id;
      render();
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && s.selected && placedHere().has(s.selected)) {
      event.preventDefault();
      unplace(s.selected);
    } else if (event.key === 'f' || event.key === 'F') {
      event.preventDefault();
      if (s.following) stopFollowing(); else startFollowing();
    } else if (s.following) {
      // stepping by hand waits until Follow stops
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      goTo(s.stage.time + (event.key === 'ArrowLeft' ? -1 : 1));
    } else if (event.key === 'Enter' && !event.target.closest('button')) {
      event.preventDefault();
      acceptGuesses();
    }
  });
}
