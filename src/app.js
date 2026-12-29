// The page: wires the video, keys, timeline and list to the pure points model. All state changes go
// through commit(), which keeps undo history, autosaves and redraws.
import * as M from './points_model.js';
import {suggestPulls, estimateEnd} from './pull_detector.js';
import {scanVideo} from './scanner.js';
import {decodeScan} from './decode_scanner.js';
import {scanPlayers} from './player_scan.js';
import {findEnd, findPulls, startFor} from './point_finder.js';
import * as S from './stats_import.js';
import {readMovie} from './mp4_demux.js';
import {planClip, writeClip, clipBytes} from './mp4_clip.js';
import * as C from './clips.js';
import {crc32, zipParts} from './zip.js';
import * as F from './field_calibration.js';
import {openFieldDialog, wireFieldDialog} from './field_dialog.js';
import {openLineDialog, wireLineDialog} from './line_dialog.js';
import {createGameView} from './game_view.js';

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
let videoFile = null;   // the open video's File: the decode scan reads it in place
let scan = null;            // {pan, duration_s, dismissed: [time_s]} for the open video, or null
let found = null;           // where everyone stood through the open video: {looks, fine, duration_s, dismissed: [time_s]}, or null
let scanAbort = null;
const SUGGESTION_MATCH_SECONDS = 10;  // a point starting this close to a suggestion has handled it
const MIN_COVERAGE = 0.8;              // below this share of measured seconds, warn that pulls may be missing
let reviewing = false;                 // points only: playback skips the time between points
let pendingImport = null;   // points imported before their video was opened
let stats = null;           // a loaded stats export, read into plain games: in memory only, never saved
let statsGameId = null;     // the game in it that this video shows
let pointsFrom = null;     // where the open video's points came from: {kind: 'browser', savedAt} or {kind: 'import', name}
let importedName = null;   // the file name of points imported before their video was opened
let panoramaFile = null;   // the panorama video's File (in memory only, like the game video)
let gameView = null;       // the player's picture and controls (src/game_view.js)
let momentTarget = null;    // the stats event m marks next (its id), or null for the point's first unmarked

// ---- status ----

function say(text, {error = false} = {}) {
  // The setup dialog covers the page's status line, so it has its own.
  for (const id of ['status', 'setup-status']) {
    $(id).textContent = text;
    $(id).classList.toggle('error', error);
  }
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
  doc = fitEnds(next);
  if (selectedId && !doc.points.some(point => point.id === selectedId)) selectedId = null;
  save();
  render();
  if (message) say(message);
}

function undo() {
  if (!undoStack.length) return say('Nothing to undo');
  redoStack.push(doc);
  momentTarget = null;   // back to the first moment not marked
  doc = fitEnds(undoStack.pop());   // suggestions dismissed since then still count
  save();
  render();
  say('Undone');
}

