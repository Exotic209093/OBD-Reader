// Routes: a phone's GPX file matched to a recorded drive (src/gps.js), stored
// with it (src/recordings.js), and the street map pictures (src/mapTiles.js).
// Every track here is made up; no test uses the internet.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseGpx, align, trackFor, locate, metres } = require('../src/gps');
const { MapTiles } = require('../src/mapTiles');
const { Recordings } = require('../src/recordings');
const { SCENARIOS } = require('../src/demoEngine');
const { demoGpx } = require('../scripts/demoGpx');

const T0 = Date.parse('2026-12-21T10:00:00Z');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'obd-gps-'));
// A few minutes of the demo drive, several readings a second.
const drive = (seconds = 240, engine = SCENARIOS.drive) =>
  Array.from({ length: seconds * 5 }, (_, i) => ({ t: T0 + i * 200, values: { speed: Math.round(engine(i / 5).speed), rpm: 2000 }, misfires: [] }));

test('GPX: points, speeds and odd files', () => {
  const pts = parseGpx(`<?xml version="1.0"?><gpx><trk><trkseg>
    <trkpt lon='-1.0' lat='52.0'><time>2026-12-21T10:00:01Z</time><extensions><gpxtpx:speed>10</gpxtpx:speed></extensions></trkpt>
    <trkpt lat="52.0" lon="-1.0"><ele>5</ele><time>2026-12-21T10:00:00.000Z</time></trkpt>
    <trkpt lat="52.1" lon="-1.0"/>
    <trkpt lat="999" lon="-1.0"><time>2026-12-21T10:00:02Z</time></trkpt>
  </trkseg></trk></gpx>`);
  assert.deepStrictEqual(pts.map((p) => p.t - T0), [0, 1000], 'in time order, unusable points left out');
  assert.strictEqual(pts[1].speed, 36);
  assert.throws(() => parseGpx('{"not":"gpx"}'), /isn't a GPX file/);
  assert.throws(() => parseGpx('<gpx><rte><rtept lat="1" lon="1"/></rte></gpx>'), /no recorded track/);
  assert.throws(() => parseGpx('<gpx><trkpt lat="1" lon="1"/><trkpt lat="1" lon="2"/></gpx>'), /no times/);
});

test('matching: finds how far the phone clock is out, with or without speeds in the file', () => {
  const samples = drive();
  for (const ahead of [0, 4000, -37500, 3600000 + 2500]) {
    for (const speeds of [true, false]) {
      const m = align(samples, parseGpx(demoGpx(samples, { ahead, speeds })));
      assert.strictEqual(m.by, 'speed');
      assert.ok(Math.abs(m.offset - ahead) <= 1000, `${ahead} (${speeds}): got ${m.offset}`);
      assert.ok(m.coverage > 0.99);
    }
  }
});

test('matching: a car that stood still goes by the clock; another day is refused', () => {
  const parked = drive(120, () => ({ speed: 0 }));
  const m = align(parked, parseGpx(demoGpx(parked)));
  assert.deepStrictEqual([m.by, m.offset], ['clock', 0]);
  const samples = drive();
  assert.throws(() => align(samples, parseGpx(demoGpx(samples, { ahead: 3 * 24 * 3600000 }))), /doesn't cover the drive/);
});

test('route: a position for every reading, none made up across a gap', () => {
  const samples = drive();
  const all = parseGpx(demoGpx(samples));
  const holed = all.filter((p) => p.t < T0 + 60000 || p.t > T0 + 100000);
  const { points } = trackFor(samples, holed);
  assert.ok(points[0].t >= T0 - 10000 && points.at(-1).t <= samples.at(-1).t + 10000, 'only the drive itself is kept');
  const route = locate(samples, points);
  assert.strictEqual(route.length, samples.length);
  assert.strictEqual(route[80 * 5], null);
  const [a, b] = [route[30 * 5], route[30 * 5 + 5]];
  const moved = metres({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] }) * 3.6;
  const speed = samples[30 * 5].values.speed;
  assert.ok(Math.abs(moved - speed) < 8, `one second on the map: ${moved} km/h, the car said ${speed}`);
});

test('recordings: a route is saved with its drive, exported and removed', () => {
  const dir = tmp();
  const store = new Recordings(dir);
  const samples = drive(120);
  const rec = store.start({ kind: 'drive' }, new Date(T0));
  for (const s of samples) rec.push(s);
  const { id } = rec.finish();
  assert.strictEqual(store.load(id).gps, null);
  assert.ok(!/lat/.test(store.csv(id).split('\r\n')[0]));

  store.addGps(id, demoGpx(samples, { ahead: 2000 }));
  const loaded = store.load(id, 100);
  assert.strictEqual(loaded.gps.route.length, loaded.samples.length, 'one position per reading sent to the page');
  assert.ok(loaded.gps.route.every(Boolean));
  assert.strictEqual(loaded.gps.match.by, 'speed');
  const [head, row] = store.csv(id).split('\r\n');
  assert.match(head, /,lat,lon$/);
  assert.match(row, /,52\.\d{4,6},-1\.\d{4,6}$/);
  assert.strictEqual(store.list().length, 1);

  assert.throws(() => store.addGps(id, 'nonsense'), /isn't a GPX file/);
  assert.ok(store.load(id).gps, 'a bad file leaves the old route');
  fs.writeFileSync(store.file(id, 'gps.json'), '{broken');
  assert.strictEqual(store.load(id).gps, null, 'a damaged route does not stop the drive opening');
  store.addGps(id, demoGpx(samples));
  store.removeGps(id);
  assert.strictEqual(store.load(id).gps, null);
  store.addGps(id, demoGpx(samples));
  store.remove(id);
  assert.deepStrictEqual(fs.readdirSync(dir), [], 'the route goes with the drive');
  fs.rmSync(dir, { recursive: true });
});

test('street map: tiles are kept, shared, limited and checked', async () => {
  const dir = tmp();
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const asked = [];
  let open = 0;
  let most = 0;
  let reply = () => ({ ok: true, arrayBuffer: async () => png });
  let time = Date.now();
  const tiles = new MapTiles(dir, {
    now: () => time,
    get: async (url, options) => {
      asked.push([url, options.headers['User-Agent']]);
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 5));
      open--;
      return reply();
    },
  });
  await Promise.all([tiles.get(3, 1, 2), tiles.get(3, 1, 2), tiles.get(3, 1, 3), tiles.get(3, 1, 4), tiles.get(3, 1, 5)]);
  assert.strictEqual(asked.length, 4);
  assert.ok(most <= 2, `${most} at once`);
  assert.strictEqual(asked[0][0], 'https://tile.openstreetmap.org/3/1/2.png');
  assert.ok(asked[0][1]);
  assert.deepStrictEqual(await tiles.get(3, 1, 2), png);
  assert.strictEqual(asked.length, 4, 'a saved tile is not asked for again');

  // A month on it is asked for again; if that fails the old one is used.
  time += 31 * 24 * 3600 * 1000;
  reply = () => ({ ok: false, status: 503 });
  assert.deepStrictEqual(await tiles.get(3, 1, 2), png);
  await assert.rejects(tiles.get(4, 0, 0), /503/);
  reply = () => ({ ok: true, arrayBuffer: async () => Buffer.from('<html>') });
  await assert.rejects(tiles.get(4, 0, 0), /didn't send a picture/);
  for (const bad of [[3, 8, 0], [3, -1, 0], [19, 0, 0], [3, 1.5, 0], ['../x', 0, 0]]) assert.throws(() => tiles.get(...bad), /Bad map tile/);
  fs.rmSync(dir, { recursive: true });
});
