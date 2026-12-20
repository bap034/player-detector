import test from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../src/field_calibration.js';
import * as D from '../src/detection.js';
import * as P from '../src/line_placement.js';

// the made-up camera from the calibration tests: 6 yd up, 7 yd off the near sideline at midfield
const CAMERA = {lens: F.DEFAULT_LENS, field: F.DEFAULT_FIELD, rotation: null, centre: [55, -7, 6]};
{
  const m = (a, b) => a.map(r => [0, 1, 2].map(c => r[0] * b[0][c] + r[1] * b[1][c] + r[2] * b[2][c]));
  CAMERA.rotation = m(m(F.rotation([0, 0, 0.03]), F.rotation([-0.2, 0, 0])), [[1, 0, 0], [0, 0, 1], [0, -1, 0]]);
}
const SIZE = F.DEFAULT_FIELD;

/** The box a standing player at (x, y) yards makes in the half `lens` sees them in. */
function boxAt(x, y, lens = null) {
  const views = F.fieldToPixels(CAMERA, {x, y});
  const feet = lens === null ? F.fieldToPixel(CAMERA, {x, y}) : views.find(v => v.lens === lens);
  const which = lens ?? (feet.v >= 1024 ? 1 : 0);
  const head = F.fieldToPixels(CAMERA, {x, y, z: P.PERSON_YARDS}).find(v => v.lens === which);
  const h = Math.hypot(head.u - feet.u, head.v - feet.v);
  return {x: feet.u - h * 0.2, y: feet.v - h, w: h * 0.4, h, score: 0.9};
}

test('tiles cover an area, overlapping, and stay inside the frame', () => {
  const tiles = D.tilesOver({x: 100, y: 1100, w: 1800, h: 500}, 640, {x: 0, y: 1024, w: 2048, h: 1024});
  assert.equal(tiles.length, 4);
  assert.equal(tiles[0].x, 100);
  assert.equal(tiles.at(-1).x + 640, 1900);
  for (const t of tiles) assert.ok(t.y >= 1024 && t.y + t.h <= 2048, JSON.stringify(t));
  for (let i = 1; i < tiles.length; i++) assert.ok(tiles[i - 1].x + 640 - tiles[i].x >= 128, 'overlap');
  // an area shorter than a tile gets one row of tiles, centred on it
  assert.ok(tiles.every(t => t.y === 1030), JSON.stringify(tiles.map(t => t.y)));
});

test('raw model output decodes to frame boxes, and overlapping ones are suppressed', () => {
  const size = 64, width = 85;
  const rows = [8, 16, 32].reduce((sum, stride) => sum + (size / stride) ** 2, 0);
  const values = new Float32Array(rows * width);
  // stride 8, cell (2, 3): a person centred at (2.5·8, 3.5·8) = (20, 28), 16 × 32
  const o = (3 * 8 + 2) * width;
  values.set([0.5, 0.5, Math.log(2), Math.log(4), 0.9, 0.9], o);
  const boxes = D.decodeOutput(values, width, size, {x: 1000, y: 500}, 0.5);
  assert.equal(boxes.length, 1);
  assert.deepEqual(boxes.map(b => [b.x, b.y, b.w, b.h].map(Math.round)), [[1024, 524, 32, 64]]);
  const kept = D.suppress([{x: 0, y: 0, w: 10, h: 20, score: 0.9}, {x: 1, y: 0, w: 10, h: 20, score: 0.8},
    {x: 2, y: 2, w: 5, h: 8, score: 0.7}, {x: 50, y: 0, w: 10, h: 20, score: 0.6}]);
  assert.deepEqual(kept.map(b => b.score), [0.9, 0.6]);
});

test('the search areas hold the field in each half', () => {
  const areas = P.searchAreas(CAMERA, SIZE);
  assert.equal(areas.length, 2);
  for (const [x, y] of [[0, 0], [20, 40], [55, 40], [55, 0], [90, 0], [110, 40]]) {
    for (const seen of F.fieldToPixels(CAMERA, {x, y})) {
      const a = areas.find(area => area.lens === seen.lens);
      assert.ok(seen.u >= a.x && seen.u <= a.x + a.w && seen.v >= a.y && seen.v <= a.y + a.h, `${x},${y} in lens ${seen.lens}`);
    }
  }
  assert.ok(areas[0].y + areas[0].h <= 1024 && areas[1].y >= 1024);
});

