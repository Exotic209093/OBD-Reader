// Older and rarer OBD-II protocols: K-line (ISO 9141-2, KWP2000), J1850 and
// 29-bit CAN. The Boxster demo car is shaped on a real 2001 Boxster S read
// (K-line, P0130 pending, no VIN); the other replies here are synthetic.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const d = require('../src/decode');
const { scan } = require('../src/scan');
const { clearFaults } = require('../src/clear');
const { LiveSession } = require('../src/live');
const { ReplayElm, kline, bitmap } = require('../src/replay');
const { buildAdvice } = require('../src/advice');
const { reportText } = require('../src/reportText');
const { History, compareReports } = require('../src/history');
const { dataRows, obdCodes } = require('../src/engineData');

const R = (...lines) => lines.join('\r');

// Records every command, with the header in force, so tests can check what was sent.
function spy(elm) {
  const sent = [];
  let header = '7DF';
  const send = elm.send.bind(elm);
  elm.send = (cmd, t) => {
    if (cmd.startsWith('ATSH')) header = cmd.slice(4);
    sent.push({ header, cmd });
    return send(cmd, t);
  };
  return sent;
}

// ---- framing ----

test('K-line / J1850 lines: 3 header bytes and a check byte around the data', () => {
  assert.deepStrictEqual(d.parseMessages('48 6B 10 41 00 BE 3E B8 11 C9', 'iso'), [{ id: '10', data: [0x41, 0x00, 0xbe, 0x3e, 0xb8, 0x11] }]);
  // J1850 PWM (older Ford): 41 6B <source>.
  assert.deepStrictEqual(d.parseMessages('41 6B 10 41 0C 1A F8 00', 'iso'), [{ id: '10', data: [0x41, 0x0c, 0x1a, 0xf8] }]);
  // Adapter chatter is ignored.
  assert.deepStrictEqual(d.parseMessages(R('SEARCHING...', 'BUS INIT: ...OK', 'NO DATA'), 'iso'), []);
});

test('KWP2000 lines: length from the format byte, or a separate length byte', () => {
  assert.deepStrictEqual(d.parseMessages('86 F1 11 41 00 BE 3E B8 11 AA', 'kwp'), [{ id: '11', data: [0x41, 0x00, 0xbe, 0x3e, 0xb8, 0x11] }]);
  assert.deepStrictEqual(d.parseMessages('80 F1 11 03 41 0C 1A 55', 'kwp'), [{ id: '11', data: [0x41, 0x0c, 0x1a] }]);
});

test('29-bit CAN lines: four header bytes, spaced or not, then ISO-TP', () => {
  assert.deepStrictEqual(d.parseMessages('18 DA F1 10 06 41 00 BE 3E A8 13', 'can29'), [{ id: '18DAF110', data: [0x41, 0x00, 0xbe, 0x3e, 0xa8, 0x13] }]);
  assert.deepStrictEqual(d.parseMessages('18DAF110 03 41 05 3F', 'can29'), [{ id: '18DAF110', data: [0x41, 0x05, 0x3f] }]);
  assert.deepStrictEqual(d.parseMessages(R('18 DA F1 10 10 0A 43 04 01 71 01 72', '18 DA F1 10 21 04 20 01 30 00 00 00'), 'can29')[0].data, [0x43, 0x04, 0x01, 0x71, 0x01, 0x72, 0x04, 0x20, 0x01, 0x30]);
});

test('K-line codes: three a line, padded with zeros, over several lines', () => {
  const raw = R(kline(0x43, 0x01, 0x30, 0x03, 0x01, 0x04, 0x20), kline(0x43, 0x01, 0x71, 0x00, 0x00, 0x00, 0x00));
  assert.deepStrictEqual(d.parseObdDtcs(raw, 0x03, 'iso').map((x) => x.code), ['P0130', 'P0301', 'P0420', 'P0171']);
  // CAN keeps its count byte.
  assert.deepStrictEqual(d.parseObdDtcs('7E8 04 43 01 01 30', 0x03).map((x) => x.code), ['P0130']);
});

test('K-line VIN comes in five numbered lines', () => {
  const vin = 'WP0ZZZ98Z1S600123';
  const bytes = [0, 0, 0, ...Buffer.from(vin, 'latin1')];
  const raw = R(...[0, 1, 2, 3, 4].map((i) => kline(0x49, 0x02, i + 1, ...bytes.slice(i * 4, i * 4 + 4))).reverse());
  assert.strictEqual(d.parseVin(raw, 'iso'), vin);
});

