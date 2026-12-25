const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, dialog, clipboard, powerSaveBlocker } = require('electron');
const { Elm } = require('./elm');
const { scan } = require('./scan');
const { clearFaults } = require('./clear');
const { ReplayElm } = require('./replay');
const { LiveSession, samplesToCsv } = require('./live');
const { buildAdvice } = require('./advice');
const { History, compareReports, carOf, defaultCarName } = require('./history');
const { Recordings } = require('./recordings');
const { MapTiles } = require('./mapTiles');
const { Settings } = require('./settings');
const { Watcher } = require('./drive');
const { CheckRun, checkById, checkList } = require('./checks');
const { buyingCheck, motOutlook } = require('./carCheck');
const { SCENARIOS, speedUp, fastClock } = require('./demoEngine');
const { reportText } = require('./reportText');
const { dataRows, obdCodes } = require('./engineData');
const { lookup, codeFamily } = require('./codes');
const { readCoding, planChanges, writeCoding, planRestore } = require('./coding');
const { CodingStore } = require('./codingStore');
const { PLATFORMS, canWrite } = require('./codingCatalog');
const explore = require('./explore');
const { ExploreStore } = require('./exploreStore');

// --demo replays recorded scans instead of using a real cable: the 2016 Audi
// S1 (CAN, every module) and a 2001 Porsche Boxster S (K-line, engine only).
const DEMO = process.argv.includes('--demo');
// --dev shows the Developer tab straight away (Ctrl+Shift+D toggles it either way).
const DEV = process.argv.includes('--dev');
const DEMO_PORTS = [
  { path: 'DEMO', label: 'Demo: 2016 Audi S1 (CAN)', likelyAdapter: true },
  { path: 'DEMO-KLINE', label: 'Demo: 2001 Porsche Boxster S (K-line)', likelyAdapter: true },
];

let win;
let busy = null; // 'scan' | 'live' | 'clear' | 'coding' | 'dev'
let live = null;
let check = null; // the CheckRun of the running live session, if it is one
let history;
let recordings;
let mapTiles;
let settings;
let codingStore;
let exploreStore;
let lastReading = null; // coding plans are always built from this, never from renderer data

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 900,
    minWidth: 780,
    backgroundColor: '#161c23',
    title: 'OBD Reader',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

