// The real handlers behind the page's buttons (src/ipc/), run without Electron:
// the demo car, a throwaway data folder and stand-ins for the native dialogs.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createContext } = require('../src/ipc/context');
const { registerAll } = require('../src/ipc');
const { History } = require('../src/history');
const { Recordings } = require('../src/recordings');
const { MapTiles } = require('../src/mapTiles');
const { Settings } = require('../src/settings');
const { CodingStore } = require('../src/codingStore');
const { ExploreStore } = require('../src/exploreStore');

const CANCEL = 0;
const YES = 1;

function app(t, { answer = CANCEL } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obd-ipc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const a = { dir, answer, handlers: {}, sent: [], asked: [], copied: null, saveTo: path.join(dir, 'saved.txt') };
  a.ctx = createContext({
    demo: true,
    dev: false,
    sendToUi: (channel, payload) => a.sent.push([channel, payload]),
    documents: () => dir,
    dialog: {
      showMessageBox: async (_win, options) => {
        a.asked.push(options);
        return { response: a.answer };
      },
      showSaveDialog: async () => ({ canceled: false, filePath: a.saveTo }),
    },
    clipboard: { writeText: (text) => (a.copied = text) },
    powerSaveBlocker: { start: () => 1, stop: () => {} },
    history: new History(path.join(dir, 'history')),
    recordings: new Recordings(path.join(dir, 'recordings')),
    mapTiles: new MapTiles(path.join(dir, 'tiles'), { get: () => assert.fail('no internet in tests') }),
    settings: new Settings(path.join(dir, 'settings.json')),
    codingStore: new CodingStore(path.join(dir, 'coding')),
    exploreStore: new ExploreStore(path.join(dir, 'coding', 'dev')),
  });
  registerAll((channel, fn) => {
    assert.ok(!a.handlers[channel], `${channel} is registered twice`);
    a.handlers[channel] = fn;
  }, a.ctx);
  a.call = async (channel, ...args) => a.handlers[channel]({}, ...args);
  a.logged = () => a.sent.filter(([c]) => c === 'scan:log').map(([, line]) => line).join('\n');
  return a;
}

