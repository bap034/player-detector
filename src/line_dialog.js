// The "Place the line" dialog: a frame of the panorama at a point's pull, the people found on the field
// (src/person_detector.js, run here on this computer), each team told apart by jersey colour, and the
// point's line from the stats to match to them. The user picks a name and clicks that player; the page
// keeps only where each player's feet were (panorama pixels) and the stats' id for them.
import * as F from './field_calibration.js';
import * as P from './line_placement.js';
import {detectPeople} from './person_detector.js';
import {createPanoramaStage, drawFieldLines, fieldMapBase, mapPoint, clock} from './panorama_stage.js';

const $ = id => document.getElementById(id);
const THEM = 'rgba(170,180,195,0.6)';
const OTHER = 'rgba(255,255,255,0.3)';

let s = null;            // the open dialog's state
let loadedOnce = false;  // the detector has loaded in this page (later runs need no download)

/**
 * Opens the dialog.
 * file: the panorama File. fit: the camera solved from the field's corners. size: the field's size.
 * colors: {us, them} jersey colours ('#rrggbb' or null). players: the point's line [{id, name, number}].
 * saved: the point's line as saved ({time_s, players: [{player_id, u, v}]}) or null. at_s: the pull.
 * title: the dialog's heading. onSave({time_s, players}) is called on Save.
 */
export function openLineDialog({file, fit, size, colors, players, saved, at_s, title, onSave}) {
  s?.stage.close();
  const known = new Set(players.map(player => player.id));
  s = {
    fit, size, colors, players, onSave,
    placed: new Map((saved?.players ?? []).filter(p => known.has(p.player_id)).map(p => [p.player_id, {u: p.u, v: p.v}])),
    placedAt: saved?.time_s ?? null,
    selected: null, changed: false, people: [], cache: new Map(), token: 0, areas: P.searchAreas(fit, size),
  };
  s.selected = nextUnplaced(null);
  $('line-title').textContent = title;
  s.stage = createPanoramaStage({
    stage: $('line-stage'), canvas: $('line-canvas'), loupe: $('line-loupe'), seekInput: $('line-seek'), timeLabel: $('line-time'),
    file, at_s: duration => Math.min(saved?.time_s ?? at_s ?? 0, duration - 0.1),
    overlay: drawOverlay,
    loupeFocus: () => (s?.selected && s.placed.get(s.selected)) ?? null,
    loupeMarks: () => [...s.placed].filter(([id]) => !(s.stage.hover == null && id === s.selected))
      .map(([id, at]) => ({...at, color: id === s.selected ? '#3d8bfd' : '#ffffff'})),
    onClick: ({u, v}) => {
      if (!s.selected) return;
      const person = P.personAt(s.people, u, v);
      place(s.selected, person ? {u: person.u, v: person.v} : {u, v});
    },
    onFrame: find,
  });
  $('line-dialog').showModal();
  s.stage.fitView();
  render();
}

function nextUnplaced(after) {
  const ids = s.players.map(player => player.id);
  const start = after ? ids.indexOf(after) + 1 : 0;
  return ids.slice(start).concat(ids.slice(0, start)).find(id => !s.placed.has(id)) ?? after ?? ids[0] ?? null;
}

function place(id, at) {
  // one player per spot: whoever stood here before is taken off it
  for (const [other, spot] of s.placed) {
    if (other !== id && Math.hypot(spot.u - at.u, spot.v - at.v) < 0.5) s.placed.delete(other);
  }
  s.placed.set(id, {u: at.u, v: at.v});
  s.placedAt = s.stage.time;
  s.changed = true;
  s.selected = nextUnplaced(id);
  render();
}

function unplace(id) {
  if (!s.placed.delete(id)) return;
  s.changed = true;
  s.selected = id;
  render();
}

/** Moves to another moment; players placed at this one are cleared (they stood somewhere else then). */
function goTo(seconds) {
  const target = Math.max(0, seconds);
  if (s.placed.size && s.placedAt !== null && Math.abs(target - s.placedAt) > 0.01) {
    const count = s.placed.size;
    if (!window.confirm(`Move to ${clock(target)}? The ${count} player${count === 1 ? '' : 's'} you placed at ${clock(s.placedAt)} ` +
      'will be cleared, since everyone has moved by then.')) {
      $('line-seek').value = String(s.stage.time);
      return;
    }
    s.placed.clear();
    s.placedAt = null;
    s.changed = true;
    s.selected = nextUnplaced(null);
  }
  s.stage.seek(target);
  render();
}

// ---- finding the people on the field

