// Developer tools for building the coding catalogue on a real car: adapter
// info, module identification, DID sweeps, snapshots and their diffs,
// feature templates and the first-car check. Hidden from normal users
// (Developer panel, `npm run coding`). Design: docs/coding.md.
//
// All read-only: every car-bound request goes through recorder() with the
// default READ_SIDS allowlist (22 and the OBD read modes), so nothing here can
// change session (10), ask for security access (27), write (2E), run routines
// (31), reset (11) or clear codes (04/14). Adapter commands are AT settings
// plus STI/STDI, the only ST commands the recorder passes.
const d = require('./decode');
const isotp = require('./isotp');
const { init, connect, target, request, recorder } = require('./scan');
const cat = require('./codingCatalog');
const { readCoding } = require('./coding');

// UDS identification DIDs (VAG meanings). F17C (FAZIT) and 0600 (long
// coding) are kept as hex, the rest as text.
const IDENT_DIDS = {
  F187: 'partNo',
  F189: 'swVersion',
  F191: 'hwPartNo',
  F1A3: 'hwVersion',
  F197: 'systemName',
  F19E: 'odxFile',
  F1A2: 'odxVersion',
  F18C: 'serial',
  F17C: 'fazit',
  F1AA: 'workshopName',
  '0600': 'coding',
};
const HEX_IDENT = new Set(['F17C', '0600']);

// Sweep timing. ATST counts 4 ms steps: 10 = 64 ms waited on an id nobody
// answers, FF (~1 s) is what target() normally sets.
const SWEEP_ST = 'ATST 10';
const NORMAL_ST = 'ATST FF';
const MAX_IDS = 0x10000;
const SILENT_AFTER = 8;
const PROGRESS_EVERY = 0x40;
const BUS_TROUBLE = /CAN ERROR|BUS ERROR|BUS BUSY|BUFFER FULL|STOPPED|RX ERROR/;

// Byte-numbering sanity checks per platform. docs/coding-research.md: byte 0
// of the 8X central electrics long coding holds the model code, 08 = A1 8X.
const INDEX_CHECKS = {
  'audi-8x': { module: '09', did: '0600', byte: 0, value: 0x08, what: 'A1/S1 model code' },
};

const HEX3 = /^[0-9A-F]{3}$/i;
const VIN = /^[A-HJ-NPR-Z0-9]{17}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const h2 = (b) => b.toString(16).toUpperCase().padStart(2, '0');
const nrcName = (nrc) => d.NRC[nrc] || `NRC 0x${h2(nrc)}`;
// Adapter reply text, or null for nothing / "?" (command not known).
const answer = (out) => {
  const t = String(out || '').trim();
  return t && t !== '?' ? t : null;
};

function parseDid(did) {
  if (Number.isInteger(did) && did >= 0 && did <= 0xffff) return did;
  if (typeof did === 'string' && /^[0-9A-F]{4}$/i.test(did)) return parseInt(did, 16);
  return null;
}

// ---------- modules ----------

// A module to talk to, with its addresses checked: tx/rx end up in AT
// commands, so anything but 3 hex digits is refused.
function cleanModule(m, withDids) {
  if (!m || typeof m !== 'object' || typeof m.tx !== 'string' || typeof m.rx !== 'string' || !HEX3.test(m.tx) || !HEX3.test(m.rx)) {
    throw new Error('Bad module address: tx and rx must be 3 hex digits.');
  }
  const tx = m.tx.toUpperCase();
  const out = {
    ...(typeof m.key === 'string' && /^[\w-]{1,8}$/.test(m.key) ? { key: m.key } : {}),
    name: typeof m.name === 'string' && m.name.trim() ? m.name.trim().slice(0, 80) : `Module ${tx}`,
    tx,
    rx: m.rx.toUpperCase(),
  };
  if (withDids) {
    if (!Array.isArray(m.dids) || m.dids.length > MAX_IDS) throw new Error(`Bad DID list for ${out.name}.`);
    out.dids = m.dids.map((x) => {
      const did = parseDid(x);
      if (did === null) throw new Error(`Bad DID ${x}: use 4 hex digits.`);
      return did;
    });
  }
  return out;
}

