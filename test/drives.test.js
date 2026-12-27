// Live sessions, recordings ("Drives"), trip summaries and guided checks.
// Engines here are simulated (src/demoEngine.js) or hand-made samples, not
// recorded from a car.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ReplayElm } = require('../src/replay');
const { LiveSession, samplesToCsv } = require('../src/live');
const { scan, READ_SIDS } = require('../src/scan');
const { SCENARIOS } = require('../src/demoEngine');
const { CheckRun, CHECKS, checkById, judgeTrims } = require('../src/checks');
const { summarise, accelerationRuns, fuelRate, Watcher } = require('../src/drive');
const { Recordings } = require('../src/recordings');
const { Settings } = require('../src/settings');
const units = require('../src/units');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'obd-drives-'));
const near = (actual, expected, by, msg) => assert.ok(Math.abs(actual - expected) <= by, `${msg || 'value'}: ${actual} should be within ${by} of ${expected}`);

// A clock that moves on every time it is read, so simulated minutes take milliseconds.
const steppingClock = (ms = 30) => {
  let t = 1_800_000_000_000;
  return () => (t += ms);
};

const adapters = {
  s1: (engine, clock) => new ReplayElm(() => {}, 0, undefined, { live: true, engine, clock }),
  boxster: (engine, clock) => ReplayElm.boxster(() => {}, 0, { live: true, engine, clock }),
};

// Runs a guided check through a real LiveSession, the way src/ipc/live.js does.
async function runCheck(id, { car = 's1', engine = SCENARIOS[id], units: u = 'km', maxSamples = 20000, onState = () => {} } = {}) {
  const clock = steppingClock();
  const elm = adapters[car](engine, clock);
  const sent = [];
  const send = elm.send.bind(elm);
  elm.send = (cmd, ms) => (sent.push(cmd), send(cmd, ms));
  let run;
  let samples = 0;
  const live = new LiveSession(
    elm,
    (s) => {
      onState(run.push(s), run);
      if (run.done || ++samples >= maxSamples) live.stop();
    },
    { plan: checkById(id).plan, clock },
  );
  live.onInfo = (info) => {
    run = new CheckRun(id, info, { units: u });
    if (run.done) live.stop();
  };
  await live.start();
  return { run, sent, samples };
}

const texts = (r) => r.findings.map((f) => f.text).join(' ');

// ---- live session ----

test('live: every request is one the read-only allowlist permits', async () => {
  for (const c of CHECKS) {
    const { sent } = await runCheck(c.id);
    const services = new Set(sent.filter((cmd) => /^[0-9A-F]+$/.test(cmd)).map((cmd) => parseInt(cmd.slice(0, 2), 16)));
    assert.ok(services.size > 0, c.id);
    for (const sid of services) assert.ok(READ_SIDS.includes(sid), `${c.id} sent service ${sid.toString(16)}`);
  }
});

test('live: a session knows the car by the same key a scan gives it', async () => {
  for (const [make, live] of [[() => new ReplayElm(), adapters.s1], [() => ReplayElm.boxster(), adapters.boxster]]) {
    const report = await scan(make());
    let info;
    const clock = steppingClock();
    const session = new LiveSession(live(SCENARIOS.drive, clock), () => session.stop(), { clock });
    session.onInfo = (i) => (info = i);
    await session.start();
    assert.strictEqual(info.carKey, report.carKey);
    assert.strictEqual(info.vin, report.vin);
    assert.strictEqual(info.ignition, 'spark');
  }
});

test('live: cars that do not report voltage get it from the adapter', async () => {
  const seen = [];
  const clock = steppingClock();
  const session = new LiveSession(adapters.boxster(SCENARIOS.drive, clock), (s) => (seen.push(s), session.stop()), { clock });
  await session.start();
  assert.strictEqual(seen[0].values.voltage, 14.1);
});

