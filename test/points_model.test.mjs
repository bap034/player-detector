import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/points_model.js';

const blank = () => M.createDocument({video: {name: 'game.mp4', size: 123, duration_s: 3600}});

function marked() {
  let document = blank();
  document = M.startPoint(document, 60);
  document = M.endPoint(document, 150.25);
  document = M.startPoint(document, 240);
  document = M.endPoint(document, 400);
  return document;
}

test('pulls and goals make sorted points', () => {
  const document = marked();
  assert.deepEqual(document.points.map(p => [p.start_s, p.end_s]), [[60, 150.25], [240, 400]]);
  assert.equal(M.pointNumber(document, document.points[1].id), 2);
});

test('times are stored to the millisecond', () => {
  const document = M.startPoint(blank(), 12.3456789);
  assert.equal(document.points[0].start_s, 12.346);
});

test('marking out of order still sorts, and functions do not mutate', () => {
  const before = M.startPoint(blank(), 300);
  const after = M.startPoint(before, 100);
  assert.equal(before.points.length, 1);
  assert.deepEqual(after.points.map(p => p.start_s), [100, 300]);
});

test('a pull inside a closed point is refused', () => {
  assert.throws(() => M.startPoint(marked(), 100), /Inside point 1/);
});

test('a pull inside an open point leaves it open', () => {
  let document = M.startPoint(blank(), 10);
  document = M.startPoint(document, 50);
  assert.deepEqual(document.points.map(p => p.end_s), [null, null]);
});

test('a goal with no point before it is refused', () => {
  assert.throws(() => M.endPoint(blank(), 5), /No point starts before/);
});

test('a goal after the end moves the end later (an overshoot corrected)', () => {
  const document = M.endPoint(marked(), 500);
  assert.equal(document.points[1].end_s, 500);
  assert.equal(document.points[1].end_estimated, false);
});

test('a later goal still cannot run into the next point', () => {
  const document = M.startPoint(marked(), 600);
  assert.equal(M.endPoint(document, 590).points[1].end_s, 590);
  assert.equal(M.endPoint(document, 650).points[2].end_s, 650, 'past the next pull, the goal belongs to that point');
});

