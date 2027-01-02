// The tracking lab: records what the player finder sees through a point (four looks a second), then runs
// the tracker over it again whenever a setting or a mark changes, and shows the picture, the field from
// above, every stop and jump, and the score. Not part of the site: nothing here is linked from it.
import * as F from '../src/field_calibration.js';
import * as P from '../src/line_placement.js';
import * as M from '../src/points_model.js';
import * as S from '../src/stats_import.js';
import {detectPeople} from '../src/person_detector.js';
import {createJoinedStage, outOfView} from './joined_stage.js';
import {createPanoramaStage, drawFieldLines, fieldMapBase, mapPoint, clock} from '../src/panorama_stage.js';
import {canSkipGrass, hasShirts, shirtLab} from './jerseys.js';
import {badges, byPerson, inkOn, place} from './labels.js';
import {PATCH, covered, hasLooks, lookOf} from './looks.js';
import {endAt, endOf, isAfter, pointOf, upToEnd, withEnd} from './point_end.js';
import {checkOf, doubled, progress, whileMarking} from './checks.js';
import {createSolver, nextCheck, solved} from './solver.js';
import {breaks, changeOff, changeOn, emptySpots, isOn, isUnnamed, nameSlot, playing, subOff, subOn, removeOff, removeOn} from './subs.js';
import {KIND, ON_FIELD, replay, withTeams, autoStart, switchTeam} from './replay.js';
import {openFieldDialog, wireFieldDialog} from '../src/field_dialog.js';
import {createFindView} from './find_view.js';
import {readFollow} from './follow.js';
import {hasSeen} from './recognise.js';
import {isChecked, lessonFrom, sameGame, shirtsFrom, suggestStart} from './earlier.js';

const $ = id => document.getElementById(id);
$('not-running').hidden = true;   // shown by the page itself until this code runs
const STEP = 0.25;        // seconds between looks, as Follow does
const THRESHOLD = 0.1;    // boxes kept from here up (the tracker decides what's sure)
const COLORS = ['#e6194b', '#3cb44b', '#ffe119', '#4363d8', '#f58231', '#911eb4', '#42d4f4', '#f032e6', '#bfef45', '#fabed4'];
const r2 = value => Math.round(value * 100) / 100;

const lab = {
  doc: null, panorama: null, follow: null, stage: null, games: [], names: new Map(),
  pointsData: null, pointsHandle: null, rec: null, teamed: null, tracked: null, result: null, base: null, options: {},
  index: 0, selected: null, recording: null, rereading: null, reading: null, solver: null, solving: null, playing: null, recHandle: null,
  own: false,    // the points were started here, not opened from a file
  finder: null,  // Find the points (find_view.js)
  earlier: [],   // points to learn from, {rec, name, lesson: null until it's worked out, failed}
};

// ---- files: opened with the buttons or dropped on the page, each told apart by what's in it. Where the
// browser allows (Chrome, Edge), the lab remembers which files they were (a reference to each, kept in this
// browser, not the file) and opens them again next time: at once if the browser still allows it, else with
// one click on Reopen.

const ORDER = ['points', 'stats', 'recording', 'panorama', 'follow'];   // the order to open several in
const opened = {};                                              // kind → file name, for the files line
let problems = [];                                              // what couldn't be opened, last time

/** Which kind of file this is: 'panorama', 'follow', 'points', 'stats' or 'recording', with the JSON read. */
async function kindOf(file) {
  if (file.type.startsWith('video/') || /\.(mp4|m4v|mov)$/i.test(file.name)) {
    // Veo's panorama stacks its two lenses, so it's about as tall as it's wide; the follow video is 16:9
    const size = await videoSize(file);
    return {kind: size && size.height < size.width * 0.75 ? 'follow' : 'panorama'};
  }
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw Error('not a video or a JSON file this lab knows');
  }
  if (data?.format === M.FORMAT) return {kind: 'points', data};
  if (data?.kind === KIND) return {kind: 'recording', data};
  if (data?.format === S.LIBRARY_FORMAT) return {kind: 'stats', data};
  throw Error('not a points export, a stats export or a tracking recording');
}

/** A video file's width and height, or null if the browser can't read it. */
function videoSize(file) {
  return new Promise(resolve => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    const done = size => { URL.revokeObjectURL(url); video.removeAttribute('src'); resolve(size); };
    video.preload = 'metadata';
    video.onloadedmetadata = () => done({width: video.videoWidth, height: video.videoHeight});
    video.onerror = () => done(null);
    setTimeout(() => done(null), 5000);
    video.src = url;
  });
}

/** Opens files ([{file, handle}]), whatever their kinds, in the order they depend on each other. */
async function openFiles(list, as = null) {
  const known = [];
  problems = [];
  for (const entry of list) {
    try {
      known.push({...entry, ...(await kindOf(entry.file))});
    } catch (error) {
      problems.push(`couldn't open ${entry.file.name}: ${error.message}`);
    }
  }
  known.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || startOf(a.data) - startOf(b.data));
  // several recordings: the last point is the one to check, those before it are to learn from
  const recordings = known.filter(entry => entry.kind === 'recording');
  const toLearn = as === 'earlier' ? recordings : recordings.slice(0, -1);
  for (const entry of toLearn) {
    known.splice(known.indexOf(entry), 1);
    if (!learnFrom(entry.data, entry.file.name)) problems.push(`${entry.file.name}: too few checks to learn from (it needs the whole line marked by name at 3 looks)`);
  }
  const pointsToo = known.some(entry => entry.kind === 'points');
  for (const entry of known) {
    try {
      if (entry.kind === 'panorama') panoramaOpened(entry.file, pointsToo);
      LOAD[entry.kind](entry.file, entry.data, entry.handle);
      opened[entry.kind] = entry.file.name;
      if (entry.handle) remember(entry.kind, entry.handle);
    } catch (error) {
      problems.push(`couldn't open ${entry.file.name}: ${error.message}`);
    }
  }
  showOpened();
  updateButtons();
}

const startOf = rec => rec?.point?.start_s ?? rec?.looks?.[0]?.t ?? 0;

const LOAD = {
  points(file, data, handle) {
    const doc = M.fromExport(data);
    if (!doc.field) throw Error('it has no field corners: mark the field in the site first, then Export JSON');
    lab.doc = doc;
    lab.own = false;
    lab.pointsData = data;
    lab.pointsHandle = handle ?? null;
    fillPoints();
    if (lab.rec && takeMarkedEnd()) prepare();
  },
  stats(file, data) {
    const stats = S.readStats(data);
    lab.games = stats.games.filter(game => game.camera?.veo);
    lab.names = new Map(stats.games.flatMap(game => game.points.flatMap(point => [...(point.line ?? []), ...(point.opponentLine ?? [])]
      .map(player => [String(player.id), player.number ? `${player.number} ${player.name}` : player.name]))));
    lab.library = data;
    for (const p of (data.teams ?? []).flatMap(team => team.players ?? [])) if (!lab.names.has(String(p.id))) lab.names.set(String(p.id), p.number ? `${p.number} ${p.name}` : p.name);
    addNames();
    $('game').innerHTML = lab.games.map((game, i) => `<option value="${i}">${escape([game.date, game.tournament, `${game.us ?? ''} vs ${game.opponent ?? ''}`].filter(Boolean).join(' · '))}</option>`).join('');
    $('game-pick').hidden = !lab.games.length;
    colorsFromStats();
    if (lab.rec) { showTeams(); prepare(); }
    render();
  },
  recording(file, data, handle) {
    // a start the lab picked itself, with no marks yet: pick it again, in case the picking has improved
    const auto = data.picked !== false && data.frames?.length === 1 && data.players?.every(id => /^[PT]\d+$/.test(id));
    if (auto) Object.assign(data, autoStart(data, data.following === 'them' ? 'T' : 'P'));
    keepToLearn();
    lab.rec = data;
    lab.recHandle = handle ?? null;
    prepare();
  },
  panorama(file) {
    lab.panorama = file;
    openStage();
    render();
  },
  follow(file) {
    lab.follow = file;
  },
};

function showOpened() {
  for (const kind of ORDER) {
    const have = $(`have-${kind}`);
    have.textContent = opened[kind] ? '✓' : '·';
    have.classList.toggle('missing', !opened[kind]);
    have.title = opened[kind] ?? 'not open yet';
    have.parentElement.querySelector(`#${kind}-file`).closest('label').title = opened[kind] ? `Open: ${opened[kind]}` : '';
  }
  showEarlier();
  const line = ORDER.filter(kind => opened[kind]).map(kind => `${kind[0].toUpperCase() + kind.slice(1)}: ${opened[kind]}`).join(' · ');
  say('files-state', [line, ...problems].filter(Boolean).map(text => text[0].toUpperCase() + text.slice(1)).join('. '));
  showReopen();
}

let waitingFiles = [];   // remembered files the browser wants a click for

function showReopen() {
  const left = waitingFiles.filter(entry => !opened[entry.kind]);
  $('reopen').hidden = !left.length;
  $('reopen').textContent = `Reopen ${left.map(entry => entry.handle.name).join(', ')}`;
}

// the buttons: the browser's file picker (which gives a file the lab can remember) where it has one
for (const kind of ORDER) {
  const input = $(`${kind}-file`);
  input.addEventListener('change', () => input.files[0] && openFiles([{file: input.files[0], handle: null}]));
  input.closest('label').addEventListener('click', async event => {
    if (!window.showOpenFilePicker) return;   // the plain file input instead
    event.preventDefault();
    try {
      const [handle] = await window.showOpenFilePicker({id: `lab-${kind}`, types: kind === 'panorama' || kind === 'follow'
        ? [{description: 'Video', accept: {'video/mp4': ['.mp4', '.m4v', '.mov']}}]
        : [{description: 'JSON', accept: {'application/json': ['.json']}}]});
      await openFiles([{file: await handle.getFile(), handle}]);
    } catch (error) {
      if (error.name !== 'AbortError') say('files-state', error.message);
    }
  });
}

$('earlier-file').addEventListener('change', () => {
  openFiles([...$('earlier-file').files].map(file => ({file, handle: null})), 'earlier');
  $('earlier-file').value = '';   // so the same ones can be opened again
});

// dropping files anywhere on the page
document.addEventListener('dragover', event => {
  if (![...event.dataTransfer.types].includes('Files')) return;
  event.preventDefault();
  document.body.classList.add('dropping');
});
document.addEventListener('dragleave', event => {
  if (!event.relatedTarget) document.body.classList.remove('dropping');
});
document.addEventListener('drop', async event => {
  event.preventDefault();
  document.body.classList.remove('dropping');
  const items = [...event.dataTransfer.items].filter(item => item.kind === 'file');
  // ask for every item's handle and file before waiting on any (the drop's data goes when it's handled)
  const handles = items.map(item => item.getAsFileSystemHandle?.().catch(() => null) ?? Promise.resolve(null));
  const files = items.map(item => item.getAsFile());
  const list = await Promise.all(files.map(async (file, i) => ({file, handle: await handles[i]})));
  openFiles(list.filter(entry => entry.file));
});

// ---- remembering the files (IndexedDB: kind → file handle)