const sendToUi = (channel, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

// demo: ReplayElm options for a live session (a simulated engine and its clock).
function adapterFor(portPath, log, delayMs = 0, demo = {}) {
  if (DEMO && portPath === 'DEMO') return new ReplayElm(log, delayMs, undefined, demo);
  if (DEMO && portPath === 'DEMO-KLINE') return ReplayElm.boxster(log, delayMs, demo);
  return new Elm(log);
}

function claim(kind) {
  if (busy) {
    throw new Error(
      busy === 'live'
        ? 'Stop the live session or guided check first.'
        : busy === 'coding'
          ? 'Car coding is already in progress. Wait for it to finish.'
          : busy === 'dev'
            ? 'A developer read is already running. Cancel it or wait for it to finish.'
            : 'A scan is already running.',
    );
  }
  busy = kind;
}

ipcMain.handle('ports:list', async () => (DEMO ? DEMO_PORTS : Elm.listPorts()));

async function scanAndSave(elm, options, extra = {}) {
  const memory = (car) => history.carMemory(car);
  const report = await scan(elm, (label) => sendToUi('scan:progress', label), { ...options, memory, hint: history.lastProtocol() });
  if (report.error) return report;
  Object.assign(report, extra);
  report.advice = buildAdvice(report, { ...history.adviceContext(report), units: settings.get('units') });
  const prev = history.latest(carOf(report));
  if (prev) report.comparison = compareReports(prev, report);
  history.save(report);
  return withCarName(report);
}

// What the page shows besides the saved report: the car's name (looked up
// fresh, so a rename shows on old scans too) and the engine data rows.
const withCarName = (report) => ({
  ...report,
  carName: history.carName(report),
  carNamed: Boolean(history.carNames()[carOf(report)]),
  view: {
    dataRows: dataRows(report.engine, settings.get('units')),
    obdCodes: obdCodes(report),
    buying: buyingCheck(report, { units: settings.get('units') }),
    mot: motOutlook(report),
  },
});

ipcMain.handle('scan:run', async (_e, portPath, options = {}) => {
  claim('scan');
  const elm = adapterFor(portPath, (line) => sendToUi('scan:log', line));
  try {
    await elm.open(portPath);
    return await scanAndSave(elm, { search: options.search === true });
  } finally {
    await elm.close();
    busy = null;
  }
});

// Clear the chosen codes, after a native confirmation the page can't skip,
// then rescan so the report shows what actually went.
ipcMain.handle('clear:run', async (_e, portPath, targets, options = {}) => {
  const names = [...(targets.engine ? ['Engine (codes, misfire counters, freeze frame)'] : []), ...(targets.modules || []).map((m) => m.name)];
  if (!names.length) return null;
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Clear all fault codes',
    message: `Clear all fault codes (${names.length} module${names.length > 1 ? 's' : ''})?`,
    detail: `${names.join('\n')}\n\nClearing doesn't fix anything: a real fault comes straight back. It also resets the engine's emissions self-tests, which take some days of driving to finish again. Engine off, ignition on.`,
    buttons: ['Cancel', 'Clear codes'],
    defaultId: 0,
    cancelId: 0,
  });
  if (response !== 1) return null;
  claim('clear');
  const elm = adapterFor(portPath, (line) => sendToUi('scan:log', line));
  try {
    await elm.open(portPath);
    const cleared = await clearFaults(elm, targets, (label) => sendToUi('scan:progress', label), { hint: history.lastProtocol() });
    return await scanAndSave(elm, { search: options.search === true }, { cleared });
  } finally {
    await elm.close();
    busy = null;
  }
});

// ---------- coding (feature unlocking; the only path that writes to the car) ----------

const didKey = (d) => (typeof d === 'number' ? d : parseInt(String(d), 16)).toString(16).toUpperCase().padStart(4, '0');
const hex2 = (v) => (typeof v === 'number' ? v.toString(16).toUpperCase().padStart(2, '0') : String(v));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function checkPort(portPath) {
  if (typeof portPath !== 'string' || !portPath || portPath.length > 200) throw new Error('Pick the USB cable port first.');
  return portPath;
}

// The page is untrusted: accept only these two shapes and rebuild them from scratch.
function validateChanges(changes) {
  if (!Array.isArray(changes) || changes.length < 1 || changes.length > 64) throw new Error('Invalid change list.');
  return changes.map((c) => {
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error('Invalid change.');
    const keys = Object.keys(c).sort().join(',');
    if (keys === 'featureId,value') {
      if (typeof c.featureId !== 'string' || !/^[\w.-]{1,100}$/.test(c.featureId)) throw new Error('Invalid setting id.');
      if (!Number.isInteger(c.value) || c.value < 0 || c.value > 0xff) throw new Error('Invalid setting value.');
      return { featureId: c.featureId, value: c.value };
    }
    if (keys === 'did,hex,module') {
      if (typeof c.module !== 'string' || !/^\w{1,16}$/.test(c.module)) throw new Error('Invalid module.');
      const did = typeof c.did === 'number' ? c.did : typeof c.did === 'string' && /^[0-9a-fA-F]{4}$/.test(c.did) ? parseInt(c.did, 16) : NaN;
      if (!Number.isInteger(did) || did < 0 || did > 0xffff) throw new Error('Invalid data identifier.');
      if (typeof c.hex !== 'string' || !/^([0-9a-fA-F]{2}){1,256}$/.test(c.hex)) throw new Error('Invalid coding bytes.');
      return { module: c.module, did: did.toString(16).toUpperCase().padStart(4, '0'), hex: c.hex };
    }
    throw new Error('Invalid change.');
  });
}

function checkBackupId(id) {
  if (typeof id !== 'string' || !/^[\w.-]{1,200}$/.test(id) || id.includes('..')) throw new Error('Invalid backup id.');
  return id;
}