test('supported PID bitmaps', () => {
  const s = d.parseSupported(kline(0x41, 0x00, ...bitmap([0x01, 0x0c, 0x14, 0x20])), 0x00, 'iso');
  assert.deepStrictEqual([...s].sort((a, b) => a - b), [0x01, 0x0c, 0x14, 0x20]);
  assert.deepStrictEqual([...d.parseSupported('7E8 06 41 20 80 00 00 01', 0x20)], [0x21, 0x40]);
});

test('ECU roles from reply addresses', () => {
  assert.strictEqual(d.ecuRole('7E8'), 'Engine');
  assert.strictEqual(d.ecuRole('7E9'), 'Gearbox');
  assert.strictEqual(d.ecuRole('10', 'iso'), 'Engine');
  assert.strictEqual(d.ecuRole('18', 'iso'), 'Gearbox');
  assert.strictEqual(d.ecuRole('18DAF110', 'can29'), 'Engine');
});

// ---- the Boxster demo car (ISO 9141-2) ----

test('K-line car: engine scan with standard OBD-II, read-only', async () => {
  const elm = ReplayElm.boxster();
  const sent = spy(elm);
  const r = await scan(elm);

  assert.strictEqual(r.error, undefined);
  assert.deepStrictEqual(r.protocol, { number: 3, name: 'ISO 9141-2 (K-line)', framing: 'iso' });
  assert.strictEqual(r.coverage, 'engine');
  assert.strictEqual(r.adapterName, 'OBDLink EX r2.7.1');
  assert.strictEqual(r.voltage, 12);
  assert.strictEqual(r.vin, null);
  assert.match(r.carKey, /^car-[0-9a-z]+$/);
  assert.deepStrictEqual(r.ecus, [{ id: '10', role: 'Engine' }]);
  assert.deepStrictEqual(r.engine.pending, [{ ecu: '10', code: 'P0130' }]);
  assert.deepStrictEqual(r.engine.stored, []);
  assert.strictEqual(r.engine.monitor.mil, false);
  assert.deepStrictEqual(r.engine.monitor.readiness.filter((m) => !m.complete).map((m) => m.name), ['Evaporative system']);
  assert.strictEqual(r.engine.data.obdStandard, 'EOBD (Europe)');
  assert.strictEqual(r.engine.data.o2_14, 0.45);
  assert.strictEqual(r.engine.data.ltft, 4.6875);
  assert.deepStrictEqual(r.engine.misfires, [], 'K-line has no CAN-style misfire counters');
  assert.deepStrictEqual(r.modules, []);
  assert.ok(r.engine.memory.obdOnly);

  const cmds = sent.map((s) => s.cmd);
  assert.ok(!cmds.some((c) => c === '04' || c.startsWith('14')), 'never clears');
  assert.ok(!cmds.some((c) => c.startsWith('ATSH') || c.startsWith('ATCRA')), 'no CAN headers on K-line');
  assert.ok(!cmds.some((c) => /^01(?:[0-9A-F]{2}){2,}$/.test(c)), 'one PID per request on K-line');
  assert.ok(!cmds.some((c) => /^06/.test(c)), 'no mode 06 on K-line');
});

test('K-line car: protocol hint skips the slow search', async () => {
  const elm = ReplayElm.boxster();
  const sent = spy(elm);
  const r = await scan(elm, () => {}, { hint: 3 });
  assert.strictEqual(r.protocol.number, 3);
  const cmds = sent.map((s) => s.cmd);
  assert.ok(!cmds.includes('ATSP0') && !cmds.includes('ATSP6'));
  assert.ok(cmds.includes('ATSP3'));
});

test('K-line car: the same car gets the same key on every scan', async () => {
  const a = await scan(ReplayElm.boxster());
  const b = await scan(ReplayElm.boxster(), () => {}, { hint: 3 });
  assert.strictEqual(a.carKey, b.carKey);
  const s1 = await scan(new ReplayElm());
  assert.strictEqual(s1.carKey, 'WAUZZZ8X4GB012345', 'VIN cars keep their VIN as key');
});

