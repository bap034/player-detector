// Pull suggestions from camera motion: pure functions, no DOM.
//
// Measured on a Veo game (1080p, 13:46, 5 hand-marked pulls): an auto-following camera swings hard
// sideways to follow a pull's long flight, starting 2-7 s after the throw. Between points and during
// most play the camera holds nearly still. So a sustained horizontal pan burst is a strong pull cue;
// all 5 marked pulls had one. Long hucks during play also pan, which is why these are SUGGESTIONS for a
// person to confirm, never marks.
//
// Pan is measured on the top half of small grayscale thumbnails (sky, trees, tents: background that
// only moves when the camera moves) as the horizontal shift that best aligns column brightness
// profiles of consecutive frames.

export const THUMB_WIDTH = 96;
export const THUMB_HEIGHT = 54;

export const DEFAULTS = Object.freeze({
  startThreshold: 8,     // px/s of thumbnail pan that starts a burst
  continueThreshold: 3,  // px/s that keeps it going
  minTotal: 40,          // summed px/s over the burst: a pull pans far
  minPeak: 12,           // px/s: every measured pull peaked at 15+; slow re-framing drifts peak near 8
  mergeWithin: 20,       // s: a burst this soon after a kept one is the same play (camera re-framing)
  leadSeconds: 3,        // s: the throw comes this long before the pan starts
});

/** Luma of RGBA pixels as 0-255 bytes. */
export function toGray(rgba, pixels) {
  const gray = new Uint8Array(pixels);
  for (let i = 0; i < pixels; i++) {
    gray[i] = (rgba[4 * i] * 77 + rgba[4 * i + 1] * 150 + rgba[4 * i + 2] * 29) >> 8;
  }
  return gray;
}

/** Mean brightness of each column over the top fraction of the image. */
export function columnProfile(gray, width, height, topFraction = 0.5) {
  const rows = Math.max(1, Math.round(height * topFraction));
  const profile = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = 0; y < rows; y++) sum += gray[y * width + x];
    profile[x] = sum / rows;
  }
  return profile;
}

/** The shift s (|s| <= maxShift) minimising mean |a[x] - b[x + s]| over the inner columns. */
export function horizontalShift(a, b, maxShift = 10, margin = 12) {
  let best = 0;
  let bestError = Infinity;
  for (let shift = -maxShift; shift <= maxShift; shift++) {
    let error = 0;
    let count = 0;
    for (let x = margin; x < a.length - margin; x++) {
      const other = x + shift;
      if (other < 0 || other >= b.length) continue;
      error += Math.abs(a[x] - b[other]);
      count++;
    }
    error /= count;
    if (error < bestError - 1e-9) {
      bestError = error;
      best = shift;
    }
  }
  return best;
}

/**
 * Accumulates per-second camera pan from frames as they arrive, keeping only the previous frame,
 * so a full game never holds more than two thumbnails.
 */
export const MAX_GAP_SECONDS = 1;   // frames further apart than this cannot measure a pan reliably
const FASTEST_PAN = 45;              // thumbnail px/s: the fastest pull pan measured was about 31
const MAX_SHIFT_LIMIT = 30;          // px: keeps the compared span wide enough to align on

export function createPanAccumulator({width = THUMB_WIDTH, height = THUMB_HEIGHT} = {}) {
  const sums = [];
  const counts = [];
  let previous = null;
  let measured = 0;
  let skipped = 0;
  return {
    /** gray: Uint8Array of width*height; time: the frame's media time in seconds. */
    add(gray, time) {
      const profile = columnProfile(gray, width, height);
      if (previous) {
        const dt = time - previous.time;
        // Skip gaps (seeks, frames delivered too sparsely) and repeats; neither measures motion.
        if (dt > 0 && dt <= MAX_GAP_SECONDS) {
          // Search far enough for a fast pan over this gap (dense frames keep the usual +-10 px).
          const maxShift = Math.min(MAX_SHIFT_LIMIT, Math.max(10, Math.ceil(FASTEST_PAN * dt)));
          const speed = Math.abs(horizontalShift(previous.profile, profile, maxShift)) / dt;
          const second = Math.floor(time);
          sums[second] = (sums[second] ?? 0) + speed;
          counts[second] = (counts[second] ?? 0) + 1;
          measured++;
        } else {
          skipped++;
        }
      }
      previous = {profile, time};
    },
    /** How much of the video was actually measured: coverage is the share of seconds with data. */
    stats(durationSeconds = sums.length) {
      const seconds = Math.max(1, Math.ceil(durationSeconds));
      let covered = 0;
      for (let second = 0; second < seconds; second++) if (counts[second]) covered++;
      return {measured, skipped, coverage: Math.round((covered / seconds) * 1000) / 1000};
    },
    /** Stretches with nothing measured, as [start, end) whole seconds: where to go back over. */
    holes(durationSeconds = sums.length) {
      const seconds = Math.max(1, Math.ceil(durationSeconds));
      const found = [];
      let start = null;
      for (let second = 0; second <= seconds; second++) {
        const empty = second < seconds && !counts[second];
        if (empty && start === null) start = second;
        if (!empty && start !== null) {
          found.push([start, second]);
          start = null;
        }
      }
      return found;
    },
    /** Mean pan in thumbnail px/s for each whole second; 0 where nothing was measured. */
    series(durationSeconds = sums.length) {
      const length = Math.max(Math.ceil(durationSeconds), sums.length);
      return Array.from({length}, (_, second) =>
        counts[second] ? Math.round((sums[second] / counts[second]) * 10) / 10 : 0);
    },
  };
}

