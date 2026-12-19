// The tracking lab's command line: runs the tracker over a recording saved from the lab (lab/index.html,
// Save recording) and prints the score, in about a second.
//
//   npm run replay -- recording.json [--log] [--score-only] [--set slack=2 --set maxSpeed=9]
//
// --log lists every stop, jump, player outside the field and missed mark; --score-only leaves the marks out
// of the tracking (they only score it); --set tries a different setting (the names are TRACKING's in
// src/line_placement.js).
import fs from 'node:fs';
import {KIND, replay, withTeams} from '../lab/replay.js';

const args = process.argv.slice(2);
const file = args.find((arg, i) => !arg.startsWith('--') && args[i - 1] !== '--set');
if (!file) {
  console.error('Usage: npm run replay -- recording.json [--log] [--score-only] [--set name=value]');
  process.exit(1);
}
const options = {};
args.forEach((arg, i) => {
  if (arg !== '--set') return;
  const [name, value] = args[i + 1].split('=');
  options[name] = Number(value);
});
const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
if (rec.kind !== KIND) throw Error(`${file} isn't a tracking recording`);
const {summary, events} = replay(withTeams(rec), options, {correct: !args.includes('--score-only')});
if (args.includes('--log')) for (const event of events) console.log(event.t.toFixed(2).padStart(7), event.text);
console.log(JSON.stringify(summary));
