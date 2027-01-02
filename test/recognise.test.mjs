import test from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../src/field_calibration.js';
import {pack, unpack, weightsIn} from '../lab/packed_model.js';
import {FRAME, PANO, SEEN, createMap, createPair, findPose, pairUp, score, seenToField} from '../lab/follow_view.js';
import {worthReading} from '../lab/follow.js';
import {gather, hasSeen, looksOf, packSeen, readSeen} from '../lab/recognise.js';
import {createSolver} from '../lab/solver.js';

let seed = 7;
const noise = () => (seed = seed * 16807 % 2147483647) / 2147483647 - 0.5;
const size = F.DEFAULT_FIELD;
const m = (a, b) => a.map(r => [0, 1, 2].map(c => r[0] * b[0][c] + r[1] * b[1][c] + r[2] * b[2][c]));
const fit = {lens: F.DEFAULT_LENS, field: size, centre: [55, -7, 6],
  rotation: m(m(F.rotation([0, 0, 0.03]), F.rotation([-0.2, 0, 0])), [[1, 0, 0], [0, 0, 1], [0, -1, 0]])};

// ---- made-up looks: each player their own 768 numbers, and every picture a bit off
const faces = new Map(['team', 'ann', 'bo', 'cy'].map(id => [id, Array.from({length: 768}, noise)]));
const picture = id => packSeen(faces.get(id).map((v, i) => faces.get('team')[i] * 2 + v + noise()));

test('looks survive being packed, and come out alike for one player only', () => {
  const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
  const face = faces.get('ann'), long = Math.hypot(...face);
  assert.ok(dot(readSeen(packSeen(face)), face.map(v => v / long)) > 0.999);
  const pictures = ['ann', 'bo', 'cy'].map(id => [id, Array.from({length: 8}, () => picture(id))]);
  const [one, two] = [gather([looksOf(pictures)]), gather([looksOf(pictures.map(([id]) => [id, Array.from({length: 8}, () => picture(id))]))])];
  for (const a of one.keys()) for (const b of two.keys()) assert.equal(dot(one.get(a), two.get(b)) > 0.5, a === b, `${a} ${b}`);
  assert.deepEqual(looksOf([['ann', [picture('ann')]]]), [], 'one picture says too little');
});

/** Two of ours who run up to each other and turn back: told wrong by their paths alone, as if they had run on through. */
function turnBack({seen = true} = {}) {
  const looks = Array.from({length: 61}, (_, l) => {
    const off = Math.abs(l - 30) * 0.9;
    const people = [['ann', 55 - off, 20], ['bo', 55 + off, 20.4], ['cy', 30, 8]].map(([id, x, y]) => {
      const at = F.fieldToPixel(fit, {x, y});
      return {x, y, u: at.u, v: at.v, lens: at.v >= F.PANORAMA / 2 ? 1 : 0, expected: 40, team: 'us', lean: 0.1, ...(seen && Math.abs(l - 30) > 3 && {seen: picture(id)}),
        box: {x: at.u - 8, y: at.v - 40, w: 16, h: 40, score: 0.9}};
    });
    return {t: l * 0.25, people};
  });
  const frames = [{time_s: 0, players: looks[0].people.map((p, i) => ({player_id: ['ann', 'bo', 'cy'][i], u: p.u, v: p.v}))}];
  return {fit, size, players: ['ann', 'bo', 'cy'], frames, looks, point: {start_s: 0, end_s: 15}};
}
const endsAs = rec => { const at = createSolver(rec).solve(rec.frames).placed.at(-1); return ['ann', 'bo', 'cy'].map(id => at.get(id)?.index); };

test('teammates who meet and part are told apart by how they look in the follow video', () => {
  assert.ok(!hasSeen(turnBack({seen: false})) && hasSeen(turnBack()));
  assert.deepEqual(endsAs(turnBack({seen: false})), [1, 0, 2], 'by their paths alone: run on through');
  assert.deepEqual(endsAs(turnBack()), [0, 1, 2]);
});

test('with too few pictures at the marks, the points before say who is who', () => {
  const rec = turnBack();
  rec.looks.slice(0, 31).forEach(look => look.people.forEach(p => delete p.seen));
  assert.deepEqual(endsAs(rec), [1, 0, 2]);
  rec.before = [looksOf(['ann', 'bo', 'cy'].map(id => [id, Array.from({length: 8}, () => picture(id))]))];
  assert.deepEqual(endsAs(rec), [0, 1, 2]);
});