function checkVin(vin) {
  if (typeof vin !== 'string' || !/^[A-Za-z0-9]{6,32}$/.test(vin)) throw new Error('Invalid VIN.');
  return vin;
}

// Plain-text list of everything that is about to be written (the native confirm shows it).
function describePlan(reading, plan) {
  const lines = [];
  if (reading.platform && !reading.platform.verified) {
    lines.push(`This car's coding list (${reading.platform.label}) has not been checked on a real car yet.`, '');
  }
  for (const item of plan) {
    lines.push(item.restore ? `${item.name} (restore saved coding from ${item.restore.at || 'a backup'})` : item.name);
    for (const s of item.settings || []) lines.push(`  - ${s.name}: ${s.before} -> ${s.after}`);
    for (const e of item.edits || []) {
      const label = e.features && e.features.length ? e.features.join(', ') : 'Raw coding edit';
      lines.push(`    ${label}: byte ${e.byte}: ${hex2(e.before)} -> ${hex2(e.after)}   (data ${didKey(item.did)})`);
    }
    if (item.unverified && item.unverified.length) lines.push(`  NOT YET CONFIRMED ON A CAR: ${item.unverified.join(', ')}`);
    lines.push('');
  }
  return lines.join('\n');
}

async function confirmPlan(reading, plan, { title, verb }) {
  if (!plan.length) throw new Error('Nothing to change: the car already has those settings.');
  const moduleCount = new Set(plan.map((p) => p.module)).size;
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    title,
    message: `${verb} ${plural(plan.length, 'change')} in ${plural(moduleCount, 'module')}?`,
    detail: `${describePlan(reading, plan)}\nThe old values are saved first so they can be restored. Engine off, ignition on, battery at 12.4 V or more (a charger is best), and don't unplug the cable until it finishes.`,
    buttons: ['Cancel', verb],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return response === 1;
}

// Demo coding state is shared by every ReplayElm, so demo writes persist between reads.
const codingAdapter = (portPath) => adapterFor(portPath, (line) => sendToUi('scan:log', line));

// Claims the adapter for coding (so it can't overlap a scan or live session), runs fn, releases it.
async function withCoding(portPath, fn) {
  claim('coding');
  const elm = codingAdapter(portPath);
  try {
    await elm.open(portPath);
    return await fn(elm);
  } finally {
    await elm.close();
    busy = null;
  }
}

const sendProgress = (label) => sendToUi('scan:progress', label);

// Reads the car, keeps the reading for planning, and saves each module's first-seen coding as its original.
async function readAndRemember(elm) {
  const reading = await readCoding(elm, sendProgress);
  if (reading.error) throw new Error(reading.error); // not a usable reading: don't keep it or save originals
  try {
    codingStore.saveOriginals(reading);
  } catch (err) {
    console.error('saveOriginals failed', err);
  }
  lastReading = reading;
  const { transcript, ...forUi } = reading;
  return forUi;
}

// Writes a plan, logs it, then re-reads the car so the UI shows what is really stored now.
async function applyPlan(elm, plan, changes) {
  const reading = lastReading;
  const outcome = await writeCoding(elm, reading, plan, { backup: (rec) => codingStore.saveBackup(rec), onProgress: sendProgress });
  try {
    codingStore.logChange({ vin: reading.vin, at: outcome.at, changes, plan, results: outcome.results });
  } catch (err) {
    console.error('logChange failed', err);
  }
  const fresh = await readAndRemember(elm);
  return { results: outcome.results, reading: fresh };
}

ipcMain.handle('coding:platforms', () =>
  PLATFORMS.map((p) => ({ id: p.id, label: p.label, writable: canWrite(p), verified: p.verified === true })),
);

ipcMain.handle('coding:read', (_e, portPath) => {
  checkPort(portPath);
  return withCoding(portPath, readAndRemember);
});