test('people on the field are placed in yards; the crowd and partial boxes are not', () => {
  const player = boxAt(30, 12), far = boxAt(100, 35);
  const fan = boxAt(30, -5);                                    // behind the near sideline
  const part = {...boxAt(70, 20), h: boxAt(70, 20).h * 0.3};   // a head and shoulders
  part.y += boxAt(70, 20).h * 0.7;
  // someone under the camera, cut off by the bottom of the top half
  const under = {x: 900, y: 900, w: 120, h: 124, score: 0.9};
  const people = P.onField([player, far, fan, part, under], CAMERA, SIZE);
  assert.equal(people.length, 2);
  assert.ok(Math.hypot(people.find(p => p.lens === 0).x - 30, people.find(p => p.lens === 0).y - 12) < 0.01);
  assert.ok(Math.hypot(people.find(p => p.lens === 1).x - 100, people.find(p => p.lens === 1).y - 35) < 0.01);
});

test('someone at midfield seen by both lenses counts once', () => {
  const views = F.fieldToPixels(CAMERA, {x: 55, y: 30});
  assert.equal(views.length, 2, 'both lenses see midfield');
  const people = P.onField([boxAt(55, 30, 0), boxAt(55, 30, 1), boxAt(57.5, 30, 1)], CAMERA, SIZE);
  assert.equal(people.length, 2);
});

test('teams split along their colours even when the white team is in shade', () => {
  const white = '#ffffff', navy = '#112454';
  const shadedWhite = [[38, -2, -18], [42, -1, -15], [34, -3, -20], [60, 0, -8]];
  const navies = [[16, 6, -28], [20, 4, -24], [14, 7, -30]];
  const official = [[62, 38, 55]];
  const result = P.splitTeams([...shadedWhite, ...navies, ...official], white, navy);
  assert.deepEqual(result.map(r => r.team), ['us', 'us', 'us', 'us', 'them', 'them', 'them', 'other']);
  // the other way round
  assert.deepEqual(P.splitTeams([...shadedWhite, ...navies], navy, white).map(r => r.team),
    ['them', 'them', 'them', 'them', 'us', 'us', 'us']);
});

test('a click picks the smallest box that holds it', () => {
  const people = [{box: {x: 0, y: 0, w: 40, h: 80}}, {box: {x: 10, y: 10, w: 10, h: 20}}];
  assert.equal(P.personAt(people, 15, 15), people[1]);
  assert.equal(P.personAt(people, 35, 70), people[0]);
  assert.equal(P.personAt(people, 100, 100), null);
});

test('a player is expected where they were, carried on at their speed', () => {
  assert.equal(P.predict([{t: 1, x: 0, y: 0}], 5), null);   // too long ago
  assert.deepEqual(P.predict([{t: 1, x: 10, y: 5}], 2), {x: 10, y: 5, dt: 1});
  // running 4 yd/s along the field: expected 4 yd on
  assert.deepEqual(P.predict([{t: 1, x: 10, y: 5}, {t: 2, x: 14, y: 5}], 3), {x: 18, y: 5, dt: 1});
  // stepping back in time carries them backwards
  assert.deepEqual(P.predict([{t: 2, x: 14, y: 5}, {t: 3, x: 18, y: 5}], 1), {x: 10, y: 5, dt: 1});
  // the speed is capped
  const fast = P.predict([{t: 1, x: 0, y: 0}, {t: 2, x: 30, y: 0}], 3);
  assert.equal(fast.x, 40);
});

test('players follow the nearest people as a whole, not one by one', () => {
  const person = (x, y, team = 'us') => ({x, y, team});
  // a greedy match would give A the person at 11 (nearest to A) and leave B with someone 4 yd off;
  // the whole matching gives A 9.5 and B 11, 0.5 + 0.5 yd in all
  const wanted = [{id: 'A', x: 10, y: 0, dt: 0}, {id: 'B', x: 11.5, y: 0, dt: 0}];
  const people = [person(11, 0), person(9.5, 0), person(15, 0)];
  assert.deepEqual(P.follow(wanted, people, {slack: 1.5}), [{id: 'A', index: 1}, {id: 'B', index: 0}]);
  // never onto the other team; nobody near enough leaves the player out
  assert.deepEqual(P.follow([{id: 'A', x: 0, y: 0, dt: 0}], [person(0.5, 0, 'them'), person(20, 0)]), []);
  // someone not in our colour only when nobody in it is near
  assert.deepEqual(P.follow([{id: 'A', x: 0, y: 0, dt: 0.1}], [person(0.5, 0, 'other'), person(1.5, 0)]), [{id: 'A', index: 1}]);
  assert.deepEqual(P.assign([[4, 1, 3], [2, 0, 5], [3, 2, 2]]), [1, 0, 2]);
});

