// The joined panorama to look at and click on (see joined.js): a frame of the File at a chosen time, scroll to
// zoom, drag to move, and a view that can be brought to certain people. It stands in for
// src/panorama_stage.js, and takes and gives the panorama's own pixels as that does.
import * as F from '../src/field_calibration.js';
import {createJoiner, fieldInView, onGround, pixelToView, viewToPixels} from './joined.js';

const MAX_SCALE = 12, GLIDE = 220;   // screen pixels per picture unit, zoomed all the way in; ms

/**
 * The view that shows all of boxes [{x, y, w, h}] in the joined picture, with room round them, on a screen of
 * width × height: {scale, x, y}. Never so close that there's nothing of the field around someone.
 */
export function viewOf(boxes, {width, height}, {room = 0.12, least = 420, floor = 0} = {}) {
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
  const w = Math.max(...boxes.map(b => b.x + b.w)) - x, h = Math.max(...boxes.map(b => b.y + b.h)) - y;
  const pad = 40 + room * w;
  const scale = Math.max(floor, Math.min(MAX_SCALE, width / Math.max(least, w + 2 * pad), height / Math.max(least * height / width, h + 2 * Math.min(pad, 120))));
  return {scale, x: x + w / 2 - width / scale / 2, y: y + h / 2 - height / scale / 2};
}

/** Whether any of boxes is (even partly) out of view. */
export const outOfView = (boxes, view, {width, height}) => boxes.some(b => b.x < view.x || b.y < view.y
  || b.x + b.w > view.x + width / view.scale || b.y + b.h > view.y + height / view.scale);

/**
 * As createPanoramaStage, with fit: the solved camera, size: the field's, and onClick([{u, v}]): the places in
 * the panorama clicked on, one for each lens that sees it, the one drawn first. onLost(): the graphics chip gave
 * up. Null if the browser can't do it.
 */
