// A panorama picture to look at and click on, shared by the dialogs that work on the panorama (marking the
// field, placing the line): a frame of the panorama File at a chosen time, scroll to zoom, drag to move, a
// click without a drag reported in panorama pixels, and a magnifier canvas. It reads the File in place;
// nothing is uploaded or stored.
import * as F from './field_calibration.js';

const MAX_SCALE = 12;   // screen pixels per panorama pixel, zoomed all the way in

/**
 * stage: the element the picture fills (it receives the pointer); canvas: the picture's canvas inside it;
 * loupe: the magnifier canvas (or null); seekInput / timeLabel: the time bar's range and its label.
 * file: the panorama File. at_s(duration): the time to show first.
 * overlay(ctx, stage): draws on top of the picture (screen coordinates via stage.toScreen).
 * loupeFocus(): where the magnifier looks when the cursor is off the picture ({u, v} or null).
 * loupeMarks(): rings to draw in the magnifier ([{u, v, color}]).
 * onClick({u, v}): a click without a drag, inside the picture. onFrame(): a new frame is ready.
 * live: the picture is the playing video itself (drawn whenever draw() is called, e.g. each animation
 * frame while it plays) rather than a still frame copied at each seek; the caller plays and seeks api.video.
 */
export function createPanoramaStage({stage, canvas, loupe = null, seekInput = null, timeLabel = null, file, at_s = () => 0,
  overlay = () => {}, loupeFocus = () => null, loupeMarks = () => [], onClick = () => {}, onFrame = () => {}, live = false}) {
  const abort = new AbortController();
  const on = (target, type, handler, options = {}) => target.addEventListener(type, handler, {...options, signal: abort.signal});
  const video = document.createElement('video');
  const url = URL.createObjectURL(file);
  const frame = document.createElement('canvas');
  const api = {
    video, frame, frameReady: false, view: {scale: 1, x: 0, y: 0}, hover: null,
    seek, fitView, draw, close, size,
    toScreen: (u, v) => ({x: (u - api.view.x) * api.view.scale, y: (v - api.view.y) * api.view.scale}),
    toPanorama: (x, y) => ({u: x / api.view.scale + api.view.x, v: y / api.view.scale + api.view.y}),
    get time() { return video.currentTime || 0; },
  };
  let drag = null;

  video.muted = true;
  video.preload = 'auto';
  on(video, 'loadedmetadata', () => {
    if (seekInput) seekInput.max = String(video.duration);
    seek(at_s(video.duration));
  }, {once: true});
  on(video, 'seeked', () => {
    if (live) {
      api.frameReady = true;
      onFrame();
      draw();
      return;
    }
    frame.width = video.videoWidth;
    frame.height = video.videoHeight;
    frame.getContext('2d', {willReadFrequently: true}).drawImage(video, 0, 0);
    api.frameReady = true;
    if (timeLabel) timeLabel.textContent = clock(video.currentTime);
    onFrame();
    draw();
  });
  video.src = url;

  function seek(seconds) {
    const limit = Number.isFinite(video.duration) ? video.duration - 0.05 : Infinity;
    video.currentTime = Math.max(0, Math.min(limit, seconds));
    if (seekInput) seekInput.value = String(video.currentTime);
    if (timeLabel) timeLabel.textContent = clock(seconds);
  }

  function size() {
    return {width: stage.clientWidth, height: stage.clientHeight};
  }

  function fitView() {
    const {width, height} = size();
    const scale = Math.min(width, height) / F.PANORAMA;
    api.view = {scale, x: (F.PANORAMA - width / scale) / 2, y: (F.PANORAMA - height / scale) / 2};
    draw();
  }

  function draw() {
    const {width, height} = size();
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
    const source = live ? video : frame;
    const sourceWidth = live ? video.videoWidth : frame.width, sourceHeight = live ? video.videoHeight : frame.height;
    if (api.frameReady && sourceWidth) {
      const k = api.view.scale * F.PANORAMA / sourceWidth;
      ctx.imageSmoothingEnabled = api.view.scale < 2;
      ctx.drawImage(source, -api.view.x * api.view.scale, -api.view.y * api.view.scale, sourceWidth * k, sourceHeight * k);
      // the two lenses' halves
      const seam = api.toScreen(0, F.PANORAMA / 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(0, seam.y);
      ctx.lineTo(width, seam.y);
      ctx.stroke();
      ctx.setLineDash([]);
      tag(ctx, api.toScreen(8, 8), 'Left end of the field');
      tag(ctx, api.toScreen(8, F.PANORAMA / 2 + 8), 'Right end of the field');
    }
    overlay(ctx, api);
    drawLoupe();
  }

  /** The magnifier: the area under the cursor, or with the cursor off the picture, around loupeFocus(). */
  function drawLoupe() {
    if (!loupe) return;
    const ctx = loupe.getContext('2d');
    const {width: w, height: h} = loupe;
    ctx.fillStyle = '#0b0d10';
    ctx.fillRect(0, 0, w, h);
    const at = api.hover ?? loupeFocus();
    if (!api.frameReady || !at) {
      ctx.fillStyle = '#8a93a3';
      ctx.font = '13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(api.frameReady ? 'Point at the picture to magnify it' : 'Loading the picture…', w / 2, h / 2 + 4);
      ctx.textAlign = 'start';
      return;
    }
    const zoom = Math.max(4, api.view.scale * 3);   // canvas px per panorama px inside the loupe
    const k = frame.width / F.PANORAMA;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(frame, (at.u - w / zoom / 2) * k, (at.v - h / zoom / 2) * k, w / zoom * k, h / zoom * k, 0, 0, w, h);
    for (const mark of loupeMarks()) {
      const x = (mark.u - at.u) * zoom + w / 2, y = (mark.v - at.v) * zoom + h / 2;
      if (x < -10 || y < -10 || x > w + 10 || y > h + 10) continue;
      ctx.strokeStyle = mark.color;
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

  const local = event => {
    const box = stage.getBoundingClientRect();
    return {x: event.clientX - box.left, y: event.clientY - box.top};
  };
  on(stage, 'wheel', event => {
    event.preventDefault();
    const {x, y} = local(event);
    const before = api.toPanorama(x, y);
    const {width, height} = size();
    const least = Math.min(width, height) / F.PANORAMA;
    const scale = Math.min(MAX_SCALE, Math.max(least, api.view.scale * Math.exp(-event.deltaY * 0.0015)));
    api.view = {scale, x: before.u - x / scale, y: before.v - y / scale};
    draw();
  }, {passive: false});
  on(stage, 'pointerdown', event => {
    if (event.button !== 0) return;
    stage.setPointerCapture(event.pointerId);
    drag = {start: local(event), view: {...api.view}, moved: false};
  });
  on(stage, 'pointermove', event => {
    const at = local(event);
    api.hover = api.toPanorama(at.x, at.y);
    if (drag) {
      const dx = at.x - drag.start.x, dy = at.y - drag.start.y;
      if (Math.hypot(dx, dy) > 4) drag.moved = true;
      if (drag.moved) {
        api.view = {...drag.view, x: drag.view.x - dx / api.view.scale, y: drag.view.y - dy / api.view.scale};
        draw();
        return;
      }
    }
    drawLoupe();
  });
  on(stage, 'pointerleave', () => {
    api.hover = null;
    drawLoupe();
  });
  on(stage, 'pointerup', event => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (moved || !api.frameReady) return;
    const at = local(event);
    const {u, v} = api.toPanorama(at.x, at.y);
    if (u < 0 || v < 0 || u > F.PANORAMA || v > F.PANORAMA) return;
    onClick({u, v});
  });
  on(window, 'resize', draw);

  function close() {
    abort.abort();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }

  return api;
}

export const clock = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

function tag(ctx, at, text) {
  ctx.font = '12px system-ui, sans-serif';
  const width = ctx.measureText(text).width + 10;
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(at.x, at.y, width, 20);
  ctx.fillStyle = '#e7e9ee';
  ctx.fillText(text, at.x + 5, at.y + 14);
}

/** The field's lines (from a solved camera) drawn over the picture. */
export function drawFieldLines(ctx, stage, fit, size, color = 'rgba(61,139,253,0.9)') {
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  for (const line of F.fieldLines(size, 0.5)) {
    ctx.beginPath();
    let last = null;
    for (const point of line) {
      const px = F.fieldToPixel(fit, point);
      // a line breaks where it leaves the picture or crosses from one lens's half to the other
      const broken = !px || !last || (px.v >= F.PANORAMA / 2) !== (last.v >= F.PANORAMA / 2) || Math.hypot(px.u - last.u, px.v - last.v) > 80;
      if (px) {
        const at = stage.toScreen(px.u, px.v);
        if (broken) ctx.moveTo(at.x, at.y); else ctx.lineTo(at.x, at.y);
      }
      last = px;
    }
    ctx.stroke();
  }
}

/** The field from above for a side panel's SVG (viewBox "-6 -8 122 58"): ground, end zones, A/B, the camera. */
export function fieldMapBase(size) {
  const {length: L, endzone: E} = size;
  const mx = x => x / L * 110;
  return `<rect class="ground" x="0" y="0" width="110" height="40"/>
    <rect class="endzone" x="0" y="0" width="${mx(E)}" height="40"/><rect class="endzone" x="${mx(L - E)}" y="0" width="${110 - mx(L - E)}" height="40"/>
    <text class="end" x="${mx(E) / 2}" y="22">A</text><text class="end" x="${(110 + mx(L - E)) / 2}" y="22">B</text>
    <path class="camera" d="M51 49 l4 -4 l4 4 z"/><text class="far" x="55" y="-3">far sideline</text>`;
}

/** Field yards → the map's SVG units. */
export const mapPoint = (size, {x, y}) => ({x: x / size.length * 110, y: 40 - y / size.width * 40});