ipcMain.handle('coding:write', async (_e, portPath, changes) => {
  checkPort(portPath);
  const valid = validateChanges(changes);
  if (!lastReading) throw new Error('Read the car first.');
  claim('coding');
  const elm = codingAdapter(portPath);
  try {
    const plan = planChanges(lastReading, valid); // from main's own reading, not from the page
    if (!(await confirmPlan(lastReading, plan, { title: 'Write to car', verb: 'Write to car' }))) return null;
    await elm.open(portPath);
    return await applyPlan(elm, plan, valid);
  } finally {
    await elm.close();
    busy = null;
  }
});

ipcMain.handle('coding:backups', (_e, vin) => codingStore.list(checkVin(vin)));

ipcMain.handle('coding:restore', async (_e, portPath, backupId) => {
  checkPort(portPath);
  checkBackupId(backupId);
  if (!lastReading) throw new Error('Read the car first.');
  claim('coding');
  const elm = codingAdapter(portPath);
  try {
    const record = codingStore.load(backupId);
    if (!record || record.vin !== lastReading.vin) throw new Error('That backup is for a different car.');
    const plan = planRestore(lastReading, record);
    if (!(await confirmPlan(lastReading, plan, { title: 'Restore saved coding', verb: 'Restore' }))) return null;
    await elm.open(portPath);
    return await applyPlan(elm, plan, [{ restore: backupId }]);
  } finally {
    await elm.close();
    busy = null;
  }
});

// ---------- developer tools (hidden panel; everything here is read-only) ----------
// These only call src/explore.js, which sends READ_SIDS requests through recorder().
// Nothing in this section writes to the car.

ipcMain.handle('dev:enabled', () => DEV);

const hex3 = (v, what) => {
  if (typeof v !== 'string' || !/^[0-9a-fA-F]{3}$/.test(v)) throw new Error(`${what} must be 3 hex digits.`);
  return v.toUpperCase();
};

function checkDevName(name) {
  if (typeof name !== 'string' || !/^[\w-]{1,40}$/.test(name)) throw new Error('Name: 1-40 letters, digits, - or _.');
  return name;
}

// Same rule as ExploreStore.file(): a file name, nothing that can climb out of the folder.
function checkDevId(id) {
  if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id)) throw new Error('Invalid saved result id.');
  return id;
}

function checkDid16(v, what) {
  if (!Number.isInteger(v) || v < 0 || v > 0xffff) throw new Error(`${what} must be a whole number from 0 to 65535.`);
  return v;
}

function checkDevModule(m, withDids) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error('Invalid module.');
  const name = typeof m.name === 'string' && m.name ? m.name.replace(/[^\w .\-/()]/g, '').slice(0, 60) : null;
  const mod = { name: name || `Module ${String(m.tx).toUpperCase()}`, tx: hex3(m.tx, 'tx'), rx: hex3(m.rx, 'rx') };
  if (withDids) {
    if (!Array.isArray(m.dids) || m.dids.length < 1 || m.dids.length > 512) throw new Error('Invalid DID list (1-512 entries).');
    mod.dids = m.dids.map((d) => checkDid16(d, 'DID'));
  }
  return mod;
}

function checkDevModules(list, { withDids = false, max = 16 } = {}) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.length > max) throw new Error(`At most ${max} modules.`);
  return list.map((m) => checkDevModule(m, withDids));
}

let devAbort = null; // AbortController of the running dev job (dev:cancel aborts it)

// Claims the adapter ('dev' shares the busy lock, so it can't overlap a scan, live data or coding).
async function withDev(portPath, fn) {
  checkPort(portPath);
  claim('dev');
  devAbort = new AbortController();
  const elm = adapterFor(portPath, (line) => sendToUi('scan:log', line));
  try {
    await elm.open(portPath);
    return await fn(elm, devAbort.signal);
  } finally {
    await elm.close();
    busy = null;
    devAbort = null;
  }
}

// Jobs without an AbortSignal stop by throwing from their progress callback.
const devProgress = (label) => {
  if (devAbort && devAbort.signal.aborted) throw new Error('cancelled');
  sendProgress(label);
};