// Checked modules, one per tx (DID lists of repeats are merged).
function cleanModules(list, withDids = false) {
  if (!Array.isArray(list)) throw new Error('Modules must be a list.');
  const byTx = new Map();
  for (const m of list) {
    const mod = cleanModule(m, withDids);
    const seen = byTx.get(mod.tx);
    if (!seen) byTx.set(mod.tx, mod);
    else if (withDids) seen.dids = [...new Set([...seen.dids, ...mod.dids])];
  }
  return [...byTx.values()];
}

// Catalogue keys for modules given without one (so diffs can name them).
function withKeys(list, platform) {
  if (!platform) return list;
  return list.map((m) => {
    const p = m.key ? null : platform.modules.find((x) => x.tx.toUpperCase() === m.tx);
    return p ? { key: p.key, ...m } : m;
  });
}

// modules: a list, a function (vin) => list called once the VIN is known,
// or null for the fallback. Lists are checked before anything is sent.
function moduleSource(modules, withDids, fallback) {
  if (modules !== null && modules !== undefined && typeof modules !== 'function') {
    const list = cleanModules(modules, withDids);
    return () => list;
  }
  return (vin) => cleanModules(typeof modules === 'function' ? modules(vin) : fallback(vin), withDids);
}

const platformModules = (vin, platforms) => {
  const p = cat.platformForVin(vin, platforms);
  return p ? p.modules.map(({ key, name, tx, rx }) => ({ key, name, tx, rx })) : [];
};

// What identify() reads by default: the platform's modules plus the ones the
// car's last module search found (History.carMemory), if a history is given.
function identModules(vin, history = null, platforms = undefined) {
  let found = [];
  try {
    const mem = history && vin ? history.carMemory(vin) : null;
    found = (mem && mem.found) || [];
  } catch {
    // An unreadable history only loses the remembered modules.
  }
  return [...platformModules(vin, platforms), ...found.map(({ name, tx, rx }) => ({ name, tx, rx }))];
}

// What snapshot() reads by default: every platform module's catalogue DIDs
// (its own list plus every DID a feature uses on it).
function snapshotModules(vin, { platforms, features } = {}) {
  const p = cat.platformForVin(vin, platforms);
  if (!p) return [];
  const feats = cat.featuresFor(p.id, features);
  return p.modules.map((m) => ({ key: m.key, name: m.name, tx: m.tx, rx: m.rx, dids: cat.moduleDids(p, m, feats) }));
}

const base = (m) => ({ ...(m.key ? { key: m.key } : {}), name: m.name, tx: m.tx, rx: m.rx });

// ---------- adapter and car ----------

// "STN1130 v4.6.4" -> "v4.6.4".
function stnFirmware(sti) {
  const m = String(sti || '').match(/\bv(\d+(?:\.\d+)+)\b/i);
  return m ? `v${m[1]}` : null;
}

// Whether STPX (long requests in one command) should be there. The STN1100
// family reference documents STPX for firmware 4.x and later; it hasn't been
// sent on the real cable yet, so this is an expectation, not a test.
function stpxSupport(stn, firmware) {
  if (!stn) return { expected: false, note: 'Plain ELM327: no STPX. Long writes would go out as manual ISO-TP frames, which are untested.' };
  const major = firmware ? parseInt(firmware.slice(1), 10) : NaN;
  if (Number.isNaN(major)) return { expected: null, note: "Couldn't read the STN firmware version. STPX is documented for firmware 4.x and later." };
  if (major >= 4) return { expected: true, note: `STPX is documented for STN firmware 4.x and later, so ${firmware} should have it. Not yet tried on this cable.` };
  return { expected: false, note: `STPX is documented from STN firmware 4.x; ${firmware} may not have it. Update the adapter firmware before writing.` };
}

