// Developer tools (src/explore.js, exploreStore.js, codingCli.js). Synthetic
// replies only: the demo S1 modules in replay.js are made up.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const isotp = require('../src/isotp');
const cat = require('../src/codingCatalog');
const { READ_SIDS } = require('../src/scan');
const { ReplayElm, createDemoCoding } = require('../src/replay');
const ex = require('../src/explore');
const { ExploreStore, defaultDir } = require('../src/exploreStore');
const cli = require('../src/codingCli');

const R = (...lines) => lines.join('\r');
const VIN = 'WAUZZZ8X4GB012345';
const C09 = '08180A3E0C00A00800040040E80C00102D08003000001400000000000000';
const AUDI = cat.platformById('audi-8x');
const CAR = {
  '7DF:0100': '7E8 06 41 00 BE 3E A8 13',
  '7DF:0902': R('7E8 10 14 49 02 01 57 41 55', '7E8 21 5A 5A 5A 38 58 34 47', '7E8 22 42 30 31 32 33 34 35'),
};
const EXTRA = { name: 'Extra (7A0)', tx: '7A0', rx: '7A8' };
const history = { carMemory: (vin) => ({ found: vin === VIN ? [EXTRA] : null, silent: [] }) };

const demo = (options) => {
  const sim = createDemoCoding(options);
  return { sim, elm: new ReplayElm(() => {}, 0, undefined, { coding: sim }) };
};
const withByte = (hex, i, b) => hex.slice(0, i * 2) + isotp.toHex([b]) + hex.slice(i * 2 + 2);

// Every command the adapter receives: AT/ST as is, the rest as header:cmd.
function recording(elm) {
  const sent = [];
  let header = '7DF';
  const send = elm.send.bind(elm);
  elm.send = (cmd, t) => {
    if (cmd === 'ATZ') header = '7DF';
    if (cmd.startsWith('ATSH')) header = cmd.slice(4);
    sent.push(/^(AT|ST)/.test(cmd) ? cmd : `${header}:${cmd}`);
    return send(cmd, t);
  };
  return sent;
}
const carBound = (sent) => sent.filter((c) => /^[0-9A-F]{3}:/.test(c));

const ONOFF = [{ label: 'Off', value: 0 }, { label: 'On', value: 0x80 }];
const FEATS = [
  { id: 't.fog', platform: 'audi-8x', module: '09', did: 0x0600, byte: 14, mask: 0x80, options: ONOFF, category: 'Lights', name: 'Fog cornering', description: '', needs: null, partNumbers: null, source: 'test', verified: false },
  { id: 't.far', platform: 'audi-8x', module: '09', did: 0x0600, byte: 40, mask: 0x80, options: ONOFF, category: 'Lights', name: 'Far away', description: '', needs: null, partNumbers: null, source: 'test', verified: false },
];

test('adapter info: OBDLink (STN) and plain ELM327', async () => {
  const stn = await ex.adapterInfo(demo().elm);
  const { raw, ...info } = stn;
  assert.deepStrictEqual(info, {
    ati: 'ELM327 v1.4b',
    sti: 'STN1130 v4.6.4',
    stdi: 'OBDLink SX r4.2',
    stn: true,
    firmware: 'v4.6.4',
    voltage: 12.6,
    stpx: { expected: true, note: 'STPX is documented for STN firmware 4.x and later, so v4.6.4 should have it. Not yet tried on this cable.' },
  });
  assert.deepStrictEqual(Object.keys(raw), ['ATI', 'STI', 'STDI', 'ATRV']);

  const elm = new ReplayElm(() => {}, 0, { ATI: 'ELM327 v1.5', ATRV: '12.2V' });
  const sent = recording(elm);
  const plain = await ex.adapterInfo(elm);
  assert.deepStrictEqual([plain.ati, plain.sti, plain.stdi, plain.stn, plain.firmware, plain.voltage, plain.stpx.expected], ['ELM327 v1.5', null, null, false, null, 12.2, false]);
  assert.match(plain.stpx.note, /Plain ELM327/);
  assert.deepStrictEqual(carBound(sent), [], 'talks to the adapter only');

  const old = await ex.adapterInfo(new ReplayElm(() => {}, 0, { ATI: 'ELM327 v1.4b', STI: 'STN1110 v3.2.1', ATRV: '12.4V' }));
  assert.deepStrictEqual([old.stn, old.firmware, old.stpx.expected], [true, 'v3.2.1', false]);
});

