// The "Mark the field" dialog: shows a frame of the panorama, lets the user click the field's corners on it,
// solves the camera from them as they go and draws the field's lines back over the picture to check the fit.
// It only reads the panorama File in place (nothing is uploaded or stored) and hands the corners back on Save.
import * as F from './field_calibration.js';

const $ = id => document.getElementById(id);
const NAMES = F.LANDMARKS.map(landmark => landmark.name);
const LABELS = Object.fromEntries(F.LANDMARKS.map(landmark => [landmark.name, landmark.label]));
const SHORT = Object.fromEntries(F.LANDMARKS.map(landmark => [landmark.name, landmark.short]));
const GOOD_YARDS = 1;     // a corner whose ray lands within this of its spot is green
const CHECK_YARDS = 2.5;  // beyond this it is red: likely the wrong corner, or a slip
const MAX_SCALE = 12;     // screen pixels per panorama pixel, zoomed all the way in

let s = null;   // the open dialog's state

/**
 * Opens the dialog.
 * file: the panorama File. saved: the document's field ({corners, frame_s, size, from}) or null.
 * lens: the lens to solve with. size: the field's size when nothing is saved. sizeFrom: words for where the size came from.
 * statsCorners: corners from the stats export ({name: {u, v}}), or null. at_s: a moment to show when nothing is saved.
 * onSave({corners, frame_s, size, from}) is called on Save.
 */
export function openFieldDialog({file, saved, lens, size, sizeFrom, statsCorners, at_s, onSave}) {
  closeVideo();
  const usable = statsCorners && Object.keys(statsCorners).filter(name => NAMES.includes(name)).length >= F.MIN_CLICKS ? statsCorners : null;
  s = {
    file, lens, onSave, statsCorners: usable,
    size: saved?.size ?? size, sizeFrom: saved ? 'saved' : sizeFrom,
    corners: structuredClone(saved?.corners ?? usable ?? {}),
    from: saved?.from ?? (usable ? 'stats' : 'you'),
    changed: false, selected: null, fit: null, fitError: null,
    video: document.createElement('video'), url: URL.createObjectURL(file),
    frame: document.createElement('canvas'), frameReady: false,
    view: {scale: 1, x: 0, y: 0}, hover: null, drag: null,
  };
  s.selected = NAMES.find(name => !s.corners[name]) ?? NAMES[0];
  s.video.muted = true;
  s.video.preload = 'auto';
  s.video.addEventListener('loadedmetadata', () => {
    $('field-seek').max = String(s.video.duration);
    seek(Math.min(saved?.frame_s ?? at_s ?? 0, s.video.duration - 0.1));
  }, {once: true});
  s.video.addEventListener('seeked', grabFrame);
  s.video.src = s.url;
  $('field-stats').hidden = !usable;
  $('field-dialog').showModal();
  fitView();
  solve();
  renderSide();
}

function closeVideo() {
  if (!s) return;
  s.video.removeAttribute('src');
  s.video.load();
  URL.revokeObjectURL(s.url);
}

// ---- the picture

function seek(seconds) {
  s.video.currentTime = Math.max(0, seconds);
  $('field-seek').value = String(s.video.currentTime);
  $('field-time').textContent = clock(seconds);
}

function grabFrame() {
  const {video, frame} = s;
  frame.width = video.videoWidth;
  frame.height = video.videoHeight;
  frame.getContext('2d').drawImage(video, 0, 0);
  s.frameReady = true;
  $('field-time').textContent = clock(video.currentTime);
  draw();
}

const clock = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** The stage's size in CSS pixels. */
function stageSize() {
  const stage = $('field-stage');
  return {width: stage.clientWidth, height: stage.clientHeight};
}

function fitView() {
  const {width, height} = stageSize();
  const scale = Math.min(width, height) / F.PANORAMA;
  s.view = {scale, x: (F.PANORAMA - width / scale) / 2, y: (F.PANORAMA - height / scale) / 2};
  draw();
}

const toScreen = (u, v) => ({x: (u - s.view.x) * s.view.scale, y: (v - s.view.y) * s.view.scale});
const toPanorama = (x, y) => ({u: x / s.view.scale + s.view.x, v: y / s.view.scale + s.view.y});

