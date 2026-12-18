// The main player's picture and controls: the standard media controls (play/pause, back/forward, mute and
// volume, full screen) and, once the panorama and the field are in, the optional tracking view:
//   - View: the game video (Veo's follow-cam) or the panorama, played in step with it. Veo's follow-cam
//     moves and zooms in ways the page can't measure, so what is placed on the field can only be drawn
//     over the panorama, whose camera is solved from the field's corners.
//   - Field lines and Names over the panorama; Map, the field from above with the placed players, over
//     either view. Names and the map show the point's line where it was placed (src/line_dialog.js),
//     moving smoothly between the moments placed.
// The game video stays the clock (and the sound); the panorama follows it. Nothing is uploaded or stored but
// the choice of view and overlays.
import * as F from './field_calibration.js';
import {playersAt} from './line_placement.js';
import {createPanoramaStage, drawFieldLines, fieldMapBase, mapPoint} from './panorama_stage.js';

const $ = id => document.getElementById(id);
const PREFS_KEY = 'player-detector:view';
const DRIFT_S = 0.12;   // the panorama is put back in step when it drifts this far from the game video

/**
 * video: the game video element. sources: what the page knows now, asked for on each frame:
 *   panorama() → the panorama File or null; field() → {fit, size} or null;
 *   line(t) → the line at time t: {frames, players: Map id → {name, number}} or null; ourColor() → '#rrggbb' or null.
 * say(text): the page's status line.
 */