test('live: a silent engine is ridden out, then gives up; grouped requests survive it', async () => {
  let quiet = false;
  const engine = (t) => (quiet ? { rpm: null, voltage: 10 } : SCENARIOS.drive(t));
  const clock = steppingClock();
  const got = [];
  const session = new LiveSession(adapters.s1(engine, clock), (s) => {
    got.push(s);
    if (got.length === 3) quiet = true;
    if (got.length === 6) quiet = false;
    if (got.length === 9) session.stop();
  }, { clock });
  await session.start();
  assert.strictEqual(got[4].values.rpm, undefined, 'old readings are not repeated as new ones');
  assert.ok(got[8].values.rpm > 0 && got[8].values.coolant > 0, 'readings come back');
  assert.strictEqual(session.multi, true);

  quiet = false;
  let n = 0;
  const lost = new LiveSession(adapters.s1(engine, clock), () => (quiet = ++n > 2), { clock, giveUpMs: 0 });
  await assert.rejects(lost.start(), /stopped answering/);
});

// ---- guided checks ----

test('check: battery follows the driver through all four steps', async () => {
  for (const car of ['s1', 'boxster']) {
    const { run } = await runCheck('battery', { car });
    assert.deepStrictEqual(run.status, ['done', 'done', 'done', 'done'], car);
    assert.strictEqual(run.result.overall, 'ok', `${car}: ${texts(run.result)}`);
    assert.match(texts(run.result), /healthy at rest: 12\.4 V/);
    assert.match(texts(run.result), /while starting: 10\.\d V/);
    assert.match(texts(run.result), /Charging properly/);
  }
});

test('check: battery faults are told apart', async () => {
  const change = (f) => (t) => ({ ...SCENARIOS.battery(t), ...f(t) });
  const flat = await runCheck('battery', { engine: change((t) => (t < 14 ? { voltage: 11.7 } : t < 15.4 ? { voltage: 8.9 } : {})) });
  assert.strictEqual(flat.run.result.title, 'Battery needs attention');
  assert.match(texts(flat.run.result), /very low at rest: 11\.7 V.*fell to 8\.9 V/);
  const alternator = await runCheck('battery', { engine: change((t) => (t > 15.4 ? { voltage: 12.1 } : {})) });
  assert.strictEqual(alternator.run.result.title, 'Charging needs attention');
  const high = await runCheck('battery', { engine: change((t) => (t > 15.4 ? { voltage: 15.6 } : {})) });
  assert.match(texts(high.run.result), /too high: 15\.6 V/);
});

test('check: battery with the engine already running asks for it to be switched off', async () => {
  let hint;
  const { run } = await runCheck('battery', { engine: SCENARIOS.oxygen, maxSamples: 20, onState: (s) => (hint = s.hint) });
  assert.strictEqual(run.done, false);
  assert.match(hint, /Switch the engine off/);
});

test('check: warm-up times a good thermostat and spots a stuck or jumpy one', async () => {
  const good = (await runCheck('warmup')).run.result;
  assert.strictEqual(good.overall, 'ok', texts(good));
  assert.match(texts(good), /Reached 80 °C in 6 min/);

  const cold = (await runCheck('warmup', { engine: (t) => ({ ...SCENARIOS.warmup(t), coolant: Math.min(62, 14 + t / 8) }) })).run.result;
  assert.strictEqual(cold.title, 'Thermostat needs attention');
  assert.match(texts(cold), /Never reached 80 °C \(highest 62 °C\)/);

  const jumpy = (await runCheck('warmup', { engine: (t) => ({ ...SCENARIOS.warmup(t), ...(Math.floor(t) % 97 === 40 ? { coolant: -10 } : {}) }) })).run.result;
  assert.strictEqual(jumpy.title, 'Temperature sensor needs attention');

  let hint;
  await runCheck('warmup', { engine: SCENARIOS.oxygen, maxSamples: 5, onState: (s) => (hint = s.hint) });
  assert.match(hint, /already 90 °C/);
});

