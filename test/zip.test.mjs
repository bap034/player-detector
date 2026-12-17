import {test} from 'node:test';
import assert from 'node:assert/strict';
import {crc32, zipParts} from '../src/zip.js';

const bytes = text => new TextEncoder().encode(text);
const join = parts => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
};
const file = (name, text) => ({name, data: bytes(text), size: bytes(text).length, crc: crc32(bytes(text))});

/** A small zip reader: the central directory (following ZIP64 when present), and each file's data. */
function readZip(zip) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50, 'end record');
  let count = view.getUint16(end + 10, true);
  let directoryAt = view.getUint32(end + 16, true);
  let zip64 = false;
  if (count === 0xffff) {
    zip64 = true;
    const locator = end - 20;
    assert.equal(view.getUint32(locator, true), 0x07064b50, 'ZIP64 locator');
    const record = Number(view.getBigUint64(locator + 8, true));
    assert.equal(view.getUint32(record, true), 0x06064b50, 'ZIP64 end record');
    count = Number(view.getBigUint64(record + 32, true));
    directoryAt = Number(view.getBigUint64(record + 48, true));
  }
  const files = [];
  let at = directoryAt;
  for (let i = 0; i < count; i++) {
    assert.equal(view.getUint32(at, true), 0x02014b50, 'central record');
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const name = new TextDecoder().decode(zip.slice(at + 46, at + 46 + nameLength));
    let size = view.getUint32(at + 24, true);
    let offset = view.getUint32(at + 42, true);
    if (extraLength) {
      const extra = at + 46 + nameLength;
      assert.equal(view.getUint16(extra, true), 1, 'ZIP64 extra field');
      let field = extra + 4;
      if (size === 0xffffffff) { size = Number(view.getBigUint64(field, true)); field += 16; }
      if (offset === 0xffffffff) offset = Number(view.getBigUint64(field, true));
    }
    const crc = view.getUint32(at + 16, true);
    assert.equal(view.getUint32(offset, true), 0x04034b50, 'local header');
    assert.equal(view.getUint16(offset + 8, true), 0, 'stored, not compressed');
    const dataAt = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
    const data = zip.slice(dataAt, dataAt + size);
    assert.equal(crc32(data), crc, `${name} checksum`);
    files.push({name, text: new TextDecoder().decode(data)});
    at += 46 + nameLength + extraLength + view.getUint16(at + 32, true);
  }
  return {zip64, files};
}

test('CRC-32 matches the standard check value, also when fed in pieces', () => {
  assert.equal(crc32(bytes('123456789')), 0xcbf43926);
  assert.equal(crc32(bytes('6789'), crc32(bytes('12345'))), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('a zip holds each file, in a folder, stored as it is', () => {
  const zip = join(zipParts([file('game clips/p01.mp4', 'first clip'), file('game clips/clips.json', '{"clips": []}\n')]));
  const read = readZip(zip);
  assert.equal(read.zip64, false);
  assert.deepEqual(read.files, [{name: 'game clips/p01.mp4', text: 'first clip'}, {name: 'game clips/clips.json', text: '{"clips": []}\n'}]);
});

test('names keep their accents (UTF-8)', () => {
  const read = readZip(join(zipParts([file('Zoë → Ángel.mp4', 'x')])));
  assert.equal(read.files[0].name, 'Zoë → Ángel.mp4');
});

test('the large-file (ZIP64) records read back the same', () => {
  const read = readZip(join(zipParts([file('a/one.mp4', 'one'), file('a/two.mp4', 'second file')], {forceZip64: true})));
  assert.equal(read.zip64, true);
  assert.deepEqual(read.files.map(entry => entry.text), ['one', 'second file']);
});

test('file data is passed through untouched (the page passes Blobs)', () => {
  const marker = {blob: true};
  const parts = zipParts([{name: 'a.mp4', data: marker, size: 5, crc: 0}]);
  assert.equal(parts[1], marker);
});