// ---- lining the two pictures up
test('the follow video\'s aim is found from the two pictures, and someone in it lands where they stand', () => {
  const map = createMap(fit.lens), pano = new Float32Array(PANO * PANO).fill(110);
  // blobs of light all over, as the ground and the people give
  for (let k = 0; k < 5000; k++) {
    const u = Math.floor((noise() + 0.5) * (PANO - 30)), v = Math.floor((noise() + 0.5) * (PANO - 30)), w = 4 + Math.floor((noise() + 0.5) * 20), by = noise() * 120;
    for (let y = v; y < v + w; y++) for (let x = u; x < u + w; x++) pano[y * PANO + x] += by;
  }
  const pose = [12, 9, 1, 76], RAD = Math.PI / 180;
  const ray = ([yaw, pitch, roll, fov], u, v, width, height) => {
    const f = width / 2 / Math.tan(fov / 2 * RAD), X = (u - width / 2) / f, Y = (v - height / 2) / f, [a, b, c] = [yaw, pitch, roll].map(d => d * RAD);
    const x1 = Math.cos(c) * X - Math.sin(c) * Y, y1 = Math.sin(c) * X + Math.cos(c) * Y, y2 = Math.cos(b) * y1 + Math.sin(b), z2 = Math.cos(b) - Math.sin(b) * y1;
    return [Math.cos(a) * x1 + Math.sin(a) * z2, y2, Math.cos(a) * z2 - Math.sin(a) * x1];
  };
  const seen = new Float32Array(SEEN.width * SEEN.height);
  for (let y = 0; y < SEEN.height; y++) {
    for (let x = 0; x < SEEN.width; x++) {
      const at = F.rigPointToPixel(fit.lens, ray(pose, x + 0.5, y + 0.5, SEEN.width, SEEN.height).map(v => v * 3e3));
      seen[y * SEEN.width + x] = at ? pano[Math.min(PANO - 1, Math.round(at.v)) * PANO + Math.min(PANO - 1, Math.round(at.u))] : 110;
    }
  }
  const pair = createPair(map, pano, seen), found = findPose(pair, [9, 8, 0, 74]);
  assert.ok(found.match > 0.8, `match ${found.match}`);
  found.pose.forEach((v, i) => assert.ok(Math.abs(v - pose[i]) < 0.3, `${i}: ${v}`));
  assert.ok(score(pair, 2, [30, 9, 1, 76]) < 0.3);

  // someone standing in the middle of the follow picture, and someone else over by the edge
  const spot = seenToField(fit, pose, 960, 700), other = seenToField(fit, pose, 1500, 700);
  const box = (u, v, score = 0.9) => ({x: u - 30, y: v - 150, w: 60, h: 150, score});
  const people = [{x: other.x + 0.3, y: other.y}, {x: spot.x, y: spot.y + 0.4}, {x: spot.x + 8, y: spot.y}];
  const boxes = [box(960, 700), box(1500, 700)], pairs = pairUp(fit, pose, people, boxes);
  assert.deepEqual([...pairs].map(([i, b]) => [i, boxes.indexOf(b)]).sort(), [[0, 1], [1, 0]]);
  assert.equal(pairUp(fit, pose, people, [box(960, 700), box(980, 705)]).size, 0, 'two in one picture: neither is read');
  assert.equal(seenToField(fit, pose, 960, -FRAME.height * 2), null, 'the sky');
});

// ---- the packed model
test('a model packed and unpacked is the same but for its big weights, which stay close', () => {
  const varint = v => { const out = []; do { out.push((v & 127) | (v > 127 ? 128 : 0)); v = Math.floor(v / 128); } while (v); return out; };
  const field = (n, bytes) => [...varint(n * 8 + 2), ...varint(bytes.length), ...bytes];
  const weights = Float32Array.from({length: 4096}, (_, i) => noise() * (i < 2048 ? 1 : 100));
  const tensor = (dims, list, name) => [...dims.flatMap(d => [8, ...varint(d)]), 16, 1, ...field(8, [...new TextEncoder().encode(name)]), ...field(9, [...new Uint8Array(list.buffer)])];
  const graph = [...field(5, tensor([2, 2048], weights, 'w')), ...field(5, tensor([2, 2], Float32Array.of(1, 2, 3, 4), 'small')), ...field(2, [103])];
  const model = Uint8Array.from([8, 7, ...field(7, graph), ...field(8, [16, 12])]);
  assert.equal(weightsIn(model).length, 1);
  const packed = pack(model), back = unpack(packed);
  assert.ok(packed.length < model.length / 2);
  assert.equal(back.length, model.length);
  const [{at}] = weightsIn(back), after = new Float32Array(back.slice(at, at + weights.length * 4).buffer);
  weights.forEach((v, i) => assert.ok(Math.abs(after[i] - v) <= (i < 2048 ? 0.5 : 50) / 250, `${i}: ${v} ${after[i]}`));
  const rest = list => [...list.slice(0, at), ...list.slice(at + weights.length * 4)];
  assert.deepEqual(rest(back), rest(model));
});

test('opponents aren\'t read, but one of ours whose shirt is misread for a moment is', () => {
  const look = (...people) => ({people: people.map(([x, team]) => ({x, y: 20, team}))});
  const looks = [look([10, 'us'], [60, 'them']), look([10.5, 'them'], [60, 'them'], [30, null]), look([11, 'us'], [60, 'them'])];
  assert.deepEqual(worthReading(looks), [[true, false], [true, false, true], [true, false]]);
});