test('check: fuel mixture tells an air leak from other causes', async () => {
  const { run } = await runCheck('mixture', { car: 'boxster' });
  assert.strictEqual(run.result.title, 'Looks like an air leak');
  assert.strictEqual(run.result.numbers.length, 4, 'both banks, idle and revved');
  assert.strictEqual(run.result.findings.length, 1, 'both banks saying the same is said once');
  assert.strictEqual(judgeTrims(3, -4).cause, 'normal');
  assert.strictEqual(judgeTrims(16, 4).cause, 'leak');
  assert.strictEqual(judgeTrims(2, 14).cause, 'supply');
  assert.strictEqual(judgeTrims(18, 17).cause, 'lean');
  assert.strictEqual(judgeTrims(18, null).cause, 'lean-unsure');
  assert.strictEqual(judgeTrims(-14, -12).cause, 'rich');
  const diesel = new CheckRun('mixture', { supported: [], ignition: 'compression', can: true });
  assert.strictEqual(diesel.done, true);
  assert.match(texts(diesel.result), /diesel/);
});

test('check: oxygen sensors finds the lazy one on each car', async () => {
  for (const car of ['s1', 'boxster']) {
    const { run } = await runCheck('oxygen', { car });
    assert.strictEqual(run.result.title, 'Oxygen sensor needs attention', car);
    assert.match(texts(run.result), /Bank 1 sensor 1 is lazy/);
    assert.match(texts(run.result), /Bank 2 sensor 1 swings properly/);
    assert.match(texts(run.result), /Bank 2 sensor 2 stays steady/);
  }
  const worn = (t) => ({ ...SCENARIOS.oxygen(t), o2_14: SCENARIOS.oxygen(t).o2_18, o2_19: SCENARIOS.oxygen(t).o2_18 });
  assert.strictEqual((await runCheck('oxygen', { engine: worn })).run.result.title, 'Catalytic converter may be worn');
});

test('check: misfires names the cylinder, and says why K-line cars cannot', async () => {
  const { run } = await runCheck('misfire');
  assert.strictEqual(run.result.title, 'Cylinder 1 is misfiring');
  const kline = await runCheck('misfire', { car: 'boxster' });
  assert.strictEqual(kline.run.result.blocked, true);
  assert.strictEqual(kline.samples, 0);
});

test('check: acceleration timer matches the simulated car', async () => {
  // speed = 215 * (1 - e^(-t/12)): 0-60 mph in 7.2 s, 0-100 km/h in 7.5 s.
  const mph = (await runCheck('acceleration', { units: 'mph' })).run.result;
  near(parseFloat(mph.numbers.find((n) => n.label === '0 to 60 mph').value), 7.2, 0.3, '0-60 mph');
  const km = (await runCheck('acceleration', { units: 'km' })).run.result;
  near(parseFloat(km.numbers.find((n) => n.label === '0 to 100 km/h').value), 7.5, 0.3, '0-100 km/h');
  assert.match(km.title, /^0 to 100 km\/h in /);
});

test('check: a skipped step is left out of the result', async () => {
  const { run } = await runCheck('mixture', { onState: (s, r) => s.steps[2].status === 'now' && r.skip() });
  assert.deepStrictEqual(run.status, ['done', 'done', 'skipped']);
  assert.strictEqual(run.result.title, 'Running lean at idle');
  assert.ok(run.result.numbers.some((n) => n.value === 'Not measured'));
});

test('checks: letting go resets the hold, a missing value does not', () => {
  const run = new CheckRun('misfire', { supported: [], can: true });
  const at = (s, rpm) => run.push({ t: s * 1000, values: rpm === undefined ? {} : { rpm }, misfires: [] });
  at(0, 800);
  near(at(20, 800).progress, 20 / 45, 0.01);
  near(at(21).progress, 21 / 45, 0.03, 'missing value keeps the hold');
  assert.strictEqual(at(22, 3000).progress, 0);
});

// ---- trip summary ----

const drive = (seconds, hz, f) => Array.from({ length: seconds * hz + 1 }, (_, i) => ({ t: 1000 + (i * 1000) / hz, misfires: [], ...f(i / hz) }));

