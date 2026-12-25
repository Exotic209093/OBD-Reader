// Full logging (src/fullLog.js, src/measures.js) against a simulated engine.
// Synthetic: the engine values have not been confirmed on a car yet.
const test = require('node:test');
const assert = require('node:assert');
const { ReplayElm } = require('../src/replay');
const { LiveSession, samplesToCsv } = require('../src/live');
const { READ_SIDS, recorder, carKeyFor } = require('../src/scan');
const { SCENARIOS } = require('../src/demoEngine');
const { SIMOS18, engineFor, parseReply, encode, requestHex } = require('../src/measures');
const { parsePids, o2Label } = require('../src/decode');
const { frameCount } = require('../src/fullLog');

const near = (a, b, by, msg) => assert.ok(Math.abs(a - b) <= by, `${msg || 'value'}: ${a} should be within ${by} of ${b}`);

// Runs a live session for `count` samples; change(cmd, reply) can alter replies.
async function log(engine, { count = 30, change = (_c, r) => r, onSample = () => {} } = {}) {
  let t = 1_800_000_000_000;
  const clock = () => (t += 30);
  const elm = new ReplayElm(() => {}, 0, undefined, { live: true, engine, clock });
  const sent = [];
  const send = elm.send.bind(elm);
  elm.send = async (cmd, ms) => {
    sent.push(cmd);
    return change(cmd, await send(cmd, ms));
  };
  const samples = [];
  let info;
  const live = new LiveSession(elm, (s) => {
    samples.push(s);
    onSample(samples.length);
    if (samples.length >= count) live.stop();
  }, { clock });
  live.onInfo = (i) => (info = i);
  await live.start();
  return { samples, sent, info, live };
}

// Full throttle past what the standard manifold pressure reading can show.
const bigBoost = () => {
  let i = 0;
  const f = (t) => ({ ...SCENARIOS.drive(t), map: f.pull ? 285 : 101, mapTarget: f.pull ? 290 : 101, railPressure: 142.5, railTarget: 200, lambda: 0.953, knock3: -4.25 });
  f.pull = false;
  f.count = () => i++;
  return f;
};

test('full log: boost is not capped, and fuel pressure, lambda and knock are in every reading', async () => {
  const engine = bigBoost();
  const { samples, info } = await log(engine, { onSample: (n) => (engine.pull = n >= 3) });
  assert.deepStrictEqual([info.logging.engine, info.logging.mapLimit], ['Simos 18', null]);
  const last = samples.at(-1).values;
  near(last.boost, 1.84, 0.02, 'boost');
  near(last.boostTarget, 1.89, 0.02, 'asked for');
  for (const s of samples) {
    near(s.values.railPressure, 142.5, 0.1);
    near(s.values.railTarget, 200, 0.1);
    near(s.values.lambda, 0.953, 0.001);
    near(s.values.knock3, -4.25, 0.01);
    for (const k of ['rpm', 'speed', 'throttle', 'coolant', 'oilTemp', 'torque', 'voltage']) assert.ok(typeof s.values[k] === 'number', k);
  }
});

test('full log: only read services are sent, long requests included', async () => {
  const { sent, info } = await log(SCENARIOS.drive);
  const sids = sent.map((c) => (c.match(/^STPX H:7E0, D:([0-9A-F]{2})/) || c.match(/^([0-9A-F]{2})[0-9A-F]*(?: [0-9A-F])?$/) || [])[1]).filter(Boolean);
  assert.ok(sids.length > 50);
  for (const sid of sids) assert.ok(READ_SIDS.includes(parseInt(sid, 16)), sid);
  assert.match(info.logging.style, /^all at once/);
});

test('full log: falls back to what the adapter and car can do', async () => {
  // No STPX and no frame counts: a plain ELM327.
  const elm327 = (cmd, r) => (/^ST|^[0-9A-F]+ [0-9A-F]$/.test(cmd) ? '?' : r);
  assert.strictEqual((await log(SCENARIOS.drive, { change: elm327 })).info.logging.style, 'three at a time');
  // An engine computer that takes one value per request.
  const one = (cmd, r) => (/^ST/.test(cmd) || /^22.{5,}/.test(cmd) ? '7E8 03 7F 22 13' : r);
  const slow = await log(SCENARIOS.drive, { change: one });
  assert.strictEqual(slow.info.logging.style, 'one at a time');
  assert.ok(typeof slow.samples.at(-1).values.railPressure === 'number');
  // A reply that is cut short while counting is noticed, not logged as a value.
  const cut = (cmd, r) => (/, R:\d+$|^[0-9A-F]+ [0-9A-F]$/.test(cmd) ? r.split('\r')[0] : r);
  const { samples, info } = await log(SCENARIOS.drive, { change: cut });
  assert.strictEqual(info.logging.style, 'all at once');
  assert.ok(samples.every((s) => s.values.rpm > 0 && s.values.railPressure > 0));
});

test('full log: a list that does not fit the engine computer is not used', async () => {
  // Another hardware number: never asked.
  const other = await log((t) => ({ ...SCENARIOS.drive(t), hardware: '04E907309A ' }));
  assert.strictEqual(other.info.logging.engineValues, 0);
  assert.ok(!other.sent.some((c) => /^2239C0/.test(c)));
  assert.strictEqual(other.info.logging.mapLimit, 255);
  assert.ok(typeof other.samples.at(-1).values.boost === 'number', 'the standard reading is used');
  // Same number, but its pressure disagrees with the standard one.
  const spec = SIMOS18.find((x) => x.key === 'map');
  const wrong = (cmd, r) => (cmd === requestHex([spec]) ? `7E8 05 62 39 C0 ${encode(spec, 180).map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')}` : r);
  assert.strictEqual((await log(SCENARIOS.drive, { change: wrong })).info.logging.engineValues, 0);
});