export function createJoinedStage({stage, canvas, file, fit, size: field, at_s = () => 0, overlay = () => {}, onClick = () => {}, onMoved = () => {}, onLost = () => {}}) {
  const joiner = createJoiner();
  if (!joiner) return null;
  const abort = new AbortController();
  const on = (target, type, handler, options = {}) => target.addEventListener(type, handler, {...options, signal: abort.signal});
  const video = document.createElement('video');
  const url = URL.createObjectURL(file);
  const all = fieldInView(fit, field);
  const lines = F.fieldLines(field, 0.5).map(line => line.map(({x, y}) => {
    const [p, q] = [x - fit.centre[0], y - fit.centre[1]];
    return onGround(p, q, fit.centre[2]);
  }));
  let drag = null, glide = 0;
  const api = {
    joined: true, video, frameReady: false, view: {scale: 1, x: 0, y: 0}, seek, fitView, show, draw, close, size, boxIn,
    refresh, toScreen: (u, v) => { const at = pixelToView(fit, u, v); return toScreen(at); },
    boxOf(b) { const at = boxIn(b); return {...toScreen(at), w: at.w * api.view.scale, h: at.h * api.view.scale}; },
    drawLines,
  };
  const toScreen = ({x, y}) => ({x: (x - api.view.x) * api.view.scale, y: (y - api.view.y) * api.view.scale});

  /** A box in the panorama → the box round it in the joined picture. */
  function boxIn({x, y, w, h}) {
    const at = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([u, v]) => pixelToView(fit, u, v));
    const xs = at.map(p => p.x), ys = at.map(p => p.y), left = Math.min(...xs), top = Math.min(...ys);
    return {x: left, y: top, w: Math.max(...xs) - left, h: Math.max(...ys) - top};
  }

  video.muted = true;
  video.preload = 'auto';
  on(video, 'loadedmetadata', () => seek(at_s(video.duration)), {once: true});
  on(video, 'seeked', refresh);
  on(joiner.canvas, 'webglcontextlost', onLost);
  video.src = url;

  /** The frame the video is at now: after a seek, or again and again by whoever plays it. */
  function refresh() {
    joiner.frame(video);
    api.frameReady = true;
    draw();
  }

  function seek(seconds) {
    const limit = Number.isFinite(video.duration) ? video.duration - 0.05 : Infinity;
    video.currentTime = Math.max(0, Math.min(limit, seconds));
  }

  function size() {
    return {width: stage.clientWidth, height: stage.clientHeight};
  }

  const least = () => size().width / (all.w * 1.15);

  /** The whole field. */
  function fitView() {
    show([all]);
  }

  /** Brings the view to boxes in the joined picture; smoothly: in a moment, not at once. */
  function show(boxes, smoothly = false) {
    const {width, height} = size();
    cancelAnimationFrame(glide);
    if (!width || !height || !boxes.length) return;
    const to = viewOf(boxes, {width, height}, {floor: least()}), from = {...api.view};
    if (!smoothly || document.hidden) {
      api.view = to;
      draw();
      return;
    }
    const began = performance.now();
    const step = now => {
      const k = Math.min(1, Math.max(0, (now - began) / GLIDE)), e = k * k * (3 - 2 * k);
      const scale = from.scale * (to.scale / from.scale) ** e;
      const mid = side => { const s = side === 'x' ? width : height; const a = from[side] + s / from.scale / 2, b = to[side] + s / to.scale / 2; return a + (b - a) * e - s / scale / 2; };
      api.view = {scale, x: mid('x'), y: mid('y')};
      draw();
      if (k < 1) glide = requestAnimationFrame(step);
    };
    glide = requestAnimationFrame(step);
  }

  function draw() {
    const {width, height} = size();
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    const w = Math.round(width * ratio), h = Math.round(height * ratio);
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, {width: w, height: h});
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#0b0d10';
    ctx.fillRect(0, 0, w, h);
    if (api.frameReady) {
      const {x, y, scale} = api.view;
      joiner.draw(fit, {x, y, w: width / scale, h: height / scale}, w, h);
      ctx.drawImage(joiner.canvas, 0, 0);
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    overlay(ctx, api);
  }

  function drawLines(ctx, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    for (const line of lines) {
      ctx.beginPath();
      for (const point of line) { const at = toScreen(point); ctx.lineTo(at.x, at.y); }
      ctx.stroke();
    }
  }

  const local = event => {
    const box = stage.getBoundingClientRect();
    return {x: event.clientX - box.left, y: event.clientY - box.top};
  };
  on(stage, 'wheel', event => {
    event.preventDefault();
    cancelAnimationFrame(glide);
    const {x, y} = local(event), {view} = api;
    const scale = Math.min(MAX_SCALE, Math.max(least(), view.scale * Math.exp(-event.deltaY * 0.0015)));
    api.view = {scale, x: view.x + x / view.scale - x / scale, y: view.y + y / view.scale - y / scale};
    onMoved();
    draw();
  }, {passive: false});
  on(stage, 'pointerdown', event => {
    if (event.button !== 0) return;
    stage.setPointerCapture(event.pointerId);
    cancelAnimationFrame(glide);
    drag = {start: local(event), view: {...api.view}, moved: false};
  });
  on(stage, 'pointermove', event => {
    if (!drag) return;
    const at = local(event), dx = at.x - drag.start.x, dy = at.y - drag.start.y;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;
    if (!drag.moved) return;
    api.view = {...drag.view, x: drag.view.x - dx / api.view.scale, y: drag.view.y - dy / api.view.scale};
    onMoved();
    draw();
  });
  on(stage, 'pointercancel', () => { drag = null; });
  on(stage, 'pointerup', event => {
    if (!drag) return;
    const {moved} = drag;
    drag = null;
    if (moved || !api.frameReady) return;
    const at = local(event);
    const seen = viewToPixels(fit, at.x / api.view.scale + api.view.x, at.y / api.view.scale + api.view.y);
    if (seen.length > 1 && F.PANORAMA - seen[0].u < seen[1].u) seen.reverse();
    if (seen.length) onClick(seen, event);
  });
  on(window, 'resize', draw);

  function close() {
    abort.abort();
    cancelAnimationFrame(glide);
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
    joiner.close();
  }

  return api;
}
