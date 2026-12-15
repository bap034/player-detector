import {test} from 'node:test';
import assert from 'node:assert/strict';
import {avcCodec, hevcCodec} from '../src/mp4_demux.js';

test('H.264 codec string comes from the avcC profile and level bytes', () => {
  // The Veo clip: High profile, level 4.0.
  assert.equal(avcCodec('avc1', new Uint8Array([1, 0x64, 0x00, 0x28])), 'avc1.640028');
});

test('H.265 codec string follows the WebCodecs form', () => {
  // Main profile, compatibility flags 0x60000000, Main tier, level 120 (4.0), constraint byte 0xB0.
  const hvcC = new Uint8Array([1, 0x01, 0x60, 0x00, 0x00, 0x00, 0xB0, 0, 0, 0, 0, 0, 120]);
  assert.equal(hevcCodec('hvc1', hvcC), 'hvc1.1.6.L120.B0');
});