test('the tracker follows a running player through a missed look, and says when one is lost', () => {
  const person = (x, y, {team = 'us', score = 0.9} = {}) => ({x, y, team, box: {score}});
  const tracker = P.createTracker([{id: 'A', x: 10, y: 20, t: 0, vx: 6, vy: 0}, {id: 'B', x: 50, y: 10, t: 0}]);
  // A runs 6 yd/s; at 0.5 s the finder misses A, and A is carried on along their path
  let r = P.trackStep(tracker, 0.25, [person(11.5, 20), person(50, 10)]);
  assert.deepEqual([...r.placed.keys()].sort(), ['A', 'B']);
  r = P.trackStep(tracker, 0.5, [person(50, 10)]);
  assert.equal(r.placed.has('A'), false);
  assert.deepEqual(r.lost, []);
  r = P.trackStep(tracker, 0.75, [person(14.6, 20.3), person(50, 10)]);
  assert.equal(r.placed.get('A').index, 0);
  // B goes unseen: lost once, after 2 s
  const lostAt = [];
  for (let t = 1; t <= 3.5; t += 0.25) {
    r = P.trackStep(tracker, t, [person(14.6 + 6 * (t - 0.75), 20)]);
    if (r.lost.length) lostAt.push([t, ...r.lost]);
  }
  assert.deepEqual(lostAt, [[2.75, 'B']]);
});

test('the tracker tries less sure boxes, shares a box between players together, and the other team last', () => {
  const person = (x, y, {team = 'us', score = 0.9} = {}) => ({x, y, team, box: {score}});
  // no sure box near A: a faint one, close in, will do
  let tracker = P.createTracker([{id: 'A', x: 10, y: 10, t: 0}]);
  let r = P.trackStep(tracker, 0.25, [person(10.3, 10, {score: 0.15}), person(30, 10)]);
  assert.deepEqual(r.placed.get('A'), {index: 0, faint: true, shared: false});
  // A and B side by side, one box for both
  tracker = P.createTracker([{id: 'A', x: 10, y: 10, t: 0}, {id: 'B', x: 10.8, y: 10, t: 0}]);
  r = P.trackStep(tracker, 0.25, [person(10.4, 10)]);
  assert.equal(r.placed.get('A').index, 0);
  assert.equal(r.placed.get('B').index, 0);
  assert.ok(r.placed.get('A').shared || r.placed.get('B').shared);
  // never on the other team's box (by default): carried on unseen instead
  tracker = P.createTracker([{id: 'A', x: 10, y: 10, t: 0}]);
  r = P.trackStep(tracker, 0.25, [person(10.2, 10, {team: 'them'}), person(11, 10)]);
  assert.equal(r.placed.get('A').index, 1);
  r = P.trackStep(tracker, 0.5, [person(10.9, 10, {team: 'them'})]);
  assert.equal(r.placed.has('A'), false);
  // with behindFor, briefly on the player marking them, and that isn't counted as seen
  tracker = P.createTracker([{id: 'A', x: 10, y: 10, t: 0}], {behindFor: 1});
  P.trackStep(tracker, 0.25, [person(10.5, 10)]);
  r = P.trackStep(tracker, 0.5, [person(10.9, 10, {team: 'them'})]);
  assert.equal(r.placed.get('A').behind, true);
  assert.equal(tracker.tracks.get('A').seen, 0.25);
  for (const t of [0.75, 1, 1.25, 1.5]) r = P.trackStep(tracker, t, [person(10.9, 10, {team: 'them'})]);
  assert.equal(r.placed.has('A'), false);   // a second on: no longer
});

