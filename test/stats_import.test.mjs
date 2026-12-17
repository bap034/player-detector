import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/stats_import.js';

// A made-up export in the stats website's library format: invented teams, players and ids.
const roster = (prefix, count) => Array.from({length: count}, (_, index) => ({id: `${prefix}${index + 1}`, name: `${prefix.toUpperCase()} Player ${index + 1}`, number: String(index + 1)}));
const ours = roster('u', 10);
const theirs = roster('t', 10);
const line = (people, from) => people.slice(from, from + 7).map(player => player.id);

function point({ts, starting, winner, how = 'end', from = 0, veo}) {
  const events = [{type: 'point_start', id: `s${ts}`, starting, line: line(ours, from), opponentLine: line(theirs, from),
    ...(ts !== undefined && {videoTimestamp: ts}), ...(veo !== undefined && {veoSeconds: veo})}];
  events.push({type: 'pass', side: winner, outcome: 'complete'});
  if (how === 'pass') events.push({type: 'pass', side: winner, outcome: 'goal'});
  if (how === 'unattributed') events.push({type: 'unattributed_goal', side: winner});
  if (how === 'end') events.push({type: 'point_end', winner});
  return events;
}

function library() {
  return {
    format: 'righttrousers', version: 1,
    teams: [{id: 'team-us', name: 'Home Team', players: ours, jerseys: {dark: '#DA4351', light: '#ffffff', alternate: 'pink'}}],
    games: [
      {id: 'g1', date: '2026-01-10T12:00:00', tournament: 'Winter Cup', teamId: 'team-us', opponent: 'Visitors', opponents: theirs,
        scoreboard: {us: {color: '#F4F4F4', source: 'auto'}, them: {color: 'navy', source: 'auto'}},
        events: [
          ...point({ts: '0:00', starting: 'D', winner: 'them', how: 'pass'}),
          ...point({ts: '2:39', starting: 'O', winner: 'us', how: 'end', from: 2}),
          ...point({ts: '6:26', starting: 'D', winner: 'them', how: 'unattributed', from: 3}),
          {type: 'substitution', side: 'us', inId: 'u10', outId: 'u4'},
          ...point({ts: '8:02.50', starting: 'O', winner: 'us', from: 1}),
          ...point({ts: '11:23', starting: 'D', winner: 'us'}),
        ]},
      {id: 'g2', date: '2026-01-11T12:00:00', teamId: 'team-us', opponent: 'Others', opponents: theirs,
        videoTimestamps: '1:00\n9:00\n15:00',
        events: [...point({starting: 'O', winner: 'us'}), ...point({starting: 'D', winner: 'us'}), ...point({starting: 'D', winner: 'them'})]},
      {id: 'g3', date: '2026-01-09T12:00:00', teamId: 'team-us', opponent: 'Untimed', opponents: theirs,
        events: [...point({starting: 'O', winner: 'us'}), ...point({starting: 'D', winner: 'them'})]},
    ],
  };
}

test('reads the library export into plain games and points', () => {
  const stats = S.readStats(library());
  const game = S.findGame(stats, 'g1');
  assert.equal(game.us, 'Home Team');
  assert.equal(game.opponent, 'Visitors');
  assert.equal(game.timeSource, 'videoTimestamp');
  assert.deepEqual(game.points.map(p => p.stats_s), [0, 159, 386, 482.5, 683]);
  assert.deepEqual(game.points.map(p => p.starting), ['D', 'O', 'D', 'O', 'D']);
  // Goals by pass, by point_end and unattributed all count; score is before each point.
  assert.deepEqual(game.points.map(p => p.scoredBy), ['them', 'us', 'them', 'us', 'us']);
  assert.deepEqual(game.points.map(p => `${p.score.us}-${p.score.them}`), ['0-0', '0-1', '1-1', '1-2', '2-2']);
  assert.deepEqual(S.finalScore(game), {us: 3, them: 2});
  assert.deepEqual(game.points[1].line.map(p => p.name)[0], 'U Player 3');
  assert.equal(game.points[1].opponentLine.length, 7);
  assert.deepEqual(game.points[2].substitutions.map(sub => [sub.side, sub.in.name, sub.out.name]), [['us', 'U Player 10', 'U Player 4']]);
});

