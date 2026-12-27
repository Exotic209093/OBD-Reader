// The page's files against each other. They are plain scripts sharing one scope,
// so a wrong id, a missing script or a name used twice only shows when the app runs.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'renderer');
const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script src="([\w.]+)"/g)].map((m) => m[1]);
const code = Object.fromEntries(fs.readdirSync(DIR).filter((f) => f.endsWith('.js')).map((f) => [f, fs.readFileSync(path.join(DIR, f), 'utf8')]));
const allCode = Object.values(code).join('\n');
const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const views = [...html.matchAll(/data-view="(\w+)"/g)].map((m) => m[1]);

test('index.html loads every script once, shared.js first and app.js last', () => {
  assert.deepStrictEqual([...scripts].sort(), Object.keys(code).sort());
  assert.strictEqual(scripts[0], 'shared.js');
  assert.strictEqual(scripts.at(-1), 'app.js');
});

test('top-level names are unique across scripts, and all are used', () => {
  const owner = {};
  for (const [file, text] of Object.entries(code)) {
    for (const [, name] of text.matchAll(/^(?:const|let|class|function|async function) ([\w$]+)/gm)) {
      assert.ok(!owner[name], `${name} is in both ${owner[name]} and ${file}`);
      owner[name] = file;
      if (name === '$') continue;
      const uses = allCode.match(new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`, 'g')).length;
      assert.ok(uses > 1, `${name} in ${file} is never used`);
    }
  }
});

test('ids are unique, and every id the scripts ask for exists', () => {
  assert.strictEqual(new Set(ids).size, ids.length);
  // Some elements are made by the scripts themselves: el('div', { id: 'x' }).
  const made = [...allCode.matchAll(/\bid: '([\w-]+)'/g)].map((m) => m[1]);
  const known = new Set([...ids, ...made]);
  const missing = [...allCode.matchAll(/\$\('([\w-]+)'\)/g)].map((m) => m[1]).filter((id) => !known.has(id));
  assert.deepStrictEqual([...new Set(missing)], []);
});

test('every tab has its view, and only real views are opened', () => {
  for (const v of views) assert.ok(ids.includes(`view-${v}`), `no view-${v}`);
  assert.strictEqual(ids.filter((id) => id.startsWith('view-')).length, views.length);
  const opened = [...allCode.matchAll(/showView\('(\w+)'\)/g), ...allCode.matchAll(/^onView\.(\w+)/gm)].map((m) => m[1]);
  for (const v of opened) assert.ok(views.includes(v), `'${v}' is not a view`);
});

test('the page only calls what preload.js offers', () => {
  const preload = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.js'), 'utf8');
  const offered = new Set([...preload.matchAll(/^ {2}(\w+): /gm)].map((m) => m[1]));
  for (const [, name] of allCode.matchAll(/window\.obd\.(\w+)/g)) assert.ok(offered.has(name), `window.obd.${name} does not exist`);
});