test('full log: an engine that goes silent comes back without old readings', async () => {
  let quiet = false;
  const engine = (t) => (quiet ? { rpm: null } : SCENARIOS.drive(t));
  const { samples, live } = await log(engine, { count: 20, onSample: (n) => (quiet = n >= 5 && n < 12) });
  assert.strictEqual(samples[8].values.railPressure, undefined);
  assert.strictEqual(samples[8].values.coolant, undefined);
  assert.ok(samples[13].values.railPressure > 0 && samples[13].values.coolant > 0);
  assert.strictEqual(live.full.countPids, true, 'silence is not held against the quick way');
});

test('full log: K-line cars and guided checks keep their short list', async () => {
  const live = new LiveSession(ReplayElm.boxster(() => {}, 0, { live: true, engine: SCENARIOS.drive }), () => live.stop());
  await live.start();
  assert.strictEqual(live.full, undefined);
});

test('CSV: full logging adds columns, with the fuel system as text', async () => {
  const { samples } = await log(SCENARIOS.drive, { count: 12 });
  const [head, row] = samplesToCsv(samples).split('\r\n');
  const cols = head.split(',');
  for (const k of ['boost', 'boostTarget', 'railPressure', 'railTarget', 'lambda', 'knock1', 'knock4', 'torque', 'wastegate', 'fuelSystem', 'misfires_cyl4']) assert.ok(cols.includes(k), k);
  assert.strictEqual(new Set(cols).size, cols.length, 'no column twice');
  assert.match(row, /"[^"]+"/);
});

test('measures: decoding, signs and strict replies', () => {
  const spec = (key) => SIMOS18.find((x) => x.key === key);
  const msg = (...data) => [{ data }];
  near(parseReply(msg(0x62, 0x20, 0x0c, 0xfe, 0x57), [spec('knock3')]).knock3, -4.25, 1e-9);
  near(parseReply(msg(0x62, 0x39, 0xa2, 0x0f, 0xa0), [spec('wastegate')]).wastegate, 60, 1e-9);
  near(parseReply(msg(0x62, 0x20, 0x2f, 0x0e, 0x2b), [spec('oilTemp')]).oilTemp, 89.6, 0.1);
  assert.deepStrictEqual(parseReply(msg(0x62, 0x20, 0x2f, 0x0e), [spec('oilTemp')]), {}, 'too short');
  assert.deepStrictEqual(parseReply(msg(0x62, 0x20, 0x2f, 0x0e, 0x2b, 0x01), [spec('oilTemp')]), {}, 'too long');
  assert.deepStrictEqual(parseReply(msg(0x62, 0x20, 0x0a, 0x0e, 0x2b), [spec('oilTemp')]), {}, 'another value');
  for (const s of SIMOS18) near(parseReply(msg(0x62, s.did >> 8, s.did & 0xff, ...encode(s, 20)), [s])[s.key], 20, Math.abs(s.scale), s.key);
  assert.strictEqual(new Set(SIMOS18.map((x) => x.did)).size, SIMOS18.length);
  assert.strictEqual(engineFor('vag', '06K907425B ').id, 'simos18');
  assert.strictEqual(engineFor('gm', '06K907425B '), null);
});

test('PIDs: rail pressure, wideband lambda and pressures above 255 kPa', () => {
  near(parsePids('7E8 04 41 23 4E 20').railPressure, 2000, 1e-9);
  near(parsePids('7E8 06 41 34 6D 0E 80 00').lambda_34, 0.852, 0.001);
  assert.strictEqual(o2Label('lambda_34'), 'Bank 1 sensor 1');
  assert.strictEqual(parsePids('7E8 07 41 87 01 23 A0 00 00').map, 285);
  assert.deepStrictEqual(parsePids('7E8 06 41 4F 00 00 00 40'), { mapMax: 640 });
  assert.deepStrictEqual([7, 8, 13, 14, 53].map(frameCount), [1, 2, 2, 3, 8]);
});

test('recorder: frame counts and long requests are checked like any other', async () => {
  const out = [];
  const rec = recorder({ send: async (c) => (out.push(c), /^STI/.test(c) ? 'STN2230 v5' : 'NO DATA') }, []);
  await rec.send('010C 1');
  await assert.rejects(rec.send('2EF19000 1'), /not allowed/);
  await assert.rejects(rec.sendPayload('2E39C00000000000', 1000, { frames: 3 }), /not allowed/);
  await rec.sendPayload('2239C039C1202A2029', 1000, { frames: 4 });
  await rec.sendPayload('2239C039C1202A2029', 1000, { frames: null });
  await rec.sendPayload('2239C039C1202A2029', 1000);
  assert.deepStrictEqual(out.filter((c) => /^STPX/.test(c)).map((c) => c.split('2029')[1]), [', R:4', '', ', R:1']);
});

test('car key: a car without a VIN keeps its key now more PIDs are read', () => {
  const r = (supported) => carKeyFor({ protocol: { number: 6 }, ecus: [{ id: '7E8' }], engine: { supported } });
  assert.strictEqual(r([4, 5, 0x60]), r([4, 5, 0x60, 0x62, 0x87]));
});
