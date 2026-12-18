// The "Mark the field" dialog: shows a frame of the panorama, lets the user click the field's corners on it,
// solves the camera from them as they go and draws the field's lines back over the picture to check the fit.
// It only reads the panorama File in place (nothing is uploaded or stored) and hands the corners back on Save.
import * as F from './field_calibration.js';
import {createPanoramaStage, drawFieldLines, fieldMapBase} from './panorama_stage.js';

const $ = id => document.getElementById(id);
const NAMES = F.LANDMARKS.map(landmark => landmark.name);
const LABELS = Object.fromEntries(F.LANDMARKS.map(landmark => [landmark.name, landmark.label]));
const SHORT = Object.fromEntries(F.LANDMARKS.map(landmark => [landmark.name, landmark.short]));
const GOOD_YARDS = 1;     // a corner whose ray lands within this of its spot is green
const CHECK_YARDS = 2.5;  // beyond this it is red: likely the wrong corner, or a slip

let s = null;   // the open dialog's state

/**
 * Opens the dialog.
 * file: the panorama File. saved: the document's field ({corners, frame_s, size, from}) or null.
 * lens: the lens to solve with. size: the field's size when nothing is saved. sizeFrom: words for where the size came from.
 * statsCorners: corners from the stats export ({name: {u, v}}), or null. at_s: a moment to show when nothing is saved.
 * onSave({corners, frame_s, size, from}) is called on Save.
 */
export function openFieldDialog({file, saved, lens, size, sizeFrom, statsCorners, at_s, onSave}) {
  s?.stage.close();
  const usable = statsCorners && Object.keys(statsCorners).filter(name => NAMES.includes(name)).length >= F.MIN_CLICKS ? statsCorners : null;
  s = {
    lens, onSave, statsCorners: usable,
    size: saved?.size ?? size, sizeFrom: saved ? 'saved' : sizeFrom,
    corners: structuredClone(saved?.corners ?? usable ?? {}),
    from: saved?.from ?? (usable ? 'stats' : 'you'),
    changed: false, selected: null, fit: null, fitError: null,
  };
  s.selected = NAMES.find(name => !s.corners[name]) ?? NAMES[0];
  s.stage = createPanoramaStage({
    stage: $('field-stage'), canvas: $('field-canvas'), loupe: $('field-loupe'), seekInput: $('field-seek'), timeLabel: $('field-time'),
    file, at_s: duration => Math.min(saved?.frame_s ?? at_s ?? 0, duration - 0.1),
    overlay: drawOverlay,
    loupeFocus: () => s?.corners[s.selected] ?? null,
    loupeMarks: () => NAMES.filter(name => s.corners[name] && !(s.stage.hover == null && name === s.selected))
      .map(name => ({...s.corners[name], color: name === s.selected ? '#3d8bfd' : '#ffffff'})),
    onClick: ({u, v}) => {
      const name = s.selected;
      place(name, u, v);
      // on to the next corner not placed yet, if any
      s.selected = NAMES.slice(NAMES.indexOf(name) + 1).concat(NAMES).find(other => !s.corners[other]) ?? name;
      renderSide();
    },
  });
  $('field-stats').hidden = !usable;
  $('field-dialog').showModal();
  s.stage.fitView();
  solve();
  renderSide();
}

// ---- the picture

function drawOverlay(ctx, stage) {
  if (!s) return;
  if (s.fit && $('field-lines').checked) drawFieldLines(ctx, stage, s.fit, s.size);
  for (const name of NAMES) {
    const at = s.corners[name];
    if (at) marker(ctx, stage.toScreen(at.u, at.v), name);
  }
}

function missColor(name) {
  const miss = s.fit?.misses[name];
  if (miss === undefined) return '#ffffff';
  return miss <= GOOD_YARDS ? '#3fb27f' : miss <= CHECK_YARDS ? '#d9a33a' : '#e5534b';
}

