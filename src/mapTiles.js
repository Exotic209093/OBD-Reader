// Street map pictures (tiles) from OpenStreetMap, for the route of a drive.
// Only asked for after the user presses "Show streets": the map service can
// tell roughly where a drive was from the tiles it is asked for.
//
// The page can't reach the internet itself (Content Security Policy), so this
// is the one place that does, and it only ever asks for map tiles.
// OpenStreetMap's tile rules: say which app is asking, show the credit, keep
// tiles for at least a week, and don't download areas in bulk.
const fs = require('node:fs');
const path = require('node:path');

const SERVER = 'https://tile.openstreetmap.org';
const AGENT = 'CarDriveRouteViewer/1.0 (desktop app)';
const MAX_ZOOM = 18;
const KEEP_MS = 30 * 24 * 3600 * 1000;
const KEEP_FILES = 3000;
const AT_ONCE = 2;
const TIMEOUT_MS = 10000;
const MAX_BYTES = 1024 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

class MapTiles {
  constructor(dir, { get = fetch, now = Date.now } = {}) {
    this.dir = dir;
    this.fetch = get;
    this.now = now;
    this.running = 0;
    this.queue = [];
    this.pending = new Map();
  }

  // The picture as bytes. The same tile asked for twice is fetched once.
  get(z, x, y) {
    const side = 2 ** z;
    if (![z, x, y].every(Number.isInteger) || z < 0 || z > MAX_ZOOM || x < 0 || y < 0 || x >= side || y >= side) throw new Error('Bad map tile');
    const key = `${z}-${x}-${y}`;
    if (!this.pending.has(key)) this.pending.set(key, this.load(key, `${SERVER}/${z}/${x}/${y}.png`).finally(() => this.pending.delete(key)));
    return this.pending.get(key);
  }

  async load(key, url) {
    const file = path.join(this.dir, `${key}.png`);
    let old = null;
    try {
      old = fs.readFileSync(file);
      if (this.now() - fs.statSync(file).mtimeMs < KEEP_MS) return old;
    } catch {
      // Not saved yet.
    }
    try {
      const bytes = await this.turn(() => this.download(url));
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(file, bytes);
      this.prune();
      return bytes;
    } catch (err) {
      if (old) return old; // an old street map beats none
      throw err;
    }
  }

  async download(url) {
    const res = await this.fetch(url, { headers: { 'User-Agent': AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`The map service answered ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_BYTES || !bytes.subarray(0, 4).equals(PNG)) throw new Error("The map service didn't send a picture");
    return bytes;
  }

  // At most AT_ONCE downloads at a time; the rest wait their turn.
  async turn(run) {
    if (this.running >= AT_ONCE) await new Promise((go) => this.queue.push(go));
    else this.running++;
    try {
      return await run();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.running--;
    }
  }

  // Keeps the folder from growing for ever: the oldest go first.
  prune() {
    const files = fs.readdirSync(this.dir).filter((f) => /^\d+-\d+-\d+\.png$/.test(f));
    if (files.length <= KEEP_FILES) return;
    const aged = files.map((f) => ({ f, at: fs.statSync(path.join(this.dir, f)).mtimeMs })).sort((a, b) => a.at - b.at);
    for (const { f } of aged.slice(0, files.length - KEEP_FILES + 200)) fs.rmSync(path.join(this.dir, f), { force: true });
  }
}

module.exports = { MapTiles, MAX_ZOOM };