function store(mode, work) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('player-detector-lab', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('handles');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('handles', mode);
      const result = work(tx.objectStore('handles'));
      tx.oncomplete = () => { db.close(); resolve(result?.result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}

function remember(kind, handle) {
  if (handle?.kind === 'file') store('readwrite', s => s.put(handle, kind)).catch(() => {});
}

async function remembered() {
  if (!window.indexedDB) return [];
  try {
    const keys = await store('readonly', s => s.getAllKeys());
    const values = await store('readonly', s => s.getAll());
    return keys.map((kind, i) => ({kind, handle: values[i]})).filter(entry => entry.handle?.getFile);
  } catch {
    return [];
  }
}

/** Opens the remembered files: those the browser still allows at once, the rest on Reopen. */
async function reopen(ask) {
  const entries = await remembered();
  const waiting = [];
  const ready = [];
  for (const entry of entries) {
    let permission = await entry.handle.queryPermission?.({mode: 'read'}) ?? 'granted';
    if (permission !== 'granted' && ask) permission = await entry.handle.requestPermission({mode: 'read'});
    (permission === 'granted' ? ready : waiting).push(entry);
  }
  const list = [];
  const gone = [];
  for (const entry of ready) {
    try {
      list.push({file: await entry.handle.getFile(), handle: entry.handle});
    } catch {
      store('readwrite', s => s.delete(entry.kind)).catch(() => {});   // moved or deleted since
      gone.push(`${entry.handle.name} isn't where it was any more`);
    }
  }
  if (list.length) await openFiles(list);
  if (gone.length) {
    problems.push(...gone);
    showOpened();
  }
  waitingFiles = waiting;
  showReopen();
  $('forget').hidden = !entries.length;
}

$('reopen').addEventListener('click', () => reopen(true));
$('forget').addEventListener('click', async () => {
  await store('readwrite', s => s.clear()).catch(() => {});
  waitingFiles = [];
  $('reopen').hidden = $('forget').hidden = true;
  say('files-state', 'Forgot the files: next time, open or drop them again.');
});

showOpened();
reopen(false);

function fillPoints() {
  const points = lab.doc.points.slice().sort((a, b) => a.start_s - b.start_s);
  $('point').innerHTML = points.map((point, i) => {
    const line = point.line?.frames?.length ? ' · line placed' : '';
    return `<option value="${point.id}">Point ${i + 1}: ${clock(point.start_s)}–${Number.isFinite(pointEnd(point)) ? clock(pointEnd(point)) : 'open'}${line}</option>`;
  }).join('');
}

function pointEnd(point) {
  if (point.end_s != null) return point.end_s;
  const next = lab.doc.points.filter(other => other.start_s > point.start_s).sort((a, b) => a.start_s - b.start_s)[0];
  return next ? next.start_s : Infinity;
}

function fitNow() {
  const game = lab.games[Number($('game').value)];
  const lens = (game && F.lensFromStats(game.camera.lens)) ?? F.DEFAULT_LENS;
  return F.solveCamera(lab.doc.field.corners, {lens, field: lab.doc.field.size});
}

function updateButtons() {
  const canRecord = !!(lab.doc?.points.length && lab.panorama);
  renderField();
  lab.finder?.refresh();
  $('record').disabled = (!canRecord && !lab.recording) || !!lab.rereading || !!lab.reading || !!lab.finder?.running();
  $('save-recording').disabled = !lab.rec || lab.rereading;
  const oldReads = !!lab.rec && (!hasShirts(lab.rec) || !hasLooks(lab.rec));
  $('reread').hidden = !oldReads && !lab.rereading;
  $('reread').disabled = !lab.panorama || !!lab.recording || !!lab.reading;
  $('read-follow').hidden = !lab.reading && (!lab.rec || !lab.panorama || !lab.follow || isRead(lab.rec));
  $('read-follow').disabled = !!lab.recording || !!lab.rereading || !!lab.finder?.running();
  $('follow-state').hidden = !lab.rec || !!lab.reading;
  say('follow-state', !lab.rec ? '' : isRead(lab.rec) ? '✓ Knows your players from the follow video.'
    : lab.follow && lab.panorama ? 'Reading it helps tell teammates apart after they cross.' : 'Open the follow video too (step 1) to tell teammates apart better.');
  $('new-jerseys').disabled = !!lab.rec && !hasShirts(lab.rec);
  $('jersey-hint').hidden = !oldReads;
  // the steps: done, waiting for an earlier one, or the one to do now
  const filesDone = canRecord || !!lab.rec;
  $('step-files').classList.toggle('done', filesDone);
  $('step-record').classList.toggle('done', !!lab.rec);
  $('step-record').classList.toggle('waiting', !canRecord && !lab.rec);
  $('step-review').classList.toggle('waiting', !lab.rec);
  $('workspace').hidden = !lab.rec;
  $('review-wait').hidden = !!lab.rec;
  if (!lab.recording && !lab.rec) {
    say('record-state', !lab.panorama ? 'Open the panorama first (step 1).' : canRecord ? 'Pick a point and record it.'
      : 'No points yet: find them below, or open a points export (step 1).');
  }
}

// ---- points started here: with no points export, the field is marked on the panorama as in the site, and the game's
// points kept in this browser under the panorama's name and size (never the video itself)

const ownKey = () => `player-detector-lab:points:${lab.panorama.name}:${lab.panorama.size}`;

function saveOwn() {
  if (!lab.own || !lab.panorama) return;
  lab.pointsData = M.toExport(lab.doc);
  try {
    localStorage.setItem(ownKey(), JSON.stringify(lab.pointsData));
  } catch { /* still there until the page closes: Save points file keeps them */ }
}

/** Another panorama: points of the one before don't go with it, unless they were opened for it. */
function panoramaOpened(file, pointsToo) {
  const first = !lab.panorama, same = lab.panorama?.name === file.name && lab.panorama.size === file.size;
  const theirs = lab.doc?.panorama?.name === file.name && lab.doc.panorama.size === file.size;
  lab.panorama = file;
  if (!first && !same) {   // another game's follow video doesn't go with it
    lab.follow = null;
    delete opened.follow;
    store('readwrite', s => s.delete('follow')).catch(() => {});
  }
  if (same || theirs || pointsToo || (first && lab.doc)) return;
  if (lab.doc && !lab.own) store('readwrite', s => s.delete('points')).catch(() => {});
  delete opened.points;
  lab.doc = lab.pointsData = lab.pointsHandle = null;
  lab.own = false;
  try {
    const saved = JSON.parse(localStorage.getItem(ownKey()) ?? 'null');
    if (saved) {
      lab.doc = M.fromExport(saved);
      lab.pointsData = saved;
      lab.own = true;
    }
  } catch { /* started afresh */ }
  if (lab.doc) fillPoints();
  else $('point').innerHTML = '';
  colorsFromStats();
}

const statsGame = () => lab.games[Number($('game').value)] ?? null;

/** The jersey colours in the stats, for points started here, unless picked here. */
function colorsFromStats() {
  if (!lab.own) return;
  for (const side of ['us', 'them']) {
    const color = statsGame()?.colors?.[side];
    if (color && M.teamColors(lab.doc)[side].from !== 'you') lab.doc = M.setTeamColor(lab.doc, side, color, 'stats');
  }
  saveOwn();
}

function openField() {
  const camera = statsGame()?.camera, cones = camera?.cones ?? {};
  const saved = lab.doc?.field ?? null;
  const fromStats = F.fieldFromStats(camera?.field_yards);
  openFieldDialog({
    file: lab.panorama, saved, lens: F.lensFromStats(camera?.lens) ?? F.DEFAULT_LENS,
    size: fromStats ?? {...F.DEFAULT_FIELD}, sizeFrom: fromStats ? 'stats' : 'default',
    statsCorners: Object.fromEntries(F.LANDMARKS.map(l => l.name).filter(name => cones[name]).map(name => [name, cones[name]])),
    at_s: lab.doc?.points[0]?.start_s ?? 0,
    onSave(field) {
      if (!lab.doc) {
        lab.own = true;
        lab.doc = M.setPanorama(M.createDocument(), {name: lab.panorama.name, size: lab.panorama.size});
      }
      lab.doc = M.setField(lab.doc, field);
      if (lab.own) colorsFromStats();
      else lab.pointsData = {...lab.pointsData, field: lab.doc.field};
      updateButtons();
    },
  });
}

function renderField() {
  $('mark-field').disabled = !lab.panorama || !!lab.finder?.running();
  $('mark-field').textContent = lab.doc?.field ? 'Change the field…' : 'Mark the field…';
  $('mark-field').classList.toggle('primary', !!lab.panorama && !lab.doc?.field);
  let text = 'Open the panorama first (step 1).';
  if (lab.panorama && !lab.doc?.field) text = 'Click its corners on the panorama, so everyone can be placed on it.';
  else if (lab.panorama) {
    try {
      const count = Object.keys(lab.doc.field.corners).length, {worst} = fitNow();
      text = `${count} corners, ` + (worst <= 2.5 ? `fitting within ${worst.toFixed(1)} yd.` : 'but at least one is far off: check them.');
    } catch (error) {
      text = `The corners don't fit: ${error.message}`;
    }
    const other = lab.doc.panorama;
    if (other && other.size !== lab.panorama.size) text += ` Marked on another panorama (${other.name}): check that the field still lines up.`;
  }
  say('field-state', text);
  $('jersey-colors').hidden = !lab.own;
  if (!lab.own) return;
  const teams = M.teamColors(lab.doc);
  for (const side of ['us', 'them']) $(`color-${side}`).value = teams[side].color ?? '#808080';
  const missing = [!teams.us.color && 'ours', !teams.them.color && 'theirs'].filter(Boolean);
  say('color-state', missing.length ? `Pick ${missing.join(' and ')}: they tell the teams apart when you record a point. Finding points doesn't need them.` : '');
}

wireFieldDialog();
$('mark-field').addEventListener('click', openField);
for (const side of ['us', 'them']) {
  $(`color-${side}`).addEventListener('change', event => {
    lab.doc = M.setTeamColor(lab.doc, side, event.target.value);
    saveOwn();
    updateButtons();
  });
}

// ---- finding the points (find_view.js)

lab.finder = createFindView({
  files() {
    if (!lab.panorama || !lab.doc?.field) return null;
    try {
      return {panorama: lab.panorama, doc: lab.doc, fit: fitNow(), size: lab.doc.field.size};
    } catch {
      return null;   // corners that don't fit
    }
  },
  busy: () => !!(lab.recording || lab.rereading || lab.reading),
  onRun: () => updateButtons(),
  onAdd(doc, duration_s) {
    if (lab.own) doc = M.setPanorama(doc, {...doc.panorama, duration_s});
    const picked = $('point').value;
    lab.doc = doc;
    // what the site put in the file beside the points (the stats' lines, say) stays
    const data = M.toExport(doc), before = lab.pointsData;
    lab.pointsData = {...before, ...data, field: before.field,
      points: data.points.map(point => ({...before.points.find(old => old.start_s === point.start_s), ...point}))};
    saveOwn();
    fillPoints();
    if (picked) $('point').value = picked;
    updateButtons();
    render();
  },
  // a file of its own: the one opened keeps what it had
  save: () => download(JSON.stringify(lab.pointsData, null, 2), lab.own ? `${lab.panorama.name.replace(/\.\w+$/, '')}-points.json`
    : `${(opened.points ?? 'points.json').replace(/\.json$/i, '')}-suggested.json`),
});
updateButtons();

// ---- recording a point

$('record').addEventListener('click', () => (lab.recording ? (lab.recording.stop = true) : record()));

async function record() {
  const point = lab.doc.points.find(p => p.id === $('point').value);
  if (!point) return;
  const fit = fitNow(), size = lab.doc.field.size;
  const colors = {us: lab.doc.teams?.us?.color ?? null, them: lab.doc.teams?.them?.color ?? null};
  const run = lab.recording = {stop: false};
  $('record').textContent = 'Stop recording';
  updateButtons();
  const {video, canvas, ctx, k} = await openFrames();
  const areas = P.searchAreas(fit, size).map(a => ({x: a.x * k, y: a.y * k, w: a.w * k, h: a.h * k, lens: a.lens}));
  const end = Math.min(pointEnd(point), video.duration - 0.1);
  const looks = [];
  const started = performance.now();
  try {
    for (let t = point.start_s; t <= end + 1e-6 && !run.stop; t = Math.round((t + STEP) * 1000) / 1000) {
      await drawFrame(video, ctx, t);
      const found = await detectPeople(canvas, areas, {threshold: THRESHOLD});
      const boxes = found.map(b => ({...b, x: b.x / k, y: b.y / k, w: b.w / k, h: b.h / k}));
      const people = P.onField(boxes, fit, size).map(p => {
        return {x: r2(p.x), y: r2(p.y), u: r2(p.u), v: r2(p.v), lens: p.lens, expected: r2(p.expected ?? 0), ...readJersey(ctx, k, p.box, colors),
          box: {x: r2(p.box.x), y: r2(p.box.y), w: r2(p.box.w), h: r2(p.box.h), score: r2(p.box.score)}};
      });
      addLooks(canvas, k, people);
      looks.push({t, people});
      const rate = (performance.now() - started) / 1000 / looks.length;
      say('record-state', `Recording… ${clock(t)} of ${clock(end)}, ${looks.length} looks (${rate.toFixed(2)} s a look)`);
    }
  } catch (error) {
    say('record-state', `Recording stopped: ${error.message}`);
  }
  URL.revokeObjectURL(video.src);
  lab.recording = null;
  $('record').textContent = 'Record the point';
  if (!looks.length) return updateButtons();
  lab.recHandle = null;
  keepToLearn();
  lab.rec = {
    kind: KIND, version: 1, title: $('point').selectedOptions[0]?.textContent ?? '', fit, size, colors,
    point: {start_s: point.start_s, end_s: Number.isFinite(pointEnd(point)) ? pointEnd(point) : null},
    looks,
  };
  Object.assign(lab.rec, startFrom(point, lab.rec));
  say('record-state', `Recorded ${looks.length} looks (${clock(looks[0].t)}–${clock(looks.at(-1).t)}). Save the recording to skip this next time.`);
  prepare();
  updateButtons();
  if (lab.follow && !run.stop) readFollowNow();
}

/** The panorama ready to be read frame by frame: {video, canvas, ctx, k (canvas pixels per panorama pixel)}. */
async function openFrames() {
  const video = document.createElement('video');
  video.muted = true;
  video.src = URL.createObjectURL(lab.panorama);
  await new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = () => reject(Error('the panorama won\'t play here')); });
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  return {video, canvas, ctx: canvas.getContext('2d', {willReadFrequently: true}), k: canvas.width / F.PANORAMA};
}

async function drawFrame(video, ctx, t) {
  video.currentTime = t;
  await new Promise(resolve => { video.onseeked = resolve; });
  ctx.drawImage(video, 0, 0);
}

/** A box's jersey read both ways: lab as the site does, shirt the new way (jerseys.js). */
function readJersey(ctx, k, box, colors) {
  const r = P.torsoRect(box);
  const pixels = ctx.getImageData(r.x * k, r.y * k, Math.max(1, r.w * k), Math.max(1, r.h * k)).data;
  return {lab: P.medianLab(pixels).map(r2), shirt: shirtLab(pixels, canSkipGrass(colors)).map(r2)};
}