test('K-line car: advice, engine data and text report', async () => {
  const r = await scan(ReplayElm.boxster());
  r.finishedAt = '2026-12-10T19:00:00.000Z';
  r.advice = buildAdvice(r);
  const codes = r.advice.items.map((i) => i.code);
  assert.ok(codes.includes('P0130'));
  assert.ok(r.advice.items.some((i) => i.title === 'Battery voltage low'), '12.0 V with the engine off is low');
  assert.strictEqual(r.advice.overall, 'caution');

  const rows = dataRows(r.engine);
  const row = (k) => rows.find((x) => x.key === k);
  assert.strictEqual(row('o2_14').label, 'Bank 1 sensor 1');
  assert.strictEqual(row('o2_18').label, 'Bank 2 sensor 1');
  assert.strictEqual(row('o2_14').text, '0.45 V');
  assert.strictEqual(row('rpm').text, 'Not running');
  assert.strictEqual(row('coolant').text, '20 °C');

  r.carName = '2001 Boxster S';
  const t = reportText(r);
  assert.match(t, /Car: 2001 Boxster S/);
  assert.match(t, /VIN: not reported by the car/);
  assert.match(t, /Adapter: OBDLink EX r2\.7\.1/);
  assert.match(t, /Protocol: ISO 9141-2 \(K-line\)/);
  assert.match(t, /Coverage: engine and emissions only/);
  assert.match(t, /P0130 \(pending\)/);
  assert.match(t, /Bank 1 sensor 1: 0\.45 V/);
});

test('K-line car: clearing sends mode 04 without CAN headers; modules refused', async () => {
  const elm = ReplayElm.boxster();
  const sent = spy(elm);
  const out = await clearFaults(elm, { engine: true, modules: [{ name: 'ABS', tx: '713', rx: '77D', protocol: 'uds' }] }, () => {}, { hint: 3 });
  assert.deepStrictEqual(out.results.map((x) => [x.name, x.ok]), [['Engine (OBD)', true], ['ABS', false]]);
  assert.match(out.results[1].error, /not reachable/);
  const cmds = sent.map((s) => s.cmd);
  assert.ok(cmds.includes('04'));
  assert.ok(!cmds.some((c) => c.startsWith('ATSH') || c.startsWith('14')));
});

test('K-line car: live data polls one PID at a time, oxygen sensors included', async () => {
  const elm = ReplayElm.boxster(() => {}, 0, { live: true });
  const sent = spy(elm);
  const samples = [];
  let info = null;
  const live = new LiveSession(elm, (s) => {
    samples.push(s);
    if (samples.length === 2) live.stop();
  });
  live.onInfo = (i) => (info = i);
  await live.start();
  assert.strictEqual(info.protocol, 3);
  assert.ok(samples[0].values.rpm > 0);
  assert.strictEqual(typeof samples[0].values.o2_14, 'number');
  assert.strictEqual(typeof samples[0].values.o2_18, 'number');
  assert.deepStrictEqual(samples[0].misfires, []);
  assert.ok(!sent.some((s) => /^01(?:[0-9A-F]{2}){2,}$/.test(s.cmd)), 'no grouped requests on K-line');
});

// ---- other protocols (synthetic) ----

test('29-bit CAN car: engine scan with the count byte kept', async () => {
  const elm = new ReplayElm(() => {}, 0, {
    ATDPN: 'A7',
    '7DF:0100': R('SEARCHING...', '18 DA F1 10 06 41 00 BE 3E A8 11', '18 DA F1 18 06 41 00 80 00 00 00'),
    '7DF:0101': '18 DA F1 10 06 41 01 81 07 65 00',
    '7DF:03': '18 DA F1 10 04 43 01 01 71',
    '7DF:07': '18 DA F1 10 02 47 00',
  }, { coding: null, pids: null });
  const r = await scan(elm);
  assert.strictEqual(r.protocol.framing, 'can29');
  assert.strictEqual(r.coverage, 'engine');
  assert.deepStrictEqual(r.ecus.map((e) => e.role), ['Engine', 'Gearbox']);
  assert.strictEqual(r.engine.monitor.mil, true);
  assert.deepStrictEqual(r.engine.stored.map((x) => x.code), ['P0171']);
});

test('KWP2000 fast-init car', async () => {
  const kwp = (...data) => {
    const bytes = [0x80 | data.length, 0xf1, 0x11, ...data];
    return [...bytes, bytes.reduce((a, b) => a + b, 0) & 0xff].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
  };
  const elm = new ReplayElm(() => {}, 0, {
    ATDPN: 'A5',
    '7DF:0100': R('SEARCHING...', kwp(0x41, 0x00, 0x98, 0x18, 0x00, 0x01)),
    '7DF:0101': kwp(0x41, 0x01, 0x82, 0x07, 0x65, 0x00),
    '7DF:03': kwp(0x43, 0x03, 0x01, 0x04, 0x20, 0x00, 0x00),
  }, { coding: null, pids: null });
  const r = await scan(elm);
  assert.strictEqual(r.protocol.name, 'KWP2000 fast init (K-line)');
  assert.deepStrictEqual(r.engine.stored.map((x) => x.code), ['P0301', 'P0420']);
  assert.deepStrictEqual(r.ecus, [{ id: '11', role: 'Engine' }]);
});