function marker(ctx, at, name) {
  const selected = name === s.selected;
  ctx.lineWidth = selected ? 2.5 : 1.5;
  ctx.strokeStyle = 'rgba(0,0,0,0.8)';
  ctx.beginPath();
  ctx.arc(at.x, at.y, 7, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = selected ? '#3d8bfd' : missColor(name);
  ctx.beginPath();
  ctx.arc(at.x, at.y, 6, 0, Math.PI * 2);
  ctx.moveTo(at.x - 11, at.y); ctx.lineTo(at.x - 3, at.y);
  ctx.moveTo(at.x + 3, at.y); ctx.lineTo(at.x + 11, at.y);
  ctx.moveTo(at.x, at.y - 11); ctx.lineTo(at.x, at.y - 3);
  ctx.moveTo(at.x, at.y + 3); ctx.lineTo(at.x, at.y + 11);
  ctx.stroke();
  ctx.font = '600 11px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.fillRect(at.x + 9, at.y - 22, 22, 15);
  ctx.fillStyle = selected ? '#9cc3ff' : '#ffffff';
  ctx.fillText(String(NAMES.indexOf(name) + 1), at.x + 16, at.y - 10);
}

/** How far a corner is from where the fit puts it; a corner the camera can't see at all is just "far off". */
const yardsOff = miss => Number.isFinite(miss) && miss < 100 ? `${miss.toFixed(1)} yd off` : 'far off';

// ---- the corners and the fit

function solve() {
  s.fit = null;
  s.fitError = null;
  const placed = NAMES.filter(name => s.corners[name]);
  if (placed.length < F.MIN_CLICKS) return;
  try {
    s.fit = F.solveCamera(s.corners, {lens: s.lens, field: s.size});
  } catch (error) {
    s.fitError = error.message;
  }
}

function place(name, u, v) {
  s.corners[name] = {u: Math.min(F.PANORAMA, Math.max(0, u)), v: Math.min(F.PANORAMA, Math.max(0, v))};
  s.changed = true;
  s.from = 'you';
  solve();
}

function renderSide() {
  // the map: the field from above, the camera's side at the bottom
  const map = $('field-map');
  const {length: L, width: W} = s.size;
  const mx = x => x / L * 110, my = y => 40 - y / W * 40;
  const dots = NAMES.map(name => {
    const p = F.landmarkPoint(name, s.size);
    const placed = Boolean(s.corners[name]);
    const cls = name === s.selected ? 'selected' : placed ? 'placed' : '';
    return `<g class="corner ${cls}" data-name="${name}"><circle cx="${mx(p.x)}" cy="${my(p.y)}" r="${name === s.selected ? 3.4 : 2.6}"
      ${placed && name !== s.selected ? `style="fill:${missColor(name)}"` : ''}/><text x="${mx(p.x)}" y="${my(p.y) + (p.y ? -4.5 : 8)}">${NAMES.indexOf(name) + 1}</text></g>`;
  }).join('');
  map.innerHTML = fieldMapBase(s.size) + dots;

  const list = $('field-corners');
  list.innerHTML = '';
  for (const name of NAMES) {
    const item = document.createElement('li');
    item.dataset.name = name;
    item.classList.toggle('selected', name === s.selected);
    const miss = s.fit?.misses[name];
    const state = !s.corners[name] ? '' : miss === undefined ? 'placed' : yardsOff(miss);
    item.innerHTML = `<span class="num">${NAMES.indexOf(name) + 1}</span><span class="what"></span><span class="state"></span>` +
      (s.corners[name] ? '<button class="remove" title="Remove this corner" aria-label="Remove">×</button>' : '');
    item.querySelector('.what').textContent = SHORT[name];
    item.title = LABELS[name];
    item.querySelector('.state').textContent = state;
    if (s.corners[name]) item.querySelector('.state').style.color = miss === undefined ? '' : missColor(name);
    list.append(item);
  }

  const placed = NAMES.filter(name => s.corners[name]).length;
  const state = $('field-fit-state');
  state.classList.remove('warn', 'good');
  if (s.fitError) {
    state.textContent = s.fitError;
    state.classList.add('warn');
  } else if (!s.fit) {
    state.textContent = `${placed} of 8 corners placed: place at least ${F.MIN_CLICKS}.`;
  } else {
    const [worstName, worst] = Object.entries(s.fit.misses).sort((a, b) => b[1] - a[1])[0];
    state.textContent = worst <= CHECK_YARDS
      ? `Fits: every corner within ${worst.toFixed(1)} yd. Camera ${s.fit.height.toFixed(1)} yd up.`
      : `Corner ${NAMES.indexOf(worstName) + 1} (${SHORT[worstName]}) is ${yardsOff(worst)}: is it the right corner?`;
    state.classList.add(worst <= CHECK_YARDS ? 'good' : 'warn');
  }
  $('field-size').textContent = `Field: ${s.size.length} × ${s.size.width} yd, ${s.size.endzone} yd end zones` +
    (s.sizeFrom === 'stats' ? ' (from the stats).' : s.sizeFrom === 'saved' ? '.' : ' (USA Ultimate).');
  $('field-save').disabled = !s.fit || !s.changed;
  s.stage.draw();
}

function select(name) {
  s.selected = name;
  renderSide();
}

// ---- wiring

let wired = false;
export function wireFieldDialog() {
  if (wired) return;
  wired = true;
  const pick = event => {
    const target = event.target.closest('[data-name]');
    if (!target) return;
    if (event.target.closest('.remove')) {
      delete s.corners[target.dataset.name];
      s.changed = true;
      s.from = 'you';
      solve();
      s.selected = target.dataset.name;
      renderSide();
      return;
    }
    select(target.dataset.name);
  };
  $('field-corners').addEventListener('click', pick);
  $('field-map').addEventListener('click', pick);

  $('field-seek').addEventListener('input', event => s?.stage.seek(Number(event.target.value)));
  $('field-back').addEventListener('click', () => s?.stage.seek(s.stage.time - 10));
  $('field-forward').addEventListener('click', () => s?.stage.seek(s.stage.time + 10));
  $('field-lines').addEventListener('change', () => s?.stage.draw());
  $('field-fit').addEventListener('click', () => s?.stage.fitView());
  $('field-stats').addEventListener('click', () => {
    s.corners = structuredClone(s.statsCorners);
    s.from = 'stats';
    s.changed = true;
    solve();
    renderSide();
  });
  $('field-clear').addEventListener('click', () => {
    s.corners = {};
    s.from = 'you';
    s.changed = true;
    s.selected = NAMES[0];
    solve();
    renderSide();
  });
  $('field-save').addEventListener('click', () => {
    const corners = Object.fromEntries(NAMES.filter(name => s.corners[name]).map(name => [name, s.corners[name]]));
    s.onSave({corners, frame_s: s.stage.time, size: s.size, from: s.from});
    s.changed = false;
    $('field-dialog').close();
  });
  $('field-close').addEventListener('click', () => {
    const dialog = $('field-dialog');
    if (dialog.requestClose) dialog.requestClose();   // asks first, like Escape, when corners aren't saved
    else if (!s?.changed || window.confirm('Close without saving the corners you placed?')) dialog.close();
  });
  $('field-dialog').addEventListener('cancel', event => {
    if (s?.changed && !window.confirm('Close without saving the corners you placed?')) event.preventDefault();
  });
  $('field-dialog').addEventListener('close', () => {
    s?.stage.close();
    s = null;
  });
  $('field-dialog').addEventListener('keydown', event => {
    if (!s || event.target.closest('input')) return;
    const step = event.shiftKey ? 5 : 0.5;
    const moves = {ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step]};
    if (moves[event.key] && s.corners[s.selected]) {
      event.preventDefault();
      const at = s.corners[s.selected];
      place(s.selected, at.u + moves[event.key][0], at.v + moves[event.key][1]);
      renderSide();
    } else if (/^[1-8]$/.test(event.key)) {
      select(NAMES[Number(event.key) - 1]);
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && s.corners[s.selected]) {
      event.preventDefault();
      delete s.corners[s.selected];
      s.changed = true;
      s.from = 'you';
      solve();
      renderSide();
    }
  });
}
