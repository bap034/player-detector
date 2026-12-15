// The page: wires the video, keys, timeline and list to the pure points model. All state changes go
// through commit(), which keeps undo history, autosaves and redraws.
import * as M from './points_model.js';
import {suggestPulls} from './pull_detector.js';
import {scanVideo} from './scanner.js';
import {speedNote, speedTable} from './scan_speeds.js';
import {attachToggle} from './toggle.js';

const $ = id => document.getElementById(id);
const video = $('video');
const FRAME_SECONDS = 1 / 30;   // the browser does not expose a frame rate; 30 fps is the common case
const RATES = [0.25, 0.5, 1, 1.5, 2, 4, 8];
const HISTORY_LIMIT = 500;

let doc = M.createDocument();
let undoStack = [];
let redoStack = [];
let selectedId = null;
let storageKey = null;
let objectUrl = null;
let scan = null;            // {pan, duration_s, dismissed: [time_s]} for the open video, or null
let scanAbort = null;
const SUGGESTION_MATCH_SECONDS = 10;
const MIN_COVERAGE = 0.8;              // below this share of measured seconds, warn that pulls may be missing   // a point starting this close to a suggestion has handled it
let pendingImport = null;   // points imported before their video was opened

// ---- status ----

function say(text, {error = false} = {}) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
}

function attempt(action) {
  try {
    action();
  } catch (problem) {
    say(problem.message, {error: true});
  }
}

// ---- state ----

function commit(next, message = '') {
  undoStack.push(doc);
  if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
  redoStack = [];
  doc = next;
  if (selectedId && !doc.points.some(point => point.id === selectedId)) selectedId = null;
  save();
  render();
  if (message) say(message);
}

function undo() {
  if (!undoStack.length) return say('Nothing to undo');
  redoStack.push(doc);
  doc = undoStack.pop();
  save();
  render();
  say('Undone');
}

function redo() {
  if (!redoStack.length) return say('Nothing to redo');
  undoStack.push(doc);
  doc = redoStack.pop();
  save();
  render();
  say('Redone');
}

function save() {
  if (!storageKey) return;
  try {
    localStorage.setItem(storageKey, JSON.stringify(M.toExport(doc)));
  } catch {
    say('Could not autosave in this browser; export to keep your marks', {error: true});
  }
}

// ---- video ----

function openVideo(file) {
  if (!file) return;
  scanAbort?.abort();
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = URL.createObjectURL(file);   // a local reference: the file is read in place, never uploaded
  video.src = objectUrl;
  video.hidden = false;
  $('drop').hidden = true;
  say(`Loading ${file.name}…`);
  video.onloadedmetadata = () => {
    storageKey = `player-detector:points:${file.name}:${file.size}`;
    const videoInfo = {name: file.name, size: file.size, duration_s: Math.round(video.duration * 1000) / 1000};
    const saved = localStorage.getItem(storageKey);
    let restored = null;
    if (saved) {
      try {
        restored = M.fromExport(JSON.parse(saved));
      } catch {
        restored = null;
      }
    }
    const imported = pendingImport ? doc : null;   // the held points, with any edits made before the video opened
    const fromBrowser = restored ? {...restored, video: videoInfo} : M.createDocument({video: videoInfo});
    undoStack = [];
    redoStack = [];
    selectedId = null;
    let message = restored ? `Restored ${fromBrowser.points.length} saved point(s) for ${file.name}` : `Loaded ${file.name} (${M.formatTime(video.duration)})`;
    doc = fromBrowser;
    pendingImport = null;
    renderImportHint();
    if (imported && confirmVideo(imported.video, videoInfo, 'Use the imported points for it anyway?')) {
      if (restored?.points.length) undoStack.push(fromBrowser);   // z brings back what this browser had saved
      doc = {...imported, video: videoInfo};
      save();
      message = `Imported ${doc.points.length} point(s) for ${file.name}` +
        (restored?.points.length ? ` (replacing ${restored.points.length} saved here; z to undo)` : '');
    }
    scan = loadScan();
    for (const id of ['mark-pull', 'mark-goal', 'export-json', 'export-csv', 'suggest']) $(id).disabled = false;
    render();
    say(message);
  };
  video.onerror = () => {
    say(`This browser cannot play ${file.name}. Try Chrome or Safari, or an H.264/HEVC .mp4.`, {error: true});
  };
}