export function createGameView({video, sources, say}) {
  const prefs = {view: 'video', lines: true, names: true, map: false, ...readPrefs()};
  const savePrefs = () => localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  let stage = null;       // the panorama view, while it is shown
  let stageFile = null;
  let loop = 0;
  let lastSync = 0;

  // ---- media controls

  const toggle = () => { if (!video.duration) return; if (video.paused) video.play(); else video.pause(); };
  $('play').addEventListener('click', toggle);
  $('back5').addEventListener('click', () => skip(-5));
  $('forward5').addEventListener('click', () => skip(5));
  $('mute').addEventListener('click', () => { video.muted = !video.muted; });
  $('volume').addEventListener('input', event => {
    video.volume = Number(event.target.value);
    video.muted = video.volume === 0;
  });
  $('fullscreen').addEventListener('click', fullscreen);
  document.addEventListener('fullscreenchange', () => {
    $('fullscreen').setAttribute('aria-pressed', String(Boolean(document.fullscreenElement)));
  });
  // the picture refits whenever its size changes: shown after the setup, full screen, a resized window
  let fitted = '';
  new ResizeObserver(() => {
    const box = $('pano-view');
    const size = `${box.clientWidth}x${box.clientHeight}`;
    if (!stage || !box.clientWidth || size === fitted) return;
    fitted = size;
    stage.fitView();
  }).observe($('pano-view'));
  for (const type of ['play', 'pause', 'volumechange', 'loadedmetadata', 'emptied']) video.addEventListener(type, renderControls);
  video.addEventListener('play', () => { follow(); startLoop(); });
  video.addEventListener('pause', follow);
  video.addEventListener('seeked', () => { follow(); drawNow(); });
  video.addEventListener('ratechange', () => { if (stage) stage.video.playbackRate = video.playbackRate; });
  video.addEventListener('timeupdate', () => { if (video.paused) drawNow(); });

  function skip(seconds) {
    if (!video.duration) return;
    video.currentTime = Math.min(Math.max(video.currentTime + seconds, 0), video.duration);
  }

  function fullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else $('player').requestFullscreen?.().catch(() => say('This browser won\'t show the player full screen'));
  }

  // ---- the tracking view

  for (const button of document.querySelectorAll('#view-switch [data-view]')) {
    button.addEventListener('click', () => setView(button.dataset.view));
  }
  for (const name of ['lines', 'names', 'map']) {
    $(`show-${name}`).addEventListener('click', () => setOverlay(name, !prefs[name]));
  }

  function setView(view) {
    if (view === 'panorama' && !sources.panorama()) return say('Open the panorama in Setup to watch it here');
    prefs.view = view;
    savePrefs();
    refresh();
    say(view === 'panorama' ? 'Watching the panorama, in step with the game video (v to switch back)' : 'Watching the game video');
  }

  function setOverlay(name, on) {
    prefs[name] = on;
    savePrefs();
    renderControls();
    drawNow();
  }

  /** Shows the view chosen, when it can be: call when the panorama, the field or the lines change. */
  function refresh() {
    const file = sources.panorama();
    const panorama = prefs.view === 'panorama' && file && video.duration;
    if (!panorama || stageFile !== file) closeStage();
    if (panorama && !stage) openStage(file);
    video.classList.toggle('behind', Boolean(panorama));
    $('pano-view').hidden = !panorama;
    renderControls();
    drawNow();
  }

  function openStage(file) {
    stageFile = file;
    stage = createPanoramaStage({
      stage: $('pano-view'), canvas: $('pano-canvas'), file, live: true,
      at_s: () => video.currentTime, overlay: drawOverlay, onClick: toggle,
    });
    stage.video.playbackRate = video.playbackRate;
    stage.video.addEventListener('loadedmetadata', follow, {once: true});
    fitted = '';
    requestAnimationFrame(() => {
      const box = $('pano-view');
      if (stage && box.clientWidth) { fitted = `${box.clientWidth}x${box.clientHeight}`; stage.fitView(); }
    });
  }

  function closeStage() {
    stage?.close();
    stage = null;
    stageFile = null;
  }

  /** Puts the panorama in step with the game video: playing or paused with it, at its time. */
  function follow() {
    if (!stage || !stage.video.duration) return;
    const pano = stage.video;
    if (Math.abs(pano.currentTime - video.currentTime) > DRIFT_S || video.paused) {
      if (Math.abs(pano.currentTime - video.currentTime) > 0.01) pano.currentTime = Math.min(video.currentTime, pano.duration - 0.05);
    }
    if (video.paused && !pano.paused) pano.pause();
    if (!video.paused && pano.paused && video.currentTime < pano.duration) pano.play().catch(() => {});
  }

  function startLoop() {
    cancelAnimationFrame(loop);
    const tick = now => {
      drawNow();
      if (now - lastSync > 1000) {
        lastSync = now;
        follow();
      }
      if (!video.paused) loop = requestAnimationFrame(tick);
    };
    loop = requestAnimationFrame(tick);
  }

  function drawNow() {
    stage?.draw();
    renderMap();
  }

  // ---- what's drawn

  /** The players of the line at the game video's time: [{u, v, x, y, label, guess}]. */
  function playersNow() {
    const field = sources.field();
    const line = sources.line(video.currentTime);
    if (!line) return [];
    return playersAt(line.frames, video.currentTime).map(at => {
      const known = line.players.get(at.player_id);
      const ground = field ? F.pixelToField(field.fit, at.u, at.v) : null;
      const first = known?.name?.split(/\s+/)[0] ?? '';
      return {...at, ...(ground ? {x: ground.x, y: ground.y} : {}),
        label: known ? [known.number, first].filter(Boolean).join(' ') : '?',
        short: known ? String(known.number ?? '') || known.name.split(/\s+/).map(word => word[0]).join('').slice(0, 2) : '?'};
    });
  }

  function drawOverlay(ctx, view) {
    const field = sources.field();
    if (prefs.lines && field) drawFieldLines(ctx, view, field.fit, field.size, 'rgba(61,139,253,0.55)');
    if (!prefs.names) return;
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const player of playersNow()) {
      const feet = view.toScreen(player.u, player.v);
      // above their head: a standing player's height, through the camera, when the field is known
      const head = field && player.x != null ? F.fieldToPixel(field.fit, {x: player.x, y: player.y, z: 1.9}) : null;
      const top = head && Math.abs(head.v - player.v) < 200 ? view.toScreen(player.u, head.v) : {x: feet.x, y: feet.y - 24};
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.beginPath();
      ctx.arc(feet.x, feet.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
      const w = ctx.measureText(player.label).width + 8;
      ctx.fillStyle = player.guess ? 'rgba(0,0,0,0.45)' : 'rgba(0,0,0,0.72)';
      ctx.fillRect(top.x - w / 2, top.y - 20, w, 17);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(player.label, top.x, top.y - 7);
    }
    ctx.textAlign = 'start';
  }

  function renderMap() {
    const field = sources.field();
    const svg = $('map-inset');
    const show = prefs.map && field && video.duration;
    svg.toggleAttribute('hidden', !show);   // an SVG element has no .hidden property
    if (!show) return;
    const fill = sources.ourColor() ?? '#ffffff';
    const players = playersNow().filter(player => player.x != null).map(player => {
      const m = mapPoint(field.size, player);
      return `<g class="player${player.guess ? ' guess' : ''}"><circle cx="${m.x}" cy="${m.y}" r="2.8" style="fill:${fill}"/>` +
        `<text x="${m.x}" y="${m.y + 1.2}">${escape(player.short)}</text></g>`;
    }).join('');
    svg.innerHTML = fieldMapBase(field.size) + players;
  }

  function renderControls() {
    const ready = Boolean(video.duration);
    $('play').disabled = $('back5').disabled = $('forward5').disabled = $('fullscreen').disabled = !ready;
    const playing = ready && !video.paused;
    $('play').innerHTML = playing ? PAUSE : PLAY;
    $('play').title = playing ? 'Pause (space or k)' : 'Play (space or k)';
    $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    const silent = video.muted || video.volume === 0;
    $('mute').innerHTML = silent ? MUTED : SOUND;
    $('mute').title = silent ? 'Unmute (⇧M)' : 'Mute (⇧M)';
    $('mute').setAttribute('aria-label', silent ? 'Unmute' : 'Mute');
    $('volume').value = String(video.muted ? 0 : video.volume);

    const panorama = Boolean(sources.panorama());
    const field = Boolean(sources.field());
    $('view-controls').hidden = !ready || !(panorama || field);
    const showing = prefs.view === 'panorama' && panorama ? 'panorama' : 'video';
    for (const button of document.querySelectorAll('#view-switch [data-view]')) {
      button.setAttribute('aria-pressed', String(button.dataset.view === showing));
    }
    const pano = document.querySelector('#view-switch [data-view="panorama"]');
    pano.disabled = !panorama;
    pano.title = panorama ? 'Watch the panorama, in step with the game video (v)' : 'Open the panorama in Setup to watch it here';
    const overPanorama = showing === 'panorama';
    setChip('lines', overPanorama && field, field ? 'Shown over the panorama' : 'Mark the field in Setup first');
    setChip('names', overPanorama, 'Shown over the panorama, where the point\'s line was placed');
    setChip('map', field, field ? 'The field from above, with the placed players' : 'Mark the field in Setup first');
  }

  function setChip(name, usable, why) {
    const chip = $(`show-${name}`);
    chip.setAttribute('aria-pressed', String(prefs[name]));
    chip.classList.toggle('unusable', !usable);
    chip.title = usable ? `${chip.dataset.label}: ${prefs[name] ? 'shown' : 'hidden'} (click to ${prefs[name] ? 'hide' : 'show'})` : why;
  }

  renderControls();

  return {
    refresh,
    toggle,
    skip,
    fullscreen,
    toggleMute: () => { video.muted = !video.muted; },
    toggleView: () => setView(prefs.view === 'panorama' ? 'video' : 'panorama'),
  };
}

function readPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}');
    const prefs = {};
    if (saved.view === 'video' || saved.view === 'panorama') prefs.view = saved.view;
    for (const name of ['lines', 'names', 'map']) if (typeof saved[name] === 'boolean') prefs[name] = saved[name];
    return prefs;
  } catch {
    return {};
  }
}

const escape = text => String(text).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]);

const icon = path => `<svg viewBox="0 0 16 16" aria-hidden="true">${path}</svg>`;
const PLAY = icon('<path class="fill" d="M4.5 3v10l8-5z"/>');
const PAUSE = icon('<path class="fill" d="M4 3h3v10H4zM9 3h3v10H9z"/>');
const SOUND = icon('<path class="fill" d="M2 6h3l4-3v10l-4-3H2z"/><path d="M11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.8a6 6 0 0 1 0 8.4"/>');
const MUTED = icon('<path class="fill" d="M2 6h3l4-3v10l-4-3H2z"/><path d="M11 6l4 4M15 6l-4 4"/>');