// Talks to the adapter only. raw keeps the replies, so a saved result can
// be replayed: ReplayElm.fromTranscript(transcript, info.raw).
async function adapterInfo(adapter) {
  const elm = recorder(adapter, []);
  await init(elm);
  const raw = {};
  for (const c of ['ATI', 'STI', 'STDI', 'ATRV']) raw[c] = await elm.send(c);
  const stn = elm.stn === true;
  const sti = answer(raw.STI);
  const firmware = stn ? stnFirmware(sti) : null;
  return {
    ati: answer(raw.ATI),
    sti,
    stdi: answer(raw.STDI),
    stn,
    firmware,
    voltage: d.parseVoltage(String(raw.ATRV || '')),
    stpx: stpxSupport(stn, firmware),
    raw,
  };
}

// Adapter reset, identity and battery, then the car's VIN. Fills `out`;
// returns an error string when the car doesn't answer.
async function begin(elm, out, onProgress) {
  onProgress('Resetting adapter');
  await init(elm);
  const ati = answer(await elm.send('ATI'));
  const sti = answer(await elm.send('STI'));
  out.stn = elm.stn === true;
  out.adapter = out.stn ? `${sti} (${ati})` : ati;
  out.voltage = d.parseVoltage(await elm.send('ATRV'));
  onProgress('Connecting to car');
  const error = await connect(elm);
  if (error) return error;
  await elm.send('ATSH7DF');
  await elm.send('ATCRA7E8');
  out.vin = d.parseVin(await elm.send('0902'));
  return null;
}

async function end(elm) {
  for (const c of ['ATFCSM0', 'ATCRA']) await elm.send(c).catch(() => {});
}

// A 22 reply -> { bytes } (data after the DID) or { error }.
function didData(reply, did) {
  if (!reply.ok) return { error: nrcName(reply.nrc) };
  if (reply.data.length < 4 || ((reply.data[1] << 8) | reply.data[2]) !== did) return { error: 'unexpected reply' };
  return { bytes: reply.data.slice(3) };
}

// ---------- identify ----------

async function identModule(elm, mod) {
  const ident = Object.fromEntries(Object.values(IDENT_DIDS).filter((f) => f !== 'coding').map((f) => [f, null]));
  const out = { ...base(mod), responded: false, ident, coding: null, errors: {} };
  try {
    await target(elm, mod);
    for (const [did, field] of Object.entries(IDENT_DIDS)) {
      const reply = await request(elm, `22${did}`, 0x22, 2);
      if (!reply) {
        // Nothing at all to the first one: nobody is there.
        if (!out.responded) return out;
        out.errors[did] = 'no answer';
        continue;
      }
      out.responded = true;
      const num = parseInt(did, 16);
      const r = didData(reply, num);
      const value = r.error ? null : HEX_IDENT.has(did) ? isotp.toHex(r.bytes) : d.parseAsciiDid(reply.data, num);
      if (r.error || value === null) out.errors[did] = r.error || 'empty';
      else if (field === 'coding') out.coding = value;
      else out.ident[field] = value;
    }
  } catch (err) {
    out.error = `adapter error: ${err.message}`;
  }
  return out;
}

// modules: list of { name, tx, rx, key? }, a function (vin) => list (e.g.
// (vin) => identModules(vin, history)), or null for the platform's modules.
// options: { platforms } (tests).
async function identify(adapter, modules = null, onProgress = () => {}, options = {}) {
  const pick = moduleSource(modules, false, (vin) => platformModules(vin, options.platforms));
  const transcript = [];
  const elm = recorder(adapter, transcript);
  const out = { at: now(), vin: null, voltage: null, adapter: null, stn: false, platform: null, modules: [], transcript };
  const error = await begin(elm, out, onProgress);
  if (error) return { ...out, error };
  const platform = cat.platformForVin(out.vin, options.platforms);
  out.platform = platform ? platform.id : null;
  try {
    for (const mod of withKeys(pick(out.vin), platform)) {
      onProgress(`Identifying ${mod.name}`);
      out.modules.push(await identModule(elm, mod));
    }
  } finally {
    await end(elm);
  }
  onProgress('Done');
  return out;
}

// ---------- DID sweep ----------