// ---- history for cars without a VIN ----

test('history groups cars without a VIN by car key and never mixes cars', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obd-car-'));
  try {
    const h = new History(dir);
    const s1 = await scan(new ReplayElm());
    s1.finishedAt = '2026-12-01T10:00:00.000Z';
    h.save(s1);
    assert.strictEqual(h.latest(null), null, 'no key, no comparison with some other car');

    const box = await scan(ReplayElm.boxster());
    box.finishedAt = '2026-12-10T19:00:00.000Z';
    assert.strictEqual(h.latest(box.carKey), null, 'first Boxster scan has nothing to compare with');
    h.save(box);
    assert.strictEqual(h.lastProtocol(), 3);

    const again = await scan(ReplayElm.boxster());
    const prev = h.latest(again.carKey);
    assert.strictEqual(prev.finishedAt, box.finishedAt);
    const cmp = compareReports(prev, again);
    assert.deepStrictEqual(cmp.still.map((x) => x.label.split(' ')[0]), ['P0130']);

    assert.match(h.carName(box), /Car without VIN \(ISO 9141-2\)/);
    h.nameCar(box.carKey, '  2001   Boxster S ');
    assert.strictEqual(h.carName(box), '2001 Boxster S');
    const listed = h.list().find((x) => x.car === box.carKey);
    assert.deepStrictEqual([listed.carName, listed.named, listed.coverage], ['2001 Boxster S', true, 'engine']);
    h.nameCar(box.carKey, '');
    assert.match(h.carName(box), /Car without VIN/);
    assert.throws(() => h.nameCar('../x', 'evil'), /Bad car id/);

    h.addRepair(box.carKey, 'new front oxygen sensor');
    assert.deepStrictEqual(h.repairs(box.carKey).map((x) => x.note), ['new front oxygen sensor']);
    assert.deepStrictEqual(h.repairs(s1.carKey), []);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('advice: codes cleared recently', () => {
  const r = {
    voltage: 12.6,
    engine: {
      monitor: { mil: false, readiness: [{ name: 'Catalyst', complete: false }] },
      rpm: 0,
      stored: [],
      pending: [],
      permanent: [],
      misfires: [],
      data: { distanceSinceClear: 12, warmupsSinceClear: 2 },
      memory: { name: 'Engine', faults: [] },
    },
    modules: [],
  };
  const a = buildAdvice(r);
  assert.strictEqual(a.items.length, 1, 'the cleared note replaces the readiness note');
  assert.strictEqual(a.items[0].title, 'Fault codes were cleared recently');
  assert.match(a.items[0].what, /12 km and 2 warm-ups ago/);
  r.engine.data = { distanceSinceClear: 4000, warmupsSinceClear: 200 };
  assert.match(buildAdvice(r).items[0].title, /self-tests not finished/);
});

test('OBD codes are listed once each, with every status and the reporting unit', () => {
  const report = {
    ecus: [{ id: '10', role: 'Engine' }],
    engine: {
      memory: { faults: [{ sae: 'P0300 00' }] },
      stored: [{ ecu: '10', code: 'P0130' }, { ecu: '10', code: 'P0300' }],
      permanent: [{ ecu: '10', code: 'P0130' }],
      pending: [{ ecu: '10', code: 'P1D99' }],
    },
  };
  const rows = obdCodes(report);
  assert.deepStrictEqual(rows.map((r) => r.code), ['P0130', 'P1D99'], 'P0300 is already in the engine memory list');
  assert.deepStrictEqual(rows[0].kinds, ['stored', 'permanent']);
  assert.strictEqual(rows[0].unit, 'Engine');
  assert.ok(rows[0].description);
  assert.strictEqual(rows[1].description, null);
  assert.match(rows[1].family, /car maker/);
});

test('advice for an unknown code names its system and says when the maker defines it', () => {
  const engine = { name: 'Engine', responded: true, faults: [] };
  const r = {
    vin: null,
    voltage: 12.6,
    modules: [],
    engine: { memory: engine, stored: [{ ecu: '10', code: 'P1D99' }], pending: [], permanent: [], misfires: [], monitor: null, data: {} },
  };
  const item = buildAdvice(r).items.find((i) => /P1D99/.test(i.code));
  assert.match(item.title, /^Unknown engine\/powertrain fault P1D99/);
  assert.match(item.what, /set by the car maker/);
});
