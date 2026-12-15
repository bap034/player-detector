// Decides the playback speed during a scan from the frames the browser actually hands back. Pure: the
// scanner feeds it each frame's media time and the wall-clock time it arrived.
//
// A frame gap is how far apart, in video time, two consecutive frames are. Pan can only be measured
// between frames close together, so when gaps stay too wide the scan slows down one step and goes back
// over the stretch; when they stay comfortably narrow it speeds back up. Playback is uneven for a moment
// after any start, seek or speed change, so that moment is never judged.

export const RATES = [16, 8, 4, 2, 1];
export const TARGET_GAP_SECONDS = 0.35;   // median gap wider than this: too sparse
const WARMUP_SECONDS = 1.5;               // wall seconds ignored after a start, seek or speed change
const SPARSE_SECONDS = 2;                 // gaps must stay too wide this long before slowing down
const COMFORT_SECONDS = 5;                // gaps must stay narrow this long before speeding up
const COMFORT_MARGIN = 0.7;               // speed up only if the faster gap is predicted under 70% of target
const MAX_FAILURES = 2;                   // a speed that has been too sparse this often is not tried again
const GAP_SAMPLES = 400;                  // recent gaps kept per speed, for the summary

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * createRateController({startRate, adaptive}) →
 *   rate: the current speed
 *   restart(wall, time): call after starting playback or seeking, with the media time it starts from
 *     (speed changes do this themselves)
 *   frame(time, wall) → null, or {rate, rewindTo} when the speed should change
 *     (rewindTo: media time to seek back to, or null to carry on from here)
 *   force(rate, wall, time): set the speed and stop adjusting above it (used for a retry at 1x)
 *   summary() → {rates: [16, 8, 16], gaps: {16: 0.1, 8: 0.05}} speeds in order used, median gap at each
 */
export function createRateController({startRate = RATES[0], adaptive = true} = {}) {
  let rate = startRate;
  let ceiling = startRate;
  let settleAt = 0;          // wall time judging starts again
  let segmentStart = null;   // media time of the first frame since the last restart
  let lastTime = null;
  let window = [];           // {wall, time, gap} since settling, for the last COMFORT_SECONDS
  const failures = new Map();
  const rates = [rate];
  const gaps = new Map();

  const restart = (wall, time = null) => {
    settleAt = wall + WARMUP_SECONDS;
    segmentStart = time;
    lastTime = null;
    window = [];
  };

  const change = (next, wall, time) => {
    rate = next;
    if (rates.at(-1) !== next) rates.push(next);
    restart(wall, time);
  };

  const recordGap = gap => {
    const list = gaps.get(rate) ?? [];
    list.push(gap);
    if (list.length > GAP_SAMPLES) list.shift();
    gaps.set(rate, list);
  };

  return {
    get rate() { return rate; },
    restart,

    frame(time, wall) {
      if (segmentStart === null) segmentStart = time;
      if (lastTime === null || time <= lastTime) {
        lastTime = time;
        return null;
      }
      const gap = time - lastTime;
      lastTime = time;
      if (wall < settleAt) return null;
      recordGap(gap);
      window.push({wall, time, gap});
      while (wall - window[0].wall > COMFORT_SECONDS) window.shift();
      if (!adaptive) return null;
      const settled = wall - settleAt;

      // Too sparse, for long enough: one step slower, back over the stretch.
      const recent = window.filter(entry => wall - entry.wall <= SPARSE_SECONDS);
      if (rate > RATES.at(-1) && settled >= SPARSE_SECONDS && median(recent.map(entry => entry.gap)) > TARGET_GAP_SECONDS) {
        failures.set(rate, (failures.get(rate) ?? 0) + 1);
        // Early in a segment, the warm-up was likely just as sparse: go back to where it began.
        const rewindTo = Math.max(0, settled <= SPARSE_SECONDS + 1 ? segmentStart : recent[0].time - recent[0].gap);
        change(RATES[RATES.indexOf(rate) + 1] ?? RATES.at(-1), wall, rewindTo);
        return {rate, rewindTo};
      }

      // Comfortably dense, for long enough: one step faster, if that speed has not kept failing.
      const faster = RATES[RATES.indexOf(rate) - 1];
      if (faster && faster <= ceiling && (failures.get(faster) ?? 0) < MAX_FAILURES && settled >= COMFORT_SECONDS) {
        const predicted = median(window.map(entry => entry.gap)) * (faster / rate);
        if (predicted < TARGET_GAP_SECONDS * COMFORT_MARGIN) {
          change(faster, wall, time);
          return {rate, rewindTo: null};
        }
      }
      return null;
    },

    force(next, wall, time = null) {
      ceiling = next;
      change(next, wall, time);
    },

    summary() {
      const medians = {};
      for (const [speed, list] of gaps) medians[speed] = Math.round(median(list) * 1000) / 1000;
      return {rates: rates.slice(), gaps: medians};
    },
  };
}