const shrunk = document.createElement('canvas');
[shrunk.width, shrunk.height] = [PATCH.width, PATCH.height];

/** Gives each person not overlapped by another their look (looks.js): a few average colours, not a picture. */
function addLooks(canvas, k, people) {
  const ctx = shrunk.getContext('2d', {willReadFrequently: true});
  ctx.imageSmoothingQuality = 'high';
  for (const p of people) {
    if (covered(p, people)) continue;
    ctx.drawImage(canvas, p.box.x * k, p.box.y * k, p.box.w * k, p.box.h * k, 0, 0, PATCH.width, PATCH.height);
    p.look = lookOf(ctx.getImageData(0, 0, PATCH.width, PATCH.height).data);
  }
}

$('reread').addEventListener('click', () => (lab.rereading ? (lab.rereading.stop = true) : reread()));

/** Adds the new jersey readings and looks to a recording made before them: its boxes, read again from the panorama. */
async function reread() {
  const rec = lab.rec;
  const run = lab.rereading = {stop: false};
  $('reread').textContent = 'Stop rereading';
  updateButtons();
  const shirts = [], off = [];
  let video, message;
  try {
    const frames = await openFrames();
    video = frames.video;
    for (const [i, look] of rec.looks.entries()) {
      if (run.stop || lab.rec !== rec) break;
      if (look.t > video.duration) throw Error('the panorama is shorter than this recording');
      await drawFrame(video, frames.ctx, look.t);
      const seen = look.people.map(p => ({box: p.box}));
      addLooks(frames.canvas, frames.k, seen);
      shirts.push(look.people.map((p, i) => {
        if (!p.lab) return null;
        const read = readJersey(frames.ctx, frames.k, p.box, rec.colors);
        off.push(Math.abs(read.lab[0] - p.lab[0]));
        return {shirt: read.shirt, ...(seen[i].look && {look: seen[i].look})};
      }));
      say('record-state', `Rereading players… ${i + 1} of ${rec.looks.length} looks`);
    }
    // the same frames give the same old readings: if not, this isn't the panorama it was recorded from
    off.sort((a, b) => a - b);
    if (run.stop || lab.rec !== rec) message = 'Rereading stopped: nothing changed.';
    else if (off[off.length >> 1] > 3) message = 'Those jerseys don\'t match the recording: is this the panorama it was made from? Nothing changed.';
    else {
      rec.looks.forEach((look, i) => look.people.forEach((p, j) => { if (shirts[i][j]) Object.assign(p, shirts[i][j]); }));
      message = 'Players reread. Save the recording to keep them.';
    }
  } catch (error) {
    message = `Rereading stopped: ${error.message}. Nothing changed.`;
  }
  if (video) URL.revokeObjectURL(video.src);
  lab.rereading = null;
  $('reread').textContent = 'Reread players';
  say('record-state', message);
  if (lab.rec === rec) resplit(); else updateButtons();
}

// ---- the follow video (follow.js): how our players look in it, kept in the recording as numbers (recognise.js)

/** Whether the follow video has been read for the team followed now. */
const isRead = rec => hasSeen(rec) && (rec.seen_for ?? 'us') === (rec.following ?? 'us');

$('read-follow').addEventListener('click', () => (lab.reading ? lab.reading.abort() : readFollowNow()));

/** Takes about as long as the point; the tracking can be checked meanwhile. */
async function readFollowNow() {
  const rec = lab.rec, run = lab.reading = new AbortController();
  $('read-follow').textContent = 'Stop reading';
  updateButtons();
  say('record-state', 'Getting ready to read the follow video…');
  let message;
  try {
    const {looks, matched, of} = await readFollow({panorama: lab.panorama, follow: lab.follow, rec: lab.tracked, signal: run.signal,
      startWorker: () => startWorker('follow_worker.js', FOLLOW_FILES),
      onProgress(done, all, {secondsLeft}) {
        say('record-state', `Reading the follow video… ${done} of ${all} looks${secondsLeft == null ? '' : `, ${secondsLeft < 50 ? `${Math.ceil(secondsLeft / 10) * 10} s` : `${Math.round(secondsLeft / 60)} min`} left`}. You can go on checking.`);
      }});
    rec.looks.forEach((look, l) => {
      for (const p of look.people) delete p.seen;
      for (const [i, seen] of looks[l] ?? []) look.people[i].seen = seen;   // none after the point's end
    });
    rec.seen_for = rec.following ?? 'us';
    const times = looks.reduce((sum, list) => sum + list.length, 0);
    message = !times ? 'None of your players could be made out in the follow video: nothing changed.'
      : `Follow video read${matched < of * 0.9 ? ` (it lined up at ${matched} of ${of} looks)` : ''}. Save the recording to keep it.`;
  } catch (error) {
    message = error.name === 'AbortError' ? 'Stopped reading the follow video: nothing changed.' : `Couldn't read the follow video: ${error.message}${/[.?]$/.test(error.message) ? '' : '.'}`;
  }
  lab.reading = null;
  $('read-follow').textContent = 'Read the follow video';
  say('record-state', message);
  updateButtons();
  if (lab.rec === rec && hasSeen(rec)) recogniseAgain();
}

/** More is known about how players look: the paths are worked out again, after the marking if that's going on. */
function recogniseAgain() {
  lab.stale = true;
  if (lab.pending == null) rerun();
}

/**
 * Where the players start, and marks: from the point's line if it was placed in the site (the first moment
 * with players placed by hand, and every later one as a mark), else our team's players at the first look.
 */
function startFrom(point, rec) {
  const confirmed = (point.line?.frames ?? []).map(frame => ({time_s: frame.time_s,
    players: frame.players.filter(p => !p.guess).map(p => ({player_id: p.player_id, u: p.u, v: p.v}))})).filter(frame => frame.players.length);
  if (confirmed.length) {
    const players = [...new Set((point.line?.frames ?? []).flatMap(frame => frame.players.map(p => p.player_id)))];
    return {players, frames: confirmed};
  }
  return autoStart(rec, 'P');
}

$('save-recording').addEventListener('click', saveRecording);

/** Saves the recording (with its marks): over the file it came from, else where the user picks, else a download. */
async function saveRecording() {
  if (!lab.rec) return;
  const text = JSON.stringify(lab.rec);
  const name = `${(lab.rec.title || 'point').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase()}-tracking.json`;
  try {
    let handle = lab.recHandle;
    if (handle && (await handle.requestPermission({mode: 'readwrite'})) !== 'granted') handle = null;
    if (!handle && window.showSaveFilePicker) {
      handle = await window.showSaveFilePicker({id: 'lab-recording', suggestedName: name,
        types: [{description: 'Tracking recording', accept: {'application/json': ['.json']}}]});
    }
    if (handle) {
      const writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
      lab.recHandle = handle;
      remember('recording', handle);
      opened.recording = handle.name;
      showOpened();
      say('record-state', `Saved to ${handle.name}.`);
      return;
    }
  } catch (error) {
    if (error.name === 'AbortError') return;
    say('record-state', `Couldn't save there (${error.message}): downloading it instead.`);
  }
  download(text, name);
}

function download(text, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], {type: 'application/json'}));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// ---- names from the stats

/** This recording's point in the stats, or null. */
function statsPointOf(rec) {
  const game = lab.games[Number($('game').value)];
  const start = rec?.point?.start_s;
  if (!game || start == null) return null;
  let statsPoint = null;
  if (lab.doc) {
    // paired as the site pairs them: all the points' starts against the stats' times
    const starts = lab.doc.points.map(point => point.start_s).sort((a, b) => a - b);
    const pair = S.pairPoints(starts, game.points).pairs.find(p => Math.abs(starts[p.marked] - start) < 0.01);
    statsPoint = pair ? game.points[pair.stats] : null;
  } else {
    statsPoint = game.points.filter(point => point.stats_s != null)
      .reduce((best, point) => !best || Math.abs(point.stats_s - start) < Math.abs(best.stats_s - start) ? point : best, null);
  }
  return statsPoint;
}

/** The players of this recording's point in the stats (the team followed), or null. */
function statsLine(rec) {
  const statsPoint = statsPointOf(rec);
  const line = rec?.following === 'them' ? statsPoint?.opponentLine : statsPoint?.line;
  return line?.length ? line : null;
}

/**
 * A start the lab picked itself (P1…, T1…) takes the names of the point's line from the stats instead, in
 * no particular order: who stands where at the start is for the user to mark.
 */
function nameFromStats() {
  const rec = lab.rec;
  if (!rec?.players?.every(id => /^[PT]\d+$/.test(id))) return;
  const line = statsLine(rec);
  if (!line) return;
  const ids = new Map(rec.players.map((id, i) => [id, line[i] ? String(line[i].id) : id]));
  rec.players = rec.players.map(id => ids.get(id));
  for (const sub of rec.subs ?? []) {
    Object.assign(sub, {out: ids.get(sub.out) ?? sub.out, in: ids.get(sub.in) ?? sub.in});
    for (const p of sub.dropped ?? []) p.player_id = ids.get(p.player_id) ?? p.player_id;
  }
  for (const frame of rec.frames) frame.players = frame.players.map(p => ({...p, player_id: ids.get(p.player_id) ?? p.player_id}));
  rec.picked = false;
  rec.named = true;   // names given in no particular order: to be put right at the start
}

// ---- which team to follow

function teamNames() {
  const game = lab.games[Number($('game').value)];
  return {us: game?.us || 'Your team', them: game?.opponent || 'Opponents'};
}

function showTeams() {
  const names = teamNames();
  const colors = lab.rec?.colors ?? {};
  $('team').innerHTML = ['us', 'them'].map(side =>
    `<option value="${side}">${escape(names[side])}${colors[side] ? ` (${escape(colors[side])})` : ''}</option>`).join('');
  $('team').value = lab.rec?.following === 'them' ? 'them' : 'us';
  $('team-pick').hidden = !lab.rec;
}

$('game').addEventListener('change', () => {
  colorsFromStats();
  updateButtons();
  if (lab.rec) showTeams();
});
$('team').addEventListener('change', () => {
  if (!lab.rec || ($('team').value === 'them') === (lab.rec.following === 'them')) return;
  lab.rec = switchTeam(lab.rec);
  prepare();
});

// ---- running the tracker

function prepare() {
  addNames();
  lab.rec.frames.sort((a, b) => a.time_s - b.time_s);
  nameFromStats();
  showTeams();
  takeMarkedEnd();
  resetTracked();
  lab.index = 0;
  // the first player still to place, if any (not found at the start), else the first
  const started = new Set(lab.rec.frames[0]?.players.map(p => p.player_id));
  lab.selected = lab.rec.players.find(id => !started.has(id)) ?? lab.rec.players[0] ?? null;
  openStage();
  rerun();
  findLine();
}

const splitNow = () => withTeams(lab.rec, {jerseys: $('new-jerseys').checked ? 'new' : 'old', shirts: shirtsFrom(lessonsNow())});

// ---- earlier points of the game (earlier.js): once checked, they say which seven are ours at the start of the next
// point, and who some of them are. Kept while the page is open, never stored.

/** Learns from a checked recording (in place of what was learned from that point before). Whether there's enough in it. */
function learnFrom(rec, name) {
  if (!isChecked(rec) || !hasShirts(rec) || !hasLooks(rec)) return false;
  const entry = {rec, name, lesson: null};
  lab.earlier = lab.earlier.filter(other => startOf(other.rec) !== startOf(rec) || !sameGame(other.rec, rec)).concat(entry);
  askEarlier({learn: rec}).then(lesson => { entry.lesson = lesson; }, error => { entry.failed = error.message; }).then(() => {
    showEarlier();
    if (!lab.earlier.includes(entry)) return;
    findLine();
    if (entry.lesson?.seen?.length && lab.rec && hasSeen(lab.rec) && earlierNow().includes(entry)) recogniseAgain();
  });
  showEarlier();
  return true;
}

/** The point on screen makes way for another: what was marked in it helps there. */
function keepToLearn() {
  if (lab.rec) learnFrom(lab.rec, lab.rec.title);
}

const earlierNow = () => (lab.rec ? lab.earlier.filter(({rec}) => startOf(rec) !== startOf(lab.rec) && sameGame(rec, lab.rec)) : []);
const lessonsNow = () => earlierNow().map(entry => entry.lesson).filter(Boolean);

function showEarlier() {
  const all = lab.earlier, have = $('have-earlier');
  have.textContent = all.length ? '✓' : '·';
  have.classList.toggle('missing', !all.length);
  const waiting = all.filter(entry => !entry.lesson && !entry.failed).length, failed = all.filter(entry => entry.failed);
  const others = lab.rec ? all.filter(({rec}) => !sameGame(rec, lab.rec)).length : 0;
  const points = n => `${n} point${n === 1 ? '' : 's'}`;
  $('earlier-state').textContent = !all.length ? '' : `${points(all.length)}${waiting ? `, learning from ${waiting}…` : ''}` +
    `${others ? `, ${others} from another game or team: not used here` : ''}${failed.length ? `, couldn't learn from ${failed.length} (${failed[0].failed})` : ''}.`;
  $('earlier-state').title = all.map(entry => entry.name).join('\n');
}