function sweepIds({ from, to, list } = {}) {
  if (list !== undefined && list !== null) {
    if (!Array.isArray(list) || !list.length || list.length > MAX_IDS) throw new Error('A DID list needs 1 to 65536 DIDs.');
    return list.map((x) => {
      const did = parseDid(x);
      if (did === null) throw new Error(`Bad DID ${x}: use 4 hex digits.`);
      return did;
    });
  }
  const a = parseDid(from);
  const b = parseDid(to);
  if (a === null || b === null || a > b) throw new Error('A DID range needs two DIDs from 0000 to FFFF, low to high.');
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

const isPending = (m) => m.data[0] === 0x7f && m.data[1] === 0x22 && m.data[2] === 0x78;

// One 22 request at the sweep's short timeout. A pending-only reply (7F 22
// 78), busy (NRC 21) or a bus error gets one retry with the normal timeout.
async function askDid(elm, did, pendingMs) {
  const req = `22${cat.didHex(did)}`;
  let raw = await elm.send(req, 3000);
  let reply = d.finalReply(raw, 0x22);
  const retry = (!reply && (d.parseMessages(raw).some(isPending) || BUS_TROUBLE.test(raw))) || (reply && !reply.ok && reply.nrc === 0x21);
  if (retry) {
    await sleep(pendingMs);
    await elm.send(NORMAL_ST);
    try {
      const again = await elm.send(req, 15000);
      raw = `${raw}\r${again}`;
      reply = d.finalReply(again, 0x22);
    } finally {
      await elm.send(SWEEP_ST);
    }
  }
  return { raw, reply };
}

// Asks one module for every DID in from..to (inclusive) or in list.
// dids: what answered (data hex, no 62/DID prefix; a late answer is kept
// under the DID it carries). refused: NRC per DID, except 31 (no such DID);
// 78 = only "response pending" came back. silent: the first 8 got no answer
// at all, so the sweep stopped. options: onProgress(label, { done, total,
// did }) every 0x40 ids, signal (AbortSignal: stop early, stopped: true),
// pendingMs (wait before a retry).
async function sweepDids(adapter, mod, { from, to, list, onProgress = () => {}, signal = null, pendingMs = 300 } = {}) {
  const m = cleanModule(mod, false);
  const ids = sweepIds({ from, to, list });
  const ranged = list === undefined || list === null;
  const transcript = [];
  const elm = recorder(adapter, transcript);
  const head = {};
  const out = {
    at: now(),
    vin: null,
    name: m.name,
    tx: m.tx,
    rx: m.rx,
    ...(ranged ? { from: cat.didHex(ids[0]), to: cat.didHex(ids.at(-1)) } : {}),
    total: ids.length,
    asked: 0,
    dids: {},
    refused: {},
    silent: false,
    transcript,
  };
  const error = await begin(elm, head, onProgress);
  out.vin = head.vin || null;
  if (error) return { ...out, error };
  let answered = false;
  try {
    await target(elm, m);
    await elm.send(SWEEP_ST);
    for (let i = 0; i < ids.length; i++) {
      if (signal && signal.aborted) {
        out.stopped = true;
        break;
      }
      const did = cat.didHex(ids[i]);
      if (i % PROGRESS_EVERY === 0) onProgress(`Reading ${m.tx} DIDs: ${did} (${i} of ${ids.length})`, { done: i, total: ids.length, did });
      const { raw, reply } = await askDid(elm, ids[i], pendingMs);
      out.asked++;
      const msgs = d.parseMessages(raw);
      if (msgs.length) answered = true;
      for (const msg of msgs) {
        if (msg.data[0] === 0x62 && msg.data.length >= 3) out.dids[isotp.toHex(msg.data.slice(1, 3))] = isotp.toHex(msg.data.slice(3));
      }
      if (reply && !reply.ok && reply.nrc !== 0x31) out.refused[did] = reply.nrc;
      else if (!reply && msgs.some(isPending)) out.refused[did] = 0x78;
      if (!answered && i + 1 >= Math.min(SILENT_AFTER, ids.length)) {
        out.silent = true;
        break;
      }
    }
  } catch (err) {
    out.error = `adapter error: ${err.message}`;
  } finally {
    await elm.send(NORMAL_ST).catch(() => {});
    await end(elm);
  }
  onProgress('Done', { done: out.asked, total: ids.length });
  return out;
}

// ---------- snapshot and diff ----------

async function readModuleDids(elm, mod) {
  const out = { ...base(mod), responded: false, data: {}, errors: {} };
  try {
    await target(elm, mod);
    for (const [i, did] of mod.dids.entries()) {
      const key = cat.didHex(did);
      // A module that didn't answer the first DID isn't asked the rest.
      const reply = i > 0 && !out.responded ? null : await request(elm, `22${key}`, 0x22, 2);
      if (!reply) {
        out.errors[key] = 'no answer';
        continue;
      }
      out.responded = true;
      const r = didData(reply, did);
      if (r.error) out.errors[key] = r.error;
      else out.data[key] = isotp.toHex(r.bytes);
    }
  } catch (err) {
    out.error = `adapter error: ${err.message}`;
  }
  return out;
}

// options.modules: [{ name, tx, rx, dids: [number | 'XXXX'] }], a function
// (vin) => list, or null for every platform module's catalogue DIDs.
// options.platforms / features: catalogue overrides (tests).
async function snapshot(adapter, { modules = null, platforms, features } = {}, onProgress = () => {}) {
  const pick = moduleSource(modules, true, (vin) => snapshotModules(vin, { platforms, features }));
  const transcript = [];
  const elm = recorder(adapter, transcript);
  const head = {};
  const out = { at: now(), vin: null, platform: null, modules: [], transcript };
  const error = await begin(elm, head, onProgress);
  out.vin = head.vin || null;
  if (error) return { ...out, error };
  const platform = cat.platformForVin(out.vin, platforms);
  out.platform = platform ? platform.id : null;
  try {
    for (const mod of withKeys(pick(out.vin), platform)) {
      onProgress(`Reading ${mod.name}`);
      out.modules.push(await readModuleDids(elm, mod));
    }
  } finally {
    await end(elm);
  }
  onProgress('Done');
  return out;
}

// Changed bits of one byte, bit 0 first.
function bitsOf(before, after) {
  const out = [];
  for (let bit = 0; bit < 8; bit++) {
    const mask = 1 << bit;
    if ((before ^ after) & mask) out.push({ bit, mask, before: (before >> bit) & 1, after: (after >> bit) & 1 });
  }
  return out;
}

const upperKeys = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k.toUpperCase(), v]));