/** True when the points' video is the open one, or the user accepts the mismatch. */
function confirmVideo(marked, open, question) {
  const comparison = M.compareVideo(marked, open);
  if (comparison === 'match' || comparison === 'unknown') return true;
  const why = comparison === 'resized'
    ? `These points were marked on ${M.describeVideo(marked)}, but the open file with that name is ${M.formatBytes(open.size)}, so it may be a different cut.`
    : `These points were marked on ${M.describeVideo(marked)}, but the open video is ${M.describeVideo(open)}.`;
  return window.confirm(`${why}\n\n${question}`);
}

function renderImportHint() {
  const hint = $('import-hint');
  hint.hidden = !pendingImport;
  if (!pendingImport) return;
  hint.replaceChildren();
  const count = pendingImport.points.length;
  const lead = document.createElement('strong');
  lead.textContent = `Imported ${count} point${count === 1 ? '' : 's'}. Now open the video they were marked on:`;
  const name = document.createElement('code');
  name.textContent = M.describeVideo(pendingImport.video);
  hint.append(lead, document.createElement('br'), name);
}

function seek(seconds) {
  if (!video.duration) return;
  video.currentTime = Math.min(Math.max(seconds, 0), video.duration);
}

function step(seconds) {
  seek(video.currentTime + seconds);
}

function changeRate(direction) {
  const index = RATES.indexOf(video.playbackRate);
  const next = RATES[Math.min(Math.max((index < 0 ? 2 : index) + direction, 0), RATES.length - 1)];
  video.playbackRate = next;
  $('rate').textContent = `${next}×`;
}

// ---- marking ----

// ---- pull suggestions ----

function scanKey() {
  return storageKey && `${storageKey}:scan`;
}

function loadScan() {
  try {
    const saved = JSON.parse(localStorage.getItem(scanKey()) ?? 'null');
    return Array.isArray(saved?.pan) ? {...saved, dismissed: saved.dismissed ?? []} : null;
  } catch {
    return null;
  }
}

function saveScan() {
  if (!scanKey()) return;
  try {
    if (scan) localStorage.setItem(scanKey(), JSON.stringify(scan));
  } catch {
    // the scan is a convenience; losing it only means scanning again
  }
}

/** Suggestions with what has become of each: open, marked (a point starts near it), inside, dismissed. */
function suggestionStates() {
  if (!scan) return [];
  return suggestPulls(scan.pan).map(suggestion => {
    const time = suggestion.time_s;
    const marked = doc.points.find(point => Math.abs(point.start_s - time) <= SUGGESTION_MATCH_SECONDS);
    if (marked) return {...suggestion, state: 'marked', point: marked};
    const inside = M.pointAt(doc, time);
    if (inside && inside.end_s !== null) return {...suggestion, state: 'inside', point: inside};
    if (scan.dismissed.includes(time)) return {...suggestion, state: 'dismissed'};
    return {...suggestion, state: 'open'};
  });
}

/** "16× → 8× → 16×" */
function speedsUsed(rates) {
  return rates.map(rate => `${rate}×`).join(' → ');
}

/** "frames every 1.6 s of video at 16×, 0.05 s at 8×": how far apart the browser's frames were. */
function frameSpacing(rates, gaps) {
  const parts = [...new Set(rates)].filter(rate => gaps[rate] !== undefined)
    .map((rate, index) => `${index ? '' : 'frames every '}${gaps[rate] < 0.1 ? gaps[rate].toFixed(2) : gaps[rate].toFixed(1)} s${index ? '' : ' of video'} at ${rate}×`);
  return parts.join(', ');
}

/**
 * What to tell the user mid-scan when the browser is not giving enough frames, or '' if all is well.
 * The scan follows the camera by comparing frames under a second of video apart; a browser that hands
 * back fewer frames at speed leaves gaps where nothing can be checked.
 */
function scanWarning({adaptive, slowed, filling, coverage, rate, rates}) {
  const checked = coverage === null ? null : Math.round(coverage * 100);
  const low = coverage !== null && coverage < MIN_COVERAGE;
  if (!adaptive) {
    return low
      ? `At ${rate}×, this browser skips too many frames to follow the camera: only ${checked}% of the video so far ` +
        'could be checked, so pulls in the rest will be missed. Auto would slow down to check more.'
      : '';
  }
  if (filling) return '';   // the progress line already says what is happening
  if (low) {
    return `Only ${checked}% of the video so far could be checked: this browser is skipping frames, and the ` +
      'camera cannot be followed across the gaps. The scan goes back over them at the end.';
  }
  if (slowed) {
    return `This browser skips frames at ${rates[0]}×, so the scan slowed to ${rate}× and went back over what it ` +
      'missed. It speeds up again when it can.';
  }
  return '';
}

