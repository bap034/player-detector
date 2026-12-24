import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {newVersion, releaseBlock, labBlock, stamp, BEGIN, END} from '../scripts/release.mjs';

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

test('the lab is stamped too: every file it loads carries the version', () => {
  const page = `<head>\n${BEGIN}\n${END}\n</head>`;
  const stamped = stamp(page, '7', ['a.js'], labBlock);
  for (const file of ['../src/style.css?v=7', 'lab.css?v=7', '../src/a.js?v=7', './checks.js?v=7', './jerseys.js?v=7', './joined.js?v=7', './joined_stage.js?v=7', './labels.js?v=7', './looks.js?v=7', './point_end.js?v=7', './solver.js?v=7', './subs.js?v=7', './replay.js?v=7', 'src="lab.js?v=7"']) {
    assert.ok(stamped.includes(file), file);
  }
  assert.equal(stamp(stamped, '8', ['a.js'], labBlock), stamp(page, '8', ['a.js'], labBlock));
});