/** Whether nobody has touched the start: only what the lab picked, or names from the stats in no particular order. */
const isUntouched = rec => rec.frames.length === 1 && !rec.subs?.length &&
  (rec.picked === true || (rec.named && !rec.startChecked));

/** The start of a point nobody has marked yet, from the earlier points: once per point, line and set of lessons. */
function findLine() {
  const rec = lab.rec, lessons = lessonsNow();
  if (!rec || !lessons.length || !isUntouched(rec) || !hasShirts(rec)) return;
  const line = statsLine(rec)?.map(player => String(player.id)) ?? null;
  const from = JSON.stringify([startOf(rec), rec.following, line, lessons.map(lesson => lesson.start_s)]);
  if (lab.lineFrom === from && rec.spots) return;
  lab.lineFrom = from;
  const looks = rec.looks.filter(look => look.t <= rec.looks[0].t + 10);
  askEarlier({suggest: [{...rec, looks}, lessons, line]}).then(found => {
    if (!found || lab.rec !== rec || lab.lineFrom !== from || !isUntouched(rec) || lab.pending != null) return;
    const slot = i => `${rec.following === 'them' ? 'T' : 'P'}${i + 1}`;
    const place = (id, spot) => ({player_id: id, u: spot.u, v: spot.v});
    const time_s = rec.looks[0].t;
    if (line) {
      const named = found.spots.filter(spot => spot.id);
      // the named first, then the rest of the line, to be placed on the spots still without a name
      const rest = line.filter(id => !named.some(spot => spot.id === id));
      rec.players = [...named.map(spot => spot.id), ...rest].slice(0, Math.max(ON_FIELD, named.length));
      rec.frames = [{time_s, players: named.map(spot => place(spot.id, spot))}];
      rec.spots = found.spots.map(({u, v}) => ({u, v}));
    } else {
      rec.players = Array.from({length: ON_FIELD}, (_, i) => slot(i));
      rec.frames = [{time_s, players: found.spots.map((spot, i) => place(slot(i), spot))}];
      rec.spots = [];
    }
    rec.picked = true;
    rec.points = lessons.length;
    prepare();
  }, error => say('files-state', `Couldn't use the earlier points: ${error.message}`));
}

/** The spots of ours at the start that have no name yet. */
function namelessSpots(t) {
  const first = lab.rec?.frames[0];
  if (!lab.rec?.spots?.length || Math.abs(t - lab.rec.looks[0].t) > 1e-6) return [];
  const marks = first && Math.abs(first.time_s - t) < 1e-6 ? first.players : [];
  if (marks.length >= ON_FIELD) return [];
  return lab.rec.spots.filter(spot => !marks.some(p => Math.hypot(p.u - spot.u, p.v - spot.v) < 0.6));
}

const EARLIER_FILES = ['earlier_worker.js', 'earlier.js', 'point_end.js', 'replay.js', 'solver.js', 'subs.js', 'looks.js', 'recognise.js', 'jerseys.js', '../src/field_calibration.js', '../src/line_placement.js'];
const asked = new Map();   // job → {resolve, reject, work}
let earlierStart = null, earlierJob = 0;

/** {learn: recording} or {suggest: [recording, lessons, line]} worked out in a worker; in the page where there can't be one. */
async function askEarlier(work) {
  const here = () => (work.learn ? lessonFrom(work.learn) : suggestStart(...work.suggest));
  const worker = await (earlierStart ??= startWorker('earlier_worker.js', EARLIER_FILES).then(made => {
    if (!made) return null;
    made.onmessage = ({data: {job, answer, error}}) => {
      const {resolve, reject} = asked.get(job) ?? {};
      asked.delete(job);
      if (error) reject?.(Error(error)); else resolve?.(answer);
    };
    made.onerror = event => {
      event.preventDefault?.();
      earlierStart = Promise.resolve(null);
      made.terminate();
      const waiting = [...asked.values()];
      asked.clear();
      for (const {resolve, reject, here: work} of waiting) { try { resolve(work()); } catch (error) { reject(error); } }
    };
    return made;
  }));
  if (!worker) return here();
  return new Promise((resolve, reject) => {
    const job = ++earlierJob;
    asked.set(job, {resolve, reject, here});
    worker.postMessage({job, ...work});
  });
}

/** The marks, to tell whether shirts learned from them (learnShirts) are out of date. */
const marksNow = () => JSON.stringify(lab.rec.frames.map(f => [f.time_s, f.players]));

/** Everyone seen, in teams; and what is tracked: the same up to the point's end. */
function resetTracked() {
  lab.stale = false;
  lab.teamed = {...splitNow(), before: lessonsNow().map(lesson => lesson.seen ?? []).filter(seen => seen.length)};
  lab.learnedFrom = marksNow();
  lab.tracked = upToEnd(lab.teamed);
  lab.solver = null;
  dropSolving();
}

/** The jerseys split into teams again, staying at the same look. */
function resplit() {
  if (!lab.rec) return;
  resetTracked();
  rerun();
}

$('new-jerseys').addEventListener('change', resplit);

/**
 * After a mark: only drawn for now. Working out the paths takes a second or more, and one go for all the marks
 * at a look gives the same result: on Everyone's right, or on moving to another look.
 */
function waitToWorkOut() {
  lab.pending = look().t;
  render();
}

function rerun() {
  if (!lab.teamed) return;
  lab.pending = null;
  if (lab.stale || (lab.teamed.unread && lab.learnedFrom !== marksNow())) resetTracked();
  dropSolving();
  lab.tracked.frames = upToEnd(lab.rec).frames;
  const correct = $('correct').checked, fill = $('fill').checked;
  const shown = lab.resultOf === lab.rec.looks ? lab.result : null;
  let fresh = null;
  try {
    fresh = replay(lab.tracked, lab.options, {correct, fill});
    lab.base = Object.keys(lab.options).length ? replay(lab.tracked, {}, {correct, fill}) : null;
  } catch (error) {
    say('look-state', error.message);
  }
  lab.resultOf = lab.rec.looks;
  if (fresh && $('solve').checked) {
    lab.result = shown ?? fresh;   // what was there stays, faded, until the paths are worked out
    startSolving(fresh);
  } else lab.result = fresh;
  render();
}

// ---- the whole point worked out at once from the marks (solver.js), in place of the tracker's paths: beside the
// page (solver_worker.js), so it can be looked through meanwhile; in the page itself where that can't be.

/** Whatever is being worked out no longer counts: the marks changed. */
function dropSolving() {
  lab.job = (lab.job ?? 0) + 1;
  lab.solving = null;
  lab.askNext = null;
}

function startSolving(fresh) {
  const {job} = lab, {frames} = lab.tracked;
  lab.solving = {job, fresh, frames: $('correct').checked ? frames : frames.slice(0, 1), all: frames};
  solverWorker().then(worker => {
    if (lab.job !== job) return;
    if (!worker) return setTimeout(solveHere, 60, job);   // the note that it's working shows first
    const {looks, ...rest} = lab.tracked;
    const rec = lab.sent === lab.tracked ? null : {...rest, looks};
    lab.sent = lab.tracked;
    worker.postMessage({job, rec, frames: lab.solving.frames, all: frames});
  });
}

const WORKER_FILES = ['solver_worker.js', 'solver.js', 'subs.js', 'looks.js', 'recognise.js', 'jerseys.js', '../src/field_calibration.js', '../src/line_placement.js'];
const FOLLOW_FILES = ['follow_worker.js', 'follow_view.js', 'matcher.js', 'packed_model.js', 'recognise.js', '../src/person_detector.js', '../src/detection.js', '../src/field_calibration.js'];
let workerStart = null;

/** A module worker from its file and all the files it loads, or null where there can't be one. */
async function startWorker(file, files) {
  if (typeof Worker !== 'function') return null;
  // an import map doesn't reach into a worker: what it loads is asked for afresh, or an update could mix old files with new
  await Promise.all(files.map(name => fetch(new URL(name, import.meta.url), {cache: 'no-cache'}).catch(() => {})));
  return new Worker(new URL(file, import.meta.url), {type: 'module'});
}

/** The worker, or null where there can't be one. */
function solverWorker() {
  return workerStart ??= (async () => {
    const worker = await startWorker('solver_worker.js', WORKER_FILES);
    if (!worker) return null;
    worker.onmessage = ({data}) => answered(data);
    worker.onerror = event => {
      event.preventDefault?.();
      console.warn('The paths are worked out in the page: no worker', event.message);
      workerStart = Promise.resolve(null);
      worker.terminate();
      if (lab.solving) solveHere(lab.solving.job);
    };
    return worker;
  })().catch(() => null);
}

function answered({job, error, score, placed, carried}) {
  if (job !== lab.job) return;
  if (score) {
    if (lab.result) lab.result.whole = score;
    return renderScore();
  }
  const {fresh, frames} = lab.solving;
  const ask = lab.askNext;
  lab.solving = lab.askNext = null;
  lab.result = error ? fresh : solved(lab.tracked, fresh, {solve: () => ({placed, carried})}, frames);
  render();
  if (error) say('look-state', `The whole-point tracking failed: ${error}`);
  if (ask) askWho(...ask);   // clicked meanwhile
}

function solveHere(job) {
  if (job !== lab.job || !lab.solving) return;
  const {frames, all} = lab.solving;
  try {
    lab.solver ??= createSolver(lab.tracked);
    answered({job, ...lab.solver.solve(frames)});
    scoreHidden(job, lab.solver.hidden(all));
  } catch (error) {
    if (lab.solving) answered({job, error: error.message});
  }
}

/** Scores the solver a mark at a time between other work, until the marks or settings change. */
function scoreHidden(job, scores) {
  if (job !== lab.job || lab.pending != null) return;
  const until = performance.now() + 40;
  let score;
  do score = scores.next(); while (!score.done && performance.now() < until);
  if (score.done) return;
  answered({job, score: score.value});
  setTimeout(scoreHidden, 60, job, scores);
}

$('solve').addEventListener('change', rerun);

$('correct').addEventListener('change', () => { $('fill').disabled = !$('correct').checked; rerun(); });
$('fill').addEventListener('change', rerun);

// ---- the picture

function openStage() {
  if (!lab.panorama) return;
  lab.stage?.close();
  $('no-picture').hidden = true;
  const at_s = () => look()?.t ?? lab.doc?.points[0]?.start_s ?? 0;
  const ask = (u, v, event) => askWho(u, v, event.clientX, event.clientY);
  lab.stage = null;
  // both lenses in one picture, once it's known where the camera is
  if (lab.rec && !lab.noJoin) {
    try {
      lab.stage = createJoinedStage({
        stage: $('stage'), canvas: $('canvas'), file: lab.panorama, fit: lab.rec.fit, size: lab.rec.size, at_s, overlay: drawOverlay,
        // at midfield both lenses see the same people: the one someone was found in
        onClick: (seen, event) => { const {u, v} = seen.find(p => P.personAt(look()?.people ?? [], p.u, p.v)) ?? seen[0]; ask(u, v, event); },
        onMoved: () => { lab.framed = false; },
        onLost: () => { lab.noJoin = true; openStage(); },
      });
    } catch (error) {
      console.warn('The lenses can\'t be joined here', error);
    }
  }
  lab.stage ??= createPanoramaStage({
    stage: $('stage'), canvas: $('canvas'), file: lab.panorama, at_s, overlay: drawOverlay,
    onClick: ({u, v}) => {
      const at = lab.stage.toScreen(u, v), rect = $('canvas').getBoundingClientRect();
      askWho(u, v, rect.left + at.x, rect.top + at.y);
    },
  });
  $('zoom-row').hidden = !lab.stage.joined;
  lab.framed = lab.stage.joined && $('auto-zoom').checked;
  requestAnimationFrame(() => (lab.framed ? showPlayers() : lab.stage?.fitView()));
}

new ResizeObserver(() => (lab.framed ? showPlayers() : lab.stage?.fitView())).observe($('stage'));

// The view follows our players (lab.framed) from each jump on, until it's zoomed or moved by hand.

/** Where our players are at this look, in the joined picture: those tracked, those marked, and the last place of those lost. */
function playerBoxes() {
  const here = look(), stage = lab.stage;
  if (!here || !stage?.joined || !lab.rec) return [];
  const entry = resultAt(here.t);
  const frame = lab.rec.frames.find(f => Math.abs(f.time_s - here.t) < 1e-6);
  const boxes = [...entry?.placed.values() ?? []].map(at => here.people[at.index]?.box).filter(Boolean);
  const spots = [...frame?.players ?? [], ...namelessSpots(here.t)].map(p => ({u: p.u, v: p.v}));
  for (const spot of entry?.coasting.values() ?? []) spots.push(F.fieldToPixel(lab.rec.fit, spot));
  return [...boxes, ...spots.filter(Boolean).map(({u, v}) => ({x: u - 15, y: v - 45, w: 30, h: 45}))].map(stage.boxIn);
}

function showPlayers(smoothly = false) {
  const boxes = playerBoxes();
  lab.framed = true;
  if (boxes.length) lab.stage.show(boxes, smoothly);
  else lab.stage?.fitView();
}