async function runScan() {
  if (scanAbort) return;
  scanAbort = new AbortController();
  $('scan').hidden = false;
  $('suggest').disabled = true;
  $('scan-speed').disabled = true;
  $('scan-progress').value = 0;
  $('scan-text').textContent = 'Starting…';
  $('scan-warning').hidden = true;
  renderSuggestions();
  const speed = $('scan-speed').value;
  try {
    const result = await scanVideo(objectUrl, {
      preview: $('scan-preview'),
      startRate: speed === 'auto' ? 16 : Number(speed),
      adaptive: speed === 'auto',
      signal: scanAbort.signal,
      onProgress: (fraction, seconds, extra) => {
        $('scan-progress').value = fraction;
        const left = extra.secondsLeft;
        const where = extra.filling
          ? `Going back over parts the browser skipped: ${M.formatTime(extra.filling.done)} of ` +
            `${M.formatTime(extra.filling.total)} at ${extra.rate}×`
          : `${M.formatTime(seconds)} of ${M.formatTime(video.duration)} at ${extra.rate}×`;
        $('scan-text').textContent = extra.paused
          ? 'Paused: this tab is hidden. Come back to it to continue.'
          : where +
            (left === null ? ' · estimating time left…' : ` · ~${M.formatTime(left)} left`);
        const warning = scanWarning(extra);
        $('scan-warning').hidden = !warning;
        $('scan-warning').textContent = warning;
      },
    });
    scan = {pan: result.pan, duration_s: result.duration_s, scannedAt: new Date().toISOString(), dismissed: [],
      coverage: result.coverage, rate: result.rate, rates: result.rates, gaps: result.gaps, frames: result.frames};
    saveScan();
    const open = suggestionStates().filter(item => item.state === 'open').length;
    const checked = Math.round(result.coverage * 100);
    const filled = result.filled_s ? `, then ${M.formatTime(result.filled_s)} gone back over at 1×` : '';
    const details = `speeds ${speedsUsed(result.rates)}${filled}; ${frameSpacing(result.rates, result.gaps)}`;
    if (result.coverage < MIN_COVERAGE) {
      say(`Scan could only check ${checked}% of the video: this browser skipped too many frames to follow the ` +
        `camera (${details}; it needs them under 1 s apart), so pulls may be missing. ` +
        (speed === 'auto' ? 'Chrome gives the most reliable scan.' : 'Auto would slow down to check more.'), {error: true});
    } else {
      say(`Scan done: ${suggestPulls(scan.pan).length} possible pull(s), ${open} not marked yet ` +
        `(checked ${checked}% · ${details})`);
    }
  } catch (problem) {
    say(problem.name === 'AbortError' ? 'Scan cancelled' : `Scan failed: ${problem.message}`, {error: problem.name !== 'AbortError'});
  } finally {
    scanAbort = null;
    $('scan').hidden = true;
    $('suggest').disabled = false;
    $('scan-speed').disabled = false;
    render();
  }
}

function acceptSuggestion(time) {
  attempt(() => {
    const next = M.startPoint(doc, time);
    const added = next.points.find(point => !doc.points.some(old => old.id === point.id));
    selectedId = added.id;
    seek(time);
    commit(next, `Point ${M.pointNumber(next, added.id)} starts at ${M.formatTime(time)}. Check the pull, then press s to move it to the exact frame`);
  });
}

function dismissSuggestion(time) {
  scan = {...scan, dismissed: [...scan.dismissed, time]};
  saveScan();
  render();
}

function renderSpeedInfo() {
  const duration = video.duration || null;
  $('speed-note').textContent = speedNote($('scan-speed').value, duration);
  const body = $('speed-table');
  body.replaceChildren();
  for (const row of speedTable()) {
    const tr = document.createElement('tr');
    for (const text of [row.label, row.time, row.tradeoff]) {
      const cell = document.createElement('td');
      cell.textContent = text;
      tr.append(cell);
    }
    if (row.label === 'Auto') tr.cells[1].className = 'wrap';   // a range: two lines is fine
    body.append(tr);
  }
}