test('the team split is learned over the point: a look of mostly one team, or in shade, is read the same', () => {
  const white = [92, 0, 0], shadeWhite = [60, 1, -6], navy = [18, 6, -28];
  const split = P.createTeamSplit('#f4f4f4', '#112454', {size: F.DEFAULT_FIELD});
  const person = (lab, x = 50) => ({lab, lens: 0, x, y: 20, box: {score: 0.9}});
  // a few looks of both teams, in sun and in shade
  for (let k = 0; k < 8; k++) split.teams([person(white), person(shadeWhite), person(white), person(navy), person(navy), person(navy)]);
  // then a look of only white jerseys in shade: still ours (a look on its own would split them in two)
  const alone = split.teams([person(shadeWhite), person([66, 1, -5]), person([56, 1, -7]), person(shadeWhite)]);
  assert.deepEqual(alone, ['us', 'us', 'us', 'us']);
  assert.deepEqual(split.teams([person(navy)]), ['them']);
});

test('the tracker says when two players close together could as well have swapped, once in a while', () => {
  const person = (x, y) => ({x, y, team: 'us', box: {score: 0.9}});
  const tracker = P.createTracker([{id: 'A', x: 10, y: 10, t: 0}, {id: 'B', x: 11, y: 10, t: 0}]);
  let r = P.trackStep(tracker, 0.25, [person(10.45, 10), person(10.55, 10)]);
  assert.deepEqual(r.pairs, [['A', 'B']]);
  r = P.trackStep(tracker, 0.5, [person(10.45, 10), person(10.55, 10)]);
  assert.deepEqual(r.pairs, []);   // asked about a moment ago
  // apart and each on their own: no doubt
  const apart = P.createTracker([{id: 'A', x: 10, y: 10, t: 0}, {id: 'B', x: 30, y: 10, t: 0}]);
  assert.deepEqual(P.trackStep(apart, 0.25, [person(10.2, 10), person(29.8, 10)]).pairs, []);
});

test('the tracker can run backwards in time, and players placed by hand restart from there', () => {
  const person = (x, y) => ({x, y, team: 'us', box: {score: 0.9}});
  const tracker = P.createTracker([{id: 'A', x: 20, y: 10, t: 5, vx: 4, vy: 0}]);
  // going back, A was further back along the field
  const r = P.trackStep(tracker, 4.75, [person(19, 10), person(21, 10)]);
  assert.equal(r.placed.get('A').index, 0);
  P.placeTrack(tracker, {id: 'A', x: 40, y: 5, t: 4.75}, {x: 39, y: 5, t: 4.25});
  const track = tracker.tracks.get('A');
  assert.deepEqual([track.x, track.vx, track.seen], [40, 2, 4.75]);
  P.dropTrack(tracker, 'A');
  assert.equal(tracker.tracks.size, 0);
});

test('the tracker never sends a player further than anyone could run, even to someone near the camera', () => {
  // a player on the far side; the only box near them in the picture is someone on the near sideline,
  // who is tall there, and a few yards away a teammate who is reachable
  const people = P.onField([boxAt(60, -1.5), boxAt(61, 36)], CAMERA, SIZE).map(p => ({...p, team: 'us'}));
  assert.equal(people.length, 2);
  let tracker = P.createTracker([{id: 'A', x: 60, y: 37, t: 0}], {fit: CAMERA});
  let r = P.trackStep(tracker, 0.25, people);
  assert.equal(people[r.placed.get('A').index].y, people[1].y);
  // with the teammate gone, nobody: A is carried on rather than sent to the sideline
  tracker = P.createTracker([{id: 'A', x: 60, y: 37, t: 0}], {fit: CAMERA});
  for (let t = 0.25; t <= 3; t += 0.25) {
    r = P.trackStep(tracker, t, [people[0]]);
    assert.equal(r.placed.has('A'), false, `at ${t}`);
  }
  // and in yards: 12 yd away a quarter of a second after being seen is too far
  tracker = P.createTracker([{id: 'A', x: 10, y: 10, t: 0}], {maxReach: 20, slack: 20});
  r = P.trackStep(tracker, 0.25, [{x: 22, y: 10, team: 'us', box: {score: 0.9}}]);
  assert.equal(r.placed.has('A'), false);
});