test('identify reads every identification DID, text trimmed, FAZIT and coding as hex', async () => {
  const { elm } = demo();
  const r = await ex.identify(elm, (vin) => ex.identModules(vin, history));
  assert.deepStrictEqual([r.vin, r.platform, r.stn, r.voltage], [VIN, 'audi-8x', true, 12.6]);
  assert.deepStrictEqual(r.modules.map((m) => [m.key, m.tx, m.responded]), [['09', '70E', true], ['17', '714', true], ['46', '70A', true], [undefined, '7A0', false]]);
  const [m09, m17, m46, extra] = r.modules;
  assert.deepStrictEqual(m09.ident, {
    partNo: '8X0907063AH',
    swVersion: '0560',
    hwPartNo: '8X0907063A',
    hwVersion: 'H07',
    systemName: 'BCM PQ25 H+4',
    odxFile: 'EV_BCMPQ25HELLA',
    odxVersion: '001017',
    serial: '00000521601734',
    fazit: Buffer.from('HLA-HEL11.08.1501234567').toString('hex').toUpperCase(),
    workshopName: 'J519',
  });
  assert.strictEqual(m09.coding, C09);
  assert.deepStrictEqual(m09.errors, {});
  assert.strictEqual(m17.ident.odxFile, 'EV_KombiPQ25VDO', 'trailing nulls trimmed');
  assert.deepStrictEqual([m46.ident.serial, m46.errors], [null, { F18C: 'request out of range' }]);
  assert.deepStrictEqual([extra.name, extra.coding, extra.ident.partNo], ['Extra (7A0)', null, null]);

  // A silent module is asked once, not for every DID.
  const sent = recording(elm);
  await ex.identify(elm, [EXTRA]);
  assert.deepStrictEqual(carBound(sent).filter((c) => c.startsWith('7A0:')), ['7A0:22F187']);
  // A history that can't be read only loses the remembered modules.
  assert.strictEqual(ex.identModules(VIN, { carMemory: () => { throw new Error('bad file'); } }).length, 3);
});

test('module addresses are checked before anything is sent', async () => {
  const { elm } = demo();
  const sent = recording(elm);
  for (const bad of [{ tx: '70E\rATMA', rx: '778' }, { tx: '70E', rx: '77' }, { tx: ['70E'], rx: '778' }, null]) {
    await assert.rejects(ex.identify(elm, [bad]), /Bad module address/);
    await assert.rejects(ex.snapshot(elm, { modules: [{ ...bad, dids: [0x0600] }] }), /Bad module address/);
    await assert.rejects(ex.sweepDids(elm, bad, { from: 0, to: 1 }), /Bad module address/);
  }
  await assert.rejects(ex.snapshot(elm, { modules: [{ tx: '70E', rx: '778', dids: ['06000'] }] }), /Bad DID/);
  await assert.rejects(ex.sweepDids(elm, { tx: '70E', rx: '778' }, { from: '00FF', to: '0000' }), /low to high/);
  await assert.rejects(ex.sweepDids(elm, { tx: '70E', rx: '778' }, { list: ['00A1', 'xyz'] }), /Bad DID xyz/);
  await assert.rejects(ex.sweepDids(elm, { tx: '70E', rx: '778' }, { list: [] }), /1 to 65536/);
  assert.deepStrictEqual(sent, [], 'nothing reached the adapter');
});

