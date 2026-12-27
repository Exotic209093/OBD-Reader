// Developer tools (hidden panel). These only call src/explore.js, which sends
// READ_SIDS requests through recorder(). Nothing here writes to the car.
const explore = require('../explore');
const { didKey, checkPort } = require('./validate');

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

// Without the (large) transcripts: the UI never shows them, and the saved file keeps them.
const slim = (v) => {
  if (!v || typeof v !== 'object') return v;
  const { transcript, ...rest } = v;
  for (const k of ['reading', 'ident']) if (rest[k] && typeof rest[k] === 'object') rest[k] = slim(rest[k]);
  return rest;
};

const TEMPLATE_CATEGORIES = ['Lights', 'Locking', 'Instruments', 'Comfort', 'Infotainment'];

function register(handle, ctx) {
  const { history, exploreStore, clipboard, sendToUi, adapterFor, claim, release } = ctx;

  const sendProgress = (label) => sendToUi('scan:progress', label);
  handle('dev:enabled', () => ctx.dev);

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
      release();
      devAbort = null;
    }
  }

  // Jobs without an AbortSignal stop by throwing from their progress callback.
  const devProgress = (label) => {
    if (devAbort && devAbort.signal.aborted) throw new Error('cancelled');
    sendProgress(label);
  };

  // Saves the full result and returns it slimmed, plus its saved id. Failed jobs ({ error }) aren't saved.
  function saveDev(kind, name, result) {
    if (result.error) return slim(result);
    const id = exploreStore.save({ kind, name, at: result.at, data: result });
    return { ...slim(result), id, kind };
  }

  handle('dev:cancel', () => {
    if (ctx.busy === 'dev' && devAbort) devAbort.abort();
  });

  handle('dev:adapter', (_e, portPath) => withDev(portPath, (elm) => explore.adapterInfo(elm)));

  handle('dev:check', (_e, portPath) =>
    withDev(portPath, async (elm) => saveDev('check', 'first-car-check', await explore.firstCarCheck(elm, { history, onProgress: devProgress }))),
  );

  handle('dev:identify', (_e, portPath, extraModules) => {
    const extra = checkDevModules(extraModules);
    // Platform + remembered modules come from main's own catalogue and history; the page only adds custom tx/rx pairs.
    const modules = (vin) => {
      const base = explore.identModules(vin, history);
      return [...base, ...extra.filter((x) => !base.some((m) => m.tx.toUpperCase() === x.tx))];
    };
    return withDev(portPath, async (elm) => saveDev('ident', 'identify', await explore.identify(elm, modules, devProgress)));
  });

  handle('dev:sweep', (_e, portPath, range) => {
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

  handle('dev:snapshot', (_e, portPath, opts) => {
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

  handle('dev:diff', (_e, idA, idB) => explore.diffSnapshots(...loadSavedPair(idA, idB)));

  handle('dev:template', (_e, idA, idB, index, opts) => {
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

  handle('dev:list', () => exploreStore.list());
  handle('dev:load', (_e, id) => exploreStore.load(checkDevId(id)));

  handle('dev:copy', (_e, text) => {
    if (typeof text !== 'string' || text.length > 20000) throw new Error('Nothing to copy.');
    clipboard.writeText(text);
  });
}

module.exports = { register };