// Pure. Modules matched by tx, DIDs by key. One entry per changed byte;
// lengthChanged when a DID's size differs; added / removed when a DID has
// data in only one snapshot (error says why the other has none, if known).
// Every entry carries `at` (the second snapshot's time) for featureTemplate.
function diffSnapshots(a, b) {
  const at = (b && b.at) || null;
  const mods = (s) => new Map(((s && s.modules) || []).map((m) => [String(m.tx).toUpperCase(), m]));
  const ma = mods(a);
  const mb = mods(b);
  const out = [];
  for (const tx of new Set([...ma.keys(), ...mb.keys()])) {
    const x = ma.get(tx) || {};
    const y = mb.get(tx) || {};
    const key = y.key || x.key;
    const head = { ...(key ? { key } : {}), name: y.name || x.name || tx, tx };
    const da = upperKeys(x.data);
    const db = upperKeys(y.data);
    const why = (m, did) => (m.errors && upperKeys(m.errors)[did]) || (m.unreadable && upperKeys(m.unreadable)[did]) || null;
    for (const did of [...new Set([...Object.keys(da), ...Object.keys(db)])].sort()) {
      const before = da[did];
      const after = db[did];
      if (before === undefined || after === undefined) {
        const error = why(before === undefined ? x : y, did);
        if (before === undefined) out.push({ ...head, did, added: true, after, ...(error ? { error } : {}), at });
        else out.push({ ...head, did, removed: true, before, ...(error ? { error } : {}), at });
        continue;
      }
      if (String(before).toUpperCase() === String(after).toUpperCase()) continue;
      const bb = isotp.fromHex(before);
      const ab = isotp.fromHex(after);
      if (!bb || !ab || bb.length !== ab.length) {
        out.push({ ...head, did, lengthChanged: true, before, after, at });
        continue;
      }
      bb.forEach((v, i) => {
        if (v !== ab[i]) out.push({ ...head, did, byte: i, before: v, after: ab[i], bits: bitsOf(v, ab[i]), at });
      });
    }
  }
  return out;
}