async function find() {
  if (!s) return;
  const key = Math.round(s.stage.time * 1000);
  const token = ++s.token;
  if (s.cache.has(key)) {
    s.people = s.cache.get(key);
    render();
    return;
  }
  s.people = [];
  const frame = s.stage.frame;
  const k = frame.width / F.PANORAMA;   // frame pixels per panorama pixel (1 for Veo's 2048 panorama)
  setFindState(loadedOnce ? 'Finding the players…' : 'Loading the player finder (about 65 MB the first time; your browser keeps it)…');
  render();
  try {
    const areas = s.areas.map(a => ({x: a.x * k, y: a.y * k, w: a.w * k, h: a.h * k, lens: a.lens}));
    const found = await detectPeople(frame, areas, {
      onProgress: (done, total) => {
        loadedOnce = true;
        if (s && token === s.token) setFindState(`Finding the players… ${Math.round(done / total * 100)}%`);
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
    const teams = s.colors.us && s.colors.them ? P.splitTeams(labs, s.colors.us, s.colors.them) : labs.map(() => ({team: null}));
    people.forEach((person, index) => { person.team = teams[index].team; });
    s.cache.set(key, people);
    s.people = people;
    const ours = people.filter(person => person.team === 'us').length;
    setFindState(s.colors.us && s.colors.them
      ? `Found ${ours} of your team's players and ${people.length - ours} others on the field.`
      : `Found ${people.length} people on the field. Set both team colours in the setup to tell the teams apart.`);
    render();
  } catch (error) {
    if (s && token === s.token) setFindState(`Couldn't find the players: ${error.message}. You can still click each player where they stand.`);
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
  const taken = [...s.placed.values()];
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
    const spot = s.placed.get(player.id);
    if (!spot) continue;
    const person = s.people.find(p => Math.hypot(p.u - spot.u, p.v - spot.v) < 0.5);
    const feet = stage.toScreen(spot.u, spot.v);
    const top = person ? stage.toScreen(person.u, person.box.y) : {x: feet.x, y: feet.y - 24};
    const selected = player.id === s.selected;
    ctx.fillStyle = selected ? '#3d8bfd' : '#ffffff';
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(feet.x, feet.y, 3.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fill();
    ctx.font = '600 12px system-ui, sans-serif';
    const text = label(player);
    const w = ctx.measureText(text).width + 8;
    ctx.fillStyle = selected ? '#3d8bfd' : 'rgba(0,0,0,0.75)';
    ctx.fillRect(top.x - w / 2, top.y - 20, w, 17);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText(text, top.x, top.y - 7);
    ctx.textAlign = 'start';
  }
}

function render() {
  if (!s) return;
  const size = s.size;
  const placedSpots = [...s.placed.values()];
  // the map: people found, then the placed players on top
  const people = s.people.map((person, index) => {
    if (placedSpots.some(spot => Math.hypot(spot.u - person.u, spot.v - person.v) < 0.5)) return '';
    const m = mapPoint(size, person);
    const style = person.team === 'us' && s.colors.us ? ` style="fill:${s.colors.us}"` : '';
    return `<g class="person ${person.team ?? ''}" data-person="${index}"><circle cx="${m.x}" cy="${m.y}" r="1.6"${style}/></g>`;
  }).join('');
  const players = s.players.map(player => {
    const spot = s.placed.get(player.id);
    const at = spot && F.pixelToField(s.fit, spot.u, spot.v);
    if (!at) return '';
    const m = mapPoint(size, at);
    const fill = player.id === s.selected ? 'var(--accent)' : s.colors.us ?? '#ffffff';
    return `<g class="player${player.id === s.selected ? ' selected' : ''}" data-player="${player.id}">` +
      `<circle cx="${m.x}" cy="${m.y}" r="2.8" style="fill:${fill}"/><text x="${m.x}" y="${m.y + 1.2}">${escape(label(player))}</text></g>`;
  }).join('');
  $('line-map').innerHTML = fieldMapBase(size) + people + players;

  const list = $('line-players');
  list.replaceChildren();
  for (const player of s.players) {
    const item = document.createElement('li');
    item.dataset.player = player.id;
    item.classList.toggle('selected', player.id === s.selected);
    item.innerHTML = '<span class="num"></span><span class="what"></span><span class="state"></span>' +
      (s.placed.has(player.id) ? '<button class="remove" title="Take this player off the picture" aria-label="Remove">×</button>' : '');
    item.querySelector('.num').textContent = player.number ? String(player.number) : '';
    item.querySelector('.what').textContent = player.name;
    item.querySelector('.state').textContent = s.placed.has(player.id) ? 'placed' : '';
    list.append(item);
  }

  const placed = s.players.filter(player => s.placed.has(player.id)).length;
  const state = $('line-state');
  state.classList.toggle('good', placed === s.players.length && placed > 0);
  state.textContent = placed === s.players.length && placed > 0
    ? `All ${placed} placed${s.placedAt !== null ? `, at ${clock(s.placedAt)}` : ''}.`
    : `${placed} of ${s.players.length} placed. A player you can't see can be left out.`;
  $('line-save').disabled = !s.changed;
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
  $('line-back').addEventListener('click', () => s && goTo(s.stage.time - 1));
  $('line-forward').addEventListener('click', () => s && goTo(s.stage.time + 1));
  $('line-lines').addEventListener('change', () => s?.stage.draw());
  $('line-boxes').addEventListener('change', () => s?.stage.draw());
  $('line-fit').addEventListener('click', () => s?.stage.fitView());
  $('line-clear').addEventListener('click', () => {
    if (!s?.placed.size) return;
    s.placed.clear();
    s.placedAt = null;
    s.changed = true;
    s.selected = nextUnplaced(null);
    render();
  });
  $('line-save').addEventListener('click', () => {
    const players = s.players.filter(player => s.placed.has(player.id))
      .map(player => ({player_id: player.id, ...s.placed.get(player.id)}));
    s.onSave({time_s: s.placedAt ?? s.stage.time, players});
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
    s?.stage.close();
    s = null;
  });
  $('line-dialog').addEventListener('keydown', event => {
    if (!s || event.target.closest('input')) return;
    if (/^[1-9]$/.test(event.key) && s.players[Number(event.key) - 1]) {
      s.selected = s.players[Number(event.key) - 1].id;
      render();
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && s.selected && s.placed.has(s.selected)) {
      event.preventDefault();
      unplace(s.selected);
    }
  });
}
