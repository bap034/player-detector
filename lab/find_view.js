// "Find the points" in the lab: looks the panorama over (player_scan.js), lists the points found (point_finder.js) with
// the panorama beside them to check against, and adds them to the game's points.
import {scanPlayers} from './player_scan.js';
import {addSuggested, cantMove, markedPoint, suggestPoints} from './point_finder.js';
import {clock} from '../src/panorama_stage.js';

const $ = id => document.getElementById(id);

/**
 * files() → {panorama, doc, fit, size}, or null until the panorama is open and its field marked.
 * busy(): something else is using the player finder. onAdd(doc, duration_s): the points with those found added, and the panorama's length.
 * Returns {refresh, running}: refresh() after the files or what's going on change.
 */
export function createFindView({files, busy, onAdd, onRun, save}) {
  let key, found = null, items = [], abort = null, url = null, added = false;
  let at = null, stopAt = null;   // the point being reviewed, and when its stretch of video is over
  const video = $('find-video');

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
      if (url) URL.revokeObjectURL(url);
      url = null;
      video.removeAttribute('src');
      let saved = null;
      try {
        saved = JSON.parse(localStorage.getItem(key) ?? 'null');
      } catch { /* looked over again instead */ }
      take(saved?.looks ? saved : null);
      say('');
    }
    $('find-go').disabled = !now || (busy() && !abort);
    $('find-go').textContent = abort ? 'Cancel' : found ? 'Look again' : 'Suggest points';
    if (now && at && !url) show(at);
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

  /** The video at t: playing on to `until`, or paused there without one. */
  function goTo(t, until = null) {
    if (!url) {
      url = URL.createObjectURL(files().panorama);
      video.src = url;
    }
    stopAt = until;
    video.currentTime = Math.max(0, t);
    if (until == null) video.pause();
    else video.play().catch(() => {});
  }

  const playStart = item => goTo(item.start_s, item.start_s + 9);
  const playEnd = (item, time = item.end_s) => goTo(time - 10, time + 3);

  /** Puts a point in the player, paused at its start, or playing it. */
  function show(item, play = null) {
    at = item;
    $('find-note').textContent = '';
    if (play) play(item);
    else goTo(item.start_s);
    render();
    $('find-list').children[items.indexOf(item)]?.scrollIntoView({block: 'nearest'});
  }

  /** On to the next point not looked at yet, playing its start. */
  function goOn() {
    const next = [...items.slice(items.indexOf(at) + 1), ...items].find(item => !item.ok && !item.out && !markedPoint(files().doc.points, item));
    if (next) return show(next, playStart);
    video.pause();
    render();
    $('find-note').textContent = 'That was the last one to check. Add them to the points when you\'re ready.';
  }

  function change(item, to) {
    const problem = cantMove(items, item, to);
    if (!problem) {
      Object.assign(item, to);
      keepItems();
      render();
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
        item.end_s == null ? ' no end seen ' : button(clock(item.end_s), 'Play the goal', () => show(item, playEnd)));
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
      choice.append(button(clock(time), 'Play it', () => show(item, () => playEnd(item, time))),
        button('Goal', `The point ends at ${clock(time)}`, () => {
          at = item;
          change(item, {end_s: time, check: false});
        }));
      line.append(choice);
    }
    if (item.end_s == null) line.append(' nobody came onto the field: find the goal and press Ends here');
    return line;
  }

  const now_s = () => Math.round(video.currentTime * 100) / 100;
  video.addEventListener('timeupdate', () => {
    if (stopAt == null || video.currentTime < stopAt) return;
    stopAt = null;
    video.pause();
  });
  $('find-start').addEventListener('click', () => playStart(at));
  $('find-end').addEventListener('click', () => playEnd(at));
  $('find-start-here').addEventListener('click', () => change(at, {start_s: now_s()}));
  $('find-end-here').addEventListener('click', () => change(at, {end_s: now_s(), check: false}));
  $('find-prev').addEventListener('click', () => show(items[items.indexOf(at) - 1]));
  $('find-next').addEventListener('click', () => show(items[items.indexOf(at) + 1]));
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
