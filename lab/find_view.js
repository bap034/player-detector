// "Find the points" in the lab: looks the panorama over (player_scan.js), lists the points found (point_finder.js) with
// the panorama beside them to check against, and adds them to the points export that's open.
import {scanPlayers} from './player_scan.js';
import {addSuggested, markedPoint, suggestPoints} from './point_finder.js';
import {clock} from '../src/panorama_stage.js';

const $ = id => document.getElementById(id);

/**
 * files() → {panorama, doc, fit, size}, or null until the panorama and a points export with a field are open.
 * busy(): something else is using the player finder. onAdd(doc): the points with those found added.
 * Returns {refresh, running}: refresh() after the files or what's going on change.
 */
export function createFindView({files, busy, onAdd, onRun, save}) {
  let key, found = null, items = [], abort = null, url = null, added = false;

  // the counts kept in this browser, so a game is looked over once: for this panorama, with these corners
  const keyOf = ({panorama, doc}) => `player-detector-lab:found:${panorama.name}:${panorama.size}:${JSON.stringify(doc.field)}`;

  function take(result) {
    found = result;
    items = result ? suggestPoints(result).map(item => ({...item, out: false})) : [];
  }

  function refresh() {
    const now = files(), nowKey = now && keyOf(now);
    if (nowKey !== key) {
      abort?.abort();
      key = nowKey;
      added = false;
      if (url) URL.revokeObjectURL(url);
      url = null;
      $('find-video').removeAttribute('src');
      let saved = null;
      try {
        saved = JSON.parse(localStorage.getItem(key) ?? 'null');
      } catch { /* looked over again instead */ }
      take(saved?.looks ? saved : null);
      say(now ? '' : 'Open the panorama and the points export first (step 1).');
    }
    $('find-go').disabled = !now || (busy() && !abort);
    $('find-go').textContent = abort ? 'Cancel' : found ? 'Look again' : 'Suggest points';
    render();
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
      try {
        localStorage.setItem(mine, JSON.stringify(keep));
      } catch { /* only means looking again next time */ }
      take(keep);
      added = false;
      say(`Looked the game over in ${clock(result.wall_s)}.`);
    } catch (error) {
      say(error.name === 'AbortError' ? 'Cancelled.' : `Couldn't find points: ${error.message}`);
    }
    abort = null;
    $('find-bar').hidden = true;
    onRun();
  }

  function goTo(t) {
    const video = $('find-video');
    if (!url) {
      url = URL.createObjectURL(files().panorama);
      video.src = url;
    }
    video.hidden = false;
    video.currentTime = Math.max(0, t);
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
    const fresh = items.filter(item => !markedPoint(doc.points, item)), adding = fresh.filter(item => !item.out);
    $('find-add').disabled = !adding.length || !!abort;
    $('find-add').textContent = `Add ${adding.length} to the points`;
    $('find-save').hidden = !added;
    $('find-summary').textContent = `${items.length} found · ${items.length - fresh.length} in the points file already`;
    list.replaceChildren(...items.map(item => {
      const row = document.createElement('li'), marked = markedPoint(doc.points, item);
      row.classList.toggle('done', !!marked || item.out);
      row.append(button(clock(item.start_s), 'See the pull', () => goTo(item.start_s)), '–',
        item.end_s == null ? ' no end seen ' : button(clock(item.end_s), 'See the goal: from 8 s before', () => goTo(item.end_s - 8)));
      const about = document.createElement('span');
      about.className = 'muted';
      about.textContent = marked ? 'in the points file' : item.out ? 'left out' : '';
      row.append(about);
      if (!marked) {
        row.append(button(item.out ? '↺' : '✕', item.out ? 'Put it back' : 'Not a point: leave it out', () => {
          item.out = !item.out;
          render();
        }));
        if (item.check && !item.out) row.append(checkEnd(item));
      }
      return row;
    }));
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
      choice.append(button(clock(time), 'See it: from 8 s before', () => goTo(time - 8)),
        button('Goal', `The point ends at ${clock(time)}`, () => {
          Object.assign(item, {end_s: time, check: false});
          render();
        }));
      line.append(choice);
    }
    if (item.end_s == null) line.append(' nobody came onto the field: set it in the site');
    return line;
  }

  $('find-go').addEventListener('click', run);
  $('find-add').addEventListener('click', () => {
    const doc = files().doc, next = addSuggested(doc, items.filter(item => !item.out));
    added = true;
    say(`Added ${next.points.length - doc.points.length}: pick one in step 2. Save the points file to keep them, or to import them in the site.`);
    onAdd(next);
  });
  $('find-save').addEventListener('click', save);
  return {refresh, running: () => !!abort};
}