/** Runs of pan: start above startThreshold, continue while above continueThreshold. */
export function findBursts(pan, {startThreshold, continueThreshold} = DEFAULTS) {
  const bursts = [];
  let second = 0;
  while (second < pan.length) {
    if (pan[second] < startThreshold) {
      second++;
      continue;
    }
    let end = second;
    while (end + 1 < pan.length && pan[end + 1] >= continueThreshold) end++;
    let peak = 0;
    let total = 0;
    for (let index = second; index <= end; index++) {
      peak = Math.max(peak, pan[index]);
      total += pan[index];
    }
    bursts.push({start: second, end, peak, total: Math.round(total)});
    second = end + 1;
  }
  return bursts;
}

/**
 * Where a point probably ended, from camera motion: a little after the camera last moved before the
 * next pull. Measured on the Veo game's 5 hand-marked points (decode and 16x playback scans), the goal
 * came 2-29 s after the last motion (the camera often holds still through the end of play, and stretches of a
 * minute mid-point, so "the camera went still" alone is not the end: the LAST motion is). Motion in
 * the few seconds before the next pull is the camera setting up for it, so it is left out.
 * Returns a time in [start_s, next_s]; next_s when nothing moved.
 */
export const END_DEFAULTS = Object.freeze({
  motionThreshold: 4,    // px/s of pan for two seconds running counts as following play...
  strongMotion: 6,       // ...or this much for one (a lone weaker second is a twitch, not play)
  quietBeforePull: 10,   // s: motion this close to the next pull is the camera setting up for it
  margin: 35,            // s after the last motion: covers the slowest goal measured (29 s) with room
});

export function estimateEnd(pan, start_s, next_s, options = {}) {
  // Dismissed suggestions (`through`) are pan bursts a person said are not pulls: a long throw, or a
  // pull they don't want. Play runs through one only if the camera was still following play shortly
  // before it; after a long still stretch it is dead time between points, so the point ended there.
  const {through = [], ...rest} = options;
  for (const burst of through.filter(t => t > start_s && t < next_s).sort((a, b) => a - b)) {
    const end = estimateEnd(pan, start_s, burst, rest);
    if (end < burst) return end;
  }
  const {motionThreshold, strongMotion, quietBeforePull, margin} = {...END_DEFAULTS, ...rest};
  const last = Math.min(pan.length, Math.floor(next_s - quietBeforePull));
  const moving = second => pan[second] >= strongMotion || (pan[second] >= motionThreshold &&
    ((pan[second - 1] ?? 0) >= motionThreshold || (pan[second + 1] ?? 0) >= motionThreshold));
  for (let second = last - 1; second >= Math.floor(start_s); second--) {
    if (moving(second)) return Math.min(next_s, Math.max(start_s, second + 1 + margin));
  }
  return next_s;
}

/**
 * Pull suggestions, in time order: {time_s, strength, burst}. strength is the burst's total pan
 * relative to minTotal (1 = just qualifies), for sorting and display.
 */
export function suggestPulls(pan, options = {}) {
  const settings = {...DEFAULTS, ...options};
  const suggestions = [];
  for (const burst of findBursts(pan, settings)) {
    if (burst.total < settings.minTotal || burst.peak < settings.minPeak) continue;
    const last = suggestions.at(-1);
    if (last && burst.start - last.burst.end <= settings.mergeWithin) continue;
    suggestions.push({
      time_s: Math.max(0, burst.start - settings.leadSeconds),
      strength: Math.round((burst.total / settings.minTotal) * 10) / 10,
      burst,
    });
  }
  return suggestions;
}