test('DID sweep finds DIDs, skips NRC 31, keeps other refusals, reports progress', async () => {
  const { elm } = demo();
  const sent = recording(elm);
  const progress = [];
  const r = await ex.sweepDids(elm, { name: '09', tx: '70E', rx: '778' }, { from: '0000', to: '00FF', onProgress: (label, info) => info && progress.push(info) });
  assert.deepStrictEqual(r.dids, { '00A1': '1E', '00A2': '0A' });
  assert.deepStrictEqual(r.refused, { '00A0': 0x33 }, 'NRC 31 (no such DID) is not recorded');
  assert.deepStrictEqual([r.vin, r.tx, r.rx, r.from, r.to, r.total, r.asked, r.silent], [VIN, '70E', '778', '0000', '00FF', 256, 256, false]);
  assert.deepStrictEqual(progress.slice(0, -1).map((p) => p.did), ['0000', '0040', '0080', '00C0'], 'every 0x40 ids');
  assert.deepStrictEqual(progress.at(-1), { done: 256, total: 256 });
  // Short timeout while sweeping, normal one restored after.
  const st = sent.filter((c) => c.startsWith('ATST'));
  assert.deepStrictEqual(st, ['ATST FF', 'ATST 10', 'ATST FF']);
  assert.ok(sent.indexOf('ATST 10') < sent.indexOf('70E:220000') && sent.lastIndexOf('ATST FF') > sent.indexOf('70E:2200FF'));
  assert.strictEqual(carBound(sent).filter((c) => c.startsWith('70E:22')).length, 256);
  assert.strictEqual(r.transcript.length, carBound(sent).length, 'every exchange is in the transcript');

  // An explicit list works too.
  const listed = await ex.sweepDids(elm, { tx: '70E', rx: '778' }, { list: [0x00a2, '0600', 'F187'] });
  assert.deepStrictEqual(Object.keys(listed.dids), ['00A2', '0600', 'F187']);
  assert.strictEqual(listed.from, undefined);
});

test('DID sweep stops on a silent module', async () => {
  const { elm } = demo();
  const sent = recording(elm);
  const r = await ex.sweepDids(elm, { tx: '7A0', rx: '7A8' }, { from: '0000', to: 'FFFF' });
  assert.deepStrictEqual([r.silent, r.asked, r.total, r.dids, r.refused], [true, 8, 0x10000, {}, {}]);
  assert.strictEqual(carBound(sent).filter((c) => c.startsWith('7A0:')).length, 8);
  assert.strictEqual(sent.filter((c) => c.startsWith('ATST')).at(-1), 'ATST FF');
  const short = await ex.sweepDids(elm, { tx: '7A0', rx: '7A8' }, { list: ['0600', '0601'] });
  assert.deepStrictEqual([short.silent, short.asked], [true, 2]);
  const stopped = await ex.sweepDids(elm, { tx: '70E', rx: '778' }, { from: 0, to: 0xff, signal: AbortSignal.abort() });
  assert.deepStrictEqual([stopped.stopped, stopped.asked], [true, 0]);
});

test('DID sweep retries once on response pending or busy, and keeps late answers', async () => {
  const elm = new ReplayElm(() => {}, 0, {
    ...CAR,
    '70E:220001': '778 04 62 00 01 AA',
    '70E:220002': '778 03 7F 22 31',
    // A late answer to an earlier request still counts, under its own DID.
    '70E:220006': R('778 04 62 00 07 CC', '778 03 7F 22 31'),
  });
  const scripted = {
    220003: ['778 03 7F 22 78', '778 04 62 00 03 BB'],
    220004: ['778 03 7F 22 21', '778 03 7F 22 22'],
    220005: ['778 03 7F 22 78', '778 03 7F 22 78'],
  };
  const base = elm.send.bind(elm);
  elm.send = (cmd, t) => (scripted[cmd] && scripted[cmd].length ? Promise.resolve(scripted[cmd].shift()) : base(cmd, t));
  const sent = recording(elm);
  const r = await ex.sweepDids(elm, { tx: '70E', rx: '778' }, { from: '0001', to: '0006', pendingMs: 0 });
  assert.deepStrictEqual(r.dids, { '0001': 'AA', '0003': 'BB', '0007': 'CC' });
  assert.deepStrictEqual(r.refused, { '0004': 0x22, '0005': 0x78 });
  assert.strictEqual(r.silent, false);
  // Each retry goes out at the normal timeout, then back to the short one.
  const i = sent.indexOf('70E:220003');
  assert.deepStrictEqual(sent.slice(i, i + 4), ['70E:220003', 'ATST FF', '70E:220003', 'ATST 10']);
  assert.strictEqual(carBound(sent).filter((c) => c === '70E:220005').length, 2, 'only one retry');
});