// Without the (large) transcripts: the UI never shows them, and the saved file keeps them.
const slim = (v) => {
  if (!v || typeof v !== 'object') return v;
  const { transcript, ...rest } = v;
  for (const k of ['reading', 'ident']) if (rest[k] && typeof rest[k] === 'object') rest[k] = slim(rest[k]);
  return rest;
};

// Saves the full result and returns it slimmed, plus its saved id. Failed jobs ({ error }) aren't saved.
function saveDev(kind, name, result) {
  if (result.error) return slim(result);
  const id = exploreStore.save({ kind, name, at: result.at, data: result });
  return { ...slim(result), id, kind };
}

ipcMain.handle('dev:cancel', () => {
  if (busy === 'dev' && devAbort) devAbort.abort();
});

ipcMain.handle('dev:adapter', (_e, portPath) => withDev(portPath, (elm) => explore.adapterInfo(elm)));

ipcMain.handle('dev:check', (_e, portPath) =>
  withDev(portPath, async (elm) => saveDev('check', 'first-car-check', await explore.firstCarCheck(elm, { history, onProgress: devProgress }))),
);

ipcMain.handle('dev:identify', (_e, portPath, extraModules) => {
  const extra = checkDevModules(extraModules);
  // Platform + remembered modules come from main's own catalogue and history; the page only adds custom tx/rx pairs.
  const modules = (vin) => {
    const base = explore.identModules(vin, history);
    return [...base, ...extra.filter((x) => !base.some((m) => m.tx.toUpperCase() === x.tx))];
  };
  return withDev(portPath, async (elm) => saveDev('ident', 'identify', await explore.identify(elm, modules, devProgress)));
});

ipcMain.handle('dev:sweep', (_e, portPath, range) => {
  if (!range || typeof range !== 'object') throw new Error('Invalid sweep range.');
  const tx = hex3(range.tx, 'tx');
  const rx = hex3(range.rx, 'rx');
  const from = checkDid16(range.from, 'from');
  const to = checkDid16(range.to, 'to');
  if (from > to) throw new Error('"from" must not be above "to".');
  return withDev(portPath, async (elm, signal) => {
    const result = await explore.sweepDids(elm, { tx, rx }, { from, to, signal, onProgress: sendProgress });
    return saveDev('sweep', `${tx}-${rx}-${didKey(from)}-${didKey(to)}`, result);
  });
});

ipcMain.handle('dev:snapshot', (_e, portPath, opts) => {
  if (!opts || typeof opts !== 'object') throw new Error('Invalid snapshot options.');
  const name = checkDevName(opts.name);
  let modules = null; // null: every platform module's catalogue DIDs
  if (opts.modules !== undefined && opts.modules !== null) modules = checkDevModules(opts.modules, { withDids: true });
  else if (opts.extraDids !== undefined) {
    if (!Array.isArray(opts.extraDids) || opts.extraDids.length > 256) throw new Error('Invalid extra DID list.');
    const extra = opts.extraDids.map((d) => checkDid16(d, 'DID'));
    modules = (vin) => explore.snapshotModules(vin).map((m) => ({ ...m, dids: [...new Set([...m.dids, ...extra])] }));
  }
  return withDev(portPath, async (elm) => saveDev('snapshot', name, await explore.snapshot(elm, { modules }, devProgress)));
});

const loadSavedPair = (idA, idB) => {
  const a = exploreStore.load(checkDevId(idA));
  const b = exploreStore.load(checkDevId(idB));
  if (!a.data || !b.data) throw new Error('Pick two saved results to compare.');
  return [a.data, b.data];
};

ipcMain.handle('dev:diff', (_e, idA, idB) => explore.diffSnapshots(...loadSavedPair(idA, idB)));

const TEMPLATE_CATEGORIES = ['Lights', 'Locking', 'Instruments', 'Comfort', 'Infotainment'];