/** While it follows them: the view moves only once someone is leaving it. */
function keepPlayersIn() {
  if (!lab.framed || !lab.stage?.joined) return;
  const boxes = playerBoxes();
  if (boxes.length && outOfView(boxes, lab.stage.view, lab.stage.size())) showPlayers(true);
}

$('show-players').addEventListener('click', () => showPlayers(true));
$('show-field').addEventListener('click', () => { lab.framed = false; lab.stage?.fitView(); });
$('auto-zoom').addEventListener('change', () => { lab.framed = $('auto-zoom').checked; if (lab.framed) showPlayers(true); });

const look = () => lab.teamed?.looks[lab.index] ?? null;
const resultAt = t => {
  const entry = lab.result?.looks.find(e => Math.abs(e.t - t) < 1e-6) ?? null;
  if (!entry || (lab.pending !== t && !lab.solving)) return entry;
  const people = lab.teamed.looks.find(l => l.t === t).people;
  const on = p => { const i = people.findIndex(q => Math.hypot(q.u - p.u, q.v - p.v) < 0.1); return i < 0 ? null : i; };
  const frame = lab.rec.frames.find(f => Math.abs(f.time_s - t) < 1e-6);
  const still = new Map([...entry.placed].filter(([id]) => isOn(lab.rec, id, t)));   // not those just subbed off
  const coasting = new Map([...entry.coasting].filter(([id]) => isOn(lab.rec, id, t) && !frame?.players.some(p => p.player_id === id)));
  return whileMarking({...entry, placed: still, coasting}, new Map((frame?.players ?? []).map(p => [p.player_id, on(p)])));
};
const colorOf = id => COLORS[Math.max(0, lab.rec.players.indexOf(id)) % COLORS.length];
// without the stats a player is only an id: their place in the list reads better
const nameOf = id => lab.names.get(String(id)) ?? (String(id).length > 8 ? `Player ${lab.rec.players.indexOf(id) + 1}` : String(id));
const shortOf = id => (lab.names.has(String(id)) ? nameOf(id).split(' ')[0] : nameOf(id));
const badgeOf = id => badges(lab.rec.players, lab.names).get(id) ?? '?';
const plainName = id => (nameOf(id).startsWith(`${badgeOf(id)} `) ? nameOf(id).slice(badgeOf(id).length + 1) : nameOf(id));   // beside a badge with the number
const chip = id => `<span class="chip" style="background:${colorOf(id)};color:${inkOn(colorOf(id))}">${escape(badgeOf(id))}</span>`;

/** Too far past the field's lines for the tracker to use (the benches, the observers): drawn faded. */
function ignored(person) {
  const edge = lab.options.edge ?? P.TRACKING.edge, size = lab.rec.size;
  return Math.max(-person.x, person.x - size.length, -person.y, person.y - size.width) > edge;
}

function drawOverlay(ctx, stage) {
  const here = look();
  if (!here || !lab.rec) return;
  if (stage.joined) stage.drawLines(ctx, 'rgba(61,139,253,0.35)');
  else drawFieldLines(ctx, stage, lab.rec.fit, lab.rec.size, 'rgba(61,139,253,0.35)');
  const boxOn = b => (stage.joined ? stage.boxOf(b) : {...stage.toScreen(b.x, b.y), w: b.w * stage.view.scale, h: b.h * stage.view.scale});
  for (const person of here.people) {
    const b = person.box;
    const at = boxOn(b);
    ctx.lineWidth = 1;
    ctx.strokeStyle = ignored(person) ? 'rgba(150,150,150,0.3)'
      : person.team === 'us' ? 'rgba(255,255,255,0.8)' : person.team === 'them' ? 'rgba(90,120,220,0.8)' : 'rgba(255,170,60,0.8)';
    ctx.setLineDash(b.score < P.TRACKING.sure ? [2, 3] : []);
    ctx.strokeRect(at.x, at.y, at.w, at.h);
    ctx.setLineDash([]);
  }
  const entry = resultAt(here.t);
  const tags = [];
  const boxOf = ({box}) => boxOn(box);
  const sureOf = new Set((lab.rec.frames.find(f => Math.abs(f.time_s - here.t) < 1e-6)?.players ?? []).map(p => p.player_id));   // marked here: no doubt
  for (const [index, ids] of byPerson(entry?.placed ?? new Map(), lab.rec.players)) {
    const person = here.people[index];
    const box = boxOf(person), at = {x: box.x + box.w / 2, y: box.y};
    if (ids.length > 1) {   // several on one box: one tag, a piece for each
      tags.push({at, box, parts: ids.map(id => ({text: badgeOf(id) + (entry.placed.get(id).doubt && !sureOf.has(id) ? '?' : ''), color: colorOf(id)}))});
      continue;
    }
    const [id] = ids, mine = entry.placed.get(id);
    const how = mine.faint ? ' (faint)' : mine.shared ? ' (shared)' : mine.behind ? ' (behind)' : mine.filled ? ' ↶' : mine.doubt && !sureOf.has(id) ? ' ?' : '';
    tags.push({at, box, parts: [{text: shortOf(id) + how, color: colorOf(id)}]});
  }
  // ours, going by earlier points, but not sure who
  for (const spot of namelessSpots(here.t)) {
    const person = P.personAt(here.people, spot.u, spot.v), box = person && boxOf(person);
    tags.push({at: box ? {x: box.x + box.w / 2, y: box.y} : stage.toScreen(spot.u, spot.v - 40), box, parts: [{text: '?', color: '#ffffff'}]});
  }
  for (const [id, spot] of entry?.coasting ?? []) {
    const p = F.fieldToPixel(lab.rec.fit, spot);
    if (p) tags.push({at: stage.toScreen(p.u, p.v - 40), parts: [{text: shortOf(id) + (spot.held ? '' : '?'), color: colorOf(id)}], hollow: !spot.held});
  }
  ctx.globalAlpha = lab.solving ? 0.4 : 1;   // from before the last marks
  drawTags(ctx, tags);
  ctx.globalAlpha = 1;
  // marks: who was marked, in a green ring at their feet; those marked on one spot side by side
  const marked = lab.rec.frames.find(frame => Math.abs(frame.time_s - here.t) < 1e-6);
  drawRings(ctx, lab.rec.players.flatMap(id => (marked?.players ?? []).filter(p => p.player_id === id))
    .map(p => ({at: stage.toScreen(p.u, p.v), box: here.people.filter(q => Math.hypot(q.u - p.u, q.v - p.v) < 0.1).map(boxOf)[0], text: badgeOf(p.player_id), color: colorOf(p.player_id)})));
}

/** A line from a label that had to move to the player it's for. */
function leader(ctx, from, to, color) {
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0,0,0,0.55)';
  ctx.stroke();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = color;
  ctx.stroke();
}

const TAG = 14, RING = 19;

/** Name tags above their boxes ({at: the box's top middle, parts: [{text, color}], hollow}). */
function drawTags(ctx, tags) {
  ctx.font = '600 11px system-ui, sans-serif';
  for (const t of tags) {
    t.widths = t.parts.map(({text}) => Math.max(t.parts.length > 1 ? 16 : 0, ctx.measureText(text).width + 5));
    t.w = t.widths.reduce((a, b) => a + b, 0);
  }
  const spots = place(tags.map(t => ({x: t.at.x, y: t.at.y, w: t.w, box: t.box})), TAG, 'above');
  tags.forEach((t, i) => spots[i].moved && leader(ctx, {x: spots[i].x, y: spots[i].y + TAG}, t.at, t.parts[0].color));
  tags.forEach((t, i) => {
    const y = spots[i].y;
    let x = spots[i].x - t.w / 2;
    t.parts.forEach(({text, color}, k) => {
      ctx.fillStyle = t.hollow ? 'rgba(0,0,0,0.5)' : color;
      ctx.fillRect(x, y, t.widths[k], TAG);
      ctx.fillStyle = t.hollow ? color : inkOn(color);
      ctx.textAlign = 'center';
      ctx.fillText(text, x + t.widths[k] / 2, y + 11);
      x += t.widths[k];
    });
    if (t.hollow || t.parts.length > 1) {
      ctx.lineWidth = t.hollow ? 1 : 1.5;
      ctx.strokeStyle = t.hollow ? t.parts[0].color : '#ffffff';
      ctx.setLineDash(t.hollow ? [3, 2] : []);
      ctx.strokeRect(spots[i].x - t.w / 2, y, t.w, TAG);
      ctx.setLineDash([]);
    }
  });
  ctx.textAlign = 'start';
}