test('falls back to the game-level timestamp list, and to no times', () => {
  const stats = S.readStats(library());
  assert.deepEqual(S.findGame(stats, 'g2').points.map(p => p.stats_s), [60, 540, 900]);
  assert.equal(S.findGame(stats, 'g3').timeSource, null);
  assert.deepEqual(S.findGame(stats, 'g3').points.map(p => p.stats_s), [null, null]);
});

test('refuses files it cannot read', () => {
  assert.throws(() => S.readStats({format: 'player-detector/points'}), /Not a stats export/);
  assert.throws(() => S.readStats({format: 'righttrousers', version: 2, games: []}), /version 2/);
  assert.throws(() => S.findGame(S.readStats(library()), 'nope'), /No game/);
});

test('lists games newest first and describes them', () => {
  const games = S.listGames(S.readStats(library()));
  assert.deepEqual(games.map(game => game.id), ['g2', 'g1', 'g3']);
  assert.equal(S.describeGame(games[1]), '2026-01-10 · Winter Cup · Home Team vs Visitors · 3–2');
});

test('parses stats times', () => {
  assert.equal(S.parseStatsTime('6:26'), 386);
  assert.equal(S.parseStatsTime('33:51.85'), 2031.85);
  assert.equal(S.parseStatsTime('1:02:03'), 3723);
  for (const bad of ['', '6', 'abc', null, undefined, 42]) assert.equal(S.parseStatsTime(bad), null);
});

test('pairs marked points with stats points, finding the clock offset', () => {
  const game = S.findGame(S.readStats(library()), 'g1');
  // The marks from a test clip: hand-typed stats times are a few seconds off.
  const pairing = S.pairPoints([1.99, 150.99, 383.5, 481.03, 684.06], game.points);
  assert.equal(pairing.byOrder, false);
  assert.deepEqual(pairing.pairs, [0, 1, 2, 3, 4].map(index => ({marked: index, stats: index})));
  assert.ok(Math.abs(pairing.offset_s) < 5);
  assert.deepEqual(pairing.unmatchedMarked, []);
  assert.deepEqual(pairing.unmatchedStats, []);
});

test('a missed or extra point does not shift the rest; a clip on another clock still pairs', () => {
  const game = S.findGame(S.readStats(library()), 'g1');
  // Point 3 not marked, an extra mark at 300, and the clip starts 100 s into the stats clock.
  const shifted = [0, 159, 300, 482.5, 683].map(t => t - 100).filter(t => t >= -100);
  const pairing = S.pairPoints(shifted.map(t => t + 0.5), game.points);
  assert.equal(pairing.offset_s, -99.5);
  assert.deepEqual(pairing.pairs, [{marked: 0, stats: 0}, {marked: 1, stats: 1}, {marked: 3, stats: 3}, {marked: 4, stats: 4}]);
  assert.deepEqual(pairing.unmatchedMarked, [2]);
  assert.deepEqual(pairing.unmatchedStats, [2]);
});

test('without stats times, pairs in order and says so', () => {
  const game = S.findGame(S.readStats(library()), 'g3');
  const pairing = S.pairPoints([50, 10, 90], game.points);
  assert.equal(pairing.byOrder, true);
  assert.equal(pairing.offset_s, null);
  assert.deepEqual(pairing.pairs, [{marked: 0, stats: 0}, {marked: 1, stats: 1}]);
  assert.deepEqual(pairing.unmatchedMarked, [2]);
});

test('suggests the game whose point times fit the marks', () => {
  const stats = S.readStats(library());
  assert.equal(S.suggestGame(stats, [1.99, 150.99, 383.5, 481.03, 684.06]), 'g1');
  assert.equal(S.suggestGame(stats, [61, 541, 899]), 'g2');
  assert.equal(S.suggestGame(stats, [5, 2000, 4000]), null);
  assert.equal(S.suggestGame(stats, []), null);
});

