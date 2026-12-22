// The tracking lab's command line: runs the tracker over a recording saved from the lab (lab/index.html,
// Save recording) and prints the score, in about a second.
//
//   npm run replay -- recording.json [--log] [--score-only] [--no-fill] [--old-jerseys] [--until 97] [--set slack=2 --set maxSpeed=9]
//
// --log lists every stop, jump, player outside the field and missed mark; --score-only leaves the marks out
// of the tracking (they only score it); --no-fill leaves the time before each mark as the tracker had it;
// --old-jerseys reads the jerseys as the site does, not the lab's new way (lab/jerseys.js);
// --set tries a different setting (the names are TRACKING's in src/line_placement.js); --until stops at that many seconds into the video (where the point really ended).
import fs from 'node:fs';
import {KIND, replay, withTeams} from '../lab/replay.js';
import {upToEnd} from '../lab/point_end.js';
import {createSolver} from '../lab/solver.js';

const args = process.argv.slice(2);
const file = args.find((arg, i) => !arg.startsWith('--') && args[i - 1] !== '--set' && args[i - 1] !== '--until');
if (!file) {
  console.error('Usage: npm run replay -- recording.json [--log] [--score-only] [--no-fill] [--old-jerseys] [--until seconds] [--set name=value]');
  process.exit(1);
}
const options = {};
args.forEach((arg, i) => {
  if (arg !== '--set') return;
  const [name, value] = args[i + 1].split('=');
  options[name] = Number(value);
});
const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
if (saved.kind !== KIND) throw Error(`${file} isn't a tracking recording`);
const rec = upToEnd(saved);   // to where the point was marked as over
const until = args.indexOf('--until');
if (until >= 0) rec.looks = rec.looks.filter(look => look.t <= Number(args[until + 1]));
const teamed = withTeams(rec, {jerseys: args.includes('--old-jerseys') ? 'old' : 'new'});
const {summary, events} = replay(teamed, options, {correct: !args.includes('--score-only'), fill: !args.includes('--no-fill')});
if (args.includes('--log')) for (const event of events) console.log(event.t.toFixed(2).padStart(7), event.text);
// and the whole point worked out at once (lab/solver.js): each mark hidden in turn
if (summary.hidden) {
  const solver = createSolver(teamed);
  solver.solve(rec.frames);
  for (const score of solver.hidden(rec.frames)) summary.hidden.whole = score.right;
}
console.log(JSON.stringify(summary));