function redo() {
  if (!redoStack.length) return say('Nothing to redo');
  undoStack.push(doc);
  momentTarget = null;
  doc = fitEnds(redoStack.pop());   // suggestions dismissed since then still count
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
  videoFile = file;
  video.src = objectUrl;
  $('screen').hidden = false;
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
    let savedAt = null;
    try {
      savedAt = JSON.parse(saved)?.exportedAt ?? null;
    } catch { /* no date */ }
    pointsFrom = restored?.points.length ? {kind: 'browser', savedAt} : null;
    pendingImport = null;
    renderImportHint();
    if (imported && confirmVideo(imported.video, videoInfo, 'Use the imported points for it anyway?')) {
      if (restored?.points.length) undoStack.push(fromBrowser);   // z brings back what this browser had saved
      doc = keepSetup({...imported, video: videoInfo}, fromBrowser);
      pointsFrom = {kind: 'import', name: importedName};
      save();
      message = `Imported ${doc.points.length} point(s) for ${file.name}` +
        (restored?.points.length ? ` (replacing ${restored.points.length} saved here; z to undo)` : '');
    }
    scan = loadScan();
    found = loadFound();
    refitEnds();   // saved estimates may predate a change in how ends are estimated
    for (const id of ['mark-pull', 'mark-goal', 'export-json', 'export-clips', 'suggest', 'suggest-points', 'review']) $(id).disabled = false;
    panoramaFile = null;   // a panorama goes with one game video
    render();
    adoptStatsColors();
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
// From the camera's swings (`scan`, on the game video) or from where everyone stands (`found`, on the panorama, which
// gives the ends too): whichever was looked for last.

const byPlayers = () => Boolean(found && !(scan?.scannedAt > found.scannedAt));

function loadFound() {
  try {
    const saved = JSON.parse(localStorage.getItem(`${storageKey}:players`) ?? 'null');
    return Array.isArray(saved?.looks) ? {...saved, fine: saved.fine ?? [], dismissed: saved.dismissed ?? []} : null;
  } catch {
    return null;
  }
}

function saveFound() {
  if (!storageKey || !found) return;
  try {
    localStorage.setItem(`${storageKey}:players`, JSON.stringify(found));
  } catch {
    // as with the camera scan, losing it only means looking again
  }
}

let suggestedCache = null;
/** The suggested pulls, [{time_s, why}], from whichever looked last. */
function suggestedPulls() {
  const from = byPlayers() ? found : scan;
  if (!from) return [];
  const looks = from.looks ?? from.pan;
  if (suggestedCache?.looks !== looks) {
    suggestedCache = {looks, pulls: byPlayers() ? findPulls(found.looks, found.fine).map(pull => ({time_s: startFor(pull), why: 'both teams lined up'}))
      : suggestPulls(scan.pan).map(({time_s, strength}) => ({time_s, why: `camera pan ×${strength}`}))};
  }
  return suggestedCache.pulls;
}

const dismissedTimes = () => (byPlayers() ? found : scan)?.dismissed ?? [];

function setDismissed(times) {
  if (byPlayers()) {
    found = {...found, dismissed: times};
    saveFound();
  } else {
    scan = {...scan, dismissed: times};
    saveScan();
  }
}

/** How a point nobody marked the end of ends, going by the players (see findEnd), or null. */
function endByPlayers(point) {
  if (!byPlayers() || !point.end_estimated) return null;
  const next = Math.min(found.duration_s, ...doc.points.map(other => other.start_s).filter(t => t > point.start_s),
    ...pullsAhead(doc).filter(t => t > point.start_s));
  return findEnd(found.looks, point.start_s, next, found.fine);
}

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

/**
 * Suggested pulls not yet handled (not dismissed, no point starting near them, not inside a point with a
 * marked end): where an estimated end goes. A rough guess for now: a long throw can look like a pull.
 */
function pullsAhead(document) {
  const dismissed = dismissedTimes();
  return suggestedPulls().map(suggestion => suggestion.time_s).filter(time => {
    if (dismissed.includes(time)) return false;
    if (document.points.some(point => Math.abs(point.start_s - time) <= SUGGESTION_MATCH_SECONDS)) return false;
    const inside = M.pointAt(document, time);
    return !(inside && inside.end_s !== null && !inside.end_estimated && time < inside.end_s);
  });
}

/** Estimated ends moved to the next pull (see M.fitEstimatedEnds). */
function fitEnds(document) {
  if (byPlayers()) {
    return M.fitEstimatedEnds(document, pullsAhead(document),
      (start, next) => findEnd(found.looks, start, next, found.fine)?.end_s ?? next, video.duration || found.duration_s || null);
  }
  if (!scan) return M.fitEstimatedEnds(document, pullsAhead(document));
  // After the last pull, the video's end stands in for the next one.
  return M.fitEstimatedEnds(document, pullsAhead(document),
    (start, next) => estimateEnd(scan.pan, start, next, {through: scan.dismissed}), video.duration || scan.duration_s || null);
}

/** After the suggestions themselves change (a scan, a dismissal): refit, without an undo step. */
function refitEnds() {
  const fitted = fitEnds(doc);
  if (fitted === doc) return;
  doc = fitted;
  save();
}

/** Suggestions with what has become of each: open, marked (a point starts near it), inside, dismissed. */
function suggestionStates() {
  const dismissed = dismissedTimes();
  return suggestedPulls().map(suggestion => {
    const time = suggestion.time_s;
    const marked = doc.points.find(point => Math.abs(point.start_s - time) <= SUGGESTION_MATCH_SECONDS);
    if (marked) return {...suggestion, state: 'marked', point: marked};
    const inside = M.pointAt(doc, time);
    if (inside && inside.end_s !== null && !inside.end_estimated && time < inside.end_s) {
      return {...suggestion, state: 'inside', point: inside};
    }
    if (dismissed.includes(time)) return {...suggestion, state: 'dismissed'};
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
 * The playback scan's warning when the browser is not giving enough frames, or '' if all is well.
 * It follows the camera by comparing frames under a second of video apart; a browser that hands back
 * fewer frames at speed leaves gaps where nothing can be checked.
 */
function playbackWarning({slowed, filling, coverage, rate, rates}) {
  const checked = coverage === null ? null : Math.round(coverage * 100);
  if (filling) return '';   // the progress line already says what is happening
  if (coverage !== null && coverage < MIN_COVERAGE) {
    return `Only ${checked}% of the video so far could be checked: this browser is skipping frames, and the ` +
      'camera cannot be followed across the gaps. The scan goes back over them at the end.';
  }
  if (slowed) {
    return `This browser skips frames at ${rates[0]}×, so the scan slowed to ${rate}× and went back over what it ` +
      'missed. It speeds up again when it can.';
  }
  return '';
}

const timeLeft = seconds => (seconds === null ? ' · estimating time left…' : ` · ~${M.formatTime(seconds)} left`);

function showProgress(fraction, text, warning = '') {
  $('scan-progress').value = fraction;
  $('scan-text').textContent = text;
  $('scan-warning').hidden = !warning;
  $('scan-warning').textContent = warning;
}

/**
 * Decodes the video's frames in a worker: fast, and it keeps going in a hidden tab. A browser or file
 * that can't be read that way falls back to playing the video (which has to stay visible).
 */
async function runScan() {
  if (scanAbort) return;
  scanAbort = new AbortController();
  const signal = scanAbort.signal;
  $('scan').hidden = false;
  $('scan-preview').hidden = true;
  $('suggest').disabled = $('suggest-points').disabled = true;
  showProgress(0, 'Starting…');
  renderSuggestions();
  const started = performance.now();
  let fallback = null;
  try {
    let result;
    try {
      result = await decodeScan(videoFile, {
        signal,
        onProgress: (fraction, seconds, {secondsLeft, speed}) => showProgress(fraction,
          `${M.formatTime(seconds)} of ${M.formatTime(video.duration)} · ${Math.round(speed)}× real time` + timeLeft(secondsLeft)),
      });
    } catch (problem) {
      if (problem.name !== 'DecodeUnsupported') throw problem;
      fallback = problem.message;
      $('scan-preview').hidden = false;
      const why = 'Keep this tab visible: this scan plays the video, and browsers pause video in hidden tabs.';
      say(`Scanning by playing the video instead: ${fallback}`);
      showProgress(0, 'Starting…', why);
      result = await scanVideo(objectUrl, {
        preview: $('scan-preview'),
        signal,
        onProgress: (fraction, seconds, extra) => {
          const where = extra.filling
            ? `Going back over parts the browser skipped: ${M.formatTime(extra.filling.done)} of ` +
              `${M.formatTime(extra.filling.total)} at ${extra.rate}×`
            : `${M.formatTime(seconds)} of ${M.formatTime(video.duration)} at ${extra.rate}×`;
          showProgress(fraction, extra.paused ? 'Paused: this tab is hidden. Come back to it to continue.'
            : where + timeLeft(extra.secondsLeft), playbackWarning(extra) || why);
        },
      });
    }
    const took = M.formatTime((performance.now() - started) / 1000);
    scan = {pan: result.pan, duration_s: result.duration_s, scannedAt: new Date().toISOString(), dismissed: [],
      coverage: result.coverage, engine: result.engine ?? 'playback', frames: result.frames,
      ...(result.rates && {rates: result.rates, gaps: result.gaps})};
    saveScan();
    refitEnds();
    const open = suggestionStates().filter(item => item.state === 'open').length;
    const checked = Math.round(result.coverage * 100);
    const details = fallback
      ? `played instead of decoded, since ${fallback}: speeds ${speedsUsed(result.rates)}` +
        (result.filled_s ? `, then ${M.formatTime(result.filled_s)} gone back over at 1×` : '') +
        `; ${frameSpacing(result.rates, result.gaps)}`
      : `${Math.round(result.duration_s / result.wall_s)}× real time` + (result.restarts?.length
        ? ` · the browser stopped the decoder ${result.restarts.length}× in the background, and the scan picked up where it was each time`
        : '');
    if (result.coverage < MIN_COVERAGE) {
      say(`Scan could only check ${checked}% of the video (${details}), so pulls may be missing. ` +
        'Chrome gives the most reliable scan.', {error: true});
    } else {
      say(`Scan done in ${took}: ${suggestPulls(scan.pan).length} possible pull(s), ${open} not marked yet ` +
        `(checked ${checked}% · ${details})`);
    }
  } catch (problem) {
    say(problem.name === 'AbortError' ? 'Scan cancelled' : `Scan failed: ${problem.message}`, {error: problem.name !== 'AbortError'});
  } finally {
    scanAbort = null;
    $('scan').hidden = true;
    $('suggest').disabled = $('suggest-points').disabled = false;
    render();
  }
}

/** Why points can't be found from the players yet, or '' when they can. */
function playersBlocker() {
  if (!video.duration) return 'Open the game video first';
  if (!panoramaOpen()) return 'Open the panorama first (in Setup): points are found from where everyone stands on it';
  const fit = fieldFit();
  if (!fit) return 'Mark the field on the panorama first (in Setup)';
  if (fit.error) return 'The field\'s corners don\'t fit yet: check them in Setup';
  return '';
}

/** Finds the points, starts and ends, from where everyone stands through the panorama. */
async function runPlayerScan() {
  if (scanAbort) return;
  const blocked = playersBlocker();
  if (blocked) return say(blocked, {error: true});
  scanAbort = new AbortController();
  $('scan').hidden = false;
  $('scan-preview').hidden = true;
  $('suggest').disabled = $('suggest-points').disabled = true;
  showProgress(0, 'Loading the player finder…');
  renderSuggestions();
  try {
    const result = await scanPlayers(panoramaFile, {
      fit: fieldFit().fit, size: fieldSize().size, signal: scanAbort.signal,
      onProgress: (fraction, {secondsLeft, closer, backend}) => showProgress(fraction,
        (closer ? 'A closer look at the pulls and goals' : `${Math.round(fraction * 100)}% of the game looked over`) + timeLeft(secondsLeft),
        backend === 'webgpu' ? '' : 'This browser can\'t use the graphics chip for this, so it will be very slow. Chrome is much faster; or use Suggest pulls.'),
    });
    found = {looks: result.looks, fine: result.fine, duration_s: result.duration_s, scannedAt: new Date().toISOString(), dismissed: []};
    saveFound();
    refitEnds();
    const items = suggestionStates(), open = items.filter(item => item.state === 'open').length;
    say(`Looked the game over in ${M.formatTime(result.wall_s)}: ${items.length} point(s) found, ${open} not marked yet`);
  } catch (problem) {
    say(problem.name === 'AbortError' ? 'Scan cancelled' : `Couldn't find points: ${problem.message}`, {error: problem.name !== 'AbortError'});
  } finally {
    scanAbort = null;
    $('scan').hidden = true;
    $('suggest').disabled = $('suggest-points').disabled = false;
    render();
  }
}

/** Adds a point at every suggestion still open, in one step. */
function acceptAll() {
  attempt(() => {
    const open = suggestionStates().filter(item => item.state === 'open');
    let next = doc;
    for (const {time_s} of open) next = M.startPoint(next, time_s, {estimateEnd: true});
    selectedId = null;
    commit(next);
    const check = doc.points.filter(point => endByPlayers(point)?.check).length;
    say(`${open.length} point(s) added` + (check ? `. Check the end of ${check} of them, tagged in the list` : ''));
  });
}

/**
 * Adds a point at a suggestion and goes on to the next one still open, as dismissing does: trusting the
 * suggestions, a game's points load in a few clicks. Nothing stays selected: the playhead has moved on,
 * so s or g must not reach back to the point just added.
 */
function acceptSuggestion(time) {
  attempt(() => {
    const next = M.startPoint(doc, time, {estimateEnd: true});
    const id = next.points.find(point => !doc.points.some(old => old.id === point.id)).id;
    selectedId = null;
    commit(next);
    const added = doc.points.find(point => point.id === id);
    const end = added.end_s === null ? '' : `, ending ~${M.formatTime(added.end_s)}`;
    say(`Point ${M.pointNumber(doc, id)} added at ${M.formatTime(time)}${end}. ${goToNextSuggestion(time)}`);
  });
}

/** Seeks 2 s before the next open suggestion after `time` (or the first still open); says where. */
function goToNextSuggestion(time) {
  const open = suggestionStates().filter(item => item.state === 'open');
  const next = open.find(item => item.time_s > time) ?? open[0];
  if (!next) return 'No suggestions left to check';
  seek(next.time_s - 2);
  return `Next suggestion: ${M.formatTime(next.time_s)}`;
}

/** Dismisses a suggestion and goes on to the next one still open (2 s before it, as clicking its time does). */
function dismissSuggestion(time) {
  setDismissed([...dismissedTimes(), time]);
  refitEnds();
  render();
  say(`Dismissed ${M.formatTime(time)}. ${goToNextSuggestion(time)}`);
}

/** Undoes a dismissal (a false one): the suggestion is open again, and the video goes to it. */
function restoreSuggestion(time) {
  setDismissed(dismissedTimes().filter(dismissed => dismissed !== time));
  refitEnds();
  seek(time - 2);
  render();
  say(`Restored ${M.formatTime(time)}: Add point or ✕`);
}

// Seconds early that a suggestion or point counts as reached: going to one (2 s before it) lands on it.
const REACHED_EARLY = 3;

/** Marks the suggestion the playhead is at: from its time until the next suggestion's. */
function highlightSuggestion() {
  const rows = [...$('suggestions').children];
  const at = M.latestReached(rows.map(row => Number(row.dataset.time)), video.currentTime || 0, REACHED_EARLY);
  rows.forEach((row, index) => row.classList.toggle('here', index === at));
}

/** The point the playhead is at, for the list: from its start until the next point's start. */
function pointHere() {
  const points = doc.points.slice().sort((a, b) => a.start_s - b.start_s);
  return points[M.latestReached(points.map(point => point.start_s), video.currentTime || 0, REACHED_EARLY)];
}

function renderSuggestions() {
  const list = $('suggestions');
  list.replaceChildren();
  const items = suggestionStates();
  const players = byPlayers(), any = players || Boolean(scan), blocked = playersBlocker();
  $('suggest-points').textContent = found ? 'Suggest points again' : 'Suggest points';
  $('suggest-points').classList.toggle('blocked', Boolean(blocked));
  $('suggest-points').title = blocked || 'Find each point\'s start and end from where everyone stands on the panorama';
  $('suggest').textContent = scan ? 'Suggest pulls again' : 'Suggest pulls';
  $('suggest-help').hidden = any && !scanAbort;
  $('suggest-all').hidden = true;
  if (!any) {
    $('suggest-summary').textContent = scanAbort ? 'Scanning…' : '';
    return;
  }
  const open = items.filter(item => item.state === 'open').length;
  $('suggest-all').hidden = Boolean(scanAbort) || !players || open < 2;
  $('suggest-all').textContent = `Add all ${open}`;
  const partial = !players && scan.coverage !== undefined && scan.coverage < MIN_COVERAGE ? ` · only ${Math.round(scan.coverage * 100)}% checked` : '';
  $('suggest-summary').textContent = scanAbort ? 'Scanning…' : `${items.length} found · ${open} to check${partial}`;
  for (const item of items) {
    const row = document.createElement('li');
    row.className = item.state === 'open' ? '' : 'done';
    row.dataset.time = item.time_s;
    const when = document.createElement('span');
    when.className = 'when';
    when.textContent = M.formatTime(item.time_s);
    when.title = 'Go to a few seconds before';
    when.addEventListener('click', () => seek(item.time_s - 2));
    const why = document.createElement('span');
    why.className = 'why';
    const number = item.point ? M.pointNumber(doc, item.point.id) : null;
    why.textContent = item.state === 'open' ? item.why
      : item.state === 'marked' ? `marked: point ${number}`
      : item.state === 'inside' ? `inside point ${number}${players ? '' : ' (a long throw?)'}`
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
    if (item.state === 'dismissed') {
      const restore = document.createElement('button');
      restore.textContent = '↺';
      restore.title = 'Restore: dismissed by mistake';
      restore.setAttribute('aria-label', `Restore the suggestion at ${M.formatTime(item.time_s)}`);
      restore.addEventListener('click', () => restoreSuggestion(item.time_s));
      row.append(restore);
    }
    list.append(row);
  }
  highlightSuggestion();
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
    // The selected point if there is one (it may end anywhere up to the next point's start), else the
    // latest point starting before the playhead.
    const next = M.endPoint(doc, video.currentTime, {id: selectedId});
    const changed = next.points.find(point => {
      const old = doc.points.find(candidate => candidate.id === point.id);
      return old && (old.end_s !== point.end_s || old.end_estimated !== point.end_estimated);
    });
    if (!changed) return say('That is already the end');
    const before = doc.points.find(point => point.id === changed.id);
    const was = before.end_s === null ? '' : ` (was ${before.end_estimated ? '~' : ''}${M.formatTime(before.end_s, {millis: true})}; z to undo)`;
    selectedId = changed.id;
    commit(next, `Point ${M.pointNumber(next, changed.id)} ends at ${M.formatTime(changed.end_s, {millis: true})}${was}`);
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

// ---- stats import ----

let linkCache = null;
/**
 * The open game in the stats paired with the marked points: {game, pairing, byPoint: Map point id → stats
 * point, byStats: Map stats index → marked point}, or null without stats.
 */
function statsLink() {
  if (!stats || !statsGameId) return null;
  if (linkCache?.doc === doc && linkCache.gameId === statsGameId && linkCache.stats === stats) return linkCache.link;
  const game = S.findGame(stats, statsGameId);
  const points = doc.points.slice().sort((a, b) => a.start_s - b.start_s);
  const pairing = S.pairPoints(points.map(point => point.start_s), game.points);
  const link = {
    game, pairing,
    byPoint: new Map(pairing.pairs.map(pair => [points[pair.marked].id, game.points[pair.stats]])),
    byStats: new Map(pairing.pairs.map(pair => [pair.stats, points[pair.marked]])),
    // stats event id → {event, statsPoint}
    events: new Map(game.points.flatMap(statsPoint => statsPoint.events.map(event => [event.id, {event, statsPoint}]))),
  };
  linkCache = {doc, gameId: statsGameId, stats, link};
  return link;
}

async function loadStats(file) {
  if (!video.duration) return say('Open the game video first', {error: true});
  try {
    const loaded = S.readStats(JSON.parse(await file.text()));
    if (!loaded.games.length) throw Error('it has no games');
    stats = loaded;
    const suggested = S.suggestGame(stats, doc.points.map(point => point.start_s));
    statsGameId = suggested ?? S.listGames(stats)[0].id;
    render();
    adoptStatsColors();
    const game = S.findGame(stats, statsGameId);
    const count = `${stats.games.length} game${stats.games.length === 1 ? '' : 's'}`;
    say(suggested
      ? `Stats loaded (${count}). This video's points fit ${S.describeGame(game)}`
      : `Stats loaded (${count}). Pick this video's game in the Stats box`);
  } catch (problem) {
    say(`Could not read the stats: ${problem.message}`, {error: true});
  }
}

// ---- setup ----

/** Each side's scoreboard colour from the stats, where the user hasn't picked one: a default, not an edit. */
function adoptStatsColors() {
  const game = statsLink()?.game;
  if (!game || !video.duration) return;
  let next = doc;
  for (const side of ['us', 'them']) {
    const current = M.teamColors(next)[side];
    const color = game.colors?.[side];
    if (color && current.from !== 'you' && current.color !== color) next = M.setTeamColor(next, side, color, 'stats');
  }
  // the field's corners, if the stats website has them clicked on this game's panorama and none are marked here
  const corners = statsCorners();
  if (!next.field && corners) next = M.setField(next, {corners, frame_s: null, size: fieldSize().size, from: 'stats'});
  if (next !== doc) {
    doc = next;
    save();
    render();
  }
}

/** An imported document, keeping this browser's team colours and panorama where the file has none. */
function keepSetup(imported, current) {
  let next = imported;
  const mine = M.teamColors(current);
  for (const side of ['us', 'them']) {
    if (!M.teamColors(next)[side].color && mine[side].color) next = M.setTeamColor(next, side, mine[side].color, mine[side].from);
  }
  if (!next.panorama && current.panorama) next = M.setPanorama(next, current.panorama);
  if (!next.field && current.field) next = M.setField(next, current.field);
  return next;
}

function setStep(id, {done = false, warn = false, blocked = false, state = ''}) {
  const step = $(id);
  step.classList.toggle('done', done);
  step.classList.toggle('warn', warn && !done);
  // a step waiting on an earlier one is dimmed, unless it has already been acted on (so it can be adjusted)
  step.classList.toggle('blocked', blocked && !done && !warn);
  $(`${id}-state`).textContent = state;
}

/** What the points sub-step says: how many, and where they came from. */
function pointsState() {
  const count = doc.points.length;
  const points = `${count} point${count === 1 ? '' : 's'}`;
  if (pendingImport) return `${points} from ${importedName ?? 'a file'}: now open ${pendingImport.video?.name ?? 'their video'}.`;
  if (!video.duration || !count) return 'Have existing point timestamps? Import them here (from Export JSON).';
  if (pointsFrom?.kind === 'import') return `${points}, from ${pointsFrom.name ?? 'a file'}.`;
  if (pointsFrom?.kind === 'browser') {
    const when = pointsFrom.savedAt ? new Date(pointsFrom.savedAt).toLocaleString([], {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}) : null;
    return `${points}, restored from this browser${when ? ` (saved ${when})` : ''}.`;
  }
  return `${points} marked.`;
}

function renderSetup() {
  const open = Boolean(video.duration);
  setStep('setup-video', {done: open, state: open ? `Open: ${M.describeVideo(doc.video)}` : ''});
  setStep('setup-points', {done: open && doc.points.length > 0, warn: Boolean(pendingImport), state: pointsState()});

  const link = statsLink();
  setStep('setup-stats', {done: Boolean(link), blocked: !open, state: !link ? (open ? '' : 'Open the game video first.')
    : `${S.describeGame(link.game)} · ${link.pairing.pairs.length} of ${link.game.points.length} points paired with yours` +
      (doc.points.length ? '' : ' (none marked yet)')});

  const remembered = doc.panorama;
  const match = panoramaFile && remembered && panoramaFile.name === remembered.name && panoramaFile.size === remembered.size;
  const gap = remembered?.duration_s && video.duration ? Math.abs(remembered.duration_s - video.duration) : 0;
  setStep('setup-panorama', {done: Boolean(match) && gap <= 1, warn: Boolean(match) && gap > 1, blocked: !open,
    state: !open ? 'Open the game video first.'
      : match ? `Open: ${M.describeVideo(remembered)}` + (gap > 1 ? `. Its length differs from the game video's by ${gap.toFixed(1)} s: is it the same game?` : ', same length as the game video.')
      : remembered ? `Last time: ${M.describeVideo(remembered)}. Open it again to use it.` : ''});

  setStep('setup-field', fieldState(open));
  $('field-open').disabled = !open || !panoramaOpen();

  const teams = M.teamColors(doc);
  const names = teamNames();
  for (const side of ['us', 'them']) {
    const swatch = $(`color-${side}`);
    swatch.disabled = !open;
    swatch.style.background = teams[side].color ?? '';
    swatch.classList.toggle('unset', !teams[side].color);
    swatch.setAttribute('aria-label', `${names[side]}'s colour: ${teams[side].color ?? 'not set'}`);
    $(`color-${side}-name`).textContent = names[side];
    $(`color-${side}-from`).textContent = !teams[side].color ? '(not set)' : teams[side].from === 'stats' ? '(from the stats)' : '';
  }
  const set = Boolean(teams.us.color && teams.them.color);
  setStep('setup-colors', {done: set, blocked: !open,
    state: !open ? 'Open the game video first.' : set ? '' : 'Pick both, or load the stats for their colours.'});
  $('setup-done').disabled = !open;
}

function teamNames() {
  const link = statsLink();
  return {us: link?.game.us ?? 'Us', them: link?.game.opponent ?? 'Them'};
}

// ---- colour palette ----

const COMMON_COLORS = [
  ['White', '#ffffff'], ['Black', '#151515'], ['Grey', '#8a8f98'], ['Navy', '#1b2a4a'], ['Royal blue', '#2350c8'], ['Light blue', '#6fb3e8'],
  ['Teal', '#138a8a'], ['Green', '#2e8b3e'], ['Dark green', '#1e4d2b'], ['Lime', '#9acd32'], ['Yellow', '#f2d024'], ['Gold', '#c9a227'],
  ['Orange', '#f07f1a'], ['Red', '#d22b2b'], ['Maroon', '#7a1f2b'], ['Pink', '#e86aa6'], ['Purple', '#6a3fa0'], ['Brown', '#6b4a2b'],
];
let paletteSide = null;   // the side whose colour the palette is picking, while it's open

function colorButton(name, color) {
  const button = document.createElement('button');
  button.type = 'button';
  button.style.background = color;
  button.title = `${name} ${color}`;
  button.setAttribute('aria-label', `${name} ${color}`);
  button.dataset.color = color;
  return button;
}

function openPalette(side) {
  const palette = $('palette');
  paletteSide = side;
  const current = M.teamColors(doc)[side].color;
  const game = statsLink()?.game;
  const names = teamNames();
  // The stats' colours for this team first: its scoreboard colour and its jerseys.
  const suggested = [];
  if (game?.colors[side]) suggested.push(['Scoreboard', game.colors[side]]);
  for (const jersey of game?.jerseys?.[side] ?? []) {
    if (!suggested.some(([, color]) => color === jersey.color)) suggested.push([`${jersey.name} jersey`, jersey.color]);
  }
  $('palette-suggested').hidden = !suggested.length;
  $('palette-suggested').querySelector('p').textContent = `From the stats (${names[side]})`;
  $('palette-stats').replaceChildren(...suggested.map(([name, color]) => colorButton(name, color)));
  $('palette-common').replaceChildren(...COMMON_COLORS.map(([name, color]) => colorButton(name, color)));
  for (const button of palette.querySelectorAll('.palette-grid button')) button.classList.toggle('current', button.dataset.color === current);
  $('palette-hex').value = current ?? '';
  $('palette-hex').classList.remove('invalid');
  // Below the swatch, or above it when the window has no room below (fixed, so the dialog's edge can't cut it).
  const swatch = $(`color-${side}`).getBoundingClientRect();
  palette.hidden = false;
  const below = swatch.bottom + 6 + palette.offsetHeight <= window.innerHeight - 8;
  palette.style.left = `${Math.max(8, Math.min(swatch.left, window.innerWidth - palette.offsetWidth - 8))}px`;
  palette.style.top = `${below ? swatch.bottom + 6 : Math.max(8, swatch.top - 6 - palette.offsetHeight)}px`;
  palette.querySelector('.palette-grid button.current, .palette-grid button')?.focus();
}

function closePalette() {
  if (!paletteSide) return;
  const side = paletteSide;
  paletteSide = null;
  $('palette').hidden = true;
  $(`color-${side}`).focus();
}

function pickColor(color) {
  const side = paletteSide;
  closePalette();
  if (color === M.teamColors(doc)[side].color) return;
  attempt(() => commit(M.setTeamColor(doc, side, color, 'you'), `${teamNames()[side]}'s colour: ${color}`));
}

/** '#abc', 'abc', '#aabbcc' or 'aabbcc' as '#aabbcc', or null. */
function parseHex(text) {
  const hex = text.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{3}$/.test(hex)) return `#${[...hex].map(digit => digit + digit).join('')}`;
  return /^[0-9a-f]{6}$/.test(hex) ? `#${hex}` : null;
}

// ---- dropping a file on a setup step ----

const isVideo = file => file.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv)$/i.test(file.name);
const isJson = file => file.type === 'application/json' || /\.json$/i.test(file.name);

/** Hands a file to an input as if it had been picked there. */
function feed(inputId, file) {
  const transfer = new DataTransfer();
  transfer.items.add(file);
  $(inputId).files = transfer.files;
  $(inputId).dispatchEvent(new Event('change'));
}

const STEP_FILES = {
  video: {accepts: isVideo, input: 'video-file', wrong: 'The game video step takes a video file'},
  points: {accepts: isJson, input: 'import-file', wrong: 'Points come from a JSON file (from Export JSON)'},
  stats: {accepts: isJson, input: 'stats-file', wrong: 'The stats come as a JSON file (the stats website\'s export)'},
  panorama: {accepts: isVideo, input: 'panorama-file', wrong: 'The panorama step takes a video file'},
};

for (const box of document.querySelectorAll('#setup [data-drop]')) {
  const step = STEP_FILES[box.dataset.drop];
  box.addEventListener('dragover', event => {
    event.preventDefault();
    event.stopPropagation();   // the innermost box (points, inside the video step) takes it
    for (const other of document.querySelectorAll('#setup .drag')) if (other !== box) other.classList.remove('drag');
    box.classList.add('drag');
  });
  box.addEventListener('dragleave', event => {
    if (!box.contains(event.relatedTarget)) box.classList.remove('drag');
  });
  box.addEventListener('drop', event => {
    event.preventDefault();
    event.stopPropagation();
    box.classList.remove('drag');
    $('drop').classList.remove('over');
    const files = [...event.dataTransfer.files];
    const file = files.find(step.accepts);
    if (!file) return say(files.length ? step.wrong : 'Drop a file here', {error: true});
    if (box.classList.contains('blocked')) return say($(`${box.id}-state`).textContent.replace(/\.$/, '') || 'Open the game video first', {error: true});
    feed(step.input, file);
  });
}

/** The setup over the page (from the Setup button), or as the whole page on a first visit. */
function openSetup({asPage = false} = {}) {
  renderSetup();
  if ($('setup').open) return;
  document.body.classList.toggle('setup-page', asPage);
  // Reopened over the page: it can be closed, and started over.
  $('setup-close').hidden = asPage;
  $('setup-new').hidden = asPage;
  $('setup-done').textContent = asPage ? 'Start' : 'Done';
  if (asPage) $('setup').show();
  else $('setup').showModal();
}

function closeSetup() {
  if (paletteSide) closePalette();
  $('setup').close();
}

$('setup').addEventListener('close', () => document.body.classList.remove('setup-page'));
// The palette is placed against the window: close it if the page or the setup scrolls under it.
window.addEventListener('scroll', () => {
  if (paletteSide) {
    closePalette();
    renderSetup();
  }
}, true);

// ---- the field (corners clicked on the panorama; the camera is solved from them)

/** The Veo camera the stats have for this game, or null. */
function statsCamera() {
  const camera = statsLink()?.game.camera;
  return camera?.veo ? camera : null;
}

/** The field's corners from the stats (at least enough to solve), or null. */
function statsCorners() {
  const cones = statsCamera()?.cones ?? {};
  const corners = Object.fromEntries(F.LANDMARKS.map(l => l.name).filter(name => cones[name]).map(name => [name, cones[name]]));
  return Object.keys(corners).length >= F.MIN_CLICKS ? corners : null;
}

function fieldLens() {
  return F.lensFromStats(statsCamera()?.lens) ?? F.DEFAULT_LENS;
}

/** The field's size, and where it came from ('saved', 'stats' or 'default'). */
function fieldSize() {
  if (doc.field) return {size: doc.field.size, from: 'saved'};
  const size = F.fieldFromStats(statsCamera()?.field_yards);
  return size ? {size, from: 'stats'} : {size: {...F.DEFAULT_FIELD}, from: 'default'};
}

let fitCache = null;
/** The camera solved from the saved corners: {fit} or {error}, or null with no corners saved. */
function fieldFit() {
  if (!doc.field) return null;
  const lens = fieldLens();
  if (fitCache?.field === doc.field && fitCache.lens === lens) return fitCache.result;
  let result;
  try {
    result = {fit: F.solveCamera(doc.field.corners, {lens, field: doc.field.size})};
  } catch (error) {
    result = {error: error.message};
  }
  fitCache = {field: doc.field, lens, result};
  return result;
}

const panoramaOpen = () => Boolean(panoramaFile && doc.panorama && panoramaFile.name === doc.panorama.name && panoramaFile.size === doc.panorama.size);

function fieldState(open) {
  if (!open) return {blocked: true};   // the panorama step above already says to open the video
  const solved = fieldFit();
  if (!solved) {
    return panoramaOpen() ? {state: 'Mark the field\'s corners on the panorama, so players can be placed on the field.'}
      : {blocked: true, state: 'Open the panorama to mark the field\'s corners on it.'};
  }
  const count = Object.keys(doc.field.corners).length;
  const where = doc.field.from === 'stats' ? ' from the stats' : '';
  if (solved.error) return {warn: true, state: `${count} corners${where}: ${solved.error}`};
  const fits = solved.fit.worst <= 2.5;
  return {done: fits, warn: !fits, state: `${count} corners${where}, ` +
    (fits ? `fitting within ${solved.fit.worst.toFixed(1)} yd.` : (Number.isFinite(solved.fit.worst) && solved.fit.worst < 100 ? `but one is ${solved.fit.worst.toFixed(1)} yd off: check them.` : 'but one is far off: check them.'))};
}

function openField() {
  if (!panoramaOpen()) return say('Open the panorama first', {error: true});
  const {size, from} = fieldSize();
  openFieldDialog({
    file: panoramaFile, saved: doc.field, lens: fieldLens(), size, sizeFrom: from, statsCorners: statsCorners(),
    at_s: video.currentTime || 0,
    onSave: field => commit(M.setField(doc, field), `Field saved: ${Object.keys(field.corners).length} corners`),
  });
}

/** Why a point's line can't be placed yet (missing panorama, field or stats), or '' when it can. */
function lineBlocker(point) {
  if (!statsLink()?.byPoint.get(point.id)) return 'This point is not in the stats, which give its line';
  if (!panoramaOpen()) return 'Open the panorama first (in Setup)';
  const fit = fieldFit();
  if (!fit) return 'Mark the field on the panorama first (in Setup)';
  if (fit.error) return 'The field\'s corners don\'t fit yet: check them in Setup';
  return '';
}

/** Opens "Place the line" for a point: its line from the stats, matched to the people on the panorama. */
function openLine(point) {
  const blocked = lineBlocker(point);
  if (blocked) return say(blocked, {error: true});
  const statsPoint = statsLink().byPoint.get(point.id);
  const teams = M.teamColors(doc);
  const number = M.pointNumber(doc, point.id);
  const side = statsPoint.starting === 'O' ? ', on offence' : statsPoint.starting === 'D' ? ', on defence' : '';
  openLineDialog({
    file: panoramaFile, fit: fieldFit().fit, size: fieldSize().size,
    colors: {us: teams.us.color, them: teams.them.color},
    players: statsPoint.line.map(player => ({id: String(player.id), name: player.name, number: player.number})),
    saved: point.line ?? null, at_s: point.start_s, until_s: pointEnd(point),
    title: `Place the line: point ${number}${side}`,
    onSave: line => {
      const frames = line.frames.length;
      const count = new Set(line.frames.flatMap(frame => frame.players.map(player => player.player_id))).size;
      const span = frames > 1 ? `, followed over ${frames} moments` : '';
      attempt(() => commit(M.setLine(doc, point.id, frames ? line : null),
        frames ? `Point ${number}: ${count} player${count === 1 ? '' : 's'} placed${span}` : `Point ${number}: line cleared`));
    },
  });
}

/** When a point ends: its goal, else the next point's start, else the end of the video. */
function pointEnd(point) {
  if (point.end_s != null) return point.end_s;
  const next = doc.points.filter(other => other.start_s > point.start_s).sort((a, b) => a.start_s - b.start_s)[0];
  return next ? next.start_s : video.duration || Infinity;
}

/** Opens the panorama to check its length, and remembers it with the points. */
function openPanorama(file) {
  if (!file) return;
  if (!video.duration) return say('Open the game video first', {error: true});
  const probe = document.createElement('video');
  const url = URL.createObjectURL(file);
  probe.preload = 'metadata';
  probe.onloadedmetadata = () => {
    URL.revokeObjectURL(url);
    panoramaFile = file;
    const info = {name: file.name, size: file.size, duration_s: Math.round(probe.duration * 1000) / 1000};
    const gap = Math.abs(info.duration_s - video.duration);
    const same = doc.panorama && doc.panorama.name === info.name && doc.panorama.size === info.size && doc.panorama.duration_s === info.duration_s;
    const message = `Panorama: ${M.describeVideo(info)}` + (gap > 1 ? ` (its length differs by ${gap.toFixed(1)} s: check it's the same game)` : '');
    if (same) {
      render();
      say(message);
    } else {
      commit(M.setPanorama(doc, info), message);
    }
  };
  probe.onerror = () => {
    URL.revokeObjectURL(url);
    say(`${file.name} can't be played in this browser`, {error: true});
  };
  probe.src = url;
}

function forgetStats() {
  stats = null;
  statsGameId = null;
  linkCache = null;
  render();
  say('Stats forgotten');
}

function renderStats() {
  $('stats-box').hidden = !stats;
  if (!stats) return;
  const select = $('stats-game');
  if (select.dataset.for !== stats.format + stats.games.length || select.options.length !== stats.games.length) {
    select.replaceChildren(...S.listGames(stats).map(game => {
      const option = document.createElement('option');
      option.value = game.id;
      option.textContent = S.describeGame(game) + (game.points.some(point => point.stats_s !== null) ? '' : ' (no point times)');
      return option;
    }));
    select.dataset.for = stats.format + stats.games.length;
  }
  select.value = statsGameId;
  const link = statsLink();
  const {game, pairing} = link;
  const paired = pairing.pairs.length;
  // Stats points that start after the video ends (a clip of part of the game) can't be marked on it.
  const duration = video.duration || doc.video?.duration_s || null;
  const offset = pairing.offset_s ?? 0;
  const afterVideo = index => !pairing.byOrder && duration !== null && game.points[index].stats_s !== null &&
    game.points[index].stats_s + offset > duration;
  const unmarked = pairing.unmatchedStats.filter(index => !afterVideo(index));
  const later = pairing.unmatchedStats.length - unmarked.length;
  const clock = pairing.byOrder
    ? 'paired in order: this game has no point times'
    : pairing.offset_s !== null && Math.abs(pairing.offset_s) >= 1
      ? `stats times ${pairing.offset_s > 0 ? '+' : '−'}${M.formatTime(Math.abs(pairing.offset_s))} on this video` : '';
  const missing = [
    unmarked.length && doc.points.length ? `${unmarked.length} not marked` : '',
    later ? `${later} after this video ends` : '',
    pairing.unmatchedMarked.length ? `${pairing.unmatchedMarked.length} marked point(s) not in the stats` : '',
  ].filter(Boolean);
  $('stats-summary').textContent = `${game.points.length} points in the stats · ${paired} paired with marked points` +
    (clock ? ` · ${clock}` : '') + (missing.length ? ` · ${missing.join(' · ')}` : '');
  const list = $('stats-points');
  list.replaceChildren();
  game.points.forEach((statsPoint, index) => {
    const row = document.createElement('li');
    const marked = link.byStats.get(index);
    const late = !marked && afterVideo(index);
    row.className = marked || late ? 'done' : '';
    const when = document.createElement('span');
    when.className = 'when';
    if (statsPoint.stats_s !== null) {
      const at = statsPoint.stats_s + offset;
      when.textContent = M.formatTime(Math.max(0, at));
      when.title = 'Go to a few seconds before (stats times are typed by hand: look for the pull)';
      when.addEventListener('click', () => seek(at - 5));
    } else {
      when.textContent = '–';
    }
    const what = document.createElement('span');
    what.className = 'why';
    what.textContent = `#${statsPoint.number} ${statsPoint.starting ?? '?'} ${statsPoint.score.us}–${statsPoint.score.them}` +
      (marked ? ` · point ${M.pointNumber(doc, marked.id)}` : late ? ' · after this video' : ' · not marked');
    row.title = statsTooltip(statsPoint, game);
    row.append(when, what);
    list.append(row);
  });
}

// ---- moments ----

/** The point the moments are for (the one the playhead is at: marks go at the playhead) and its stats events. */
function momentsHere() {
  const link = statsLink();
  if (!link) return null;
  const point = pointHere();
  const statsPoint = point && link.byPoint.get(point.id);
  if (!statsPoint) return {link, point, statsPoint: null, events: []};
  return {link, point, statsPoint, events: statsPoint.events};
}

/** The event m marks: the chosen one if it belongs to this point, else the first one not marked yet. */
function currentTarget(events, times) {
  return events.find(event => event.id === momentTarget) ?? events.find(event => !times.has(event.id)) ?? null;
}

/** Where a point's moments may lie: its start (less a little) to its end or the next point's start. */
function momentSpan(point) {
  const points = doc.points.slice().sort((a, b) => a.start_s - b.start_s);
  const next = points[points.findIndex(candidate => candidate.id === point.id) + 1];
  return {from: point.start_s - 2, to: (point.end_s ?? next?.start_s ?? video.duration ?? Infinity) + 5};
}

function markMoment() {
  const here = momentsHere();
  if (!here) return say('Load the stats first: moments come from its events', {error: true});
  if (!here.statsPoint) return say(here.point ? `Point ${M.pointNumber(doc, here.point.id)} is not paired with a point in the stats` : 'Go to a point first', {error: true});
  const times = M.momentTimes(doc);
  const target = currentTarget(here.events, times);
  if (!target) return say(`Every moment of point ${M.pointNumber(doc, here.point.id)} is marked. Click one to mark it again`);
  const t = video.currentTime;
  const span = momentSpan(here.point);
  if (t < span.from || t > span.to) {
    return say(`The playhead is outside point ${M.pointNumber(doc, here.point.id)}: go to the moment first`, {error: true});
  }
  // Out of stats order is allowed (the stats or the earlier mark may be off) but said.
  const index = here.events.indexOf(target);
  const before = here.events.slice(0, index).filter(event => times.has(event.id) && times.get(event.id) > t);
  const after = here.events.slice(index + 1).filter(event => times.has(event.id) && times.get(event.id) < t);
  const order = before.length || after.length ? ` (out of order with ${(before[0] ?? after[0]).text}: check it)` : '';
  const was = times.has(target.id) ? `, was ${M.formatTime(times.get(target.id), {millis: true})}` : '';
  attempt(() => {
    const next = M.setMoment(doc, target.id, t);
    const marked = M.momentTimes(next);
    momentTarget = here.events.slice(index + 1).find(event => !marked.has(event.id))?.id ?? null;
    commit(next, `${target.text} at ${M.formatTime(t, {millis: true})}${was}${order}`);
  });
}

function clearMomentMark(event) {
  attempt(() => {
    momentTarget = event.id;
    commit(M.clearMoment(doc, event.id), `Cleared ${event.text} (z to undo)`);
  });
}

function renderMoments() {
  const here = momentsHere();
  $('moments-box').hidden = !here;
  if (!here) return;
  const list = $('moments');
  list.replaceChildren();
  $('mark-moment').disabled = !here.statsPoint || !video.duration;
  if (!here.statsPoint) {
    $('moments-summary').textContent = here.point ? `point ${M.pointNumber(doc, here.point.id)} is not in the stats` : 'go to a point';
    return;
  }
  const times = M.momentTimes(doc);
  const target = currentTarget(here.events, times);
  const done = here.events.filter(event => times.has(event.id)).length;
  $('moments-summary').textContent = `point ${M.pointNumber(doc, here.point.id)} · ${done} of ${here.events.length} marked`;
  for (const event of here.events) {
    const row = document.createElement('li');
    row.className = [event === target ? 'next' : '', times.has(event.id) ? 'marked' : '', `side-${event.side}`, `kind-${event.kind}`].filter(Boolean).join(' ');
    const when = document.createElement('span');
    when.className = 'when';
    if (times.has(event.id)) {
      when.textContent = M.formatTime(times.get(event.id));
      when.title = 'Go to a moment before';
      when.addEventListener('click', clickEvent => {
        clickEvent.stopPropagation();
        seek(times.get(event.id) - 1);
      });
    } else {
      when.textContent = '–';
    }
    const what = document.createElement('span');
    what.className = 'why';
    const team = event.side === 'us' ? here.link.game.us : event.side === 'them' ? here.link.game.opponent : '';
    what.textContent = event.text;
    what.title = `${team ? `${team}: ` : ''}${event.text}. Click to mark this one next`;
    row.append(when, what);
    if (times.has(event.id)) {
      const clear = document.createElement('button');
      clear.textContent = '✕';
      clear.title = 'Clear this mark';
      clear.addEventListener('click', clickEvent => {
        clickEvent.stopPropagation();
        clearMomentMark(event);
      });
      row.append(clear);
    }
    row.addEventListener('click', () => {
      momentTarget = event.id;
      renderMoments();
      say(`Next: ${event.text}. Press m when it happens`);
    });
    list.append(row);
  }
}

/** The export with each point's line, O/D and score from the stats, when they are loaded. */
function exportData() {
  const data = cameraExport(M.toExport(doc));
  const link = statsLink();
  if (!link) return data;
  return {
    ...data,
    stats: {
      game: S.describeGame(link.game),
      read_from: stats.format,
      paired_by: link.pairing.byOrder ? 'order' : 'time',
      offset_s: link.pairing.offset_s,
      note: 'Each point\'s stats (line names, O/D, score) were copied from the stats export loaded on the page; ' +
        'the page keeps no copy of that export.',
    },
    points: data.points.map(point => {
      const statsPoint = link.byPoint.get(point.id);
      const byId = new Map((statsPoint?.line ?? []).map(player => [String(player.id), player]));
      const line = point.line && {...point.line, frames: point.line.frames.map(frame => ({...frame, players: frame.players.map(player => {
        const known = byId.get(player.player_id);
        return known ? {...player, name: known.name, number: known.number} : player;
      })}))};
      return {...point, ...(line ? {line} : {}), stats: statsPoint ? S.pointLabel(statsPoint) : null};
    }),
    moments: data.moments.map(moment => {
      const found = link.events.get(moment.event_id);
      return {...moment, stats: found ? {stats_point: found.statsPoint.number, kind: found.event.kind, side: found.event.side,
        text: found.event.text, player: found.event.player, receiver: found.event.receiver, blocker: found.event.blocker} : null};
    }),
  };
}

/** Adds the camera solved from the field's corners to an export, for placing what the panorama shows on the field. */
function cameraExport(data) {
  const fit = fieldFit()?.fit;
  if (!data.field || !fit) return data;
  const round = (x, places = 4) => Math.round(x * 10 ** places) / 10 ** places;
  data = {...data, points: data.points.map(point => !point.line ? point : {...point, line: {...point.line,
    frames: point.line.frames.map(frame => ({...frame, players: frame.players.map(player => {
      const at = F.pixelToField(fit, player.u, player.v);
      return {...player, x_yd: at ? round(at.x, 2) : null, y_yd: at ? round(at.y, 2) : null};
    })}))}})};
  return {...data, field: {...data.field, camera: {
    note: 'Solved from the corners. Field frame in yards: x from end zone A\'s back line (A is on the camera\'s left), ' +
      'y from the near sideline, z up. A point in the rig\'s frame p maps to rotation·p + centre.',
    lens: fieldLens().from, centre: fit.centre.map(x => round(x, 3)), rotation: fit.rotation.map(row => row.map(x => round(x, 6))),
    height_yd: round(fit.height, 3), misses_yd: Object.fromEntries(Object.entries(fit.misses).map(([name, x]) => [name, round(x, 3)])),
  }}};
}

// ---- rendering ----

function render() {
  gameView?.refresh();
  renderTimeline();
  renderSuggestions();
  renderStats();
  renderMoments();
  renderList();
  renderClock();
  renderSetup();
  const offset = doc.clock.offset_s;
  $('offset-summary').textContent = offset ? `(${offset >= 0 ? '+' : ''}${offset} s)` : '';
  if (document.activeElement !== $('offset')) $('offset').value = offset ? String(offset) : '';
  if (document.activeElement !== $('offset-note')) $('offset-note').value = doc.clock.note;
}

function renderTimeline() {
  const timeline = $('timeline');
  timeline.querySelectorAll('.seg, .hint, .moment').forEach(element => element.remove());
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
  for (const moment of doc.moments ?? []) {
    const tick = document.createElement('div');
    tick.className = 'moment';
    tick.style.left = `${(moment.time_s / duration) * 100}%`;
    tick.title = `Moment ${M.formatTime(moment.time_s)}`;
    timeline.append(tick);
  }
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
  const current = pointHere();
  const link = statsLink();
  doc.points.forEach((point, index) => {
    const row = document.createElement('tr');
    row.className = (point.id === selectedId ? 'selected ' : '') + (current?.id === point.id ? 'current' : '');
    const guess = point.end_estimated && point.end_s !== null ? '~' : '';
    const cells = [
      index + 1,
      M.formatTime(point.start_s),
      point.end_s === null ? 'open' : guess + M.formatTime(point.end_s),
      point.end_s === null ? '' : guess + M.formatTime(point.end_s - point.start_s),
    ];
    const cellTimes = [null, point.start_s, point.end_s, null];
    cells.forEach((text, column) => {
      const cell = document.createElement('td');
      cell.textContent = text;
      if (column === 2 && point.end_s === null) cell.className = 'open';
      if (cellTimes[column] !== null) {
        cell.className = 'time';
        cell.title = column === 2 && guess
          ? `Estimated: ${byPlayers() ? 'as the sidelines came onto the field' : 'about half a minute after the camera last followed play'}. Press g at the goal to set it`
          : `Go to ${column === 1 ? 'start' : 'end'}`;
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
    if (link) body.append(lineRow(point, link, row.className));
    const ended = endByPlayers(point);
    if (ended?.check) body.append(endRow(point, ended, row.className));
  });
}

/**
 * The row under a point whose end is worth a look (a stoppage, a long break, the last point): each moment people came
 * onto the field, to go to, and to take as the goal. Gone once the end is set, here or with g.
 */
function endRow(point, {end_s, others}, className) {
  const row = document.createElement('tr');
  row.className = `line check-end ${className}`;
  const cell = document.createElement('td');
  cell.colSpan = 6;
  const text = document.createElement('span');
  text.textContent = 'Check the end:';
  text.title = 'People came onto the field here. It took long to line up again after it, or nobody did: a stoppage, a long break, or the last point';
  cell.append(text);
  for (const time of [end_s, ...others].sort((a, b) => a - b)) {
    const choice = document.createElement('span');
    choice.className = 'end-choice' + (time === end_s ? ' suggested' : '');
    const go = document.createElement('button');
    go.textContent = M.formatTime(time);
    go.title = `Go to a few seconds before${time === end_s ? ' (the end suggested)' : ''}`;
    const set = document.createElement('button');
    set.textContent = 'Goal';
    set.title = `The point ends at ${M.formatTime(time)}`;
    go.addEventListener('click', event => {
      event.stopPropagation();
      select(point.id, {seekTo: false});
      seek(time - 5);
    });
    set.addEventListener('click', event => {
      event.stopPropagation();
      attempt(() => commit(M.setPointTimes(doc, point.id, {end_s: time}), `Point ${M.pointNumber(doc, point.id)} ends at ${M.formatTime(time)}`));
    });
    choice.append(go, set);
    cell.append(' ', choice);
  }
  row.append(cell);
  return row;
}

/** The row under a point with its line, O/D and score from the stats. */
function lineRow(point, link, className) {
  const row = document.createElement('tr');
  row.className = `line ${className}`;
  const cell = document.createElement('td');
  cell.colSpan = 6;
  const statsPoint = link.byPoint.get(point.id);
  if (!statsPoint) {
    cell.textContent = 'not in the stats';
    cell.className = 'muted';
  } else {
    const side = statsPoint.starting === 'O' ? 'O' : statsPoint.starting === 'D' ? 'D' : '?';
    const text = document.createElement('span');
    text.textContent = `${side} · ${statsPoint.score.us}–${statsPoint.score.them} · ${statsPoint.line.map(player => player.name).join(', ')}`;
    text.title = statsTooltip(statsPoint, link.game);
    const place = document.createElement('button');
    place.className = 'place-line';
    const frames = point.line?.frames ?? [];
    const placed = frames[0]?.players.length ?? 0;
    const followed = frames.length > 1 ? Math.round(frames[frames.length - 1].time_s - frames[0].time_s) : 0;
    place.textContent = placed ? `${placed} of ${statsPoint.line.length} placed${followed ? `, ${followed} s` : ''}` : 'Place…';
    const blocked = lineBlocker(point);
    place.title = blocked || 'Place this point\'s line on the panorama, at the pull';
    place.classList.toggle('blocked', Boolean(blocked));
    place.classList.toggle('done', placed > 0);
    place.addEventListener('click', event => {
      event.stopPropagation();
      select(point.id, {seekTo: false});
      openLine(point);
    });
    cell.append(text, ' ', place);
  }
  row.append(cell);
  row.addEventListener('click', () => select(point.id));
  return row;
}

function statsTooltip(statsPoint, game) {
  const us = game.us ?? 'Us', them = game.opponent ?? 'Them';
  const started = statsPoint.starting === 'O' ? 'on offence (receiving)' : statsPoint.starting === 'D' ? 'on defence (pulling)' : '';
  const scored = statsPoint.scoredBy === 'us' ? `${us} scored` : statsPoint.scoredBy === 'them' ? `${them} scored` : 'no goal recorded';
  const lines = [`Stats point ${statsPoint.number}: ${us} ${started}, ${statsPoint.score.us}–${statsPoint.score.them} before; ${scored}`,
    `${us}: ${S.describeLine(statsPoint.line)}`];
  if (statsPoint.opponentLine.length) lines.push(`${them}: ${S.describeLine(statsPoint.opponentLine)}`);
  for (const sub of statsPoint.substitutions) lines.push(`Sub (${sub.side === 'us' ? us : them}): ${sub.in.name} for ${sub.out.name}`);
  return lines.join('\n');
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
  highlightSuggestion();
  const listed = pointHere();
  if (listed?.id !== lastCurrentId) {
    lastCurrentId = listed?.id;
    renderList();
    renderMoments();
  }
}

// ---- points only (review) ----

function setReviewing(on) {
  reviewing = on;
  $('review').setAttribute('aria-pressed', String(on));
  if (!on) return say('Playing everything');
  const spans = M.reviewSpans(doc, video.duration);
  if (!spans.length) {
    reviewing = false;
    $('review').setAttribute('aria-pressed', 'false');
    return say('No points to play yet');
  }
  const total = spans.reduce((sum, span) => sum + span.end_s - span.start_s, 0);
  say(`Points only: ${spans.length} point(s), ${M.formatTime(total)} of ${M.formatTime(video.duration)}. Press w to play everything`);
  const jump = M.reviewJump(spans, video.currentTime);
  seek(jump === null ? video.currentTime : jump === 'end' ? spans[0].start_s : jump);
  video.play();
}

/** While playing in points-only mode: skip the time between points, and stop after the last one. */
function reviewTick() {
  if (!reviewing || video.paused || video.seeking) return;
  const spans = M.reviewSpans(doc, video.duration);
  const jump = M.reviewJump(spans, video.currentTime);
  if (jump === null) return;
  if (jump === 'end') {
    video.pause();
    // Checks can come late (a background tab runs them rarely): stop exactly at the last end.
    const last = spans.at(-1);
    if (last && video.currentTime > last.end_s && video.currentTime - last.end_s < 5) video.currentTime = last.end_s;
    return say('End of the last point. Press w to play everything');
  }
  video.currentTime = jump;
}

// Checked every frame where the browser can say when one is shown, else on timeupdate (~4×/s).
if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
  const onFrame = () => {
    reviewTick();
    video.requestVideoFrameCallback(onFrame);
  };
  video.requestVideoFrameCallback(onFrame);
} else {
  video.addEventListener('timeupdate', reviewTick);
}
video.addEventListener('play', reviewTick);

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
  download(`${baseName()}-points.json`, JSON.stringify(exportData(), null, 2) + '\n', 'application/json');
  say(statsLink() ? 'Exported JSON, with each point\'s line from the stats' : 'Exported JSON');
});


// ---- clips ----

let movie = null;          // {file, movie (from readMovie) or error}: the open video's sample tables
let clipsRunning = null;   // an AbortController while clips are being written
const clipsLeftOut = new Set();   // keys of the clips unticked in Export clips (this visit only; new ones start ticked)

/** The open video's tracks, read once per file (only its header: fast even for a long game). */
async function movieOf(file) {
  if (movie?.file !== file) {
    const read = async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
    try {
      movie = {file, movie: await readMovie(read, file.size)};
    } catch (problem) {
      movie = {file, error: problem};
    }
  }
  if (movie.error) throw movie.error;
  return movie.movie;
}

function clipSettings() {
  const seconds = id => Math.max(0, Number($(id).value) || 0);
  return {
    padding: {
      point: {before: seconds('clips-point-before'), after: seconds('clips-point-after')},
      moment: {before: seconds('clips-moment-before'), after: seconds('clips-moment-after')},
    },
    duration_s: video.duration,
    describe: eventId => {
      const found = statsLink()?.events.get(eventId);
      if (!found) return null;
      const {event, statsPoint} = found;
      return {stats_point: statsPoint.number, kind: event.kind, side: event.side, text: event.text,
        player: event.player, receiver: event.receiver, blocker: event.blocker};
    },
  };
}

const CLIP_SETTINGS_KEY = 'player-detector:clip-settings';
const CLIP_INPUTS = ['clips-point-before', 'clips-point-after', 'clips-moment-before', 'clips-moment-after'];

function openClipsDialog() {
  try {
    const kept = JSON.parse(localStorage.getItem(CLIP_SETTINGS_KEY) ?? '{}');
    for (const id of CLIP_INPUTS) if (kept[id] !== undefined) $(id).value = kept[id];
  } catch { /* keep the defaults */ }
  $('clips-progress').hidden = true;
  $('clips-dialog').showModal();
  renderClipsDialog();
}

/** Every clip that could be cut, and the ones ticked. */
function chosenClips() {
  const every = C.planClips(doc, clipSettings());
  return {...every, clips: every.clips.filter(clip => !clipsLeftOut.has(clip.key)), every: every.clips};
}

/** What a clip's row in its list says. */
function clipLabel(clip) {
  if (clip.kind === 'point') {
    const point = doc.points.find(candidate => `point:${candidate.id}` === clip.key);
    const statsPoint = point && statsLink()?.byPoint.get(point.id);
    const label = statsPoint && S.pointLabel(statsPoint);
    return [`Point ${clip.point}`, `${M.formatTime(point.start_s)}–${M.formatTime(point.end_s)}`,
      label ? `${label.starting} · ${label.score_before.replace('-', '–')}` : ''].filter(Boolean).join(' · ');
  }
  return [clip.point ? `P${clip.point}` : 'between points', M.formatTime(clip.moment_s), clip.describe?.text ?? 'moment'].join(' · ');
}

function renderClipChoices(kind, every, source) {
  const ofKind = every.filter(clip => clip.kind === kind);
  const ticked = ofKind.filter(clip => !clipsLeftOut.has(clip.key)).length;
  const box = $(`clips-${kind}s`);
  box.checked = ticked > 0;
  box.indeterminate = ticked > 0 && ticked < ofKind.length;
  box.disabled = !ofKind.length;
  $(`clips-${kind}s-toggle`).disabled = !ofKind.length;
  const extra = kind === 'moment' && ofKind.length && !statsLink() ? ', named without the stats: load them for names' : '';
  $(`clips-${kind}s-count`).textContent = `(${ticked === ofKind.length ? ofKind.length : `${ticked} of ${ofKind.length}`}${extra})`;
  $(`clips-${kind}s-list`).replaceChildren(...ofKind.map(clip => {
    const row = document.createElement('li');
    const label = document.createElement('label');
    const tick = document.createElement('input');
    tick.type = 'checkbox';
    tick.checked = !clipsLeftOut.has(clip.key);
    tick.addEventListener('change', () => {
      if (tick.checked) clipsLeftOut.delete(clip.key);
      else clipsLeftOut.add(clip.key);
      renderClipsDialog();
    });
    const text = document.createElement('span');
    text.textContent = clipLabel(clip);
    text.title = clip.file;
    const size = document.createElement('span');
    size.className = 'muted';
    size.textContent = source ? M.formatBytes(clipBytes(planClip(source, clip.start_s, clip.end_s))) : '';
    label.append(tick, text);
    row.append(label, size);
    return row;
  }));
}

async function renderClipsDialog() {
  localStorage.setItem(CLIP_SETTINGS_KEY, JSON.stringify(Object.fromEntries(CLIP_INPUTS.map(id => [id, $(id).value]))));
  const {clips, skipped, every} = chosenClips();
  let source = null;
  try {
    source = await movieOf(videoFile);
  } catch { /* said below */ }
  renderClipChoices('point', every, source);
  renderClipChoices('moment', every, source);
  $('clips-skipped').replaceChildren(...skipped.map(reason => Object.assign(document.createElement('li'), {textContent: `Skipped: ${reason}`})));
  const ready = clips.length > 0 && !clipsRunning;
  $('clips-download').disabled = !ready;
  if (!clips.length) {
    $('clips-summary').textContent = every.length ? 'Nothing chosen: tick a point or a moment.' : 'Nothing to cut: mark points (with ends) or moments first.';
    return;
  }
  try {
    if (!source) await movieOf(videoFile);   // throws the reason it can't be read
    const bytes = clips.reduce((sum, clip) => sum + clipBytes(planClip(source, clip.start_s, clip.end_s)), 0);
    const seconds = clips.reduce((sum, clip) => sum + clip.end_s - clip.start_s, 0);
    $('clips-summary').textContent = `${clips.length} clip${clips.length === 1 ? '' : 's'} · ${M.formatTime(seconds)} in all · about ${M.formatBytes(bytes)}`;
  } catch (problem) {
    $('clips-summary').textContent = `This video can't be cut here: ${problem.message}. Clips need an MP4 (or MOV) with H.264 or H.265 video.`;
    $('clips-download').disabled = true;
  }
}

/** A Blob's CRC-32, read through in pieces; onBytes(n) after each piece. */
async function blobCrc(blob, signal, onBytes) {
  let crc = 0;
  const reader = blob.stream().getReader();
  for (;;) {
    if (signal.aborted) {
      reader.cancel();
      throw new DOMException('Stopped', 'AbortError');
    }
    const {done, value} = await reader.read();
    if (done) return crc;
    crc = crc32(value, crc);
    onBytes(value.length);
  }
}

/** Cuts the clips, then downloads them and clips.json as one zip, a folder inside, showing progress. */
async function exportClips() {
  const {clips} = chosenClips();
  const source = await movieOf(videoFile);
  const progress = $('clips-progress');
  clipsRunning = new AbortController();
  const {signal} = clipsRunning;
  $('clips-download').disabled = true;
  try {
    const cut = clips.map(clip => {
      const parts = writeClip(planClip(source, clip.start_s, clip.end_s));
      return {clip, blob: new Blob(parts.map(part => (part instanceof Uint8Array ? part : videoFile.slice(part.offset, part.offset + part.size))), {type: 'video/mp4'})};
    });
    const total = cut.reduce((sum, {blob}) => sum + blob.size, 0);
    progress.hidden = false;
    progress.max = total;
    progress.value = 0;
    // A zip lists each file's checksum, so every clip is read through once (a few seconds a GB).
    const folder = `${baseName()} clips`;
    const files = [];
    for (const [index, {clip, blob}] of cut.entries()) {
      $('clips-summary').textContent = `Packing ${clip.file} (${index + 1} of ${cut.length})…`;
      const crc = await blobCrc(blob, signal, bytes => { progress.value += bytes; });
      files.push({name: `${folder}/${clip.file}`, data: blob, size: blob.size, crc});
    }
    const link = statsLink();
    const listing = new TextEncoder().encode(JSON.stringify(C.manifest(doc, clips, {statsGame: link ? S.describeGame(link.game) : null}), null, 2) + '\n');
    files.push({name: `${folder}/clips.json`, data: listing, size: listing.length, crc: crc32(listing)});
    const zip = new Blob(zipParts(files), {type: 'application/zip'});
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(zip);
    anchor.download = `${folder}.zip`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 120_000);
    const message = `Downloaded ${folder}.zip: ${clips.length} clip${clips.length === 1 ? '' : 's'} and clips.json, ${M.formatBytes(zip.size)}`;
    $('clips-summary').textContent = message;
    say(message);
  } catch (problem) {
    $('clips-summary').textContent = problem.name === 'AbortError' ? 'Stopped' : `Couldn't make the zip: ${problem.message}`;
  } finally {
    progress.hidden = true;
    clipsRunning = null;
    $('clips-download').disabled = false;
  }
}

$('export-clips').addEventListener('click', openClipsDialog);
for (const id of CLIP_INPUTS) $(id).addEventListener('change', renderClipsDialog);

/** Tick or untick every clip of a kind ('point' or 'moment'). */
function chooseAll(kind, ticked) {
  for (const clip of chosenClips().every) {
    if (clip.kind !== kind) continue;
    if (ticked) clipsLeftOut.delete(clip.key);
    else clipsLeftOut.add(clip.key);
  }
  renderClipsDialog();
}

for (const kind of ['point', 'moment']) {
  // The kind's box: ticks all of them, or (when all are ticked) none.
  $(`clips-${kind}s`).addEventListener('change', () => {
    const ofKind = chosenClips().every.filter(clip => clip.kind === kind);
    chooseAll(kind, ofKind.some(clip => clipsLeftOut.has(clip.key)));
  });
  $(`clips-${kind}s-toggle`).addEventListener('click', () => {
    const pick = $(`clips-${kind}s-pick`);
    pick.hidden = !pick.hidden;
    $(`clips-${kind}s-toggle`).setAttribute('aria-expanded', String(!pick.hidden));
    $(`clips-${kind}s-toggle`).title = `${pick.hidden ? 'Show' : 'Hide'} each ${kind}`;
  });
}
$('clips-dialog').addEventListener('click', event => {
  const all = event.target.closest('[data-all]');
  const none = event.target.closest('[data-none]');
  if (all) chooseAll(all.dataset.all, true);
  if (none) chooseAll(none.dataset.none, false);
});
$('clips-close').addEventListener('click', () => {
  clipsRunning?.abort();
  $('clips-dialog').close();
});
$('clips-dialog').addEventListener('cancel', () => clipsRunning?.abort());

$('clips-download').addEventListener('click', exportClips);

$('import-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const imported = M.fromExport(JSON.parse(await file.text()));
    if (!video.duration) {
      // No video yet: hold the points, show them, and say which file to open.
      pendingImport = imported;
      importedName = file.name;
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
    pointsFrom = {kind: 'import', name: file.name};
    commit(keepSetup({...imported, video: doc.video}, doc), `Imported ${imported.points.length} point(s) (z to undo)`);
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
$('stats-file').addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file) loadStats(file);
});
$('stats-game').addEventListener('change', event => {
  statsGameId = event.target.value;
  render();
  adoptStatsColors();
  say(`Stats: ${S.describeGame(S.findGame(stats, statsGameId))}`);
});
$('stats-forget').addEventListener('click', forgetStats);
$('mark-moment').addEventListener('click', markMoment);
$('mark-pull').addEventListener('click', markPull);
$('suggest').addEventListener('click', runScan);
$('suggest-points').addEventListener('click', runPlayerScan);
$('suggest-all').addEventListener('click', acceptAll);
$('scan-cancel').addEventListener('click', () => scanAbort?.abort());
$('mark-goal').addEventListener('click', markGoal);
$('setup-open').addEventListener('click', openSetup);
wireFieldDialog();
wireLineDialog();
$('field-open').addEventListener('click', openField);
$('setup-open-drop').addEventListener('click', openSetup);
$('setup-done').addEventListener('click', closeSetup);
$('setup-close').addEventListener('click', closeSetup);
$('setup-new').addEventListener('click', () => {
  const kept = [`${doc.points.length} point${doc.points.length === 1 ? '' : 's'}`];
  if ((doc.moments ?? []).length) kept.push('moments');
  const teams = M.teamColors(doc);
  if (teams.us.color || teams.them.color) kept.push('team colours');
  const ok = window.confirm('Start a new setup?\n\n' +
    'Cleared: the open game video, the stats and the panorama. The setup starts again from step 1.\n\n' +
    `Kept: what you marked for ${doc.video?.name ?? 'this video'} (${kept.join(', ')}) stays saved in this browser, ` +
    'and comes back when you open that video again.');
  // Files and stats only ever live in this page's memory: a fresh page clears them.
  if (ok) location.reload();
});
$('panorama-file').addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';
  openPanorama(file);
});
for (const side of ['us', 'them']) {
  $(`color-${side}`).addEventListener('click', event => {
    event.stopPropagation();
    if (paletteSide === side) closePalette();
    else openPalette(side);
  });
}
$('palette').addEventListener('click', event => {
  event.stopPropagation();
  const choice = event.target.closest('.palette-grid button');
  if (choice) pickColor(choice.dataset.color);
});
$('palette-hex').addEventListener('input', event => {
  const color = parseHex(event.target.value);
  event.target.classList.toggle('invalid', Boolean(event.target.value.trim()) && !color);
  if (color && paletteSide) $(`color-${paletteSide}`).style.background = color;   // a preview until it's taken
});
$('palette-hex').addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  const color = parseHex(event.target.value);
  if (color) pickColor(color);
  else event.target.classList.add('invalid');
});
$('setup').addEventListener('click', () => {
  if (paletteSide) {
    closePalette();
    renderSetup();   // drops a hex preview that wasn't taken
  }
});
$('setup').addEventListener('cancel', event => {
  // Escape closes the palette first, then the setup.
  if (paletteSide) {
    event.preventDefault();
    closePalette();
    renderSetup();
  }
});
$('help-toggle').addEventListener('click', () => $('help').showModal());
$('review').addEventListener('click', () => setReviewing(!reviewing));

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
    ' ': () => gameView.toggle(),
    k: () => gameView.toggle(),
    M: () => gameView.toggleMute(),
    f: () => gameView.fullscreen(),
    v: () => gameView.toggleView(),
    n: markPull,
    m: markMoment,
    w: () => setReviewing(!reviewing),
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

gameView = createGameView({
  video, say,
  sources: {
    panorama: () => panoramaFile,
    field: () => {
      const fit = fieldFit()?.fit;
      return fit ? {fit, size: fieldSize().size} : null;
    },
    line: seconds => {
      const point = M.pointAt(doc, seconds);
      if (!point?.line) return null;
      const statsPoint = statsLink()?.byPoint.get(point.id);
      return {frames: point.line.frames,
        players: new Map((statsPoint?.line ?? []).map(player => [String(player.id), {name: player.name, number: player.number}]))};
    },
    ourColor: () => M.teamColors(doc).us.color,
  },
});

window.addEventListener('beforeunload', () => {
  if (objectUrl) URL.revokeObjectURL(objectUrl);
});

render();

// A new visit starts with the setup, and nothing else, until the game video is open and Start is pressed.
openSetup({asPage: true});