function renderSuggestions() {
  renderSpeedInfo();
  const list = $('suggestions');
  list.replaceChildren();
  const items = suggestionStates();
  $('suggest').textContent = scan ? 'Scan again' : 'Suggest pulls';
  $('suggest-help').hidden = Boolean(scan) && !scanAbort;
  if (!scan) {
    $('suggest-summary').textContent = scanAbort ? 'Scanning…' : '';
    return;
  }
  const open = items.filter(item => item.state === 'open').length;
  const partial = scan.coverage !== undefined && scan.coverage < MIN_COVERAGE ? ` · only ${Math.round(scan.coverage * 100)}% checked` : '';
  $('suggest-summary').textContent = scanAbort ? 'Scanning…' : `${items.length} found · ${open} to check${partial}`;
  for (const item of items) {
    const row = document.createElement('li');
    row.className = item.state === 'open' ? '' : 'done';
    const when = document.createElement('span');
    when.className = 'when';
    when.textContent = M.formatTime(item.time_s);
    when.title = 'Go to a few seconds before';
    when.addEventListener('click', () => seek(item.time_s - 2));
    const why = document.createElement('span');
    why.className = 'why';
    const number = item.point ? M.pointNumber(doc, item.point.id) : null;
    why.textContent = item.state === 'open' ? `camera pan ×${item.strength}`
      : item.state === 'marked' ? `marked: point ${number}`
      : item.state === 'inside' ? `inside point ${number} (a long throw?)`
      : 'dismissed';
    row.append(when, why);
    if (item.state === 'open') {
      const accept = document.createElement('button');
      accept.textContent = 'Add point';
      accept.title = 'Start a point here';
      accept.addEventListener('click', () => acceptSuggestion(item.time_s));
      const dismiss = document.createElement('button');
      dismiss.textContent = '✕';
      dismiss.title = 'Not a pull';
      dismiss.addEventListener('click', () => dismissSuggestion(item.time_s));
      row.append(accept, dismiss);
    }
    list.append(row);
  }
}

function markPull() {
  attempt(() => {
    const next = M.startPoint(doc, video.currentTime);
    const added = next.points.find(point => !doc.points.some(old => old.id === point.id));
    selectedId = added.id;
    commit(next, `Point ${M.pointNumber(next, added.id)} starts at ${M.formatTime(added.start_s, {millis: true})}`);
  });
}

function markGoal() {
  attempt(() => {
    const next = M.endPoint(doc, video.currentTime);
    const changed = next.points.find(point => doc.points.find(old => old.id === point.id)?.end_s !== point.end_s);
    selectedId = changed.id;
    commit(next, `Point ${M.pointNumber(next, changed.id)} ends at ${M.formatTime(changed.end_s, {millis: true})}`);
  });
}

function moveSelected(field) {
  if (!selectedId) return say('Select a point first', {error: true});
  attempt(() => commit(M.setPointTimes(doc, selectedId, {[field]: video.currentTime}),
    `Point ${M.pointNumber(doc, selectedId)} ${field === 'start_s' ? 'start' : 'end'} moved`));
}

function deleteSelected() {
  if (!selectedId) return say('Select a point first', {error: true});
  const number = M.pointNumber(doc, selectedId);
  attempt(() => commit(M.deletePoint(doc, selectedId), `Point ${number} deleted (z to undo)`));
}

function select(id, {seekTo = true} = {}) {
  selectedId = id;
  const point = doc.points.find(candidate => candidate.id === id);
  if (point && seekTo) seek(point.start_s);
  render();
}

function jumpPoint(direction) {
  const points = doc.points;
  if (!points.length) return;
  const now = video.currentTime;
  const target = direction > 0
    ? points.find(point => point.start_s > now + 0.05)
    : points.slice().reverse().find(point => point.start_s < now - 0.5);
  if (target) select(target.id);
}

// ---- rendering ----

function render() {
  renderTimeline();
  renderSuggestions();
  renderList();
  renderClock();
  const offset = doc.clock.offset_s;
  $('offset-summary').textContent = offset ? `(${offset >= 0 ? '+' : ''}${offset} s)` : '';
  if (document.activeElement !== $('offset')) $('offset').value = offset ? String(offset) : '';
  if (document.activeElement !== $('offset-note')) $('offset-note').value = doc.clock.note;
}