test('snapshot reads the catalogue DIDs, or a given list, and records errors per DID', async () => {
  const { elm } = demo();
  const s = await ex.snapshot(elm);
  assert.deepStrictEqual([s.vin, s.platform], [VIN, 'audi-8x']);
  assert.deepStrictEqual(s.modules.map((m) => [m.key, m.name, m.tx, m.rx, m.responded, Object.keys(m.data)]), [
    ['09', '09 Central electrics', '70E', '778', true, ['0600']],
    ['17', '17 Instruments', '714', '77E', true, ['0600']],
    ['46', '46 Comfort', '70A', '774', true, ['0600']],
  ]);
  assert.strictEqual(s.modules[0].data['0600'], C09);

  const sent = recording(elm);
  const t = await ex.snapshot(elm, {
    modules: [
      { name: 'BCM', tx: '70e', rx: '778', dids: ['0600', 0x00a1, 0x1234] },
      { name: 'Nobody', tx: '7A0', rx: '7A8', dids: [0x0600, 0x0601] },
    ],
  });
  const [bcm, nobody] = t.modules;
  assert.deepStrictEqual([bcm.key, bcm.tx, bcm.data, bcm.errors], ['09', '70E', { '0600': C09, '00A1': '1E' }, { 1234: 'request out of range' }]);
  assert.deepStrictEqual([nobody.responded, nobody.data, nobody.errors], [false, {}, { '0600': 'no answer', '0601': 'no answer' }]);
  assert.deepStrictEqual(carBound(sent).filter((c) => c.startsWith('7A0:')), ['7A0:220600'], 'a silent module is asked once');
});

test('diffSnapshots: one entry per changed byte with bits, length changes, added and removed', () => {
  const a = {
    at: 'T1',
    modules: [
      { key: '09', name: '09 Central electrics', tx: '70E', data: { '0600': '0A00FF', '00A1': '1E', '00A2': '01' }, errors: {} },
      { name: 'Old', tx: '7A0', data: { '0100': 'AA' } },
    ],
  };
  const b = { at: 'T2', modules: [{ key: '09', name: '09 Central electrics', tx: '70e', data: { '0600': '0880F0', '00a1': '1E1E', '00A3': '05' }, errors: { '00A2': 'no answer' } }] };
  const head = { key: '09', name: '09 Central electrics', tx: '70E', at: 'T2' };
  const bit = (n, before, after) => ({ bit: n, mask: 1 << n, before, after });
  assert.deepStrictEqual(ex.diffSnapshots(a, b), [
    { ...head, did: '00A1', lengthChanged: true, before: '1E', after: '1E1E' },
    { ...head, did: '00A2', removed: true, before: '01', error: 'no answer' },
    { ...head, did: '00A3', added: true, after: '05' },
    { ...head, did: '0600', byte: 0, before: 0x0a, after: 0x08, bits: [bit(1, 1, 0)] },
    { ...head, did: '0600', byte: 1, before: 0x00, after: 0x80, bits: [bit(7, 0, 1)] },
    { ...head, did: '0600', byte: 2, before: 0xff, after: 0xf0, bits: [bit(0, 1, 0), bit(1, 1, 0), bit(2, 1, 0), bit(3, 1, 0)] },
    { name: 'Old', tx: '7A0', did: '0100', removed: true, before: 'AA', at: 'T2' },
  ]);
  assert.deepStrictEqual(ex.diffSnapshots(a, a), [], 'no changes');
  assert.deepStrictEqual(ex.diffSnapshots(null, { at: 'T', modules: [] }), []);
});