/** Marks: each player's badge on their colour in a green ring, under their feet ({at, text, color}). */
function drawRings(ctx, rings) {
  const spots = place(rings.map(r => ({x: r.at.x, y: r.at.y, w: RING, box: r.box})), RING, 'below', 1);
  rings.forEach((r, i) => spots[i].moved && leader(ctx, {x: spots[i].x, y: spots[i].y + 2}, r.at, r.color));
  rings.forEach(({text, color}, i) => {
    const x = spots[i].x, y = spots[i].y + RING / 2;
    ctx.beginPath();
    ctx.arc(x, y, RING / 2 - 1, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#57c78a';
    ctx.stroke();
    ctx.font = `700 ${text.length > 2 ? 8 : 10}px system-ui, sans-serif`;
    ctx.fillStyle = inkOn(color);
    ctx.textAlign = 'center';
    ctx.fillText(text, x, y + 3.5);
  });
  ctx.textAlign = 'start';
}

// ---- marking where players really are

/** loose: on that very spot, whoever's box it's in. */
function mark(u, v, id = lab.selected, loose = false) {
  const here = look();
  if (!here || id == null || lab.solving) return;
  const person = loose ? null : P.personAt(here.people, u, v);
  const spot = person ? {u: person.u, v: person.v} : {u: r2(u), v: r2(v), loose: true};
  let frame = lab.rec.frames.find(f => Math.abs(f.time_s - here.t) < 1e-6);
  keepShown(here, frame);
  if (!frame) {
    frame = {time_s: here.t, players: []};
    lab.rec.frames.push(frame);
    lab.rec.frames.sort((a, b) => a.time_s - b.time_s);
  }
  // two players can be marked on one box: two standing together are often found as one
  frame.players = frame.players.filter(p => p.player_id !== id).concat({player_id: id, ...spot});
  if (frame.fine) frame.fine = frame.fine.filter(other => other !== id);
  countCheck(frame);
  lab.rec.picked = false;
  if (frame === lab.rec.frames[0]) lab.rec.startChecked = true;
  // the next one to suggest: the first not marked here yet
  const done = new Set(frame.players.map(p => p.player_id));
  lab.selected = playing(lab.rec, here.t).find(p => !done.has(p)) ?? id;
  waitToWorkOut();
}

$('map').addEventListener('click', event => {
  const dot = event.target.closest('[data-person]');
  const person = dot && look()?.people[Number(dot.dataset.person)];
  if (person) askWho(person.u, person.v, event.clientX, event.clientY);
});

// ---- the "who is this?" popup: click someone (in the picture or on the map) and pick their name right there.
// The list keeps the side panel's order (so 1–9 are the same); the tracker's guess and anyone already marked
// on this person are shown. Picking a name marked here already takes that mark off.

const who = {u: 0, v: 0, ids: [], at: 0};

function askWho(u, v, x, y, loose = false) {
  const here = look();
  if (!here || !lab.rec) return;
  if (isAfter(lab.rec, here.t)) return say('check-state', 'This is after the point\'s end: nobody is tracked here.');
  if (lab.playing) togglePlay();
  if (lab.solving) return void (lab.askNext = [u, v, x, y, loose]);   // as soon as it's known who's where
  const people = here.people;
  const boxed = P.personAt(people, u, v), person = loose ? null : boxed;
  const index = person ? people.indexOf(person) : -1;
  const entry = resultAt(here.t);
  const guess = new Set([...(entry?.placed ?? [])].filter(([, at]) => index >= 0 && at.index === index).map(([id]) => id));
  const frame = lab.rec.frames.find(f => Math.abs(f.time_s - here.t) < 1e-6);
  const spot = person ? {u: person.u, v: person.v} : {u: r2(u), v: r2(v)};
  const markedHere = new Set((frame?.players ?? []).filter(p => Math.hypot(p.u - spot.u, p.v - spot.v) < (person ? 1 : 6)).map(p => p.player_id));
  const markedElse = new Set((frame?.players ?? []).map(p => p.player_id).filter(id => !markedHere.has(id)));
  Object.assign(who, {u, v, x, y, loose, ids: playing(lab.rec, here.t)});
  // Add player is for a place in the line with no name yet if they're on one here; else for an empty spot, if there
  // is one; else for a place with no name that's not marked anywhere, or any
  const empty = emptySpots(lab.rec, here.t).some(sub => sub.in == null);
  const unnamed = who.ids.filter(isUnnamed), used = new Set(lab.rec.frames.flatMap(f => f.players.map(p => p.player_id)));
  who.slot = unnamed.find(id => markedHere.has(id)) ?? unnamed.find(id => guess.has(id)) ?? (empty ? null : unnamed.find(id => !used.has(id)) ?? unnamed[0] ?? null);
  const first = [...guess][0];
  who.at = Math.max(0, who.ids.indexOf(guess.size && !markedHere.has(first) ? first : lab.selected));
  const pop = $('who');
  pop.innerHTML = `<div class="who-head">Who is this?${person ? '' : ' <span class="muted">(this spot, no box)</span>'}</div>` +
    who.ids.map((id, i) => {
      const notes = [markedHere.has(id) ? 'marked here · pick to undo' : '', guess.has(id) ? 'tracker' : '',
        markedElse.has(id) ? 'marked elsewhere' : ''].filter(Boolean).join(' · ');
      return `<button type="button" data-i="${i}" class="${markedHere.has(id) ? 'here' : ''}">` +
        `<span class="key">${i < 9 ? i + 1 : ''}</span>${chip(id)}` +
        `<span class="name">${escape(plainName(id))}</span><span class="note">${notes}</span></button>`;
    }).join('') +
    (boxed ? `<button type="button" class="do" data-spot="1">${loose ? 'Back to the box here' : 'Not this box: mark this exact spot'} (0)</button>` : '') +
    (who.slot != null || empty ? '<button type="button" class="do" data-add="1">＋ Add player…</button>' : '') +
    [...new Set([...guess, ...markedHere])].map(id => `<button type="button" class="do" data-off="${escape(String(id))}">Sub off ${escape(plainName(id))} here</button>`).join('');
  pop.hidden = false;
  const w = pop.offsetWidth, h = pop.offsetHeight;
  pop.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, x + 12))}px`;
  pop.style.top = `${Math.max(8, Math.min(innerHeight - h - 8, y - 20))}px`;
  pop.dataset.undo = [...markedHere].join('\n');
  focusWho();
}

function focusWho() {
  const buttons = $('who').querySelectorAll('button');
  buttons.forEach((b, i) => b.classList.toggle('active', i === who.at));
  buttons[who.at]?.focus({preventScroll: true});
}

function closeWho() {
  if ($('who').hidden) return;
  $('who').hidden = true;
  $('stage').focus({preventScroll: true});
}

function pickWho(i) {
  const id = who.ids[i];
  if (id == null) return;
  const undo = $('who').dataset.undo.split('\n');
  closeWho();
  if (undo.includes(String(id))) return unmark(id);
  mark(who.u, who.v, id, who.loose);
}

$('who').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  const {i, off, on} = button.dataset;
  if (i != null) pickWho(Number(i));
  else if (off != null) { closeWho(); takeOff(lab.rec.players.find(id => String(id) === off)); }
  else if (on != null) pickPlayer(lab.rec.players.find(id => String(id) === on) ?? on);
  else if (button.dataset.spot) askWho(who.u, who.v, who.x, who.y, !who.loose);
  else if (button.dataset.add) askAdd();
  else if (button.dataset.new) pickNew($('who').querySelector('input').value.trim());
});

$('who').addEventListener('keydown', event => {
  event.stopPropagation();
  if (event.key === 'Escape') closeWho();
  else if (event.target.matches('input')) {
    if (event.key === 'Enter') $('who').querySelector('.roster button')?.click();
    return;
  } else if (event.target.closest('.roster')) return;   // tab and enter, as any button
  else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    who.at = (who.at + (event.key === 'ArrowDown' ? 1 : -1) + $('who').querySelectorAll('button').length) % $('who').querySelectorAll('button').length;
    focusWho();
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    $('who').querySelectorAll('button')[who.at]?.click();
  } else if (event.key === '0') $('who').querySelector('[data-spot]')?.click();
  else if (/^[1-9]$/.test(event.key)) pickWho(Number(event.key) - 1);
});

// a click anywhere else closes it (a click on the picture or the map then opens it again there)
document.addEventListener('pointerdown', event => {
  if (!event.target.closest?.('#who')) closeWho();
}, true);

function unmark(id) {
  if (lab.solving) return;
  const here = look();
  const frame = here && lab.rec.frames.find(f => Math.abs(f.time_s - here.t) < 1e-6);
  if (!frame) return;
  keepShown(here, frame);
  frame.players = frame.players.filter(p => p.player_id !== id);
  countCheck(frame);
  lab.rec.picked = false;
  if (!frame.players.length && frame !== lab.rec.frames[0]) lab.rec.frames.splice(lab.rec.frames.indexOf(frame), 1);
  waitToWorkOut();
}

// ---- moving through the looks

function goTo(index) {
  closeWho();
  lab.askNext = null;
  if (!lab.teamed) return;
  const was = lab.index;
  lab.index = Math.max(0, Math.min(lab.teamed.looks.length - 1, index));
  // a jump, not a step or playing on: to where our players are now
  if (Math.abs(lab.index - was) * STEP > 1 && lab.stage?.joined && $('auto-zoom').checked) showPlayers();
  lab.stage?.seek(look().t);
  if (lab.pending != null && lab.pending !== look().t) rerun();   // marks left behind: now they count
  else render();
}

$('back').addEventListener('click', () => goTo(lab.index - 1));
$('prev-stop').addEventListener('click', () => goToStop(-1));
$('next-stop').addEventListener('click', () => goToStop(1));

/** To the previous (-1) or next (1) stop (lost, who's who), from the look on screen. */
function goToStop(direction) {
  const here = look();
  if (!here || !lab.result) return;
  const stops = breaks(lab.rec);   // who's where while play is stopped for a substitution doesn't matter
  const times = lab.result.events.filter(e => ['lost', 'pair', 'doubt'].includes(e.kind) && !stops.some(stop => e.t >= stop.from && e.t < stop.to)).map(e => e.t);
  const t = direction > 0 ? times.find(x => x > here.t + 1e-6) : times.findLast(x => x < here.t - 1e-6);
  if (t != null) goTo(lab.teamed.looks.findIndex(l => Math.abs(l.t - t) < 1e-6));
}
$('forward').addEventListener('click', () => goTo(lab.index + 1));
$('play').addEventListener('click', togglePlay);

function togglePlay() {
  if (lab.playing) {
    clearInterval(lab.playing);
    lab.playing = null;
  } else if (lab.teamed) {
    lab.playing = setInterval(() => {
      const next = lab.teamed.looks[lab.index + 1];
      // stops at the point's end; played from after it, it goes on
      if (!next || (isAfter(lab.rec, next.t) && !isAfter(lab.rec, look().t))) return togglePlay();
      goTo(lab.index + 1);
    }, STEP * 1000);
  }
  $('play').textContent = lab.playing ? '❚❚' : '▶';
}

// ---- checks: a few moments, spread through the point, where everyone is put right

$('next-check').addEventListener('click', goToCheck);
$('all-right').addEventListener('click', confirmAll);

function goToCheck() {
  const next = lab.rec && nextCheck(lab.rec);
  if (next) goTo(lab.teamed.looks.findIndex(l => l.t === next.t));
}

/** Who's shown on a spot without a box (marked there, or down between two marks): [[id, {u, v, held}]]. */
const heldAt = entry => [...entry?.coasting ?? []].filter(([, spot]) => spot.held)
  .map(([id, spot]) => [id, {...F.fieldToPixel(lab.rec.fit, spot), held: true, out: spot.out}]).filter(([, spot]) => spot.u != null);

/** Keeps where everyone is shown at this look before the first mark here, to count who was wrong. */
function keepShown(here, frame) {
  if (lab.shown?.rec === lab.rec.looks && lab.shown.t === here.t) return;
  const entry = resultAt(here.t);
  lab.shown = {rec: lab.rec.looks, t: here.t, base: frame?.check?.fixed ?? 0,
    known: !!entry && (!frame?.players.length || !!frame.check),   // marks from before this was counted: not known
    at: new Map([...[...entry?.placed ?? []].map(([id, at]) => [id, here.people[at.index]]), ...heldAt(entry)])};
}

function countCheck(frame) {
  if (frame.fine) frame.fine = frame.fine.filter(id => frame.players.some(p => p.player_id === id));
  if (lab.shown.known && frame !== lab.rec.frames[0]) frame.check = checkOf(lab.rec, frame, lab.shown.at, lab.shown.base);
}

/** Marks everyone where they're shown at this look (those already marked here stay as marked). */
function confirmAll() {
  const here = look(), entry = here && resultAt(here.t);
  if (!entry || lab.solving) return;
  let frame = lab.rec.frames.find(f => Math.abs(f.time_s - here.t) < 1e-6);
  keepShown(here, frame);
  const players = [...(frame?.players ?? [])];
  for (const [id, at] of entry.placed) {
    if (players.some(p => p.player_id === id)) continue;
    const person = here.people[at.index];
    players.push({player_id: id, u: person.u, v: person.v});
  }
  for (const [id, {u, v}] of heldAt(entry)) if (!players.some(p => p.player_id === id)) players.push({player_id: id, u: r2(u), v: r2(v), loose: true});
  if (!players.length) return;
  if (frame) frame.players = players;
  else {
    frame = {time_s: here.t, players};
    lab.rec.frames.push(frame);
    lab.rec.frames.sort((a, b) => a.time_s - b.time_s);
  }
  countCheck(frame);
  lab.rec.picked = false;
  rerun();
}

/** Two players marked on one person: a note to look again, slips first. */
function renderDoubled() {
  const list = doubled({...lab.teamed, frames: lab.rec.frames, point: lab.rec.point}, t => resultAt(t)?.placed);
  $('doubled').hidden = !list.length;
  $('doubled').innerHTML = list.length ? `<span class="muted">Two marked on one person, worth a second look:</span>` + list.map(({t, ids, near}) => {
    const why = near == null ? 'Nobody else in your colour is close by, so they may well be together'
      : `Someone in your colour ${Math.max(1, Math.round(near))} yd away has no name: could one of them be there?`;
    return `<span class="one ${near == null ? '' : 'slip'}" data-t="${t}" data-ids="${escape(JSON.stringify(ids))}">` +
      `<button data-go title="${why}">${clock(t)}.${String(Math.round((t % 1) * 100)).padStart(2, '0')} ${ids.map(chip).join('')}${near == null ? '' : ' ?'}</button>` +
      `<button data-fine title="They really are together: take it off the list" aria-label="They really are together">✓</button></span>`;
  }).join('') : '';
}

$('doubled').addEventListener('click', event => {
  const item = event.target.closest('[data-t]');
  if (!item) return;
  const t = Number(item.dataset.t);
  if (event.target.closest('[data-fine]')) {
    const frame = lab.rec.frames.find(f => Math.abs(f.time_s - t) < 1e-6);
    frame.fine = [...new Set([...(frame.fine ?? []), ...JSON.parse(item.dataset.ids)])];
    renderDoubled();
  } else if (event.target.closest('[data-go]')) goTo(lab.teamed.looks.findIndex(l => Math.abs(l.t - t) < 1e-6));
});

function renderCheck(entry) {
  renderDoubled();
  const next = nextCheck(lab.rec);
  $('next-check').disabled = !next;
  $('all-right').disabled = !entry || !!lab.solving;
  const frame = lab.rec.frames.find(f => Math.abs(f.time_s - look().t) < 1e-6);
  const on = playing(lab.rec, look().t), unmarked = on.filter(id => !frame?.players.some(p => p.player_id === id));
  const done = progress(lab.rec);
  $('check-bar').max = done.count + done.more;
  $('check-bar').value = done.count;
  $('check-bar').classList.toggle('enough', done.enough);
  const checks = n => `${n} check${n === 1 ? '' : 's'}`;
  const last = done.last && `Last one: ${done.last.right} of the ${done.last.of} players marked were already right`;
  say('check-count', done.enough ? `✓ Enough: ${checks(done.count)}` : `${checks(done.count)}, at least ${done.more} more`);
  $('check-count').classList.toggle('enough', done.enough);
  const stretch = `Longest stretch without a check: ${done.gap < 10 ? Math.round(done.gap * 10) / 10 : Math.round(done.gap)} s.`;
  say('check-state', lab.solving ? 'Working out the paths…'
    : lab.pending != null ? `${entry?.moved?.length ? `${entry.moved.map(shortOf).join(', ')}: mark them too, or leave it to the tracker. ` : ''}Put anyone else who's wrong right, then ${look().t === lab.rec.frames[0].time_s ? 'go on with Next check' : 'tap E'}.`
    : frame && unmarked.length && unmarked.length < on.length ? `Marked here: all but ${unmarked.map(shortOf).join(', ')}. ${stretch}`
      : done.enough ? `${stretch} ${done.recent ? `${done.recent.right} of the last ${done.recent.of} players marked were already right. ` : ''}More checks add little; D steps through the doubts left.`
        : `${stretch}${last ? ` ${last}.` : ''}`);
}

// ---- where the point ends: the tracking stops there, and the points file can take it

$('end-here').addEventListener('click', endHere);
$('end-undo').addEventListener('click', () => setEnd(null));
$('update-points').addEventListener('click', updatePoints);

function endHere() {
  if (look()) setEnd(look().t);
}

function setEnd(t) {
  if (lab.playing) togglePlay();
  try {
    lab.rec = endAt(lab.rec, t);
  } catch (error) {
    return say('end-state', error.message);
  }
  lab.tracked = upToEnd(lab.teamed = {...lab.teamed, point: lab.rec.point});
  lab.solver = null;
  rerun();
}