function renderTimeline() {
  const timeline = $('timeline');
  timeline.querySelectorAll('.seg, .hint').forEach(element => element.remove());
  const duration = video.duration;
  if (!duration) return;
  doc.points.forEach((point, index) => {
    const segment = document.createElement('div');
    segment.className = 'seg' + (point.end_s === null ? ' open' : '') + (point.id === selectedId ? ' selected' : '');
    segment.style.left = `${(point.start_s / duration) * 100}%`;
    if (point.end_s !== null) segment.style.width = `${((point.end_s - point.start_s) / duration) * 100}%`;
    segment.title = `Point ${index + 1}: ${M.formatTime(point.start_s)}–${M.formatTime(point.end_s) || 'open'}`;
    const label = document.createElement('span');
    label.textContent = index + 1;
    segment.append(label);
    timeline.append(segment);
  });
  for (const item of suggestionStates()) {
    if (item.state === 'dismissed') continue;
    const hint = document.createElement('div');
    hint.className = 'hint' + (item.state === 'open' ? '' : ' done');
    hint.style.left = `${(item.time_s / duration) * 100}%`;
    hint.title = `Suggested pull ${M.formatTime(item.time_s)}`;
    timeline.append(hint);
  }
}

function renderList() {
  const body = $('points').querySelector('tbody');
  body.replaceChildren();
  $('empty').hidden = doc.points.length > 0;
  const current = M.pointAt(doc, video.currentTime || 0);
  doc.points.forEach((point, index) => {
    const row = document.createElement('tr');
    row.className = (point.id === selectedId ? 'selected ' : '') + (current?.id === point.id ? 'current' : '');
    const cells = [
      index + 1,
      M.formatTime(point.start_s),
      point.end_s === null ? 'open' : M.formatTime(point.end_s),
      point.end_s === null ? '' : M.formatTime(point.end_s - point.start_s),
    ];
    const cellTimes = [null, point.start_s, point.end_s, null];
    cells.forEach((text, column) => {
      const cell = document.createElement('td');
      cell.textContent = text;
      if (column === 2 && point.end_s === null) cell.className = 'open';
      if (cellTimes[column] !== null) {
        cell.className = 'time';
        cell.title = `Go to ${column === 1 ? 'start' : 'end'}`;
        cell.addEventListener('click', event => {
          event.stopPropagation();
          select(point.id, {seekTo: false});
          seek(cellTimes[column]);
        });
      }
      row.append(cell);
    });
    const noteCell = document.createElement('td');
    const note = document.createElement('input');
    note.value = point.note;
    note.placeholder = 'note';
    note.addEventListener('click', event => event.stopPropagation());
    note.addEventListener('change', () => attempt(() => commit(M.setNote(doc, point.id, note.value))));
    noteCell.append(note);
    const deleteCell = document.createElement('td');
    const remove = document.createElement('button');
    remove.textContent = '✕';
    remove.title = 'Delete point';
    remove.addEventListener('click', event => {
      event.stopPropagation();
      selectedId = point.id;
      deleteSelected();
    });
    deleteCell.append(remove);
    row.append(noteCell, deleteCell);
    row.addEventListener('click', () => select(point.id));
    body.append(row);
  });
}

let lastCurrentId;
function renderClock() {
  const now = video.currentTime || 0;
  $('clock').textContent = M.formatTime(now, {millis: true});
  const offset = doc.clock.offset_s;
  $('ref-clock').textContent = offset ? `ref ${M.formatTime(now + offset, {millis: true})}` : '';
  if (video.duration) $('playhead').style.left = `${(now / video.duration) * 100}%`;
  const current = M.pointAt(doc, now);
  $('here').textContent = current ? `in point ${M.pointNumber(doc, current.id)}` : 'between points';
  if (current?.id !== lastCurrentId) {
    lastCurrentId = current?.id;
    renderList();
  }
}

// ---- export / import ----

function download(name, text, type) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], {type}));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function baseName() {
  return (doc.video?.name ?? 'video').replace(/\.[^.]+$/, '');
}

$('export-json').addEventListener('click', () => {
  download(`${baseName()}-points.json`, JSON.stringify(M.toExport(doc), null, 2) + '\n', 'application/json');
  say('Exported JSON');
});

