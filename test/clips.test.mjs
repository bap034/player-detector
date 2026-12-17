import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/points_model.js';
import {planClips, manifest, slug, MANIFEST_FORMAT} from '../src/clips.js';

function game() {
  let doc = M.createDocument({video: {name: 'game.mp4', size: 1, duration_s: 600}, offsetSeconds: 100});
  doc = M.startPoint(doc, 10);
  doc = M.endPoint(doc, 70);
  doc = M.startPoint(doc, 100);
  doc = M.endPoint(doc, 160);
  doc = M.startPoint(doc, 300);          // not ended yet
  doc = M.setMoment(doc, 'e-pickup', 15);
  doc = M.setMoment(doc, 'e-goal', 69);
  doc = M.setMoment(doc, 'e-late', 162);  // just after point 2's end: still point 2's
  doc = M.setMoment(doc, 'e-none', 200);  // between points
  doc = M.setMoment(doc, 'e-first', 3);   // before any point, padded to the video's start
  return doc;
}

const describe = id => ({
  'e-pickup': {kind: 'pickup', text: 'Vicki picks up (pull by Hitch)'},
  'e-goal': {kind: 'goal', text: 'Harper → Dox · goal'},
}[id] ?? null);

test('points are clipped with padding; a point with no end is skipped and said', () => {
  const {clips, skipped} = planClips(game(), {moments: false});
  assert.deepEqual(clips.map(clip => [clip.file, clip.start_s, clip.end_s]), [['p01.mp4', 8, 73], ['p02.mp4', 98, 163]]);
  assert.deepEqual(skipped, ['point 3 has no end yet']);
  assert.match(clips[0].key, /^point:/);
});

test('moments are named by point, order and what happened, and keep their event id', () => {
  const {clips} = planClips(game(), {points: false, describe, duration_s: 600});
  assert.deepEqual(clips.map(clip => clip.file), [
    'at-0m03s.mp4',
    'p01-m01-pickup-vicki-picks-up-pull-by-hitch.mp4',
    'p01-m02-goal-harper-dox-goal.mp4',
    'p02-m01.mp4',
    'at-3m20s.mp4',
  ]);
  const goal = clips[2];
  assert.equal(goal.event_id, 'e-goal');
  assert.equal(goal.key, 'moment:e-goal', 'a key to remember a choice by');
  assert.equal(goal.start_s, 64);
  assert.equal(goal.end_s, 71);
  assert.equal(clips[0].start_s, 0, 'never before the video starts');
});

test('one point\'s clips only, and custom padding', () => {
  const doc = game();
  const second = doc.points.slice().sort((a, b) => a.start_s - b.start_s)[1];
  const {clips} = planClips(doc, {onlyPointId: second.id, padding: {point: {before: 0, after: 0}, moment: {before: 1, after: 1}}});
  assert.deepEqual(clips.map(clip => [clip.file, clip.start_s, clip.end_s]), [['p02.mp4', 100, 160], ['p02-m01.mp4', 161, 163]]);
});

test('clips stop at the video\'s end', () => {
  let doc = M.createDocument();
  doc = M.startPoint(doc, 10);
  doc = M.endPoint(doc, 59);
  assert.equal(planClips(doc, {duration_s: 60}).clips[0].end_s, 60);
});

test('the manifest gives video and reference times, and where the moment is in its clip', () => {
  const doc = game();
  const {clips} = planClips(doc, {describe});
  const out = manifest(doc, clips, {statsGame: '2026-09-26 · Regionals · U vs T · 12–15', exportedAt: 'now'});
  assert.equal(out.format, MANIFEST_FORMAT);
  assert.equal(out.stats, '2026-09-26 · Regionals · U vs T · 12–15');
  const goal = out.clips.find(clip => clip.event_id === 'e-goal');
  assert.deepEqual(goal, {
    file: 'p01-m02-goal-harper-dox-goal.mp4', kind: 'moment', point: 1,
    start_s: 64, end_s: 71, start_ref_s: 164, end_ref_s: 171,
    event_id: 'e-goal', moment_s: 69, moment_ref_s: 169, moment_in_clip_s: 5,
    stats: {kind: 'goal', text: 'Harper → Dox · goal'},
  });
  const point = out.clips.find(clip => clip.file === 'p01.mp4');
  assert.equal(point.event_id, undefined);
});

test('names are plain ASCII and never collide', () => {
  assert.equal(slug('Zoë → Ángel · blocked by Ōta'), 'zoe-angel-blocked-by-ota');
  assert.equal(slug('pickup Tanner Marshall picks up (pull by Vicki) and a much longer tail'), 'pickup-tanner-marshall-picks-up-pull-by-vicki-and-a-much');
  assert.equal(slug('a'.repeat(70)).length, 60);
  let doc = M.createDocument();
  doc = M.startPoint(doc, 0);
  doc = M.endPoint(doc, 60);
  doc = M.setMoment(doc, 'a', 10);
  doc = M.setMoment(doc, 'b', 20);
  const same = () => ({kind: 'catch', text: 'A → B'});
  const names = planClips(doc, {points: false, describe: same}).clips.map(clip => clip.file);
  assert.deepEqual(names, ['p01-m01-catch-a-b.mp4', 'p01-m02-catch-a-b.mp4']);
});