test('a placed player moves smoothly between the moments they were placed at', () => {
  const frames = [
    {time_s: 10, players: [{player_id: 'a', u: 100, v: 1500}, {player_id: 'b', u: 50, v: 50}]},
    {time_s: 11, players: [{player_id: 'a', u: 120, v: 1510, guess: true}]},
    {time_s: 15, players: [{player_id: 'a', u: 300, v: 1600}]},
  ];
  const at = (t, id) => P.playersAt(frames, t).find(player => player.player_id === id);
  assert.deepEqual(at(10.5, 'a'), {player_id: 'a', u: 110, v: 1505, guess: true});
  // b was only placed at 10: held for a moment, then gone
  assert.deepEqual(at(10.5, 'b'), {player_id: 'b', u: 50, v: 50, guess: false});
  assert.equal(at(11, 'b'), undefined);
  // 4 s between 11 and 15 is too long to draw a straight line: held near each moment, nothing between
  assert.equal(at(11.4, 'a').u, 120);
  assert.equal(at(13, 'a'), undefined);
  assert.equal(at(14.6, 'a').u, 300);
  assert.deepEqual(P.playersAt(frames, 9), []);
  assert.deepEqual(P.playersAt(frames, 16), []);
  assert.deepEqual(P.playersAt([], 1), []);
});

test('edge: nobody further past the field lines than edge is matched', () => {
  const fit = {...CAMERA};
  const track = P.createTracker([{id: 'A', x: 50, y: 0, t: 0}], {fit, edge: 1});
  const off = {x: 50, y: -1.2, team: 'us', box: {score: 0.9}};
  assert.equal(P.trackStep(track, 0.25, [off]).placed.has('A'), false);
  const wide = P.createTracker([{id: 'A', x: 50, y: 0, t: 0}], {fit, edge: 3});
  assert.equal(P.trackStep(wide, 0.25, [off]).placed.has('A'), true);
});

test('a jersey is read over the last few looks: a moment in the sun doesn\'t change a player\'s team', () => {
  const white = [80, 0, -5], navy = [18, 6, -28], sunlitNavy = [64, 2, -12];
  const split = P.createTeamSplit('#f4f4f4', '#112454', {size: F.DEFAULT_FIELD});
  const person = (lab, x) => ({lab, lens: 0, x, y: 20, box: {score: 0.9}});
  // whites and navies about the field, long enough to learn the line
  let t = 0;
  for (; t < 3; t += 0.25) split.teams([person(white, 30), person(white, 40), person(white, 50), person(navy, 60), person(navy, 70), person(navy, 80)], t);
  // the navy at 60 steps into the sun for one look: still theirs
  const sunny = split.teams([person(white, 30), person(white, 40), person(white, 50), person(sunlitNavy, 60.3), person(navy, 70), person(navy, 80)], t);
  assert.equal(sunny[3], 'them');
  // the same colour, with nobody there a moment ago, is ours
  const fresh = P.createTeamSplit('#f4f4f4', '#112454', {size: F.DEFAULT_FIELD});
  for (let u = 0; u < 3; u += 0.25) fresh.teams([person(white, 30), person(white, 40), person(white, 50), person(navy, 60), person(navy, 70), person(navy, 80)], u);
  assert.equal(fresh.teams([person(sunlitNavy, 95)], 3)[0], 'us');
});

test('two who shared one box and then have one each are asked about: which went which way is a guess', () => {
  const person = (x, y, score = 0.9) => ({x, y, team: 'us', box: {score}});
  const run = askOnSplit => {
    const tracker = P.createTracker([{id: 'A', x: 10, y: 10, t: 0}, {id: 'B', x: 10.5, y: 10, t: 0}], {askOnSplit});
    const together = P.trackStep(tracker, 0.25, [person(10.2, 10)]);
    assert.equal(together.placed.get('B').shared, true);
    assert.deepEqual(together.pairs, []);
    // the box splits; one half is only a faint box, which the plain who's-who check leaves alone
    return P.trackStep(tracker, 0.5, [person(10.2, 10), person(11.2, 10, 0.2)]).pairs;
  };
  assert.deepEqual(run(1), [['A', 'B']]);
  assert.deepEqual(run(0), []);
});

test('once the user puts a player right, a new doubt about them is asked straight away', () => {
  const person = (x, y) => ({x, y, team: 'us', box: {score: 0.9}});
  const tracker = P.createTracker([{id: 'A', x: 10, y: 10, t: 0}, {id: 'B', x: 11, y: 10, t: 0}]);
  assert.deepEqual(P.trackStep(tracker, 0.25, [person(10.45, 10), person(10.55, 10)]).pairs, [['A', 'B']]);
  assert.deepEqual(P.trackStep(tracker, 0.5, [person(10.45, 10), person(10.55, 10)]).pairs, []);
  P.answered(tracker.asked, 'A');
  assert.deepEqual(P.trackStep(tracker, 0.75, [person(10.45, 10), person(10.55, 10)]).pairs, [['A', 'B']]);
});
