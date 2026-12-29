// "Find the points" in the lab: looks the panorama over (player_scan.js), lists the points found (point_finder.js) with
// the panorama beside them to check against, and adds them to the game's points.
import {scanPlayers} from './player_scan.js';
import {addSuggested, cantMove, markedPoint, suggestPoints} from './point_finder.js';
import {clock, createPanoramaStage} from '../src/panorama_stage.js';
import {createJoinedStage} from './joined_stage.js';

const $ = id => document.getElementById(id);

/**
 * files() → {panorama, doc, fit, size}, or null until the panorama is open and its field marked.
 * busy(): something else is using the player finder. onAdd(doc, duration_s): the points with those found added, and the panorama's length.
 * Returns {refresh, running}: refresh() after the files or what's going on change.
 */
export function createFindView({files, busy, onAdd, onRun, save}) {
  let key, found = null, items = [], abort = null, added = false;
  let at = null;                      // the point being reviewed
  let stage = null, noJoin = false;   // the picture: both lenses joined where the browser can, else one above the other
  let time = 0, stopAt = null;        // the moment on screen (or being gone to), and when to stop playing
  let playing = 0, framed = false;

  // the counts kept in this browser, so a game is looked over once: for this panorama, with these corners
  const keyOf = ({panorama, doc}) => `player-detector-lab:found:${panorama.name}:${panorama.size}:${JSON.stringify(doc.field)}`;

  function take(result) {
    found = result;
    // with what was confirmed, moved and left out before, if it was
    items = result ? result.items ?? suggestPoints(result).map(item => ({...item, out: false, ok: false})) : [];
    at = items.find(item => !item.ok && !item.out) ?? items[0] ?? null;
    $('find-note').textContent = '';
  }

  function refresh() {
    const now = files(), nowKey = now && keyOf(now);
    if (nowKey !== key) {
      abort?.abort();
      key = nowKey;
      added = false;
      closeStage();
      let saved = null;
      try {
        saved = JSON.parse(localStorage.getItem(key) ?? 'null');
      } catch { /* looked over again instead */ }
      take(saved?.looks ? saved : null);
      say('');
    }
    $('find-go').disabled = !now || (busy() && !abort);
    $('find-go').textContent = abort ? 'Cancel' : found ? 'Look again' : 'Suggest points';
    if (now && at && !stage) show(at);
    else render();
  }

  const say = text => { $('find-state').textContent = text; };

  async function run() {
    if (abort) return abort.abort();
    const {panorama, fit, size} = files(), mine = key;
    abort = new AbortController();
    $('find-bar').hidden = false;
    $('find-bar').value = 0;
    say('Loading the player finder…');
    onRun();
    try {
      const result = await scanPlayers(panorama, {fit, size, signal: abort.signal, onProgress(fraction, {secondsLeft, closer, backend}) {
        $('find-bar').value = fraction;
        say((closer ? 'A closer look at the pulls and goals' : `${Math.round(fraction * 100)}% of the game looked over`) +
          (secondsLeft == null ? '' : `, about ${clock(secondsLeft)} left`) +
          (backend === 'webgpu' ? '' : '. This browser can\'t use the graphics chip for this, so it will be very slow: try Chrome'));
      }});
      const keep = {looks: result.looks, fine: result.fine, duration_s: result.duration_s};
      take(keep);
      keepItems(mine);
      if (at) show(at);
      added = false;
      say(`Looked the game over in ${clock(result.wall_s)}.`);
    } catch (error) {
      say(error.name === 'AbortError' ? 'Cancelled.' : `Couldn't find points: ${error.message}`);
    }
    abort = null;
    $('find-bar').hidden = true;
    onRun();
  }

  function keepItems(under = key) {
    try {
      localStorage.setItem(under, JSON.stringify({...found, items}));
    } catch { /* only means looking again next time */ }
  }

  // ---- the picture

  function openStage() {
    const {panorama, fit, size} = files(), parts = {stage: $('find-stage'), canvas: $('find-canvas'), file: panorama, at_s: () => time};
    stage = null;
    if (!noJoin) {
      try {
        stage = createJoinedStage({...parts, fit, size, onLost() {
          noJoin = true;
          closeStage();
          openStage();
        }});
      } catch (error) {
        console.warn('The lenses can\'t be joined here', error);
      }
    }
    stage ??= createPanoramaStage({...parts, live: true});
    stage.video.addEventListener('seeked', () => {
      if (stage && playing === 0 && Math.abs(stage.video.currentTime - time) > 0.02) stage.seek(time);   // moved on meanwhile
    });
    fitOnce();
  }

  function closeStage() {
    pause();
    stage?.close();
    stage = null;
    framed = false;
  }

  /** The whole field, once there's room to show it (the panel may be closed). */
  function fitOnce() {
    if (!stage || framed || !$('find-stage').clientWidth) return;
    framed = true;
    stage.fitView();
  }
  new ResizeObserver(() => (framed ? stage?.draw() : fitOnce())).observe($('find-stage'));

  function pause() {
    cancelAnimationFrame(playing);
    playing = 0;
    stopAt = null;
    stage?.video.pause();
    $('find-play').textContent = '▶';
  }

  /** To a moment, stopped there. */
  function goTo(t) {
    pause();
    if (!stage) openStage();
    time = Math.round(Math.max(0, Math.min(found.duration_s - 0.1, t)) * 100) / 100;
    if (!stage.video.seeking) stage.seek(time);   // else once it gets where it was going
    renderTime();
  }

  /** Plays from the moment on screen, up to `until` if there is one, stopping right on it. */
  function play(until = null) {
    if (!stage) openStage();
    const {video} = stage;
    pause();
    stopAt = until;
    $('find-play').textContent = '❚❚';
    const step = () => {
      playing = requestAnimationFrame(step);
      if (video.paused || video.seeking) return;
      time = Math.round(video.currentTime * 100) / 100;
      if (stopAt != null && time >= stopAt) return goTo(stopAt);
      if (stage.refresh) stage.refresh();
      else stage.draw();
      renderTime();
      if (video.ended) pause();
    };
    playing = requestAnimationFrame(step);
    video.play().catch(pause);
  }

  function renderTime() {
    if (!at) return;
    const from = Math.max(0, at.start_s - 10), next = items[items.indexOf(at) + 1]?.start_s ?? found.duration_s;
    const seek = $('find-seek');
    seek.min = String(from);
    seek.max = String(Math.min(next, Math.max((at.end_s ?? at.start_s + 240) + 40, time)));
    seek.value = String(time);
    const off = at.end_s == null ? null : time - at.end_s;
    $('find-time').textContent = `${clock(time)}.${String(Math.floor(time * 10 % 10))}` +
      (off == null || Math.abs(off) > 30 ? '' : Math.abs(off) < 0.05 ? ' · the end' : ` · end ${off > 0 ? '+' : '−'}${Math.abs(off).toFixed(1)} s`);
  }

  function playStart(item) {
    goTo(item.start_s);
    play(item.start_s + 9);
  }

  /** Up to the end, stopping on it: from there, the arrow keys find the exact moment. */
  function playEnd(item, end = item.end_s) {
    if (end == null) return goTo(item.start_s);
    goTo(end - 5);
    play(end);
  }

  /** Puts a point in the player: at its end, or playing it. */
  function show(item, how = null) {
    at = item;
    $('find-note').textContent = '';
    if (how) how(item);
    else goTo(item.end_s ?? item.start_s);
    render();
    $('find-list').children[items.indexOf(item)]?.scrollIntoView({block: 'nearest'});
  }

  /** On to the next point not looked at yet, playing up to its goal. */
  function goOn() {
    const next = [...items.slice(items.indexOf(at) + 1), ...items].find(item => !item.ok && !item.out && !markedPoint(files().doc.points, item));
    if (next) return show(next, playEnd);
    pause();
    render();
    $('find-note').textContent = 'That was the last one to check. Add them to the points when you\'re ready.';
  }

  function change(item, to) {
    const problem = cantMove(items, item, to);
    if (!problem) {
      Object.assign(item, to);
      keepItems();
      render();
      renderTime();
    }
    $('find-note').textContent = problem || (to.start_s != null ? `Starts at ${clock(to.start_s)}.` : `Ends at ${clock(to.end_s)}.`);
  }

  function button(text, title, act) {
    const element = document.createElement('button');
    element.textContent = text;
    element.title = title;
    element.addEventListener('click', act);
    return element;
  }

  function render() {
    const doc = files()?.doc, list = $('find-list');
    $('find-results').hidden = !items.length;
    if (!items.length || !doc) {
      if (found && doc) say('No points found.');
      return;
    }
    const fresh = items.filter(item => !markedPoint(doc.points, item)), checked = fresh.filter(item => item.ok || item.out).length, adding = fresh.filter(item => !item.out);
    $('find-add').disabled = !adding.length || !!abort;
    $('find-add').textContent = `Add ${adding.length} to the points`;
    $('find-save').hidden = !added;
    $('find-summary').textContent = `${items.length} found · ${items.length - fresh.length} already in the points` + (fresh.length ? ` · ${checked} of ${fresh.length} checked` : '');
    list.replaceChildren(...items.map(item => {
      const row = document.createElement('li'), marked = markedPoint(doc.points, item);
      row.classList.toggle('done', !!marked || item.out);
      row.classList.toggle('here', item === at);
      row.addEventListener('click', event => event.target.closest('button') || show(item));
      row.append(button(clock(item.start_s), 'Play the pull', () => show(item, playStart)), '–',
        item.end_s == null ? ' no end seen ' : button(clock(item.end_s), 'Play up to the goal', () => show(item, playEnd)));
      const about = document.createElement('span');
      about.className = item.ok && !marked ? 'ok' : 'muted';
      about.textContent = marked ? 'in the points' : item.out ? 'left out' : item.ok ? '✓' : '';
      row.append(about);
      if (!marked && item.out) row.append(button('↺', 'Put it back', () => {
        item.out = false;
        keepItems();
        show(item);
      }));
      if (!marked && item.check && !item.out) row.append(checkEnd(item));
      return row;
    }));
    const marked = markedPoint(doc.points, at), number = items.indexOf(at) + 1;
    $('find-which').textContent = `Point ${number} of ${items.length}`;
    $('find-what').textContent = `${clock(at.start_s)}–${at.end_s == null ? 'no end seen' : clock(at.end_s)}` +
      (marked ? ' · in the points already' : at.out ? ' · left out' : at.ok ? ' · confirmed' : at.check ? ' · check the end' : '');
    for (const id of ['find-start-here', 'find-end-here', 'find-ok', 'find-out']) $(id).disabled = !!marked;
    $('find-end').disabled = at.end_s == null;
    $('find-prev').disabled = number === 1;
    $('find-next').disabled = number === items.length;
  }

  /** The moments people came onto the field in a point whose end is worth a look, to see and to pick from. */
  function checkEnd(item) {
    const line = document.createElement('div');
    line.className = 'find-check';
    line.append('Check the end:');
    line.title = 'It took long to line up again after this, or nobody did: a stoppage, a long break, or the last point';
    for (const time of [item.end_s, ...item.others].filter(t => t != null).sort((a, b) => a - b)) {
      const choice = document.createElement('span');
      choice.className = 'end-choice' + (time === item.end_s ? ' suggested' : '');
      choice.append(button(clock(time), 'Play up to it', () => show(item, () => playEnd(item, time))),
        button('Goal', `The point ends at ${clock(time)}`, () => {
          at = item;
          change(item, {end_s: time, check: false});
          goTo(time);
        }));
      line.append(choice);
    }
    if (item.end_s == null) line.append(' nobody came onto the field: find the goal and press Ends here');
    return line;
  }

  $('find-start').addEventListener('click', () => playStart(at));
  $('find-end').addEventListener('click', () => playEnd(at));
  $('find-start-here').addEventListener('click', () => change(at, {start_s: time}));
  $('find-end-here').addEventListener('click', () => change(at, {end_s: time, check: false}));
  const other = by => {
    const item = items[items.indexOf(at) + by];
    if (item) show(item);
  };
  $('find-prev').addEventListener('click', () => other(-1));
  $('find-next').addEventListener('click', () => other(1));
  $('find-play').addEventListener('click', () => (playing ? goTo(time) : play()));
  $('find-back').addEventListener('click', () => goTo(time - 0.25));
  $('find-on').addEventListener('click', () => goTo(time + 0.25));
  $('find-seek').addEventListener('input', event => goTo(Number(event.target.value)));
  $('find-whole').addEventListener('click', () => stage?.fitView());

  // the keys are the review's while it was the last thing clicked (or there's no recording for them to go to)
  let mine = false;
  document.addEventListener('pointerdown', event => { mine = !!event.target.closest?.('#find'); }, true);
  const press = id => () => $(id).click();
  const KEYS = {
    ' ': press('find-play'), s: press('find-start'), g: press('find-end'), x: press('find-end-here'), f: press('find-whole'), enter: press('find-ok'),
    arrowup: () => other(-1), arrowdown: () => other(1), j: () => goTo(time - 5), l: () => goTo(time + 5),
    arrowleft: event => goTo(time - (event.shiftKey ? 1 : 0.25)), arrowright: event => goTo(time + (event.shiftKey ? 1 : 0.25)),
  };
  document.addEventListener('keydown', event => {
    if (!at || !stage || !$('find').open || !(mine || $('workspace').hidden) || document.querySelector('dialog[open]')) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.target.closest('select, input:not([type=range])')) return;
    const act = KEYS[event.key.toLowerCase()];
    if (!act) return;
    event.preventDefault();   // space and enter are these keys here, whichever button was clicked last
    event.stopPropagation();
    act(event);
  }, true);
  $('find-ok').addEventListener('click', () => {
    Object.assign(at, {ok: true, out: false, check: at.end_s == null});
    keepItems();
    goOn();
  });
  $('find-out').addEventListener('click', () => {
    Object.assign(at, {out: true, ok: false});
    keepItems();
    goOn();
  });
  $('find-go').addEventListener('click', run);
  $('find-add').addEventListener('click', () => {
    const doc = files().doc;
    let next;
    try {
      next = addSuggested(doc, items.filter(item => !item.out));
    } catch (error) {
      return say(`Couldn't add them: ${error.message}`);
    }
    added = true;
    say(`Added ${next.points.length - doc.points.length}: pick one in step 2. Save the points file to import them in the site.`);
    onAdd(next, found.duration_s);
  });
  $('find-save').addEventListener('click', save);
  return {refresh, running: () => !!abort};
}
