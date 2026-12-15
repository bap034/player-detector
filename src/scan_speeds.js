// What each scan speed does and costs, in words for the page. Pure functions, no DOM.

export const SPEEDS = ['auto', '16', '8', '4', '2', '1'];
const GAME_SECONDS = 90 * 60;   // a typical full game, for comparison

/** Wall-clock seconds to scan `duration` seconds of video at a fixed rate. */
export function scanSeconds(duration, rate) {
  return duration / rate;
}

function about(seconds) {
  if (seconds < 60) return `~${Math.max(1, Math.round(seconds))} s`;
  if (seconds < 3 * 3600) return `~${Math.round(seconds / 60)} min`;
  return `~${Math.round(seconds / 360) / 10} h`;
}

/** "~52 s for this video" / "~6 min for a 90-min game" */
function timeFor(rate, duration) {
  return duration ? `${about(scanSeconds(duration, rate))} for this video` : `${about(scanSeconds(GAME_SECONDS, rate))} for a 90-min game`;
}

/** A short preview under the menu for the chosen speed; the ⓘ panel has the details. */
export function speedNote(speed, duration = null) {
  if (speed === 'auto') return `Adjusts to your browser. ${capitalize(timeFor(16, duration))}, longer if it slows down.`;
  const rate = Number(speed);
  const time = capitalize(timeFor(rate, duration));
  if (rate >= 16) return `Fastest. ${time}. May miss pulls in some browsers.`;
  if (rate > 1) return `Fixed speed. ${time}.`;
  return `Normal speed. ${time}. Most thorough.`;
}

function capitalize(text) {
  return text[0].toUpperCase() + text.slice(1);
}

/** Rows for the comparison panel: speed label, time to scan a 90-min game, and the trade-off. */
export function speedTable() {
  const timeCell = rate => about(scanSeconds(GAME_SECONDS, rate));
  return [
    {label: 'Auto', time: `${timeCell(16).replace(' min', '')} to ${Math.round(GAME_SECONDS / 60)} min`,
      tradeoff: 'Adjusts to the browser: slows down and goes back over anything it missed, and speeds up again when it can. Most complete; time is less predictable.'},
    {label: '16×', time: timeCell(16),
      tradeoff: 'Fastest and predictable. Some browsers cannot keep up, so parts may go unchecked and pulls be missed.'},
    {label: '8×', time: timeCell(8), tradeoff: 'Half the speed of 16×, more frames kept. Still never adjusts.'},
    {label: '4×', time: timeCell(4), tradeoff: 'A safer fixed speed for a browser that struggles at 8× or 16×.'},
    {label: '2×', time: timeCell(2), tradeoff: 'Slow but predictable.'},
    {label: '1×', time: timeCell(1), tradeoff: 'Plays at normal speed: the most this browser can check, as long as the video.'},
  ];
}