test('summary: distance, idling, fuel and peaks', () => {
  // 60 s idling, then 600 s at 72 km/h (12 km) on 14.4 g/s of air = 1 g/s of petrol.
  const s = summarise(drive(660, 2, (t) => ({ values: t < 60 ? { rpm: 800, speed: 0, maf: 0, voltage: 14 } : { rpm: 2000, speed: 72, maf: 14.4, voltage: t > 300 ? 13.1 : 14 } })), { ignition: 'spark' });
  near(s.km, 12, 0.05, 'km');
  near(s.idleSeconds, 60, 1, 'idle');
  near(s.movingKmh, 72, 0.5, 'average');
  near(s.litres, 600 / 745, 0.01, 'litres');
  assert.strictEqual(s.fuelEstimated, true);
  assert.strictEqual(s.lowestRunning, 13.1);
  assert.strictEqual(s.peaks.rpm, 2000);
});

test('summary: a lost connection is not counted as driving, and diesels get no fuel guess', () => {
  const samples = drive(10, 1, () => ({ values: { rpm: 2000, speed: 100, maf: 20 } }));
  const s = summarise([...samples, { t: samples.at(-1).t + 3600000, values: { rpm: 2000, speed: 100 }, misfires: [] }], { ignition: 'compression' });
  near(s.km, 10 / 36, 0.01);
  assert.strictEqual(s.litres, null);
  assert.strictEqual(fuelRate({ fuelRate: 6 }, 'compression'), 6);
  assert.strictEqual(summarise([]), null);
});

test('acceleration: only real runs count, and slow samples widen the margin', () => {
  const ramp = (rate) => (t) => ({ values: { speed: Math.floor(Math.min(110, Math.max(0, (t - 3) * rate))) } });
  const [fast] = accelerationRuns(drive(20, 10, ramp(10))).filter((r) => r.key === '0-100km');
  near(fast.seconds, 10, 0.2);
  const [slow] = accelerationRuns(drive(20, 1, ramp(10))).filter((r) => r.key === '0-100km');
  near(slow.seconds, 10, 1);
  assert.ok(slow.plusMinus > fast.plusMinus);
  assert.deepStrictEqual(accelerationRuns(drive(120, 2, ramp(1))), [], 'pulling away gently is not a run');
  assert.deepStrictEqual(accelerationRuns([]), []);
});

test('watcher: tells you once per spell, after it has lasted', () => {
  const w = new Watcher();
  const at = (s, values, misfires = []) => w.push({ t: s * 1000, values, misfires }).map((e) => e.key);
  assert.deepStrictEqual(at(0, { coolant: 116 }), [], 'one reading is not enough');
  assert.deepStrictEqual(at(4, { coolant: 117 }), ['overheating']);
  assert.deepStrictEqual(at(5, { coolant: 117 }), []);
  assert.deepStrictEqual(at(6, {}), [], 'a missing reading changes nothing');
  at(7, { coolant: 95 });
  at(8, { coolant: 116 });
  assert.deepStrictEqual(at(12, { coolant: 116 }), ['overheating'], 'a second spell counts again');
  assert.deepStrictEqual(at(13, {}, [{ cylinder: 2, current: 40 }]), [], 'misfires from before the recording');
  assert.deepStrictEqual(at(14, {}, [{ cylinder: 2, current: 46 }]), ['misfire-2']);
  assert.deepStrictEqual(at(15, {}, [{ cylinder: 2, current: 47 }]), []);
});

// ---- recordings ----

const META = { kind: 'drive', car: 'car-test', vin: null, make: null, protocol: 'CAN 11-bit 500k', ignition: 'spark' };

