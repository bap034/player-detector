// Reads how our players look in the follow video (Veo's moving picture) for a recording made from the panorama: at each
// look, both pictures go to a worker (follow_worker.js). Nothing leaves this computer, and no pictures are kept.
import {GOOD} from './follow_view.js';

const LANES = 3;      // stretches of the point read side by side, each with a worker and videos of its own
const TRIED = 15;     // looks without a match anywhere, and it's taken for another game

/**
 * Whom to read at each look: [[yes or no per person]]. Everyone but the other team; and of those, whoever may be one of
 * ours with the shirt misread for a moment: where one of ours could have been up to half a second before or after.
 */
export function worthReading(looks) {
  const ours = looks.map(look => look.people.filter(p => p.team === 'us'));
  return looks.map((look, l) => look.people.map(p => p.team !== 'them' || [-2, -1, 1, 2].some(by =>
    ours[l + by]?.some(q => Math.hypot(q.x - p.x, q.y - p.y) < 0.6 + 0.9 * Math.abs(by)))));
}

/** A video over a file, to be read a moment at a time. */
async function openVideo(file, name) {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  const url = URL.createObjectURL(file);
  const close = () => { video.onerror = null; video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); };
  try {
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(Error(`the ${name} can't be played in this browser`));
      video.src = url;
    });
  } catch (error) {
    close();
    throw error;
  }
  return {close, video, async at(t) {
    if (Math.abs(video.currentTime - t) > 1e-4) {
      await new Promise((resolve, reject) => {
        video.onseeked = resolve;
        video.onerror = () => reject(Error(`the ${name} stopped playing at ${t.toFixed(1)} s`));
        video.currentTime = t;
      });
    }
    return createImageBitmap(video);
  }};
}

/** A worker as a function: message → promise of its answer. */
function asking(worker) {
  let waiting = null;
  worker.onmessage = ({data}) => (data.type === 'error' ? waiting?.reject(Error(data.message)) : waiting?.resolve(data));
  worker.onerror = event => { event.preventDefault?.(); waiting?.reject(Error(event.message || 'reading the follow video could not start in this browser')); };
  return (message, pass = []) => new Promise((resolve, reject) => { waiting = {resolve, reject}; worker.postMessage(message, pass); });
}

/**
 * readFollow({panorama, follow, rec, startWorker, onProgress, signal}) → Promise<{looks: per look [[index of the person,
 * packed look]], matched: looks lined up, of}>. rec: with teams (withTeams); the other team's players are left out (worthReading).
 * startWorker(): a promise of a follow_worker.js. onProgress(done, of, {secondsLeft}).
 */
export async function readFollow({panorama, follow, rec, startWorker, onProgress = () => {}, signal}) {
  const of = rec.looks.length, looks = new Array(of).fill(null), lanes = [], workers = [], videos = [], worth = worthReading(rec.looks);
  let done = 0, matched = 0, over = false, stop, begun = 0;
  const stopped = new Promise((_, reject) => { stop = reject; });
  stopped.catch(() => {});
  const cancel = () => stop(new DOMException('Stopped', 'AbortError'));
  signal?.addEventListener('abort', cancel);
  if (signal?.aborted) cancel();
  const open = async (file, name) => {
    const made = await openVideo(file, name);
    if (over) { made.close(); throw Error('stopped'); }
    videos.push(made);
    return made;
  };
  const lane = async k => {
    const worker = await startWorker();
    if (!worker) throw Error('this browser can\'t read it beside the page');
    if (over) return worker.terminate();
    workers.push(worker);
    const ask = asking(worker);
    const [pano, seen] = await Promise.all([open(panorama, 'panorama'), open(follow, 'follow video')]);
    if (rec.looks.at(-1).t > seen.video.duration) throw Error('the follow video is shorter than this recording: is it the same game?');
    await ask({fit: rec.fit});
    begun ||= performance.now();
    for (let l = Math.floor(k * of / LANES); l < Math.floor((k + 1) * of / LANES) && !over; l++) {
      const {t, people} = rec.looks[l];
      const pictures = await Promise.all([pano.at(t), seen.at(t + 1e-3)]);
      const answer = await ask({id: l, pano: pictures[0], seen: pictures[1],
        people: people.map((p, i) => ({x: p.x, y: p.y, ours: worth[l][i]}))}, pictures);
      if (over) return;
      looks[l] = answer.people;
      done++;
      if (answer.match >= GOOD) matched++;
      if (done >= Math.min(TRIED, of) && !matched) throw Error('the follow video doesn\'t line up with the panorama: is it the same game?');
      onProgress(done, of, {secondsLeft: done < 10 ? null : (performance.now() - begun) / 1000 / done * (of - done)});
    }
  };
  try {
    for (let k = 0; k < LANES; k++) lanes.push(lane(k));
    await Promise.race([Promise.all(lanes), stopped]);
    return {looks, matched, of};
  } finally {
    over = true;
    for (const one of lanes) one.catch(() => {});
    signal?.removeEventListener('abort', cancel);
    for (const worker of workers) worker.terminate();
    for (const video of videos) video.close();
  }
}