ipcMain.handle('dev:template', (_e, idA, idB, index, opts) => {
  if (!Number.isInteger(index) || index < 0 || index > 100000) throw new Error('Invalid change number.');
  if (!opts || typeof opts !== 'object') throw new Error('Invalid template options.');
  if (typeof opts.platform !== 'string' || !/^[\w-]{1,40}$/.test(opts.platform)) throw new Error('Platform id: letters, digits, - or _.');
  if (typeof opts.moduleKey !== 'string' || !/^\w{1,16}$/.test(opts.moduleKey)) throw new Error('Module key: letters or digits.');
  if (typeof opts.name !== 'string' || !opts.name.trim() || opts.name.length > 80) throw new Error('Give the setting a name (up to 80 characters).');
  if (!TEMPLATE_CATEGORIES.includes(opts.category)) throw new Error('Pick a category.');
  const change = explore.diffSnapshots(...loadSavedPair(idA, idB))[index];
  if (!change || !Number.isInteger(change.byte)) throw new Error('That change cannot become a setting (it is gone, added, removed or its length changed).');
  const feature = explore.featureTemplate(change, { platform: opts.platform, moduleKey: opts.moduleKey, name: opts.name.trim(), category: opts.category });
  return { feature, text: explore.featureJs(feature) };
});

ipcMain.handle('dev:list', () => exploreStore.list());
ipcMain.handle('dev:load', (_e, id) => exploreStore.load(checkDevId(id)));

ipcMain.handle('dev:copy', (_e, text) => {
  if (typeof text !== 'string' || text.length > 20000) throw new Error('Nothing to copy.');
  clipboard.writeText(text);
});

// ---------- live data, drives and guided checks ----------

// A recording's car name, looked up fresh so a rename shows on old drives too.
const withDriveName = (rec) => ({
  ...rec,
  carName: history.carNames()[rec.car] || defaultCarName({ vin: rec.vin, make: { name: rec.make }, protocol: { name: rec.protocol } }),
});

const CHECK_GIVE_UP_MS = 60000;

ipcMain.handle('checks:list', () => checkList());

// Every live session is recorded (see recordings.js). With options.check it
// runs that guided check: the check picks what is polled and ends the session.
ipcMain.handle('live:start', async (_e, portPath, options = {}) => {
  checkPort(portPath);
  const def = options && options.check !== undefined ? checkById(options.check) : null;
  if (options && options.check !== undefined && !def) throw new Error('Unknown check.');
  claim('live');
  const clock = DEMO ? fastClock(speedUp(def ? def.id : 'drive')) : Date.now;
  const elm = adapterFor(portPath, () => {}, 40, { live: true, engine: SCENARIOS[def ? def.id : 'drive'], clock });
  try {
    await elm.open(portPath);
  } catch (err) {
    busy = null;
    throw err;
  }
  const units = settings.get('units');
  const watcher = new Watcher();
  let recording = null;
  // A full disk must not end the session: say so once and carry on without.
  const record = (sample) => {
    if (!recording) return;
    try {
      recording.push(sample);
    } catch (err) {
      recording = null;
      sendToUi('live:alert', { key: 'recording', t: sample.t, severity: 'caution', title: 'Recording stopped', what: `This drive can't be saved any further: ${err.message}` });
    }
  };
  // The screen going dark mid-drive helps nobody.
  const awake = powerSaveBlocker.start('prevent-display-sleep');
  const showCheck = () => {
    if (!check) return;
    sendToUi('check:state', check.state());
    if (check.done && live) live.stop();
  };

  live = new LiveSession(
    elm,
    (sample) => {
      record(sample);
      sendToUi('live:data', sample);
      for (const event of watcher.push(sample)) sendToUi('live:alert', event);
      if (check && !check.done) {
        check.push(sample);
        showCheck();
      }
    },
    // Checks ask for the ignition to be switched off and on, so they wait longer.
    { hint: history.lastProtocol(), clock, ...(def ? { plan: def.plan, giveUpMs: CHECK_GIVE_UP_MS } : {}) },
  );
  live.onInfo = (info) => {
    recording = recordings.start({
      kind: def ? 'check' : 'drive',
      ...(def ? { check: def.id, title: def.title } : {}),
      car: info.carKey,
      vin: info.vin,
      make: info.make,
      protocol: info.name,
      ignition: info.ignition,
      o2Layout: info.o2Layout,
      ...(info.logging ? { logging: info.logging } : {}),
    });
    if (def) check = new CheckRun(def.id, info, { units });
    sendToUi('live:info', { ...info, adapter: portPath, carName: withDriveName({ car: info.carKey, vin: info.vin, make: info.make, protocol: info.name }).carName });
    showCheck();
  };
  live
    .start()
    .catch((err) => sendToUi('live:error', err.message))
    .finally(async () => {
      await elm.close();
      powerSaveBlocker.stop(awake);
      const result = check && check.result && !check.result.blocked ? check.result : null;
      let saved = null;
      try {
        // A check that was stopped half way has nothing to say, so isn't kept.
        if (recording) saved = recording.finish(result ? { result } : {}, { discard: Boolean(def) && !result });
      } catch (err) {
        sendToUi('live:error', `The recording couldn't be saved: ${err.message}`);
      }
      live = null;
      check = null;
      busy = null;
      sendToUi('live:stopped', { recording: saved ? withDriveName(saved) : null, check: def ? def.id : null });
    });
});

