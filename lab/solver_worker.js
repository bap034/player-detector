// The whole point worked out beside the page (solver.js, in a module worker), so that the page never stands
// still meanwhile: a point of 90 s takes a second or two, and scoring the marks another.
//
// In: {job, rec?, frames, all} — rec only when it isn't the one from before; frames: the marks to go by; all:
// the marks to score. Out: {job, placed, carried}, then {job, score} as the scoring goes on; or {job, error}.
import {createSolver} from './solver.js';

const EVERY = 150;   // ms between scores sent

/** What to do with each message. send: posts an answer; pause: lets newer messages in (a promise). */
export function solving(send, pause = () => new Promise(done => setTimeout(done))) {
  let solver = null, newest = 0;
  return async ({job, rec, frames, all}) => {
    newest = job;
    try {
      if (rec) solver = createSolver(rec);
      await pause();
      if (job !== newest) return;   // the marks have changed again since
      const mine = solver;
      send({job, ...mine.solve(frames)});
      let sent = performance.now(), last = null;
      for (const score of mine.hidden(all)) {
        last = {...score};
        await pause();
        if (job !== newest) return;
        if (performance.now() - sent < EVERY) continue;
        sent = performance.now();
        send({job, score: last});
      }
      if (last) send({job, score: last});
    } catch (error) {
      send({job, error: error.message});
    }
  };
}

if (typeof DedicatedWorkerGlobalScope !== 'undefined') {
  const work = solving(answer => postMessage(answer));
  onmessage = ({data}) => work(data);
}
