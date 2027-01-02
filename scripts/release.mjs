// Stamps a new version on every file the page loads, so browsers fetch the new files after an update
// instead of mixing cached old ones with new ones (GitHub Pages lets browsers reuse files for 10 min).
//
// The page's own imports stay plain ('./points_model.js'); an import map in index.html sends each one
// to its versioned address. Run before committing a change to the site: npm run release
import {readFileSync, writeFileSync, readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const indexPath = `${root}index.html`;

export const BEGIN = '<!-- release:begin (written by npm run release) -->';
export const END = '<!-- release:end -->';

/** "202612150730": UTC minutes, sortable and readable. */
export function newVersion(date = new Date()) {
  return date.toISOString().slice(0, 16).replace(/[-T:]/g, '');
}

/** The head block: the stylesheet and an import map for every module in src/. */
export function releaseBlock(version, modules) {
  const imports = Object.fromEntries(modules.map(name => [`./src/${name}`, `./src/${name}?v=${version}`]));
  return [
    BEGIN,
    `<link rel="stylesheet" href="src/style.css?v=${version}">`,
    `<script type="importmap">${JSON.stringify({imports}, null, 2)}</script>`,
    END,
  ].join('\n');
}

export function stamp(html, version, modules, block = releaseBlock) {
  const start = html.indexOf(BEGIN);
  const end = html.indexOf(END);
  if (start < 0 || end < start) throw Error('the page has no release block');
  return html.slice(0, start) + block(version, modules) + html.slice(end + END.length);
}

/** The tracking lab's head block: its stylesheets, an import map for src/ and its own modules, and its script. */
export function labBlock(version, modules) {
  const imports = Object.fromEntries([
    ...modules.map(name => [`../src/${name}`, `../src/${name}?v=${version}`]),
    ...['checks.js', 'earlier.js', 'find_view.js', 'follow.js', 'follow_view.js', 'jerseys.js', 'joined.js', 'joined_stage.js', 'labels.js', 'looks.js', 'player_scan.js', 'point_end.js', 'point_finder.js', 'recognise.js', 'replay.js', 'solver.js', 'subs.js'].map(name => [`./${name}`, `./${name}?v=${version}`]),
  ]);
  return [
    BEGIN,
    `<link rel="stylesheet" href="../src/style.css?v=${version}">`,
    `<link rel="stylesheet" href="lab.css?v=${version}">`,
    `<script type="importmap">${JSON.stringify({imports}, null, 2)}</script>`,
    `<script type="module" src="lab.js?v=${version}"></script>`,
    END,
  ].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const modules = readdirSync(`${root}src`).filter(name => name.endsWith('.js')).sort();
  const version = newVersion();
  writeFileSync(indexPath, stamp(readFileSync(indexPath, 'utf8'), version, modules));
  const labPath = `${root}lab/index.html`;
  writeFileSync(labPath, stamp(readFileSync(labPath, 'utf8'), version, modules, labBlock));
  console.log(`index.html and lab/index.html now load version ${version} (${modules.length} modules + style.css)`);
}