$('export-csv').addEventListener('click', () => {
  download(`${baseName()}-points.csv`, M.toCsv(doc), 'text/csv');
  say('Exported CSV');
});

$('import-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const imported = M.fromExport(JSON.parse(await file.text()));
    if (!video.duration) {
      // No video yet: hold the points, show them, and say which file to open.
      pendingImport = imported;
      doc = imported;
      selectedId = null;
      renderImportHint();
      render();
      say(`Open ${imported.video?.name ?? 'the video'} to review these points`);
      return;
    }
    if (!confirmVideo(imported.video, doc.video, 'Replace the open video\'s points with them anyway?')) {
      say('Import cancelled');
      return;
    }
    commit({...imported, video: doc.video}, `Imported ${imported.points.length} point(s) (z to undo)`);
  } catch (problem) {
    say(`Import failed: ${problem.message}`, {error: true});
  }
});

// ---- clock offset ----

function readOffset() {
  const text = $('offset').value.trim();
  if (!text) return 0;
  const negative = text.startsWith('-');
  const seconds = M.parseTime(negative ? text.slice(1) : text);
  return negative ? -seconds : seconds;
}

$('offset').addEventListener('change', () => attempt(() => commit(M.setOffset(doc, readOffset()), 'Clock offset set')));
$('offset-note').addEventListener('change', () => attempt(() => commit(M.setOffset(doc, doc.clock.offset_s, $('offset-note').value))));

// ---- inputs ----

$('video-file').addEventListener('change', event => openVideo(event.target.files[0]));
$('mark-pull').addEventListener('click', markPull);
$('suggest').addEventListener('click', runScan);
const SPEED_KEY = 'player-detector:scan-speed';
$('scan-speed').value = localStorage.getItem(SPEED_KEY) ?? 'auto';
if (!$('scan-speed').value) $('scan-speed').value = 'auto';
$('scan-speed').addEventListener('change', () => {
  localStorage.setItem(SPEED_KEY, $('scan-speed').value);
  renderSpeedInfo();
});
attachToggle($('speed-info-toggle'), $('speed-info'));
$('scan-cancel').addEventListener('click', () => scanAbort?.abort());
$('mark-goal').addEventListener('click', markGoal);
$('help-toggle').addEventListener('click', () => $('help').showModal());

$('timeline').addEventListener('click', event => {
  const box = $('timeline').getBoundingClientRect();
  seek(((event.clientX - box.left) / box.width) * video.duration);
});

const drop = $('drop');
for (const target of [drop, document.body]) {
  target.addEventListener('dragover', event => {
    event.preventDefault();
    drop.classList.add('over');
  });
  target.addEventListener('dragleave', () => drop.classList.remove('over'));
  target.addEventListener('drop', event => {
    event.preventDefault();
    drop.classList.remove('over');
    const file = [...event.dataTransfer.files].find(candidate => candidate.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv)$/i.test(candidate.name));
    if (file) openVideo(file);
  });
}

video.addEventListener('timeupdate', renderClock);
video.addEventListener('seeked', renderClock);
video.addEventListener('click', () => (video.paused ? video.play() : video.pause()));

document.addEventListener('keydown', event => {
  const typing = event.target instanceof Element && event.target.closest('input, textarea, select, dialog');
  if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === '?') return $('help').showModal();
  if (!video.duration) return;
  const keys = {
    ' ': () => (video.paused ? video.play() : video.pause()),
    n: markPull,
    g: markGoal,
    s: () => moveSelected('start_s'),
    e: () => moveSelected('end_s'),
    '[': () => jumpPoint(-1),
    ']': () => jumpPoint(1),
    Delete: deleteSelected,
    Backspace: deleteSelected,
    ArrowLeft: () => step(event.shiftKey ? -10 : -1),
    ArrowRight: () => step(event.shiftKey ? 10 : 1),
    j: () => step(-5),
    l: () => step(5),
    ',': () => { video.pause(); step(-FRAME_SECONDS); },
    '.': () => { video.pause(); step(FRAME_SECONDS); },
    '-': () => changeRate(-1),
    '=': () => changeRate(1),
    z: undo,
    Z: redo,
  };
  const action = keys[event.key];
  if (!action) return;
  event.preventDefault();
  action();
});

window.addEventListener('beforeunload', () => {
  if (objectUrl) URL.revokeObjectURL(objectUrl);
});

render();
