// Saved developer-tool results (snapshots, sweeps, first-car checks,
// identifications) as JSON files: <dir>/<id>.json with
// { kind, name, at, data }. Results keep their transcript, so
// ReplayElm.fromTranscript() can turn a real car session into a test fixture.
// App: <userData>/coding/dev (demo: coding-demo/dev); CLI: defaultDir().
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const KINDS = ['snapshot', 'sweep', 'check', 'ident'];
// Ids are file names: word characters and dashes only, so nothing can climb
// out of the folder.
const ID = /^[\w-]{1,80}$/;
const NAME = /^[\w-]{1,40}$/;
// <time>[-n]_<kind>_<name>, time as 2026-11-12T10-00-00-000Z.
const FILE = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)(?:-(\d{1,2}))?_(snapshot|sweep|check|ident)_([\w-]{1,40})$/;

// Same app-data folder as src/cli.js.
function defaultDir({ demo = false } = {}) {
  const appData = process.env.APPDATA || path.join(os.homedir(), '.config');
  return path.join(appData, 'obd-reader', demo ? 'coding-demo' : 'coding', 'dev');
}

const stamp = (at) => at.replace(/[:.]/g, '-');
const unstamp = (s) => `${s.slice(0, 13)}:${s.slice(14, 16)}:${s.slice(17, 19)}.${s.slice(20, 23)}Z`;

class ExploreStore {
  constructor(dir = defaultDir()) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  file(id) {
    if (typeof id !== 'string' || !ID.test(id)) throw new Error('Bad id');
    return path.join(this.dir, `${id}.json`);
  }

  // Returns the new id. Never overwrites: a clash gets a -1, -2 ... suffix.
  save({ kind, name, at, data } = {}) {
    if (!KINDS.includes(kind)) throw new Error(`Bad kind: use ${KINDS.join(', ')}`);
    if (typeof name !== 'string' || !NAME.test(name)) throw new Error('Bad name: use 1-40 letters, digits, - or _');
    const when = at || (data && data.at);
    const iso = typeof when === 'string' && !Number.isNaN(Date.parse(when)) ? new Date(when).toISOString() : new Date().toISOString();
    const body = JSON.stringify({ kind, name, at: iso, data: data === undefined ? null : data }, null, 2);
    for (let n = 0; ; n++) {
      const id = `${stamp(iso)}${n ? `-${n}` : ''}_${kind}_${name}`;
      try {
        fs.writeFileSync(this.file(id), body, { flag: 'wx' });
        return id;
      } catch (err) {
        if (err.code !== 'EEXIST' || n >= 20) throw err;
      }
    }
  }

  // [{ id, kind, name, at }], newest first (from the file names, so big
  // sweeps aren't read just to list them).
  list() {
    return fs
      .readdirSync(this.dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -5).match(FILE))
      .filter(Boolean)
      .map(([id, time, n, kind, name]) => ({ id, kind, name, at: unstamp(time), n: Number(n || 0) }))
      .sort((a, b) => b.at.localeCompare(a.at) || b.n - a.n)
      .map(({ n, ...rest }) => rest);
  }

  load(id) {
    const rec = JSON.parse(fs.readFileSync(this.file(id), 'utf8'));
    return { id, kind: rec.kind, name: rec.name, at: rec.at, data: rec.data };
  }
}

module.exports = { ExploreStore, defaultDir, KINDS };
