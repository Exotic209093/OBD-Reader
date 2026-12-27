// Car coding (feature unlocking): the only path that writes settings to the car.
// Plans are built from this process's own reading and confirmed in a native dialog.
const { readCoding, planChanges, writeCoding, planRestore } = require('../coding');
const { PLATFORMS, canWrite } = require('../codingCatalog');
const { didKey, checkPort } = require('./validate');

const hex2 = (v) => (typeof v === 'number' ? v.toString(16).toUpperCase().padStart(2, '0') : String(v));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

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

function register(handle, ctx) {
  const { codingStore, dialog, sendToUi, adapterFor, claim, release } = ctx;

  let lastReading = null; // coding plans are always built from this, never from renderer data

  async function confirmPlan(reading, plan, { title, verb }) {
    if (!plan.length) throw new Error('Nothing to change: the car already has those settings.');
    const moduleCount = new Set(plan.map((p) => p.module)).size;
    const { response } = await dialog.showMessageBox(ctx.win, {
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
      release();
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

  handle('coding:platforms', () =>
    PLATFORMS.map((p) => ({ id: p.id, label: p.label, writable: canWrite(p), verified: p.verified === true })),
  );

  handle('coding:read', (_e, portPath) => {
    checkPort(portPath);
    return withCoding(portPath, readAndRemember);
  });

  handle('coding:write', async (_e, portPath, changes) => {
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
      release();
    }
  });

  handle('coding:backups', (_e, vin) => codingStore.list(checkVin(vin)));

  handle('coding:restore', async (_e, portPath, backupId) => {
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
      release();
    }
  });
}

module.exports = { register };