test('featureTemplate builds a catalogue entry that passes featureProblems', () => {
  const change = { key: '09', name: '09 Central electrics', tx: '70E', did: '0600', byte: 14, before: 0x00, after: 0x80, bits: [{ bit: 7, mask: 0x80, before: 0, after: 1 }], at: '2026-11-12T10:00:00.000Z' };
  const f = ex.featureTemplate(change, { platform: 'audi-8x', name: 'Fog cornering (test)', category: 'Lights' });
  assert.deepStrictEqual(f, {
    id: 'audi-8x.09.fog-cornering-test',
    platform: 'audi-8x',
    module: '09',
    did: 0x0600,
    byte: 14,
    mask: 0x80,
    options: [{ label: 'Off', value: 0x00 }, { label: 'On', value: 0x80 }],
    category: 'Lights',
    name: 'Fog cornering (test)',
    description: 'Found by comparing two snapshots: byte 14 went from 0x00 to 0x80 (bit 7). Check what it does on the car before relying on it.',
    needs: null,
    partNumbers: null,
    source: 'snapshot diff 2026-11-12T10:00:00.000Z',
    verified: false,
  });
  assert.deepStrictEqual(cat.featureProblems(f, AUDI), []);
  assert.deepStrictEqual(cat.moduleDids(AUDI, AUDI.modules[0], [f]), [0x0600]);

  // Several bits, turned off; defaults for name and category; platform object.
  const multi = ex.featureTemplate({ ...change, byte: 2, before: 0xff, after: 0xf0 }, { platform: AUDI });
  assert.deepStrictEqual([multi.id, multi.mask, multi.options.map((o) => o.value), multi.category], ['audi-8x.09.0600-byte-2-bits-0-1-2-3', 0x0f, [0x0f, 0x00], 'Comfort']);
  assert.deepStrictEqual(cat.featureProblems(multi, AUDI), []);

  // featureJs gives the same entry back as JS source.
  const js = ex.featureJs(f);
  assert.match(js, /^\{\n {2}id: 'audi-8x\.09\.fog-cornering-test',\n/);
  assert.match(js, / {2}did: 0x0600,\n {2}byte: 14,\n {2}mask: 0x80,\n/);
  assert.deepStrictEqual(new Function(`return ${js.replace(/,$/, '')};`)(), f);
  assert.deepStrictEqual(new Function(`return ${ex.featureJs({ ...f, name: "Driver's 'side'\\x" }).replace(/,$/, '')};`)().name, "Driver's 'side'\\x");

  for (const bad of [{ ...change, byte: undefined, lengthChanged: true }, { ...change, after: 0x00 }, null]) assert.throws(() => ex.featureTemplate(bad, { platform: 'audi-8x' }));
  assert.throws(() => ex.featureTemplate(change, {}), /platform/);
  assert.throws(() => ex.featureTemplate({ ...change, key: undefined }, { platform: 'audi-8x' }), /module key/);
});

test('demo: snapshot, change, snapshot again, diff, template', async () => {
  const { sim, elm } = demo();
  const before = await ex.snapshot(elm);
  sim.modules['70E'].dids['0600'] = withByte(C09, 14, 0x80);
  const after = await ex.snapshot(elm);
  const changes = ex.diffSnapshots(before, after);
  assert.deepStrictEqual(changes, [{ key: '09', name: '09 Central electrics', tx: '70E', did: '0600', byte: 14, before: 0, after: 0x80, bits: [{ bit: 7, mask: 0x80, before: 0, after: 1 }], at: after.at }]);
  const f = ex.featureTemplate(changes[0], { platform: 'audi-8x', name: 'Cornering light', category: 'Lights' });
  assert.deepStrictEqual([f.did, f.byte, f.mask, f.source], [0x0600, 14, 0x80, `snapshot diff ${after.at}`]);
  assert.deepStrictEqual(cat.featureProblems(f, AUDI), []);
});

test('first-car check on the demo: everything passes, and it replays from its transcript', async () => {
  const { elm } = demo();
  const progress = [];
  const r = await ex.firstCarCheck(elm, { history, features: FEATS, onProgress: (p) => progress.push(p) });
  assert.deepStrictEqual([r.vin, r.platform.id, r.adapter.stn, r.adapter.firmware, r.reading.modules.length], [VIN, 'audi-8x', true, 'v4.6.4', 3]);
  assert.deepStrictEqual(r.checks.map((c) => [c.name, c.ok]), [
    ['OBDLink (STN) adapter with STPX', true],
    ['Battery at least 12.4 V', true],
    ['VIN read', true],
    ['Car is on the coding list', true],
    ['09 Central electrics answered 22 0600', true],
    ['17 Instruments answered 22 0600', true],
    ['46 Comfort answered 22 0600', true],
    ['09 coding byte 0 is 08 (byte numbering check)', true],
    ['Setting available: Fog cornering', true],
    ['Setting available: Far away', false],
  ]);
  const byName = Object.fromEntries(r.checks.map((c) => [c.name, c.detail]));
  assert.match(byName['09 coding byte 0 is 08 (byte numbering check)'], /byte 0 = 08 \(A1\/S1 model code\)/);
  assert.strictEqual(byName['Setting available: Fog cornering'], 'now Off');
  assert.match(byName['Setting available: Far away'], /30 bytes.*byte 40/);
  assert.match(byName['OBDLink (STN) adapter with STPX'], /STN1130 v4\.6\.4, OBDLink SX r4\.2: .*Not yet tried on this cable/);
  // Identification covers the platform's modules and the remembered one.
  assert.deepStrictEqual(r.ident.modules.map((m) => [m.tx, m.responded]), [['70E', true], ['714', true], ['70A', true], ['7A0', false]]);
  assert.ok(progress.includes('Checking the adapter') && progress.includes('Identifying Extra (7A0)'));
  assert.strictEqual(r.transcript.length, r.reading.transcript.length + r.ident.transcript.length);

  const again = await ex.firstCarCheck(ReplayElm.fromTranscript(r.transcript, r.adapter.raw), { history, features: FEATS });
  assert.deepStrictEqual(again.checks, r.checks);
  assert.deepStrictEqual(again.ident.modules, r.ident.modules);

  // With the real catalogue: one check per catalogue feature, and no history needed.
  const real = await ex.firstCarCheck(demo().elm);
  assert.strictEqual(real.checks.filter((c) => c.name.startsWith('Setting available: ')).length, cat.featuresFor('audi-8x').length);
  assert.ok(real.checks.filter((c) => !c.name.startsWith('Setting available: ')).every((c) => c.ok));
  assert.deepStrictEqual(real.ident.modules.map((m) => m.tx), ['70E', '714', '70A']);
});

test('first-car check flags what is wrong', async () => {
  const failed = (r) => r.checks.filter((c) => !c.ok).map((c) => [c.name, c.detail]);

  const { sim, elm } = demo({ voltage: '12.1V' });
  sim.modules['70E'].dids['0600'] = withByte(C09, 0, 0x0a);
  delete sim.modules['714'].dids['0600'];
  const r = await ex.firstCarCheck(elm, { features: [] });
  assert.deepStrictEqual(failed(r), [
    ['Battery at least 12.4 V', '12.1 V: connect a charger before writing'],
    ['17 Instruments answered 22 0600', '0600: request out of range'],
    ['09 coding byte 0 is 08 (byte numbering check)', 'byte 0 = 0A, expected 08: recheck the byte numbering before writing anything'],
  ]);

  // Plain ELM327: no STPX.
  const plain = await ex.firstCarCheck(new ReplayElm(() => {}, 0, { ...CAR, ATI: 'ELM327 v1.4b', ATRV: '12.7V' }, { coding: createDemoCoding() }), { features: [] });
  assert.deepStrictEqual(failed(plain).map(([n]) => n), ['OBDLink (STN) adapter with STPX']);

  // A car with no coding list: no module checks and nothing to identify.
  const gm = await ex.firstCarCheck(new ReplayElm(() => {}, 0, {
    '7DF:0100': '7E8 06 41 00 BE 3F A8 13',
    '7DF:0902': R('7E8 10 14 49 02 01 57 30 4C', '7E8 21 30 41 48 4D 37 35 44', '7E8 22 31 32 33 34 35 36 37'),
  }));
  assert.deepStrictEqual(gm.checks.map((c) => [c.name, c.ok]), [
    ['OBDLink (STN) adapter with STPX', false],
    ['Battery at least 12.4 V', false],
    ['VIN read', true],
    ['Car is on the coding list', false],
  ]);
  assert.strictEqual(gm.ident, null);

  // The car doesn't answer at all.
  const off = await ex.firstCarCheck(new ReplayElm(() => {}, 0, { ATRV: '12.6V' }));
  assert.match(off.error, /did not answer/);
  assert.deepStrictEqual(off.checks.find((c) => c.name === 'VIN read'), { name: 'VIN read', ok: false, detail: off.error });
});

test('read-only: every sequence sends only READ_SIDS services and STI/STDI', async () => {
  const { elm } = demo();
  const sent = recording(elm);
  await ex.adapterInfo(elm);
  await ex.identify(elm, (vin) => ex.identModules(vin, history));
  await ex.sweepDids(elm, { tx: '70E', rx: '778' }, { from: 0, to: 0xff });
  await ex.sweepDids(elm, { tx: '7A0', rx: '7A8' }, { from: 0, to: 0xff });
  await ex.snapshot(elm);
  await ex.snapshot(elm, { modules: [{ tx: '714', rx: '77E', dids: [0x0600, 0xf187] }] });
  await ex.firstCarCheck(elm, { history });

  const requests = carBound(sent);
  assert.ok(requests.filter((c) => /:22[0-9A-F]{4}$/.test(c)).length > 300, 'the sequences really ran');
  for (const c of requests) {
    const bytes = isotp.fromHex(c.slice(4));
    assert.ok(bytes && READ_SIDS.includes(bytes[0]), `not a read-only request: ${c}`);
  }
  assert.deepStrictEqual([...new Set(sent.filter((c) => /^ST/.test(c)))].sort(), ['STDI', 'STI']);
  assert.ok(!sent.includes('ATCAF0'), 'never raw frames');
  assert.deepStrictEqual([...new Set(requests.map((c) => c.slice(4, 6)))].sort(), ['01', '09', '22']);
});

test('explore store: save, list newest first, load, safe ids', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obd-explore-'));
  try {
    const store = new ExploreStore(dir);
    const a = store.save({ kind: 'snapshot', name: 'before', at: '2026-11-12T10:00:00.000Z', data: { modules: [] } });
    const b = store.save({ kind: 'sweep', name: '70E-0000-00FF', data: { at: '2026-11-12T11:00:00.000Z', dids: {} } });
    const c = store.save({ kind: 'snapshot', name: 'before', at: '2026-11-12T10:00:00.000Z', data: { again: true } });
    assert.deepStrictEqual([a, b, c], ['2026-11-12T10-00-00-000Z_snapshot_before', '2026-11-12T11-00-00-000Z_sweep_70E-0000-00FF', '2026-11-12T10-00-00-000Z-1_snapshot_before']);
    fs.writeFileSync(path.join(dir, 'notes.json'), '{}');
    fs.writeFileSync(path.join(dir, 'readme.txt'), 'x');
    assert.deepStrictEqual(store.list(), [
      { id: b, kind: 'sweep', name: '70E-0000-00FF', at: '2026-11-12T11:00:00.000Z' },
      { id: c, kind: 'snapshot', name: 'before', at: '2026-11-12T10:00:00.000Z' },
      { id: a, kind: 'snapshot', name: 'before', at: '2026-11-12T10:00:00.000Z' },
    ]);
    assert.deepStrictEqual(store.load(a), { id: a, kind: 'snapshot', name: 'before', at: '2026-11-12T10:00:00.000Z', data: { modules: [] } });
    assert.deepStrictEqual(store.load(c).data, { again: true }, 'a clash never overwrites');

    for (const id of ['../x', '..\\x', 'a/b', 'a.b', `${a}.json`, '', null, 42, 'x'.repeat(81), `${dir}/x`]) {
      assert.throws(() => store.load(id), /Bad id/, String(id));
    }
    for (const name of ['../x', 'a/b', 'a.b', 'a b', '', null, 'x'.repeat(41)]) {
      assert.throws(() => store.save({ kind: 'snapshot', name, data: {} }), /Bad name/, String(name));
    }
    assert.throws(() => store.save({ kind: '../evil', name: 'x', data: {} }), /Bad kind/);
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), [`${a}.json`, `${c}.json`, `${b}.json`, 'notes.json', 'readme.txt'].sort());

    const saved = process.env.APPDATA;
    process.env.APPDATA = dir;
    try {
      assert.strictEqual(defaultDir(), path.join(dir, 'obd-reader', 'coding', 'dev'));
      assert.strictEqual(defaultDir({ demo: true }), path.join(dir, 'obd-reader', 'coding-demo', 'dev'));
    } finally {
      if (saved === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = saved;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI: arguments are checked before a port is opened', () => {
  const p = cli.parseArgs(['COM7', 'dids', '70e', '778', '0000-00ff', '--json']);
  assert.deepStrictEqual([p.port, p.demo, p.command, p.tx, p.rx, p.from, p.to, p.json], ['COM7', false, 'dids', '70E', '778', '0000', '00FF', true]);
  assert.deepStrictEqual([cli.parseArgs(['check']).port, cli.parseArgs(['DEMO', 'list']).demo], [null, true]);
  const snap = cli.parseArgs(['DEMO', 'snap', 'before-fog', '--dids', '70E:0600,70E:00A1,7A0/7A8:0601']);
  assert.deepStrictEqual(snap.modules, [
    { key: '09', name: '09 Central electrics', tx: '70E', rx: '778', dids: ['0600', '00A1'] },
    { name: 'Module 7A0', tx: '7A0', rx: '7A8', dids: ['0601'] },
  ]);
  assert.strictEqual(cli.parseArgs(['DEMO', 'snap', 'a']).modules, null);
  const bad = [
    [['COM7', 'dids', '70', '778', '0000-00FF'], /tx must be 3 hex/],
    [['COM7', 'dids', '70E', '7G8', '0000-00FF'], /rx must be 3 hex/],
    [['COM7', 'dids', '70E', '778', '00FF-0000'], /low to high/],
    [['COM7', 'dids', '70E', '778', '0000'], /range looks like/],
    [['COM7', 'read', '70E', '778', '600'], /4 hex digits/],
    [['COM7', 'snap', '../x'], /snapshot name/],
    [['COM7', 'snap', 'a', '--dids', '7A0:0600'], /rx is unknown/],
    [['COM7', 'snap', 'a', '--dids', '70E:06000'], /4 hex digits/],
    [['COM7', 'list', '--dids', '70E:0600'], /only goes with snap/],
    [['COM7', 'adapter', 'x'], /takes no arguments/],
    [['COM7', 'frob'], /Unknown command/],
    [['COM7'], /No command/],
    [['COM7', 'check', '--force'], /Unknown option/],
  ];
  for (const [args, re] of bad) assert.throws(() => cli.parseArgs(args), re, args.join(' '));
});

test('CLI on DEMO: snap, a demo write, snap, diff with feature templates', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obd-explore-cli-'));
  const shared = new ReplayElm().sim;
  const original = shared.modules['70E'].dids['0600'];
  try {
    const lines = [];
    const io = { stdout: (s) => lines.push(s), stderr: () => {}, storeDir: dir, historyDir: path.join(dir, 'no-history') };
    assert.strictEqual(await cli.run(['DEMO', 'snap', 'before'], io), 0);
    shared.modules['70E'].dids['0600'] = withByte(original, 14, 0x80);
    assert.strictEqual(await cli.run(['DEMO', 'snap', 'after'], io), 0);
    const [after, before] = new ExploreStore(dir).list().map((r) => r.id);
    lines.length = 0;
    assert.strictEqual(await cli.run(['DEMO', 'diff', before, path.join(dir, `${after}.json`)], io), 0);
    const text = lines.join('\n');
    assert.match(text, /09 Central electrics \(70E\) 0600 byte 14: 00 -> 80 \(bit 7: 0 -> 1\)/);
    assert.match(text, /id: 'audi-8x\.09\.0600-byte-14-bit-7',\n {2}platform: 'audi-8x',\n {2}module: '09',\n {2}did: 0x0600,\n {2}byte: 14,\n {2}mask: 0x80,/);
    assert.strictEqual(await cli.run(['DEMO', 'diff', before, 'nope'], { ...io, stdout: () => {} }).catch((e) => e.message), 'No saved result or file called nope.');
    assert.strictEqual(await cli.run(['DEMO', 'dids', '70', '778', '0000-00FF'], { ...io, stderr: () => {} }), 2);
  } finally {
    shared.modules['70E'].dids['0600'] = original;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