function draw() {
  if (!s) return;
  const canvas = $('field-canvas');
  const {width, height} = stageSize();
  const ratio = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#0b0d10';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  if (s.frameReady) {
    const k = s.view.scale * F.PANORAMA / s.frame.width;
    ctx.imageSmoothingEnabled = s.view.scale < 2;
    ctx.drawImage(s.frame, -s.view.x * s.view.scale, -s.view.y * s.view.scale, s.frame.width * k, s.frame.height * k);
    // the two lenses' halves
    const seam = toScreen(0, F.PANORAMA / 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(0, seam.y);
    ctx.lineTo(width, seam.y);
    ctx.stroke();
    ctx.setLineDash([]);
    tag(ctx, toScreen(8, 8), 'Left end of the field');
    tag(ctx, toScreen(8, F.PANORAMA / 2 + 8), 'Right end of the field');
  }
  if (s.fit && $('field-lines').checked) drawLines(ctx);
  for (const name of NAMES) {
    const at = s.corners[name];
    if (at) marker(ctx, toScreen(at.u, at.v), name);
  }
  drawLoupe();
}

function tag(ctx, at, text) {
  ctx.font = '12px system-ui, sans-serif';
  const width = ctx.measureText(text).width + 10;
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(at.x, at.y, width, 20);
  ctx.fillStyle = '#e7e9ee';
  ctx.fillText(text, at.x + 5, at.y + 14);
}