ipcMain.handle('check:skip', () => {
  if (!check || check.done) return;
  check.skip();
  sendToUi('check:state', check.state());
  if (check.done && live) live.stop();
});

ipcMain.handle('recordings:list', () => recordings.list().map(withDriveName));
ipcMain.handle('recordings:load', (_e, id) => withDriveName(recordings.load(id)));
const MAX_GPX_BYTES = 60 * 1024 * 1024;
ipcMain.handle('recordings:addGps', async (_e, id) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Choose the GPX file from your phone',
    properties: ['openFile'],
    filters: [{ name: 'GPS track (GPX)', extensions: ['gpx'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (canceled || !filePaths.length) return null;
  if (fs.statSync(filePaths[0]).size > MAX_GPX_BYTES) throw new Error('That file is too big to be one drive.');
  recordings.addGps(id, fs.readFileSync(filePaths[0], 'utf8'));
  return withDriveName(recordings.load(id));
});
ipcMain.handle('recordings:removeGps', (_e, id) => {
  recordings.removeGps(id);
  return withDriveName(recordings.load(id));
});
// Street map pictures, only after the user presses "Show streets" (see mapTiles.js).
ipcMain.handle('map:tile', (_e, z, x, y) => mapTiles.get(z, x, y));
ipcMain.handle('recordings:remove', (_e, id) => recordings.remove(id));
ipcMain.handle('recordings:saveCsv', async (_e, id) => {
  const csv = recordings.csv(id);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('documents'), `drive-${id.slice(0, 16)}.csv`),
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  });
  if (canceled || !filePath) return null;
  fs.writeFileSync(filePath, csv);
  return filePath;
});

ipcMain.handle('settings:get', () => settings.all());
ipcMain.handle('settings:set', (_e, key, value) => settings.set(key, value));

ipcMain.handle('live:stop', () => {
  if (live) live.stop();
});

// The user fixed something (e.g. new coils and plugs): note it for this car,
// then redo the advice for the shown scan so it takes the repair into account.
ipcMain.handle('repair:mark', (_e, id, note) => {
  const saved = history.load(String(id));
  const car = carOf(saved);
  if (!car) throw new Error('This scan can\'t be linked to a car, so the repair can\'t be saved.');
  history.addRepair(car, typeof note === 'string' ? note.slice(0, 200) : '');
  // adviceContext only counts repairs made before the scan; this one is newer.
  saved.advice = buildAdvice(saved, { ...history.adviceContext(saved), repairs: history.repairs(car), units: settings.get('units') });
  history.save(saved);
  return withCarName(saved);
});

// Give a car a name ("Dad's Boxster"); an empty name goes back to the default.
ipcMain.handle('car:name', (_e, car, name) => {
  if (typeof name !== 'string' || name.length > 200) throw new Error('Invalid name.');
  history.nameCar(car, name);
  return history.carNames();
});