const slug = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '') || 'setting';

// Pure. A codingFeatures.js entry from one changed byte of a diff: mask =
// the changed bits, Off = the first snapshot's value, On = the second's.
// opts: { platform (id or object), moduleKey (default: change.key), name,
// category (default 'Comfort'), at (default: change.at) }. Always
// verified: false; review the name, category and description before use.
function featureTemplate(change, opts = {}) {
  if (!change || !Number.isInteger(change.byte) || !Number.isInteger(change.before) || !Number.isInteger(change.after)) {
    throw new Error('A feature template needs one changed byte from a snapshot diff.');
  }
  const mask = (change.before ^ change.after) & 0xff;
  if (!mask) throw new Error('That byte did not change.');
  const platform = opts.platform && typeof opts.platform === 'object' ? opts.platform.id : opts.platform;
  if (typeof platform !== 'string' || !platform) throw new Error('A feature template needs a platform.');
  const moduleKey = opts.moduleKey || change.key;
  if (typeof moduleKey !== 'string' || !moduleKey) throw new Error('A feature template needs a module key.');
  const did = parseDid(change.did);
  if (did === null) throw new Error('A feature template needs a DID.');
  const bits = bitsOf(change.before, change.after).map((b) => b.bit);
  const bitText = `bit${bits.length > 1 ? 's' : ''} ${bits.join(', ')}`;
  const name = typeof opts.name === 'string' && opts.name.trim() ? opts.name.trim() : `${cat.didHex(did)} byte ${change.byte} ${bitText}`;
  return {
    id: `${platform}.${moduleKey}.${slug(name)}`,
    platform,
    module: moduleKey,
    did,
    byte: change.byte,
    mask,
    options: [
      { label: 'Off', value: change.before & mask },
      { label: 'On', value: change.after & mask },
    ],
    category: opts.category || 'Comfort',
    name,
    description: `Found by comparing two snapshots: byte ${change.byte} went from 0x${h2(change.before)} to 0x${h2(change.after)} (${bitText}). Check what it does on the car before relying on it.`,
    needs: null,
    partNumbers: null,
    source: `snapshot diff ${opts.at || change.at || now()}`,
    verified: false,
  };
}

// Pure. A feature as JS source in the style of codingFeatures.js.
function featureJs(f) {
  const q = (s) => (s === null || s === undefined ? 'null' : `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, '\\n')}'`);
  const hx = (n, w) => `0x${n.toString(16).toUpperCase().padStart(w, '0')}`;
  return [
    '{',
    `  id: ${q(f.id)},`,
    `  platform: ${q(f.platform)},`,
    `  module: ${q(f.module)},`,
    `  did: ${hx(f.did, 4)},`,
    `  byte: ${f.byte},`,
    `  mask: ${hx(f.mask, 2)},`,
    '  options: [',
    ...f.options.map((o) => `    { label: ${q(o.label)}, value: ${hx(o.value, 2)} },`),
    '  ],',
    `  category: ${q(f.category)},`,
    `  name: ${q(f.name)},`,
    `  description: ${q(f.description)},`,
    `  needs: ${q(f.needs)},`,
    `  partNumbers: ${q(f.partNumbers)},`,
    `  source: ${q(f.source)},`,
    `  verified: ${f.verified === true},`,
    '},',
  ].join('\n');
}

// ---------- first-car check ----------

