// Buying check, MOT outlook and the fault timeline, on demo scans with
// hand-made changes.
const test = require('node:test');
const assert = require('node:assert');
const { scan } = require('../src/scan');
const { ReplayElm } = require('../src/replay');
const { buyingCheck, motOutlook, mileageEvidence } = require('../src/carCheck');
const { faultTimeline } = require('../src/history');
const { buildAdvice } = require('../src/advice');
const { reportText } = require('../src/reportText');

const s1 = () => scan(new ReplayElm());
const boxster = () => scan(ReplayElm.boxster());
const item = (c, re) => c.items.find((i) => re.test(i.title));

// The S1 scan with every fault, misfire and unfinished self-test taken out.
async function cleanCar() {
  const r = await s1();
  r.voltage = 12.6;
  r.engine.memory.faults = [];
  r.engine.misfires = [];
  for (const m of r.engine.monitor.readiness) m.complete = true;
  for (const m of r.modules) m.faults = [];
  r.engine.data = { ...r.engine.data, warmupsSinceClear: 255, distanceSinceClear: 9000 };
  return r;
}

test('buying check: a clean car is fine, with nothing to ask', async () => {
  const c = buyingCheck(await cleanCar());
  assert.strictEqual(c.overall, 'ok', JSON.stringify(c.items.filter((i) => i.status !== 'ok')));
  assert.deepStrictEqual(c.questions, []);
  assert.match(item(c, /not cleared recently/).what, /9,000 km and 255 or more warm-ups/);
});

test('buying check: the S1 demo raises its faults, misfires and mileage', async () => {
  const c = buyingCheck(await s1(), { units: 'mph' });
  assert.strictEqual(c.overall, 'ask');
  assert.ok(item(c, /Misfires on cylinder 1/));
  assert.ok(item(c, /Self-tests not finished/));
  assert.match(item(c, /Odometer should show more than/).title, /52,623 miles/);
  assert.ok(item(c, /ABS and stability control: 2 faults/));
  // Everything to ask about comes with a question, and the list says when it leaves some out.
  assert.strictEqual(c.questions.length, c.items.filter((i) => i.status === 'ask').length);
  assert.match(item(c, /^5 stored faults across all systems/).what, /and 1 more\. See/);
  // Worst first.
  const rank = { bad: 0, ask: 1, unknown: 2, ok: 3 };
  assert.deepStrictEqual(c.items.map((i) => rank[i.status]), c.items.map((i) => rank[i.status]).sort());
});

test('buying check: recently cleared codes and left-over permanent codes are red flags', async () => {
  const r = await cleanCar();
  r.engine.data = { ...r.engine.data, warmupsSinceClear: 2, distanceSinceClear: 11 };
  r.engine.permanent = [{ ecu: '7E8', code: 'P0420' }];
  const c = buyingCheck(r);
  assert.strictEqual(c.overall, 'bad');
  assert.match(item(c, /cleared recently/).what, /11 km and 2 warm-ups ago/);
  assert.match(item(c, /Permanent codes/).what, /P0420/);
});