ipcMain.handle('live:saveCsv', async (_e, samples) => {
  if (!Array.isArray(samples) || !samples.length) return null;
  const stamp = new Date(samples[0].t).toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('documents'), `live-data-${stamp}.csv`),
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  });
  if (canceled || !filePath) return null;
  fs.writeFileSync(filePath, samplesToCsv(samples));
  return filePath;
});

ipcMain.handle('history:timeline', (_e, car) => {
  if (typeof car !== 'string' || !/^[\w-]{3,40}$/.test(car)) throw new Error('Bad car id');
  return history.timeline(car);
});
ipcMain.handle('history:list', () => history.list());
ipcMain.handle('history:load', (_e, id) => withCarName(history.load(id)));

// Fault code lookup from the title bar: 'P0130', 'p0130', or a VAG number like '16684'.
ipcMain.handle('codes:lookup', (_e, query) => {
  const q = String(query || '').trim().toUpperCase();
  const sae = /^[PCBU][0-3][0-9A-F]{3}$/.test(q) ? q : null;
  const number = /^\d{4,6}$/.test(q) ? q : null;
  if (!sae && !number) return { query: q, valid: false };
  const k = lookup({ sae, number });
  const fam = sae ? codeFamily(sae) : null;
  return {
    query: q,
    valid: true,
    found: Boolean(k),
    title: k ? k.title : null,
    severity: k ? k.severity || 'info' : null,
    what: k ? k.what || null : null,
    fixes: k ? k.fixes || [] : [],
    cost: k ? k.cost || null : null,
    sae: k && k.sae ? k.sae : sae,
    family: fam ? { system: fam.system, group: fam.group, generic: fam.generic } : null,
  };
});
ipcMain.handle('history:remove', (_e, id) => history.remove(id));

ipcMain.handle('report:copy', (_e, report) => {
  clipboard.writeText(reportText(report, settings.get('units')));
});

ipcMain.handle('report:save', async (_e, report, format) => {
  const stamp = (report.finishedAt || new Date().toISOString()).slice(0, 16).replace(/[:T]/g, '-');
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('documents'), `car-scan-${stamp}.${format}`),
    filters: format === 'pdf' ? [{ name: 'PDF', extensions: ['pdf'] }] : [{ name: 'Text', extensions: ['txt'] }],
  });
  if (canceled || !filePath) return null;
  if (format === 'pdf') {
    const toggle = (on) => win.webContents.executeJavaScript(`document.body.classList.toggle('printing', ${on})`);
    await toggle(true);
    try {
      const pdf = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { marginType: 'default' } });
      fs.writeFileSync(filePath, pdf);
    } finally {
      await toggle(false);
    }
  } else {
    fs.writeFileSync(filePath, reportText(report, settings.get('units')));
  }
  return filePath;
});

// Last-resort guard: show serial/IO errors in the app instead of a crash dialog.
process.on('uncaughtException', (err) => {
  console.error(err);
  sendToUi('app:error', err.message);
});

app.whenReady().then(() => {
  history = new History(path.join(app.getPath('userData'), DEMO ? 'history-demo' : 'history'));
  recordings = new Recordings(path.join(app.getPath('userData'), DEMO ? 'recordings-demo' : 'recordings'));
  mapTiles = new MapTiles(path.join(app.getPath('userData'), 'map-tiles'));
  // Miles for the countries that drive in them; changed on the Live data view.
  const miles = /-(GB|US|LR|MM)$/i.test(app.getLocale()) || /^(GB|US)$/i.test(app.getLocaleCountryCode());
  settings = new Settings(path.join(app.getPath('userData'), 'settings.json'), { units: miles ? 'mph' : 'km' });
  codingStore = new CodingStore(path.join(app.getPath('userData'), DEMO ? 'coding-demo' : 'coding'));
  exploreStore = new ExploreStore(path.join(app.getPath('userData'), DEMO ? 'coding-demo' : 'coding', 'dev'));
  createWindow();
});
app.on('window-all-closed', () => {
  if (live) live.stop();
  app.quit();
});
// Closing the window mid-drive still keeps the drive.
app.on('before-quit', () => {
  if (recordings && recordings.current) recordings.current.flush();
});