function carChecks(info, reading, platform, features) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: ok === true, detail });

  const who = [info.sti || info.ati, info.stdi].filter(Boolean).join(', ') || 'adapter';
  add('OBDLink (STN) adapter with STPX', info.stn && info.stpx.expected === true, `${who}: ${info.stpx.note}`);
  const v = info.voltage ?? reading.voltage ?? null;
  add('Battery at least 12.4 V', v !== null && v >= 12.4, v === null ? "couldn't read the battery voltage" : v >= 12.4 ? `${v} V` : `${v} V: connect a charger before writing`);
  add('VIN read', typeof reading.vin === 'string' && VIN.test(reading.vin), reading.vin || reading.error || "the car didn't send its VIN");
  const p = reading.platform;
  add(
    'Car is on the coding list',
    Boolean(platform),
    platform
      ? `${p.label}${p.writable ? '' : ', read-only for now'}${p.verified ? '' : ', not checked on a real car yet'}`
      : `no coding list for ${reading.vin || 'this car'}`,
  );
  if (!platform) return checks;

  const feats = cat.featuresFor(platform.id, features);
  for (const mod of platform.modules) {
    const m = (reading.modules || []).find((x) => x.key === mod.key);
    const dids = cat.moduleDids(platform, mod, feats).map(cat.didHex);
    const name = dids.length ? `${mod.name} answered 22 ${dids.join(', ')}` : `${mod.name} answered`;
    if (!m || !m.responded) {
      add(name, false, (m && m.error) || 'no answer');
      continue;
    }
    const missing = dids.filter((x) => !(m.data && m.data[x]));
    if (missing.length) add(name, false, missing.map((x) => `${x}: ${(m.unreadable && m.unreadable[x]) || 'not read'}`).join('; '));
    else if (dids.length === 1) add(name, true, `${m.data[dids[0]].length / 2} bytes`);
    else add(name, true, dids.map((x) => `${x}: ${m.data[x].length / 2} bytes`).join(', ') || `part ${m.partNo || 'unknown'}`);
  }

  const ix = INDEX_CHECKS[platform.id];
  if (ix) {
    const m = (reading.modules || []).find((x) => x.key === ix.module);
    const bytes = m && m.data && m.data[ix.did] ? isotp.fromHex(m.data[ix.did]) : null;
    const got = bytes && bytes.length > ix.byte ? bytes[ix.byte] : null;
    add(
      `${ix.module} coding byte ${ix.byte} is ${h2(ix.value)} (byte numbering check)`,
      got === ix.value,
      got === null
        ? `${ix.module} coding wasn't read`
        : got === ix.value
          ? `byte ${ix.byte} = ${h2(got)} (${ix.what}), so byte numbers match VCDS`
          : `byte ${ix.byte} = ${h2(got)}, expected ${h2(ix.value)}: recheck the byte numbering before writing anything`,
    );
  }

  for (const f of reading.features || []) {
    const option = f.available ? (f.options || []).find((o) => o.value === f.current) : null;
    add(`Setting available: ${f.name}`, f.available, f.available ? `now ${option ? option.label : f.current}` : f.reason);
  }
  return checks;
}

// What to run the first time the cable is on a car: adapter info, the coding
// reading (readCoding), identification of the platform's modules plus the
// ones a history remembers, and checks. transcript holds every car-bound
// exchange: ReplayElm.fromTranscript(check.transcript, check.adapter.raw)
// replays it. options: { history, onProgress, platforms, features }.
async function firstCarCheck(adapter, { history = null, onProgress = () => {}, platforms, features } = {}) {
  const at = now();
  onProgress('Checking the adapter');
  const info = await adapterInfo(adapter);
  const reading = await readCoding(adapter, onProgress, { platforms, features });
  let ident = null;
  if (!reading.error && reading.vin) {
    const mods = identModules(reading.vin, history, platforms);
    if (mods.length) ident = await identify(adapter, mods, onProgress, { platforms });
  }
  const platform = reading.platform ? cat.platformById(reading.platform.id, platforms) : null;
  return {
    at,
    adapter: info,
    vin: reading.vin,
    platform: reading.platform,
    reading,
    ident,
    checks: carChecks(info, reading, platform, features),
    transcript: [...reading.transcript, ...(ident ? ident.transcript : [])],
    ...(reading.error ? { error: reading.error } : {}),
  };
}

module.exports = {
  IDENT_DIDS,
  adapterInfo,
  identify,
  identModules,
  sweepDids,
  snapshot,
  snapshotModules,
  diffSnapshots,
  featureTemplate,
  featureJs,
  firstCarCheck,
};