test('labels a point for the list and the export', () => {
  const point = S.findGame(S.readStats(library()), 'g1').points[2];
  const label = S.pointLabel(point);
  assert.equal(label.stats_point, 3);
  assert.equal(label.starting, 'D');
  assert.equal(label.score_before, '1-1');
  assert.equal(label.scored_by, 'them');
  assert.equal(label.line.length, 7);
  assert.equal(label.line_numbers[0], '4');
  assert.deepEqual(label.substitutions, [{side: 'us', in: 'U Player 10', out: 'U Player 4'}]);
  assert.equal(S.describeLine(point.line.slice(0, 2)), 'U Player 4 4, U Player 5 5');
});

test('each point lists its moments in stats order, with ids', () => {
  const data = library();
  data.games[0].events.splice(1, 0,
    {type: 'possession_start', id: 'e-pick', side: 'them', playerId: 't2', pullerId: 'u1'},
    {type: 'force', id: 'e-force', side: 'us', force: 'backhand'},
    {type: 'pass', id: 'e-block', side: 'them', throwerId: 't2', receiverId: 't3', outcome: 'block', blockerId: 'u5'},
    {type: 'turnover', id: 'e-turn', side: 'us', reason: 'opponent_error', blockerId: null},
    {type: 'pass', id: 'e-stall', side: 'us', throwerId: 'u2', receiverId: null, outcome: 'stall'});
  const point = S.findGame(S.readStats(data), 'g1').points[0];
  assert.deepEqual(point.events.slice(0, 4).map(e => [e.id, e.kind, e.side, e.text]), [
    ['e-pick', 'pickup', 'them', 'T Player 2 picks up (pull by U Player 1)'],
    ['e-block', 'turnover', 'them', 'T Player 2 → T Player 3 · blocked by U Player 5'],
    ['e-turn', 'turnover', 'us', 'Turnover · opponent error'],
    ['e-stall', 'turnover', 'us', 'U Player 2 · stall'],
  ]);
  // The fixture's own passes: a completion, then the goal.
  assert.deepEqual(point.events.slice(4).map(e => [e.kind, e.text]), [
    ['catch', 'Someone'], ['goal', 'Someone · goal']]);
  const later = S.findGame(S.readStats(library()), 'g1').points;
  assert.equal(later[2].events.at(-1).text, 'Goal');   // an unattributed goal
  assert.ok(later.every(p => p.events.every(e => typeof e.id === 'string')));
  assert.equal(later[0].events[0].id, 'g1#1');   // no id in the file: its place in the game
});

test('a game carries its scoreboard jersey colours, when they are #rrggbb', () => {
  const stats = S.readStats(library());
  assert.deepEqual(S.findGame(stats, 'g1').colors, {us: '#f4f4f4', them: null});
  assert.deepEqual(S.findGame(stats, 'g2').colors, {us: null, them: null});
  assert.deepEqual(S.findGame(stats, 'g1').jerseys, {us: [{name: 'dark', color: '#da4351'}, {name: 'light', color: '#ffffff'}], them: []});
});

test('a game carries its Veo camera (lens, field, cones), but not a 360° camera\'s', () => {
  const data = library();
  data.games[0].veoSession = {lens: {cameraMatrices: [[[1, 0, 1], [0, 1, 1], [0, 0, 1]]]}, field_yards: {unit: 'yd', length: 100, width: 37, endzone: 18},
    cones: {A_back_near: {u: 10.5, v: 20, seconds: 0}, B_back_far: {u: 'x', v: 4}, A_goal_far: null}};
  data.games[1].veoSession = {lens: {kind: 'equirectangular'}, cones: {A_back_near: {u: 1, v: 2}}};
  const stats = S.readStats(data);
  const camera = S.findGame(stats, 'g1').camera;
  assert.equal(camera.veo, true);
  assert.deepEqual(camera.cones, {A_back_near: {u: 10.5, v: 20}});
  assert.equal(camera.field_yards.length, 100);
  assert.deepEqual(S.findGame(stats, 'g2').camera, {veo: false, lens: null, field_yards: null, cones: {}});
  assert.equal(S.findGame(stats, 'g3').camera, null);
});