function drawLines(ctx) {
  ctx.strokeStyle = 'rgba(61,139,253,0.9)';
  ctx.lineWidth = 1.5;
  for (const line of F.fieldLines(s.size, 0.5)) {
    ctx.beginPath();
    let last = null;
    for (const point of line) {
      const px = F.fieldToPixel(s.fit, point);
      // a line breaks where it leaves the picture or crosses from one lens's half to the other
      const broken = !px || !last || (px.v >= F.PANORAMA / 2) !== (last.v >= F.PANORAMA / 2) || Math.hypot(px.u - last.u, px.v - last.v) > 80;
      if (px) {
        const at = toScreen(px.u, px.v);
        if (broken) ctx.moveTo(at.x, at.y); else ctx.lineTo(at.x, at.y);
      }
      last = px;
    }
    ctx.stroke();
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

/**
 * The magnifier, in the side panel so it never covers the picture: the area under the cursor, or with the
 * cursor off the picture, around the selected corner (if it is placed).
 */
/** How far a corner is from where the fit puts it; a corner the camera can't see at all is just "far off". */
const yardsOff = miss => Number.isFinite(miss) && miss < 100 ? `${miss.toFixed(1)} yd off` : 'far off';

function drawLoupe() {
  const loupe = $('field-loupe');
  const ctx = loupe.getContext('2d');
  const {width: w, height: h} = loupe;
  ctx.fillStyle = '#0b0d10';
  ctx.fillRect(0, 0, w, h);
  const at = s?.hover ?? (s?.selected && s.corners[s.selected]);
  if (!s?.frameReady || !at) {
    ctx.fillStyle = '#8a93a3';
    ctx.font = '13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(s?.frameReady ? 'Point at the picture to magnify it' : 'Loading the picture…', w / 2, h / 2 + 4);
    ctx.textAlign = 'start';
    return;
  }
  const zoom = Math.max(4, s.view.scale * 3);   // canvas px per panorama px inside the loupe
  const k = s.frame.width / F.PANORAMA;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(s.frame, (at.u - w / zoom / 2) * k, (at.v - h / zoom / 2) * k, w / zoom * k, h / zoom * k, 0, 0, w, h);
  // placed corners in view
  for (const name of NAMES) {
    const corner = s.corners[name];
    if (!corner || (s.hover == null && name === s.selected)) continue;
    const x = (corner.u - at.u) * zoom + w / 2, y = (corner.v - at.v) * zoom + h / 2;
    if (x < -10 || y < -10 || x > w + 10 || y > h + 10) continue;
    ctx.strokeStyle = name === s.selected ? '#3d8bfd' : '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 6, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.strokeStyle = '#3d8bfd';
  ctx.lineWidth = 1;
  const cx = w / 2, cy = h / 2;
  ctx.beginPath();
  ctx.moveTo(cx, 0); ctx.lineTo(cx, cy - 6); ctx.moveTo(cx, cy + 6); ctx.lineTo(cx, h);
  ctx.moveTo(0, cy); ctx.lineTo(cx - 6, cy); ctx.moveTo(cx + 6, cy); ctx.lineTo(w, cy);
  ctx.stroke();
}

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
  const {length: L, width: W, endzone: E} = s.size;
  const mx = x => x / L * 110, my = y => 40 - y / W * 40;
  const dots = NAMES.map(name => {
    const p = F.landmarkPoint(name, s.size);
    const placed = Boolean(s.corners[name]);
    const cls = name === s.selected ? 'selected' : placed ? 'placed' : '';
    return `<g class="corner ${cls}" data-name="${name}"><circle cx="${mx(p.x)}" cy="${my(p.y)}" r="${name === s.selected ? 3.4 : 2.6}"
      ${placed && name !== s.selected ? `style="fill:${missColor(name)}"` : ''}/><text x="${mx(p.x)}" y="${my(p.y) + (p.y ? -4.5 : 8)}">${NAMES.indexOf(name) + 1}</text></g>`;
  }).join('');
  map.innerHTML = `<rect class="ground" x="0" y="0" width="110" height="40"/>
    <rect class="endzone" x="0" y="0" width="${mx(E)}" height="40"/><rect class="endzone" x="${mx(L - E)}" y="0" width="${110 - mx(L - E)}" height="40"/>
    <text class="end" x="${mx(E) / 2}" y="22">A</text><text class="end" x="${(110 + mx(L - E)) / 2}" y="22">B</text>
    <path class="camera" d="M51 49 l4 -4 l4 4 z"/><text class="far" x="55" y="-3">far sideline</text>${dots}`;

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
  draw();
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
  const stage = $('field-stage');
  const local = event => {
    const box = stage.getBoundingClientRect();
    return {x: event.clientX - box.left, y: event.clientY - box.top};
  };
  stage.addEventListener('wheel', event => {
    if (!s) return;
    event.preventDefault();
    const {x, y} = local(event);
    const before = toPanorama(x, y);
    const {width, height} = stageSize();
    const least = Math.min(width, height) / F.PANORAMA;
    const scale = Math.min(MAX_SCALE, Math.max(least, s.view.scale * Math.exp(-event.deltaY * 0.0015)));
    s.view = {scale, x: before.u - x / scale, y: before.v - y / scale};
    draw();
  }, {passive: false});
  stage.addEventListener('pointerdown', event => {
    if (!s || event.button !== 0) return;
    stage.setPointerCapture(event.pointerId);
    s.drag = {start: local(event), view: {...s.view}, moved: false};
  });
  stage.addEventListener('pointermove', event => {
    if (!s) return;
    const at = local(event);
    s.hover = toPanorama(at.x, at.y);
    if (s.drag) {
      const dx = at.x - s.drag.start.x, dy = at.y - s.drag.start.y;
      if (Math.hypot(dx, dy) > 4) s.drag.moved = true;
      if (s.drag.moved) {
        s.view = {...s.drag.view, x: s.drag.view.x - dx / s.view.scale, y: s.drag.view.y - dy / s.view.scale};
        draw();
      }
    }
    if (!s.drag?.moved) drawLoupe();
  });
  stage.addEventListener('pointerleave', () => {
    if (!s) return;
    s.hover = null;
    drawLoupe();
  });
  stage.addEventListener('pointerup', event => {
    if (!s?.drag) return;
    const moved = s.drag.moved;
    s.drag = null;
    if (moved || !s.frameReady) return;
    const at = local(event);
    const {u, v} = toPanorama(at.x, at.y);
    if (u < 0 || v < 0 || u > F.PANORAMA || v > F.PANORAMA) return;
    const name = s.selected;
    place(name, u, v);
    // on to the next corner not placed yet, if any
    s.selected = NAMES.slice(NAMES.indexOf(name) + 1).concat(NAMES).find(other => !s.corners[other]) ?? name;
    renderSide();
  });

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

  $('field-seek').addEventListener('input', event => seek(Number(event.target.value)));
  $('field-back').addEventListener('click', () => seek(s.video.currentTime - 10));
  $('field-forward').addEventListener('click', () => seek(Math.min(s.video.duration - 0.1, s.video.currentTime + 10)));
  $('field-lines').addEventListener('change', draw);
  $('field-fit').addEventListener('click', fitView);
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
    s.onSave({corners, frame_s: s.video.currentTime || 0, size: s.size, from: s.from});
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
    closeVideo();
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
  window.addEventListener('resize', () => s && draw());
}