test('a goal for a chosen point may go anywhere from its start to the next point\'s start', () => {
  const document = M.startPoint(marked(), 600);   // points 1:00-2:30, 4:00-6:40, 10:00-open
  assert.equal(M.endPoint(document, 500, {id: 'p2'}).points[1].end_s, 500);
  assert.equal(M.endPoint(document, 300, {id: 'p2'}).points[1].end_s, 300);
  assert.equal(M.endPoint(document, 600, {id: 'p2'}).points[1].end_s, 600, 'right up to the next pull');
  assert.throws(() => M.endPoint(document, 601, {id: 'p2'}), /Point 3 starts at 10:00: point 2's goal must come before that/);
  assert.throws(() => M.endPoint(document, 200, {id: 'p2'}), /Point 2 starts at 4:00: its goal must come after that/);
  assert.equal(M.endPoint(document, 5000, {id: 'p3'}).points[2].end_s, 5000, 'the last point: anything after its start');
});

test('estimated ends sit at the next pull and give way to a real one', () => {
  // Suggested pulls at 100, 300 (a huck), 520; points added from the suggestions at 100 and 520.
  let document = M.startPoint(M.createDocument(), 100, {estimateEnd: true});
  document = M.startPoint(document, 520, {estimateEnd: true});
  document = M.fitEstimatedEnds(document, [100, 300, 520]);
  assert.deepEqual(document.points.map(p => [p.start_s, p.end_s, p.end_estimated]), [[100, 300, true], [520, null, true]]);

  // The huck is dismissed: the first point now runs to the next point.
  document = M.fitEstimatedEnds(document, [100, 520]);
  assert.equal(document.points[0].end_s, 520);

  // The second pull is moved to the exact frame, earlier, into the first point's estimated end.
  document = M.setPointTimes(document, 'p2', {start_s: 515.5});
  assert.equal(document.points[0].end_s, 515.5);

  // A pull marked inside an estimated end splits it.
  document = M.startPoint(document, 400);
  assert.deepEqual(document.points.map(p => p.end_s), [400, null, null]);

  // Marking the goal makes the end real, and fitting leaves it alone.
  document = M.endPoint(document, 250);
  document = M.fitEstimatedEnds(document, [100, 300, 400, 515.5]);
  assert.deepEqual(document.points[0], {id: 'p1', start_s: 100, end_s: 250, end_estimated: false, note: ''});
});

test('after the last pull, the video\'s end stands in for the next one', () => {
  const document = M.startPoint(M.createDocument(), 100, {estimateEnd: true});
  assert.equal(M.fitEstimatedEnds(document, []).points[0].end_s, null, 'no video end given: open');
  assert.equal(M.fitEstimatedEnds(document, [], (start, next) => next - 50, 400).points[0].end_s, 350);
});

test('a pull inside a marked (not estimated) end is still refused', () => {
  assert.throws(() => M.startPoint(marked(), 300), /Inside point 2/);
});

test('review mode plays only the points, skipping the gaps between them', () => {
  let document = M.startPoint(marked(), 500);   // 1:00-2:30, 4:00-6:40, 8:20-open
  document = M.startPoint(document, 700);       // ...so point 3 runs to 11:40; point 4 to the video's end
  const spans = M.reviewSpans(document, 900);
  assert.deepEqual(spans.map(span => [span.start_s, span.end_s]), [[60, 150.25], [240, 400], [500, 700], [700, 900]]);
  assert.equal(M.reviewJump(spans, 10), 60, 'before the first point: jump to it');
  assert.equal(M.reviewJump(spans, 100), null, 'inside a point: keep playing');
  assert.equal(M.reviewJump(spans, 150.25), 240, 'at a point\'s end: on to the next');
  assert.equal(M.reviewJump(spans, 699.9), null);
  assert.equal(M.reviewJump(spans, 700), null, 'back-to-back points play straight through');
  assert.equal(M.reviewJump(M.reviewSpans(marked(), 900), 450), 'end', 'after the last point');
  assert.equal(M.reviewJump([], 0), 'end');
});

test('the suggestion or point you are at runs until the next one is reached', () => {
  const times = [3, 155, 283];
  assert.equal(M.latestReached(times, 0), -1);
  assert.equal(M.latestReached(times, 3), 0);
  assert.equal(M.latestReached(times, 100), 0, 'no gap between them');
  assert.equal(M.latestReached(times, 153), 0);
  assert.equal(M.latestReached(times, 153, 3), 1, 'reached a little early: going to 2 s before lands on it');
  assert.equal(M.latestReached(times, 9999), 2, 'the last one runs to the end');
});

test('estimated ends survive export and import', () => {
  let document = M.startPoint(M.createDocument(), 100, {estimateEnd: true});
  document = M.fitEstimatedEnds(document, [300]);
  const back = M.fromExport(M.toExport(document));
  assert.deepEqual(back.points.map(p => [p.end_s, p.end_estimated]), [[300, true]]);
});

test('a goal can move an end earlier', () => {
  const document = M.endPoint(marked(), 380);
  assert.equal(document.points[1].end_s, 380);
});

test('retiming refuses overlaps and backwards points', () => {
  const document = marked();
  const [first, second] = document.points;
  assert.throws(() => M.setPointTimes(document, first.id, {end_s: 250}), /Overlaps point 2/);
  assert.throws(() => M.setPointTimes(document, second.id, {start_s: 100}), /Overlaps point 1/);
  assert.throws(() => M.setPointTimes(document, second.id, {end_s: 200}), /must end after/);
  assert.equal(M.setPointTimes(document, first.id, {end_s: 240}).points[0].end_s, 240);  // touching is fine
});

test('pointAt finds closed and open spans', () => {
  let document = marked();
  assert.equal(M.pointAt(document, 100).start_s, 60);
  assert.equal(M.pointAt(document, 200), null);
  document = M.startPoint(document, 500);
  assert.equal(M.pointAt(document, 9999).start_s, 500);
});

test('delete and notes', () => {
  let document = marked();
  const id = document.points[0].id;
  document = M.setNote(document, id, 'injury stoppage, "long"');
  assert.equal(document.points[0].note, 'injury stoppage, "long"');
  document = M.deletePoint(document, id);
  assert.equal(document.points.length, 1);
  assert.throws(() => M.deletePoint(document, id), /No point/);
});

test('time text round trips', () => {
  assert.equal(M.formatTime(65.5), '1:05');
  assert.equal(M.formatTime(65.5, {millis: true}), '1:05.500');
  assert.equal(M.formatTime(3725), '1:02:05');
  assert.equal(M.formatTime(null), '');
  assert.equal(M.parseTime('1:02:05'), 3725);
  assert.equal(M.parseTime('2:03.5'), 123.5);
  assert.equal(M.parseTime('90'), 90);
  assert.throws(() => M.parseTime('1:2:3:4'), /Invalid time/);
  assert.throws(() => M.parseTime('abc'), /Invalid time/);
});

test('export carries reference-clock times through the offset', () => {
  const document = M.setOffset(marked(), 132.971, 'trimmed from Veo.mp4');
  const data = M.toExport(document, '2026-12-14T00:00:00.000Z');
  assert.equal(data.clock.meaning, 'ref_s = video_s + offset_s');
  assert.deepEqual(data.points[0], {
    number: 1, id: 'p1', start_s: 60, end_s: 150.25, duration_s: 90.25,
    start_ref_s: 192.971, end_ref_s: 283.221, end_estimated: false, note: '', line: null,
  });
});

test('export with an open point', () => {
  const data = M.toExport(M.startPoint(blank(), 5), '');
  assert.equal(data.points[0].end_s, null);
  assert.equal(data.points[0].duration_s, null);
  assert.equal(data.points[0].end_ref_s, null);
});

test('import rebuilds the same points through the checked setters', () => {
  const document = M.setNote(M.setOffset(marked(), 10), 'p2', 'callahan');
  const rebuilt = M.fromExport(JSON.parse(JSON.stringify(M.toExport(document, ''))));
  assert.deepEqual(M.toExport(rebuilt, ''), M.toExport(document, ''));
});

test('import refuses other files and overlapping points', () => {
  assert.throws(() => M.fromExport({format: 'righttrousers', version: 1}), /Not a player-detector/);
  const bad = M.toExport(marked(), '');
  bad.points[1].start_s = 100;
  assert.throws(() => M.fromExport(bad), /Inside point 1/);
});

test('compareVideo tells which video points belong to', () => {
  const marked = {name: 'game.mp4', size: 100, duration_s: 10};
  assert.equal(M.compareVideo(marked, {name: 'game.mp4', size: 100}), 'match');
  assert.equal(M.compareVideo({name: 'game.mp4', size: null}, {name: 'game.mp4', size: 100}), 'match');
  assert.equal(M.compareVideo(marked, {name: 'game.mp4', size: 99}), 'resized');
  assert.equal(M.compareVideo(marked, {name: 'other.mp4', size: 100}), 'different');
  assert.equal(M.compareVideo(null, {name: 'game.mp4'}), 'unknown');
});

test('videos are described by name, size and length', () => {
  assert.equal(M.describeVideo({name: 'game.mp4', size: 1234567890, duration_s: 5400}), 'game.mp4 (1.2 GB, 1:30:00)');
  assert.equal(M.describeVideo({name: 'clip.mp4', size: 512, duration_s: null}), 'clip.mp4 (512 B)');
  assert.equal(M.describeVideo({name: 'x.mp4', size: 45600000}), 'x.mp4 (46 MB)');
  assert.equal(M.describeVideo(null), 'an unnamed video');
});

test('an export names its video, so an import can ask for it', () => {
  const data = M.toExport(marked(), '');
  assert.deepEqual(data.video, {name: 'game.mp4', size: 123, duration_s: 3600});
  assert.deepEqual(M.fromExport(data).video, data.video);
});

test('an export with stats added still imports (the stats fields are ignored)', () => {
  const exported = M.toExport(M.endPoint(M.startPoint(blank(), 60), 90));
  const withStats = {...exported, stats: {game: 'x'}, points: exported.points.map(point => ({...point, stats: {line: ['A']}}))};
  assert.equal(M.fromExport(withStats).points.length, 1);
});

test('moments: set, replace, clear, export and import', () => {
  let document = M.setOffset(M.endPoint(M.startPoint(blank(), 60), 90), 100);
  document = M.setMoment(document, 'ev-2', 75.5);
  document = M.setMoment(document, 'ev-1', 70);
  assert.deepEqual(document.moments, [{event_id: 'ev-1', time_s: 70}, {event_id: 'ev-2', time_s: 75.5}]);
  document = M.setMoment(document, 'ev-1', 80);   // marked again: replaces
  assert.deepEqual(document.moments.map(m => m.event_id), ['ev-2', 'ev-1']);
  assert.equal(M.momentTimes(document).get('ev-1'), 80);
  const exported = M.toExport(document, 'x');
  assert.deepEqual(exported.moments[0], {event_id: 'ev-2', time_s: 75.5, time_ref_s: 175.5});
  assert.deepEqual(M.fromExport(exported).moments, document.moments);
  document = M.clearMoment(document, 'ev-2');
  assert.deepEqual(document.moments.map(m => m.event_id), ['ev-1']);
  assert.throws(() => M.clearMoment(document, 'ev-2'), /not marked/);
  assert.throws(() => M.setMoment(document, '', 1), /event id/);
  assert.throws(() => M.setMoment(document, 'ev-3', -1), /Invalid time/);
});

test('documents from before moments still load and gain moments', () => {
  const old = M.toExport(M.startPoint(blank(), 10), 'x');
  delete old.moments;
  const document = M.fromExport(old);
  assert.deepEqual(document.moments, []);
  assert.equal(M.setMoment(document, 'e', 12).moments.length, 1);
  const legacy = {...document};
  delete legacy.moments;   // a document saved in the browser before this version
  assert.equal(M.setMoment(legacy, 'e', 12).moments.length, 1);
});

test('team colours: set, cleared, checked, and carried through export and import', () => {
  let document = blank();
  assert.deepEqual(M.teamColors(document), {us: {color: null, from: null}, them: {color: null, from: null}});
  document = M.setTeamColor(document, 'us', '#F4F4F4', 'stats');
  document = M.setTeamColor(document, 'them', '#112454');
  assert.deepEqual(M.teamColors(document), {us: {color: '#f4f4f4', from: 'stats'}, them: {color: '#112454', from: 'you'}});
  assert.throws(() => M.setTeamColor(document, 'ref', '#000000'), /Unknown side/);
  assert.throws(() => M.setTeamColor(document, 'us', 'white'), /Invalid colour/);
  const data = M.toExport(document, '');
  assert.deepEqual(data.teams, {us: {color: '#f4f4f4', from: 'stats'}, them: {color: '#112454', from: 'you'}});
  assert.deepEqual(M.teamColors(M.fromExport(JSON.parse(JSON.stringify(data)))), M.teamColors(document));
  assert.deepEqual(M.teamColors(M.setTeamColor(document, 'us', null)).us, {color: null, from: null});
});

test('the panorama is remembered by name, size and length, and can be forgotten', () => {
  let document = M.setPanorama(blank(), {name: 'game panorama.mp4', size: 999, duration_s: 3600.5, extra: 'x'});
  assert.deepEqual(document.panorama, {name: 'game panorama.mp4', size: 999, duration_s: 3600.5});
  assert.deepEqual(M.fromExport(JSON.parse(JSON.stringify(M.toExport(document, '')))).panorama, document.panorama);
  assert.equal(M.setPanorama(document, null).panorama, null);
  assert.throws(() => M.setPanorama(document, {size: 1}), /needs a name/);
});

test('documents saved before colours and panoramas still load', () => {
  const old = M.toExport(blank(), '');
  delete old.teams;
  delete old.panorama;
  const document = M.fromExport(old);
  assert.deepEqual(M.teamColors(document).us, {color: null, from: null});
  assert.equal(document.panorama, null);
  const stored = {...blank()};
  delete stored.teams;
  assert.deepEqual(M.teamColors(stored).them, {color: null, from: null});
});

test('the field corners are kept, checked, and survive an export', () => {
  const size = {length: 110, width: 40, endzone: 20};
  let document = M.setField(blank(), {corners: {A_back_near: {u: 100.123, v: 500}, B_back_far: {u: 1900, v: 1500}, A_goal_far: null},
    frame_s: 12.3456, size, from: 'you'});
  assert.deepEqual(document.field, {corners: {A_back_near: {u: 100.12, v: 500}, B_back_far: {u: 1900, v: 1500}}, frame_s: 12.346, size, from: 'you'});
  assert.deepEqual(M.fromExport(M.toExport(document)).field, document.field);
  assert.throws(() => M.setField(blank(), {corners: {C_corner: {u: 1, v: 1}}, size, from: 'you'}), /Unknown field corner/);
  assert.throws(() => M.setField(blank(), {corners: {A_back_near: {u: 3000, v: 1}}, size, from: 'you'}), /Invalid place/);
  assert.throws(() => M.setField(blank(), {corners: {}, size: {length: 30, width: 40, endzone: 20}, from: 'you'}), /field size/);
  assert.equal(M.setField(document, null).field, null);
  assert.equal(M.fromExport(M.toExport(blank())).field, null);
});

test('a point keeps where its players stood, through export and import', () => {
  let document = M.startPoint(blank(), 10);
  const id = document.points[0].id;
  document = M.setLine(document, id, {frames: [
    {time_s: 11.5, players: [{player_id: 'a1', u: 120, v: 1490, guess: true}, {player_id: 'b2', u: 9, v: 8, guess: false}]},
    {time_s: 10.5, players: [{player_id: 'a1', u: 100.123, v: 1500}, {player_id: 'b2', u: 7, v: 8}]},
    {time_s: 12, players: []},
  ]});
  // earliest first, empty frames dropped, guess kept only when true
  assert.deepEqual(document.points[0].line, {frames: [
    {time_s: 10.5, players: [{player_id: 'a1', u: 100.12, v: 1500}, {player_id: 'b2', u: 7, v: 8}]},
    {time_s: 11.5, players: [{player_id: 'a1', u: 120, v: 1490, guess: true}, {player_id: 'b2', u: 9, v: 8}]},
  ]});
  const back = M.fromExport(JSON.parse(JSON.stringify(M.toExport(document))));
  assert.deepEqual(back.points[0].line, document.points[0].line);
  // an older line, placed at one moment, reads as one frame
  assert.deepEqual(M.setLine(document, id, {time_s: 1, players: [{player_id: 'a1', u: 1, v: 1}]}).points[0].line,
    {frames: [{time_s: 1, players: [{player_id: 'a1', u: 1, v: 1}]}]});
  const frame = players => ({frames: [{time_s: 1, players}]});
  assert.throws(() => M.setLine(document, id, frame([{player_id: 'a1', u: 1, v: 1}, {player_id: 'a1', u: 2, v: 2}])), /twice/);
  assert.throws(() => M.setLine(document, id, frame([{player_id: 'a1', u: 3000, v: 1}])), /Invalid place/);
  assert.throws(() => M.setLine(document, id, {frames: [{time_s: 1, players: []}, {time_s: 1, players: []}]}), /Two frames/);
  assert.throws(() => M.setLine(document, 'nope', null), /No point/);
  // no players, or null, forgets it
  assert.equal(M.setLine(document, id, frame([])).points[0].line, undefined);
  assert.equal(M.setLine(document, id, null).points[0].line, undefined);
  assert.equal(M.toExport(M.setLine(document, id, null)).points[0].line, null);
});