test('recordings: saved as they go, listed, loaded, exported and removed', () => {
  const dir = tmp();
  const store = new Recordings(dir);
  const samples = drive(4000, 1, (t) => ({ values: { rpm: 2000.123456, speed: 50 + (t % 3) } }));
  const rec = store.start(META, new Date('2026-12-21T10:00:00Z'));
  for (const s of samples) rec.push(s);
  assert.deepStrictEqual(store.list(), [], 'not listed while recording');
  const saved = rec.finish();
  assert.strictEqual(rec.finish(), null, 'finishing twice is harmless');
  assert.strictEqual(saved.summary.samples, 4001);
  const [listed] = store.list();
  assert.strictEqual(listed.id, saved.id);
  const loaded = store.load(saved.id, 500);
  assert.ok(loaded.samples.length <= 502);
  assert.strictEqual(loaded.samples.at(-1).t, samples.at(-1).t);
  assert.strictEqual(loaded.samples[0].values.rpm, 2000.123);
  assert.strictEqual(store.csv(saved.id).trim().split('\r\n').length, 4002, 'the CSV has every sample');
  assert.throws(() => store.load('../evil'), /Bad recording id/);
  store.remove(saved.id);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
  fs.rmSync(dir, { recursive: true });
});

test('recordings: a crash keeps the drive; short or abandoned ones are dropped', () => {
  const dir = tmp();
  const crashed = new Recordings(dir).start(META, new Date('2026-12-21T10:00:00Z'));
  for (const s of drive(30, 1, () => ({ values: { speed: 36 } }))) crashed.push(s);
  crashed.flush();
  fs.appendFileSync(crashed.store.file(crashed.meta.id, 'jsonl'), '{"t":99999,"val'); // cut off mid-line
  const store = new Recordings(dir);
  const [found] = store.list();
  assert.strictEqual(found.summary.samples, 31);
  near(found.summary.km, 0.3, 0.001);

  const short = store.start(META, new Date('2026-12-21T11:00:00Z'));
  short.push({ t: 1, values: { rpm: 800 }, misfires: [] });
  assert.strictEqual(short.finish(), null);
  const abandoned = store.start({ ...META, kind: 'check' }, new Date('2026-12-21T12:00:00Z'));
  for (const s of drive(30, 1, () => ({ values: { speed: 0 } }))) abandoned.push(s);
  abandoned.flush();
  assert.strictEqual(abandoned.finish({}, { discard: true }), null);
  assert.strictEqual(store.list().length, 1);
  // The app was closed half way through a check: no result, so not listed.
  const cut = new Recordings(dir).start({ ...META, kind: 'check' }, new Date('2026-12-21T13:00:00Z'));
  for (const s of drive(30, 1, () => ({ values: { speed: 0 } }))) cut.push(s);
  cut.flush();
  assert.strictEqual(store.list().length, 1);
  fs.rmSync(dir, { recursive: true });
});

test('CSV: a drive of many hours exports', () => {
  const samples = Array.from({ length: 200000 }, (_, i) => ({ t: i * 100, values: { rpm: 900, o2_14: 0.5 }, misfires: [{ cylinder: 1, current: 0 }] }));
  const [head] = samplesToCsv(samples).split('\r\n', 1);
  assert.match(head, /o2_14,misfires_cyl1$/);
});

// ---- units and settings ----

test('units: text in miles or kilometres', () => {
  assert.strictEqual(units.speed(100, 'mph'), '62 mph');
  assert.strictEqual(units.speed(100), '100 km/h');
  assert.strictEqual(units.distance(84688, 'mph'), '52,623 miles');
  assert.strictEqual(units.economy(100, 7, 'mph'), '40 mpg');
  assert.strictEqual(units.economy(100, 7), '7.0 l/100 km');
  assert.strictEqual(units.economy(0, 1), null);
});

test('settings: remembered, and only known values are taken', () => {
  const dir = tmp();
  const file = path.join(dir, 'settings.json');
  const s = new Settings(file, { units: 'mph' });
  assert.strictEqual(s.get('units'), 'mph');
  s.set('units', 'km');
  assert.strictEqual(new Settings(file, { units: 'mph' }).get('units'), 'km');
  assert.throws(() => s.set('units', 'furlongs'), /Invalid setting/);
  assert.throws(() => s.set('__proto__', 'km'), /Invalid setting/);
  fs.writeFileSync(file, '{broken');
  assert.strictEqual(new Settings(file).get('units'), 'km');
  fs.rmSync(dir, { recursive: true });
});
