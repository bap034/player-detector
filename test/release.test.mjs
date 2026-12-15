import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {newVersion, releaseBlock, stamp, BEGIN, END} from '../scripts/release.mjs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const modules = readdirSync(new URL('../src/', import.meta.url)).filter(name => name.endsWith('.js')).sort();

test('versions are UTC minutes', () => {
  assert.equal(newVersion(new Date('2026-12-15T07:09:30Z')), '202612150709');
});

test('stamping replaces only the release block', () => {
  const page = `<head>\n${BEGIN}\nold\n${END}\n</head>`;
  const stamped = stamp(page, '1', ['a.js']);
  assert.equal(stamped, `<head>\n${releaseBlock('1', ['a.js'])}\n</head>`);
  assert.equal(stamp(stamped, '2', ['a.js']), `<head>\n${releaseBlock('2', ['a.js'])}\n</head>`);
});

test('index.html versions every module in src/ and the stylesheet, all the same version', () => {
  const map = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(Object.keys(map.imports).sort(), modules.map(name => `./src/${name}`),
    'a module is missing from the import map: run npm run release');
  const versions = new Set(Object.values(map.imports).map(url => url.split('?v=')[1]));
  versions.add(html.match(/style\.css\?v=(\w+)/)[1]);
  assert.equal(versions.size, 1);
});

test('the page loads the app through the import map, not a script src', () => {
  assert.match(html, /<script type="module">import '\.\/src\/app\.js';<\/script>/);
  assert.doesNotMatch(html, /<script[^>]+src="src\/app\.js"/);
});