const readAll = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? readAll(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const firstChange = (reading) => {
  const f = reading.features.find((x) => x.available !== false && x.options && x.options.some((o) => o.value !== x.current));
  return { featureId: f.id, value: f.options.find((o) => o.value !== f.current).value };
};

test('the page and the app agree on every channel', (t) => {
  const a = app(t);
  const src = path.join(__dirname, '..', 'src');
  const preload = fs.readFileSync(path.join(src, 'preload.js'), 'utf8');
  const all = (text, re) => [...new Set([...text.matchAll(re)].map((m) => m[1]))].sort();
  assert.deepStrictEqual(all(preload, /invoke\('([\w:]+)'/g), Object.keys(a.handlers).sort());
  const code = readAll(src).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.deepStrictEqual(all(preload, /subscribe\('([\w:]+)'/g), all(code, /sendToUi\('([\w:]+)'/g));
});

test('a scan is saved, dressed for the page and frees the cable', async (t) => {
  const a = app(t);
  const report = await a.call('scan:run', 'DEMO');
  assert.ok(report.advice && report.carName && report.view.obdCodes && report.view.mot);
  assert.strictEqual(a.ctx.busy, null);
  const [saved] = await a.call('history:list');
  assert.strictEqual((await a.call('history:load', saved.id)).carKey, report.carKey);
  await a.call('report:copy', report);
  assert.match(a.copied, /\w/);
  assert.strictEqual(await a.call('report:save', report, 'txt'), a.saveTo);
  assert.strictEqual(fs.readFileSync(a.saveTo, 'utf8'), a.copied);
});

test('one job at a time: everything that needs the cable is refused while it is in use', async (t) => {
  const a = app(t, { answer: YES });
  await a.call('coding:read', 'DEMO');
  a.ctx.claim('live');
  for (const [channel, ...args] of [
    ['scan:run', 'DEMO'],
    ['clear:run', 'DEMO', { engine: true, modules: [] }],
    ['live:start', 'DEMO'],
    ['coding:read', 'DEMO'],
    ['coding:write', 'DEMO', [{ featureId: 'x', value: 1 }]],
    ['dev:adapter', 'DEMO'],
  ]) {
    await assert.rejects(a.call(channel, ...args), /Stop the live session/, channel);
    assert.strictEqual(a.ctx.busy, 'live', `${channel} must not free a cable it never had`);
  }
});

test('codes are only cleared after a yes, and a rescan follows', async (t) => {
  const a = app(t);
  assert.strictEqual(await a.call('clear:run', 'DEMO', {}), null);
  assert.strictEqual(a.asked.length, 0);
  assert.strictEqual(await a.call('clear:run', 'DEMO', { engine: true, modules: [] }), null);
  assert.strictEqual(a.asked.length, 1);
  assert.strictEqual(a.logged(), '', 'nothing reaches the car without a yes');
  a.answer = YES;
  const report = await a.call('clear:run', 'DEMO', { engine: true, modules: [] });
  assert.ok(report.cleared && report.engine);
  assert.strictEqual(a.ctx.busy, null);
});

test('coding: malformed requests are refused before any question or write', async (t) => {
  const a = app(t, { answer: YES });
  await assert.rejects(a.call('coding:write', 'DEMO', [{ featureId: 'x', value: 1 }]), /Read the car first/);
  await a.call('coding:read', 'DEMO');
  const bad = [
    null, [], {}, [null], [[]], Array(65).fill({ featureId: 'x', value: 1 }),
    [{ featureId: '../x', value: 1 }], [{ featureId: 'x', value: 256 }], [{ featureId: 'x', value: '1' }], [{ featureId: 'x', value: 1, extra: 1 }],
    [{ module: '09', did: 0x10000, hex: '00' }], [{ module: '09', did: '0600', hex: '0' }], [{ module: '../9', did: '0600', hex: '00' }],
  ];
  for (const changes of bad) await assert.rejects(a.call('coding:write', 'DEMO', changes), /Invalid/, JSON.stringify(changes));
  await assert.rejects(a.call('coding:write', '', [{ featureId: 'x', value: 1 }]), /USB cable port/);
  for (const id of ['../../x', '', 5, 'a/b']) await assert.rejects(a.call('coding:restore', 'DEMO', id), /Invalid backup id/);
  await assert.rejects(a.call('coding:backups', '../..'), /Invalid VIN/);
  assert.strictEqual(a.asked.length, 0);
  assert.strictEqual(a.ctx.busy, null);
});

test('coding: nothing is written without a yes; with one, the old values are saved first', async (t) => {
  const a = app(t);
  const before = await a.call('coding:read', 'DEMO');
  assert.strictEqual(before.transcript, undefined);
  const change = firstChange(before);
  a.sent.length = 0;
  assert.strictEqual(await a.call('coding:write', 'DEMO', [change]), null);
  assert.strictEqual(a.asked.length, 1);
  assert.strictEqual(a.logged(), '', 'nothing reaches the car without a yes');
  assert.strictEqual(a.ctx.busy, null);

  a.answer = YES;
  const { reading } = await a.call('coding:write', 'DEMO', [change]);
  assert.strictEqual(reading.features.find((f) => f.id === change.featureId).current, change.value);
  assert.ok((await a.call('coding:backups', before.vin)).length);
  // The demo car is shared by every test in this file: put it back.
  const old = before.features.find((f) => f.id === change.featureId).current;
  const back = await a.call('coding:write', 'DEMO', [{ featureId: change.featureId, value: old }]);
  assert.strictEqual(back.reading.features.find((f) => f.id === change.featureId).current, old);
});

test('developer tools, history, drives and settings refuse odd input', async (t) => {
  const a = app(t);
  for (const [channel, ...args] of [
    ['dev:sweep', 'DEMO', null],
    ['dev:sweep', 'DEMO', { tx: '7', rx: '778', from: 0, to: 1 }],
    ['dev:sweep', 'DEMO', { tx: '70E', rx: '778', from: 5, to: 1 }],
    ['dev:snapshot', 'DEMO', { name: '../x' }],
    ['dev:identify', 'DEMO', [{ tx: 'zzz', rx: '778' }]],
    ['dev:load', '../../settings'],
    ['dev:copy', 5],
    ['history:timeline', '../..'],
    ['history:load', '../settings'],
    ['recordings:load', '../settings'],
    ['car:name', 'car-1', 5],
    ['settings:set', 'units', 'furlongs'],
    ['settings:set', '__proto__', 'km'],
    ['live:start', 'DEMO', { check: 'nope' }],
    ['live:start', ''],
  ]) await assert.rejects(a.call(channel, ...args), Error, `${channel} ${JSON.stringify(args)}`);
  assert.strictEqual(a.ctx.busy, null);
  assert.deepStrictEqual(await a.call('settings:set', 'units', 'mph'), { units: 'mph' });
});

test('a live session is recorded, and closing the window ends it', async (t) => {
  const a = app(t);
  const until = async (channel) => {
    for (let i = 0; i < 500; i++) {
      const hit = a.sent.find(([c]) => c === channel);
      if (hit) return hit[1];
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`no ${channel} within 10 s`);
  };
  await a.call('live:start', 'DEMO-KLINE');
  assert.strictEqual(a.ctx.busy, 'live');
  assert.ok((await until('live:info')).carName);
  await until('live:data');
  a.ctx.stopLive();
  await until('live:stopped');
  assert.strictEqual(a.ctx.busy, null);
});