/** An end marked in the site is used for a recording that has none marked here. True if it changed. */
function takeMarkedEnd() {
  const point = pointOf(lab.doc?.points, lab.rec);
  if (!point || point.end_s == null || point.end_estimated || lab.rec.point.end_marked) return false;
  if (point.end_s === endOf(lab.rec) || point.end_s < lab.rec.frames[0].time_s + 1) return false;
  lab.rec = {...lab.rec, point: {...lab.rec.point, end_s: point.end_s}};
  return true;
}

/** The end marked here, if the open points file has another for this point: {point, end_s}, or null. */
function endToSave() {
  const point = lab.rec?.point?.end_marked && pointOf(lab.pointsData?.points, lab.rec);
  return point && (point.end_s !== lab.rec.point.end_s || point.end_estimated) ? {point, end_s: lab.rec.point.end_s} : null;
}

/** Puts the new end in the points file: over the one opened where the browser allows, else as a download. */
async function updatePoints() {
  const change = endToSave();
  if (!change) return;
  try {
    // the file as it is now: it may have been exported again since it was opened
    const handle = lab.pointsHandle && (await lab.pointsHandle.requestPermission({mode: 'readwrite'})) === 'granted' ? lab.pointsHandle : null;
    const now = handle ? JSON.parse(await (await handle.getFile()).text()) : lab.pointsData;
    const data = withEnd(now, change.point.start_s, change.end_s);
    const doc = M.fromExport(data);
    const text = JSON.stringify(data, null, 2);
    if (handle) {
      const writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
    } else download(text, opened.points ?? 'points.json');
    lab.pointsData = data;
    lab.doc = doc;
    saveOwn();
    const picked = $('point').selectedIndex;
    fillPoints();
    $('point').selectedIndex = picked;
    render();
    say('end-state', `${handle ? `Updated ${handle.name}` : 'Downloaded the updated points file'}. In the site, Import points with it to use the new end there.`);
  } catch (error) {
    say('end-state', `Couldn't update the points file: ${error.message}`);
  }
}

// ---- substitutions during the point (an injury): someone goes off, leaving their spot empty, and someone from
// the roster takes it once they're in play. Going off: from the players' list or the popup; coming on: the popup.

/**
 * Changes who's on: at this look, worked out with the marks made here (see waitToWorkOut), or, when it was
 * another moment's substitution that was put right (now), at once.
 */
function changeSubs(change, now = false) {
  if (lab.playing) togglePlay();
  try {
    lab.rec = change(lab.rec, look().t);
  } catch (error) {
    say('look-state', error.message);
    return false;
  }
  if (!playing(lab.rec, look().t).includes(lab.selected)) lab.selected = playing(lab.rec, look().t)[0];
  resetTracked();
  if (now) {
    lab.shown = null;
    rerun();
  } else waitToWorkOut();
  return true;
}

const takeOff = id => changeSubs((rec, t) => subOff(rec, t, id));

/** The team followed: [{id, listed}] from the stats, those the stats have coming on in this point first (listed). */
function roster(t) {
  const them = lab.rec.following === 'them', game = lab.games[Number($('game').value)];
  const raw = lab.library?.games?.find(g => g.id === game?.id);
  const team = new Map((lab.library?.teams?.find(t => t.id === (them ? raw?.opponentTeamId : raw?.teamId))?.players ?? []).map(p => [String(p.id), p]));
  for (const point of game?.points ?? []) for (const p of (them ? point.opponentLine : point.line) ?? []) if (!team.has(String(p.id))) team.set(String(p.id), p);
  for (const id of lab.rec.players) if (!team.has(String(id)) && !isUnnamed(id)) team.set(String(id), {id});
  const listed = new Set((statsPointOf(lab.rec)?.substitutions ?? []).filter(sub => (sub.side === 'them') === them).map(sub => String(sub.in.id)));
  const on = new Set(playing(lab.rec, t).map(String));
  return [...team.keys()].filter(key => !on.has(key)).map(key => ({id: lab.rec.players.find(id => String(id) === key) ?? key, listed: listed.has(key)}))
    .sort((a, b) => b.listed - a.listed || justName(a.id).localeCompare(justName(b.id)));
}

const justName = id => nameOf(id).replace(/^\d+ /, ''), numberOf = id => /^\d+(?= )/.exec(nameOf(id))?.[0] ?? '';

/**
 * The popup as a list to choose a player from, narrowed by typing. list: [{id, listed}]; pick(id) is called with
 * the choice; added: a name that isn't on it can be added, for someone the stats don't have.
 */
function askPlayer(title, list, pick, added = true) {
  who.pick = pick;
  $('who').innerHTML = `<div class="who-head">${escape(title)}</div><input type="text" placeholder="${!list.length ? 'Type their name' : added ? 'Type to find, or a new name' : 'Type to find'}" aria-label="Name"><div class="roster"></div>`;
  const input = $('who').querySelector('input');
  const show = () => {
    const text = input.value.trim(), found = list.filter(({id}) => nameOf(id).toLowerCase().includes(text.toLowerCase()));
    $('who').querySelector('.roster').innerHTML = found.map(({id, listed}) => `<button type="button" data-on="${escape(String(id))}"><span class="key"></span><span class="chip" style="background:#333;color:#fff">${numberOf(id) || '·'}</span>` +
      `<span class="name">${escape(justName(id))}</span><span class="note">${listed ? 'comes on later in the stats' : ''}</span></button>`).join('') +
      (added && text && !found.some(({id}) => justName(id).toLowerCase() === text.toLowerCase()) ? `<button type="button" class="do" data-new="1">＋ Add “${escape(text)}”</button>` : '');
  };
  input.addEventListener('input', show);
  show();
  $('who').hidden = false;
  const box = $('who').getBoundingClientRect();
  $('who').style.top = `${Math.max(8, Math.min(innerHeight - box.height - 8, box.top))}px`;
  input.focus({preventScroll: true});
}

/** Add player: whoever was clicked is a place in the line without a name (who.slot), or takes an empty spot. */
function askAdd() {
  const {u, v, slot} = who;
  const list = roster(look().t).filter(({id}) => slot == null || !lab.rec.players.includes(id));
  askPlayer('Add player', list, id => changeSubs((rec, t) => (slot == null ? subOn(rec, t, id) : nameSlot(rec, slot, id))) && mark(u, v, id));
}

/** Another player for a substitution already made; its time, and the marks of whoever came on, stay. */
function askChange(sub, way, x, y) {
  $('who').style.left = `${Math.max(8, Math.min(innerWidth - 268, x))}px`;
  $('who').style.top = `${y}px`;
  if (way === 'on') {
    const list = roster(sub.inT).filter(({id}) => !lab.rec.players.includes(id));
    askPlayer(`Who came on, not ${justName(sub.in)}?`, list, id => changeSubs(rec => changeOn(rec, sub, id), true));
  } else {
    const list = playing(lab.rec, sub.t).filter(id => id !== sub.in).map(id => ({id}));
    askPlayer(`Who went off, not ${justName(sub.out)}?`, list, id => changeSubs(rec => changeOff(rec, sub, id), true), false);
  }
}

function pickPlayer(id) {
  closeWho();
  who.pick(id);
}

/** Someone the stats don't have: named in the recording. */
function pickNew(name) {
  let n = 1;
  while (lab.rec.names?.[`new-${n}`]) n++;
  lab.rec.names = {...lab.rec.names, [`new-${n}`]: name};
  addNames();
  pickPlayer(`new-${n}`);
}

/** Names given here to players the stats don't have. */
function addNames() {
  for (const [id, name] of Object.entries(lab.rec?.names ?? {})) lab.names.set(id, name);
}

$('subs').addEventListener('click', event => {
  const one = event.target.closest('[data-sub]'), sub = lab.rec?.subs?.[Number(one?.dataset.sub)];
  if (!sub) return;
  if (event.target.closest('[data-remove]')) changeSubs(rec => (one.dataset.way === 'on' ? removeOn : removeOff)(rec, sub), true);
  else if (event.target.closest('[data-change]')) askChange(sub, one.dataset.way, event.clientX, event.clientY + 12);
  else goTo(lab.teamed.looks.findIndex(l => Math.abs(l.t - (one.dataset.way === 'on' ? sub.inT : sub.t)) < 1e-6));
});

function renderSubs() {
  const steps = (lab.rec.subs ?? []).flatMap((sub, i) => [{i, t: sub.t, id: sub.out, way: 'off'}, ...(sub.in == null ? [] : [{i, t: sub.inT, id: sub.in, way: 'on'}])]);
  $('subs').hidden = !steps.length;
  $('subs').innerHTML = '<span class="muted">Substitutions:</span>' + steps.sort((a, b) => a.t - b.t).map(({i, t, id, way}) =>
    `<span class="one" data-sub="${i}" data-way="${way}"><button title="Go to this look">${clock(t)}</button>` +
    `<button data-change="1" title="Wrong player? Pick who it was: the time and the marks stay">${chip(id)} ${escape(justName(id))} ${way}</button>` +
    `<button data-remove="1" title="${way === 'on' ? 'Remove: they never came on, and the spot is empty again' : 'Remove: they never went off, and whoever took the spot goes too'}">×</button></span>`).join('');
}

function renderEnd() {
  const here = look(), end = endOf(lab.rec), marked = !!lab.rec.point?.end_marked;
  $('end-here').disabled = !here || (marked && end === here.t);
  $('end-undo').hidden = !marked;
  $('update-points').hidden = !endToSave();
  const early = end != null && end < lab.rec.looks.at(-1).t;
  say('end-state', marked || early ? `Point ends at ${clock(end)}.${String(Math.round((end % 1) * 100)).padStart(2, '0')}${marked ? '' : ' (from the points file)'}; nobody is tracked after it.` : '');
}

$('strip').addEventListener('click', event => {
  if (!lab.teamed) return;
  const rect = event.target.getBoundingClientRect();
  goTo(Math.round((event.clientX - rect.left) / rect.width * (lab.teamed.looks.length - 1)));
});

// the list of keys, open until closed; the choice is remembered in this browser
const KEYS = 'player-detector-lab:keys';
$('keys').open = localStorage.getItem(KEYS) !== 'closed';
$('keys').addEventListener('toggle', () => localStorage.setItem(KEYS, $('keys').open ? 'open' : 'closed'));

document.addEventListener('keydown', event => {
  if (event.target.closest('input, select')) return;
  if (event.key === '?') {
    $('keys').open = !$('keys').open;
    return;
  }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    goTo(lab.index + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? Math.round(1 / STEP) : 1));
  } else if (event.key === ' ') {
    event.preventDefault();
    togglePlay();
  } else if (/^[ad]$/i.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault();
    goToStop(event.key.toLowerCase() === 'd' ? 1 : -1);
  } else if (event.key.toLowerCase() === 'f' && !event.metaKey && !event.ctrlKey && !event.altKey && lab.stage?.joined) {
    event.preventDefault();
    showPlayers(true);
  } else if (/^[cex]$/i.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey && lab.teamed) {
    event.preventDefault();
    if (event.key.toLowerCase() === 'c') goToCheck();
    else if (event.key.toLowerCase() === 'x') endHere();
    else confirmAll();
  } else if (/^[1-9]$/.test(event.key) && look() && playing(lab.rec, look().t)[Number(event.key) - 1]) {
    lab.selected = playing(lab.rec, look().t)[Number(event.key) - 1];
    render();
  }
});

// ---- settings

function fillSettings() {
  $('settings').innerHTML = Object.entries(P.TRACKING).map(([name, value]) => {
    const now = lab.options[name] ?? value;
    return `<label for="set-${name}" class="${name in lab.options ? 'changed' : ''}">${name}</label>` +
      `<input id="set-${name}" data-name="${name}" type="number" step="any" value="${now}">`;
  }).join('');
}
fillSettings();

$('settings').addEventListener('change', event => {
  const name = event.target.dataset.name;
  if (!name) return;
  const value = Number(event.target.value);
  if (!Number.isFinite(value) || value === P.TRACKING[name]) delete lab.options[name];
  else lab.options[name] = value;
  fillSettings();
  rerun();
});

$('reset').addEventListener('click', () => {
  lab.options = {};
  fillSettings();
  rerun();
});

$('copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText(JSON.stringify(lab.options, null, 1));
  say('look-state', `Copied ${Object.keys(lab.options).length} changed settings.`);
});

// ---- drawing the side

function render() {
  updateButtons();
  $('working').hidden = !lab.solving;
  if (!lab.teamed) return;
  const here = look();
  const entry = resultAt(here.t);
  $('time').textContent = `${clock(here.t)}.${String(Math.round((here.t % 1) * 100)).padStart(2, '0')}`;
  const ours = here.people.filter(p => p.team === 'us').length;
  say('look-state', `Look ${lab.index + 1} of ${lab.teamed.looks.length}: ${here.people.length} people found, ${ours} in your colour.` +
    (entry ? ` ${entry.placed.size} players on someone, ${entry.coasting.size} carried on unseen.` : isAfter(lab.rec, here.t) ? ' (after the point)' : ' (the start)') +
    (lab.teamed.learned === 'earlier' ? ' Teams told apart by the shirts in earlier points: they don\'t read as the colours picked.'
      : lab.teamed.learned ? ' Teams told apart by the shirts of those you marked: they don\'t read as the colours picked.'
      : lab.teamed.unread ? ' Few shirts read as the colours picked: mark the whole line at one look and the teams are told apart from that.' : ''));
  renderCheck(entry);
  renderEnd();
  renderSubs();
  renderScore();
  renderPlayers(entry);
  renderEvents();
  renderStrip();
  renderMap(here);
  keepPlayersIn();
  lab.stage?.draw();
}