test('buying check: mileage that goes backwards is caught, a few km is not', async () => {
  const r = await s1();
  assert.strictEqual(mileageEvidence(r).conflict, null);
  const [a, b] = r.engine.memory.faults;
  Object.assign(a, { mileageKm: 140000, time: '2024-03-01 10:00:00' });
  const e = mileageEvidence(r);
  assert.strictEqual(e.conflict.before.km, 140000);
  const c = buyingCheck(r);
  assert.strictEqual(c.overall, 'bad');
  assert.match(item(c, /don't add up/).what, /01\/03\/2024 was logged at 140,000 km/);
  Object.assign(a, { mileageKm: b.mileageKm + 20, time: '2026-10-26 07:00:00' });
  assert.strictEqual(mileageEvidence(r).conflict, null);
});

test('buying check: an older car says what it could not read instead of passing it', async () => {
  const c = buyingCheck(await boxster());
  assert.strictEqual(item(c, /ABS and stability control not read/).status, 'unknown');
  assert.strictEqual(item(c, /Airbags not read/).status, 'unknown');
  assert.strictEqual(item(c, /VIN not reported/).status, 'unknown');
  assert.strictEqual(item(c, /No mileage/).status, 'unknown');
  assert.match(item(c, /^1 fault waiting to be confirmed/).what, /P0130/);
  assert.ok(c.questions.some((q) => /P0130/.test(q)));
  assert.strictEqual(buyingCheck({ error: 'no answer' }), null);
});

test('MOT outlook: only a lit engine light is a certain fail', async () => {
  const clean = await cleanCar();
  assert.strictEqual(motOutlook(clean).overall, 'ok');
  // Unfinished self-tests are not part of a UK MOT.
  clean.engine.monitor.readiness[0].complete = false;
  assert.strictEqual(motOutlook(clean).overall, 'ok');
  clean.engine.stored = [{ ecu: '7E8', code: 'P0420' }];
  assert.strictEqual(motOutlook(clean).overall, 'ask');
  clean.engine.monitor.mil = true;
  assert.strictEqual(motOutlook(clean).overall, 'bad');
  const s = motOutlook(await s1());
  assert.strictEqual(item(s, /ABS/).status, 'ask');
  assert.strictEqual(item(s, /Power steering/).status, 'ok');
  // The S1's misfire is stored under a VAG number, with no standard code of its own.
  assert.match(item(s, /emissions could be high/).what, /P130A, P0301 and misfires on cylinder 1/);
});

test('timeline: tells fixed, returned and unread apart', async () => {
  const base = await s1();
  const at = (day, change = () => {}) => {
    const r = structuredClone(base);
    r.finishedAt = `2026-10-${day}T08:00:00.000Z`;
    r.id = `scan-${day}`;
    change(r);
    return r;
  };
  const abs = (r) => r.modules.find((m) => /ABS/.test(m.name));
  const reports = [
    at('26'),
    at('27', (r) => {
      r.engine.memory.faults = [];
      Object.assign(abs(r), { responded: false, faults: [] });
      r.cleared = { at: r.finishedAt, results: [] };
    }),
    at('28', (r) => {
      r.engine.memory.faults = r.engine.memory.faults.filter((f) => f.number === '16503');
      abs(r).faults = abs(r).faults.slice(0, 1);
    }),
  ];
  const t = faultTimeline([...reports].reverse());
  assert.deepStrictEqual(t.scans.map((s) => s.cleared), [false, true, false]);
  const row = (code) => t.faults.find((f) => f.code === code);
  assert.deepStrictEqual(row('16503').seen, [true, false, true]);
  assert.strictEqual(row('16503').cameBack, true);
  assert.deepStrictEqual(row('15125').seen, [true, false, false]);
  assert.strictEqual(row('15125').now, false);
  assert.deepStrictEqual(row('00625').seen, [true, null, true], 'ABS was not read in the second scan');
  assert.strictEqual(row('00625').cameBack, false);
  assert.deepStrictEqual(row('00909').seen, [true, null, false]);
  assert.deepStrictEqual(faultTimeline([]), { scans: [], faults: [] });

  // Read over standard OBD in one scan and from the engine's memory in the next: one row.
  const obd = at('29', (r) => {
    r.engine.memory.faults = [];
    r.engine.stored = [{ ecu: '7E8', code: 'P0119' }];
  });
  const both = faultTimeline([at('28'), obd]).faults.filter((f) => /P0119/.test(`${f.key}${f.label}`));
  assert.strictEqual(both.length, 1);
  assert.deepStrictEqual(both[0].seen, [true, true]);
  // The same through the code table: VAG 15125 is P0301.
  const generic = at('29', (r) => {
    r.engine.memory.faults = [];
    r.engine.stored = [{ ecu: '7E8', code: 'P0301' }];
  });
  const misfire = faultTimeline([at('28'), generic]).faults.filter((f) => /P0301/.test(`${f.key}${f.label}`));
  assert.deepStrictEqual(misfire.map((f) => f.seen), [[true, true]]);
});

test('units: reports and advice use miles when asked', async () => {
  const r = await s1();
  r.engine.monitor.mil = true;
  r.engine.data.distanceMil = 1000;
  r.advice = buildAdvice(r, { units: 'mph' });
  assert.match(r.advice.items.find((i) => /engine light is on/i.test(i.title)).what, /621 miles with the light on/);
  assert.match(reportText(r, 'mph'), /52,623 miles/);
  assert.match(reportText(r), /84,688 km/);
});