function renderScore() {
  const rows = [['seen', 'share of looks on someone'], ['stops', 'stops to ask'], ['lost', 'lost'], ['pairs', 'who\'s who'],
    ['jumps', 'jumps (faster than anyone runs)'], ['outside', 'player-looks 2 yd+ past the lines'], ['flips', 'jersey reads that flip team']];
  const value = (summary, key) => summary?.[key];
  const better = (key, a, b) => key === 'seen' ? a > b : a < b;
  let html = `<span class="head"></span><span class="head">now</span><span class="head">${lab.base ? 'defaults' : ''}</span>`;
  for (const [key, text] of rows) {
    const a = value(lab.result?.summary, key), b = value(lab.base?.summary, key);
    const cls = lab.base && a !== b ? (better(key, a, b) ? 'better' : 'worse') : '';
    html += `<span>${text}</span><span class="${cls}">${a ?? '–'}</span><span class="muted">${lab.base ? b : ''}</span>`;
  }
  const m = lab.result?.summary.marks, mb = lab.base?.summary.marks;
  if (m && m.right + m.wrong + m.missing) {
    const show = x => `${x.right} right, ${x.wrong} wrong, ${x.missing} unplaced (${x.silent ?? 0} of those never asked about)`;
    html += `<span>marks</span><span>${show(m)}</span><span class="muted">${mb ? show(mb) : ''}</span>`;
  }
  const h = lab.result?.summary.hidden, hb = lab.base?.summary.hidden;
  if (h?.of) {
    const show = x => `${x.forward} → ${x.filled} of ${x.of}`;
    const cls = hb && h.filled !== hb.filled ? (h.filled > hb.filled ? 'better' : 'worse') : '';
    html += `<span title="Each mark hidden in turn: players right there running forward from the mark before, then with the fill back from the mark after">hidden marks right (forward → filled)</span>` +
      `<span class="${cls}">${show(h)}</span><span class="muted">${hb ? show(hb) : ''}</span>`;
  }
  const whole = lab.result?.whole;
  if (whole?.of) {
    html += `<span title="Each mark hidden in turn, and the point around it worked out again from the marks either side">hidden marks right (whole point at once)</span>` +
      `<span class="${h && whole.right > h.filled ? 'better' : ''}">${whole.right} of ${whole.of}${whole.done < 1 ? ' …' : ''}</span><span></span>`;
  }
  $('score').innerHTML = html;
}

/** What the earlier points gave, until every spot has its name and something was marked. */
function renderSuggested() {
  const {rec} = lab, first = rec.looks[0].t, left = namelessSpots(first).length;
  const show = !!rec.spots && (rec.picked || left > 0);
  $('suggest-hint').hidden = !show;
  if (!show) return;
  const from = `Going by ${rec.points} earlier point${rec.points === 1 ? '' : 's'}`;
  const named = rec.frames[0]?.players.filter(p => !isUnnamed(p.player_id)).length ?? 0, all = rec.spots.length || rec.frames[0].players.length;
  $('suggest-hint').textContent = `${from}, ${all} of yours found at the start` + (rec.spots.length ? `, ${named} named. ` : '. ') +
    (left ? `Click ${left === 1 ? 'the one' : `the ${left}`} tagged ? there and pick ${left === 1 ? 'their name' : 'their names'}, put right any that are wrong, then go on with Next check.`
      : rec.spots.length ? 'Put right any that are wrong, then go on with Next check.' : 'Open the stats to have some of them named.');
}

function renderPlayers(entry) {
  renderSuggested();
  $('name-hint').hidden = !(lab.rec.named && !lab.rec.startChecked) || !!lab.rec.spots;
  const here = look();
  const marked = lab.rec.frames.find(f => Math.abs(f.time_s - here.t) < 1e-6);
  const together = byPerson(entry?.placed ?? new Map(), lab.rec.players);
  const over = isAfter(lab.rec, here.t);
  const on = playing(lab.rec, here.t);
  $('players').innerHTML = [...on, ...lab.rec.players.filter(id => !on.includes(id))].map(id => {
    const state = !on.includes(id) ? (lab.rec.subs.some(sub => sub.out === id && sub.t <= here.t + 1e-6) ? 'subbed off' : 'not on yet') : marked?.players.some(p => p.player_id === id) ? 'marked' : entry?.moved?.includes(id) ? 'worked out next' : entry?.placed.has(id) ? (entry.placed.get(id).doubt ? 'not sure' : 'tracked') : entry?.coasting.get(id)?.out ? 'outside the lines' : entry?.coasting.get(id)?.held ? 'here, no box' : entry?.coasting.has(id) ? 'not seen'
      : over ? 'point over' : 'missing: click them';
    const others = (together.get(entry?.placed.get(id)?.index) ?? []).filter(other => other !== id);
    const sharing = others.length ? ` <span class="with">shares a box with ${others.map(chip).join('')}</span>` : '';
    const tone = state.startsWith('missing') || state === 'not seen' || state === 'not sure' ? 'doubt' : '';
    return `<li data-player="${escape(String(id))}" class="${id === lab.selected ? 'selected' : ''} ${tone}${on.includes(id) ? '' : ' off'}">${chip(id)}` +
      `<span class="what">${escape(plainName(id))}${sharing}</span><span class="state">${state}${state === 'marked' ? ' <button class="remove" data-unmark="1">×</button>' : ''}` +
      `${on.includes(id) && !over && here.t > lab.rec.frames[0].time_s ? '<button class="sub-off" data-off="1" title="They go off at this look, leaving their spot empty">sub off</button>' : ''}</span></li>`;
  }).join('') + (over ? '' : emptySpots(lab.rec, here.t).map(sub => `<li class="spot"><span class="chip" style="background:#333;color:#f0a050">＋</span><span class="what">Empty spot <span class="with">was ${escape(justName(sub.out))}</span></span>` +
    `<span class="state">${sub.in == null ? 'click who comes on' : `${escape(plainName(sub.in))} from ${clock(sub.inT)}`}</span></li>`).join(''));
}

$('players').addEventListener('click', event => {
  const item = event.target.closest('[data-player]');
  if (!item) return;
  const id = lab.rec.players.find(p => String(p) === item.dataset.player);
  if (event.target.closest('[data-unmark]')) return unmark(id);
  if (event.target.closest('[data-off]')) return takeOff(id);
  if (!isOn(lab.rec, id, look().t)) return;
  lab.selected = id;
  render();
});

function renderEvents() {
  const here = look();
  // events at the same moment show its time once, so one moment's several doubts read apart from several moments
  const events = lab.result?.events ?? [];
  $('events').innerHTML = events.map((event, i) => {
    const same = i > 0 && Math.abs(events[i - 1].t - event.t) < 1e-6;
    const time = same ? '' : `${clock(event.t)}.${String(Math.round((event.t % 1) * 100)).padStart(2, '0')}`;
    const next = events[i + 1] && Math.abs(events[i + 1].t - event.t) < 1e-6;
    return `<li data-i="${i}" class="${[Math.abs(event.t - here.t) < 1e-6 ? 'here' : '', same ? 'same' : '', next ? 'more' : ''].join(' ').trim()}"><span class="t">${time}</span>` +
    `<span class="${event.kind}">${escape(event.text.replace(/\b[\w-]+\b/g, word => lab.rec.players.some(p => String(p) === word) ? shortOf(word) : word))}</span></li>`;
  }).join('');
}

$('events').addEventListener('click', event => {
  const item = event.target.closest('[data-i]');
  if (!item) return;
  const t = lab.result.events[Number(item.dataset.i)].t;
  goTo(lab.teamed.looks.findIndex(l => Math.abs(l.t - t) < 1e-6));
});

function renderStrip() {
  const canvas = $('strip');
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const looks = lab.teamed.looks;
  const x = t => (t - looks[0].t) / Math.max(1e-6, looks.at(-1).t - looks[0].t) * (w - 2) + 1;
  const colors = {jump: '#f07070', outside: '#f07070', lost: '#f0a050', pair: '#f0a050', doubt: '#f0a050', mark: '#57c78a'};
  for (const event of lab.result?.events ?? []) {
    ctx.fillStyle = colors[event.kind];
    ctx.fillRect(x(event.t) - 1, event.kind === 'jump' || event.kind === 'outside' ? 2 : 14, 2, 12);
  }
  // along the bottom: how well covered by checks (dim green: near enough to one), and the marks themselves
  for (const {from, to, long} of progress(lab.rec).stretches) {
    ctx.fillStyle = long ? '#3a4048' : '#2f7a52';
    ctx.fillRect(x(from), h - 3, x(to) - x(from), 3);
  }
  for (const frame of lab.rec.frames) {
    ctx.fillStyle = '#57c78a';
    ctx.fillRect(x(frame.time_s) - 1, h - 7, 3, 7);
  }
  // after the point's end
  const end = endOf(lab.rec);
  if (end != null && end < looks.at(-1).t) {
    ctx.fillStyle = 'rgba(15,18,22,0.75)';
    ctx.fillRect(x(end), 0, w - x(end), h);
    ctx.fillStyle = '#f07070';
    ctx.fillRect(x(end) - 1, 0, 2, h);
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x(look().t) - 1, 0, 2, h);
}

function renderMap(here) {
  const size = lab.rec.size;
  let svg = fieldMapBase(size);
  here.people.forEach((person, index) => {
    const m = mapPoint(size, person);
    const fill = ignored(person) ? '#969696' : person.team === 'us' ? '#ffffff' : person.team === 'them' ? '#5a78dc' : '#ffaa3c';
    svg += `<circle data-person="${index}" cx="${m.x}" cy="${m.y}" r="${person.box.score < P.TRACKING.sure ? 0.8 : 1.3}" fill="${fill}" opacity="${ignored(person) ? 0.3 : 0.7}" style="cursor:pointer"/>`;
  });
  for (const [id, points] of lab.result?.tracks ?? []) {
    const trail = points.filter(p => p.t <= here.t + 1e-6 && p.t >= here.t - 4).map(p => mapPoint(size, p));
    if (trail.length > 1) svg += `<polyline style="pointer-events:none" fill="none" stroke="${colorOf(id)}" stroke-width="0.6" points="${trail.map(p => `${p.x},${p.y}`).join(' ')}"/>`;
  }
  const entry = resultAt(here.t);
  const wideOf = text => text.length * 2 + 1.4;
  const groups = [...byPerson(entry?.placed ?? new Map(), lab.rec.players)].map(([index, ids]) => {
    const texts = ids.map(id => (ids.length > 1 ? badgeOf(id) : shortOf(id)));
    return {index, ids, texts, m: mapPoint(size, here.people[index]), w: texts.reduce((sum, text) => sum + wideOf(text), 0)};
  });
  // names as close to their dots as they can be, as in the picture; the lines go under the dots
  const names = place(groups.map(g => ({x: g.m.x, y: g.m.y - 2.4, w: g.w, box: {x: g.m.x - 2, y: g.m.y - 2, w: 4, h: 4}})), 4, 'above', 0.4);
  groups.forEach((g, i) => {
    if (names[i].moved) svg += `<line style="pointer-events:none" x1="${names[i].x}" y1="${names[i].y + 3.8}" x2="${g.m.x}" y2="${g.m.y}" stroke="${colorOf(g.ids[0])}" stroke-width="0.5"/>`;
  });
  let texts = '';   // over every dot
  groups.forEach(({index, ids, texts: words, m, w}, n) => {
    // sharing: a dot each, overlapping, and their badges in their colours
    const x = i => m.x + (i - (ids.length - 1) / 2) * 2.6;
    svg += `<g class="player" data-person="${index}" style="cursor:pointer">` +
      ids.map((id, i) => `<circle cx="${x(i)}" cy="${m.y}" r="2.4" style="fill:${colorOf(id)}"/>`).join('') + '</g>';
    // the same coloured tags as in the picture: a dark name can't be read on the grass
    let left = names[n].x - w / 2;
    ids.forEach((id, i) => {
      const wide = wideOf(words[i]);
      texts += `<g style="pointer-events:none"><rect x="${left}" y="${names[n].y}" width="${wide}" height="4" fill="${colorOf(id)}"/>` +
        `<text x="${left + wide / 2}" y="${names[n].y + 3.2}" style="font-size:3.2px;font-weight:700;fill:${inkOn(colorOf(id))}">${escape(words[i])}</text></g>`;
      left += wide;
    });
  });
  svg += texts;
  for (const [id, spot] of entry?.coasting ?? []) {
    const m = mapPoint(size, spot);
    svg += `<circle style="pointer-events:none" cx="${m.x}" cy="${m.y}" r="2.4" fill="${spot.held ? colorOf(id) : 'none'}" stroke="${colorOf(id)}" stroke-dasharray="1 0.7" stroke-width="0.6"/>`;
  }
  $('map').innerHTML = svg;
}

function say(id, text) {
  $(id).textContent = text;
}

const escape = text => String(text).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]);
