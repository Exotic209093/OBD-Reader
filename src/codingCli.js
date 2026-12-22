// Developer CLI for building the coding catalogue (all read-only):
//   npm run coding -- [port|DEMO] <command> [args] [--json]
// Design: docs/coding.md "Developer tools". check, ident, dids and snap save
// their result (with its transcript) to the ExploreStore and print the path.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cat = require('./codingCatalog');
const isotp = require('./isotp');
const ex = require('./explore');
const { ExploreStore, defaultDir } = require('./exploreStore');

const USAGE = `Usage: npm run coding -- [port|DEMO] <command> [args] [--json]
Commands (all read-only):
  adapter                      adapter identity, firmware, battery
  check                        first-car check: adapter, coding, identification
  ident                        identification DIDs of every module
  dids <tx> <rx> <from>-<to>   sweep one module's DIDs, e.g. dids 70E 778 0000-00FF
  read <tx> <rx> <did>         read one DID, e.g. read 70E 778 0600
  snap <name> [--dids 70E:0600,714:0600]
                               save a snapshot (default: the catalogue's DIDs);
                               a module not in the catalogue is written 7A0/7A8:0600
  diff <a> <b>                 compare two saved results (ids or file paths)
  list                         saved results, newest first
No port: the USB adapter is picked automatically. DEMO: the demo car.`;

const COMMANDS = ['adapter', 'check', 'ident', 'dids', 'read', 'snap', 'diff', 'list'];
const ARG_COUNT = { adapter: 0, check: 0, ident: 0, dids: 3, read: 3, snap: 1, diff: 2, list: 0 };
const HEX3 = /^[0-9A-F]{3}$/i;
const HEX4 = /^[0-9A-F]{4}$/i;
const NAME = /^[\w-]{1,40}$/;

const usageError = (msg) => Object.assign(new Error(msg), { usage: true });
// Saved checks and identifications are named after the car.
const carName = (vin) => (typeof vin === 'string' && /^[A-Z0-9]{17}$/.test(vin) ? vin : 'unknown-car');
const appData = () => process.env.APPDATA || path.join(os.homedir(), '.config');
const h2 = (b) => b.toString(16).toUpperCase().padStart(2, '0');

function address(value, what) {
  if (!HEX3.test(value || '')) throw usageError(`${what} must be 3 hex digits (e.g. 70E), not "${value}".`);
  return value.toUpperCase();
}

function did(value) {
  if (!HEX4.test(value || '')) throw usageError(`A DID must be 4 hex digits (e.g. 0600), not "${value}".`);
  return value.toUpperCase();
}

// --dids 70E:0600,714:0600 (rx from the catalogue) or 7A0/7A8:0600.
function parseDidList(text) {
  const known = cat.PLATFORMS.flatMap((p) => p.modules);
  const byTx = new Map();
  for (const item of String(text || '').split(',').filter(Boolean)) {
    const m = item.match(/^([^/:]+)(?:\/([^:]+))?:(.+)$/);
    if (!m) throw usageError(`--dids entries look like 70E:0600 or 7A0/7A8:0600, not "${item}".`);
    const tx = address(m[1], 'tx');
    const mod = known.find((k) => k.tx.toUpperCase() === tx);
    const rx = m[2] ? address(m[2], 'rx') : mod && mod.rx;
    if (!rx) throw usageError(`${tx} isn't in the coding catalogue, so its rx is unknown: write it as ${tx}/<rx>:${m[3]}.`);
    if (!byTx.has(tx)) byTx.set(tx, { ...(mod ? { key: mod.key, name: mod.name } : { name: `Module ${tx}` }), tx, rx, dids: [] });
    byTx.get(tx).dids.push(did(m[3]));
  }
  if (!byTx.size) throw usageError('--dids needs at least one entry, e.g. --dids 70E:0600.');
  return [...byTx.values()];
}

// Everything is checked here, before a port is opened.
function parseArgs(argv) {
  const rest = [];
  let json = false;
  let didList = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') json = true;
    else if (a === '--dids') didList = argv[++i] === undefined ? '' : argv[i];
    else if (a.startsWith('--dids=')) didList = a.slice(7);
    else if (a.startsWith('--')) throw usageError(`Unknown option ${a}.`);
    else rest.push(a);
  }
  const port = rest.length && !COMMANDS.includes(rest[0].toLowerCase()) ? rest.shift() : null;
  const command = (rest.shift() || '').toLowerCase();
  if (!COMMANDS.includes(command)) throw usageError(command ? `Unknown command ${command}.` : 'No command given.');
  if (rest.length !== ARG_COUNT[command]) throw usageError(`${command} takes ${ARG_COUNT[command] || 'no'} argument${ARG_COUNT[command] === 1 ? '' : 's'}.`);
  if (didList !== null && command !== 'snap') throw usageError('--dids only goes with snap.');
  const opts = { port, demo: Boolean(port && port.toUpperCase() === 'DEMO'), command, json };
  if (command === 'dids' || command === 'read') {
    opts.tx = address(rest[0], 'tx');
    opts.rx = address(rest[1], 'rx');
  }
  if (command === 'dids') {
    const m = rest[2].match(/^([^-]+)-([^-]+)$/);
    if (!m) throw usageError(`A DID range looks like 0000-00FF, not "${rest[2]}".`);
    [opts.from, opts.to] = [did(m[1]), did(m[2])];
    if (parseInt(opts.from, 16) > parseInt(opts.to, 16)) throw usageError('A DID range goes low to high.');
  }
  if (command === 'read') opts.did = did(rest[2]);
  if (command === 'snap') {
    if (!NAME.test(rest[0])) throw usageError('A snapshot name is 1-40 letters, digits, - or _.');
    opts.name = rest[0];
    opts.modules = didList === null ? null : parseDidList(didList);
  }
  if (command === 'diff') [opts.a, opts.b] = rest;
  return opts;
}

async function openAdapter(port) {
  if (port && port.toUpperCase() === 'DEMO') {
    const { ReplayElm } = require('./replay');
    return new ReplayElm();
  }
  const { Elm } = require('./elm');
  let portPath = port;
  if (!portPath) {
    const ports = await Elm.listPorts();
    portPath = (ports.find((p) => p.likelyAdapter) || ports[0] || {}).path;
    if (!portPath) throw new Error('No serial ports found');
  }
  const elm = new Elm();
  await elm.open(portPath);
  return elm;
}

// The scan history (for modules a search found), only if there is one.
function historyFor(demo, dir) {
  const where = dir || path.join(appData(), 'obd-reader', demo ? 'history-demo' : 'history');
  if (!fs.existsSync(where)) return null;
  const { History } = require('./history');
  return new History(where);
}

// ---------- text output ----------

const printable = (hex) => {
  const bytes = isotp.fromHex(hex || '');
  return bytes && bytes.length > 1 && bytes.every((b) => b >= 0x20 && b < 0x7f) ? Buffer.from(bytes).toString('latin1') : null;
};
const withText = (hex) => (printable(hex) ? `${hex} ("${printable(hex)}")` : hex);
const modLabel = (m) => `${m.name} (${m.tx}/${m.rx})`;
const size = (hex) => `${hex.length / 2} byte${hex.length === 2 ? '' : 's'}`;
const nrcText = (nrc) => require('./decode').NRC[nrc] || (nrc === 0x78 ? 'response pending, no final answer' : `NRC 0x${h2(nrc)}`);

function adapterText(info) {
  const stpx = info.stpx.expected === true ? 'expected' : info.stpx.expected === false ? 'no' : 'unknown';
  return [
    `Adapter: ${info.ati || 'no answer to ATI'}`,
    info.stn ? `STN: ${info.sti}${info.stdi ? ` (${info.stdi})` : ''}, firmware ${info.firmware || 'unknown'}` : 'STN: no (plain ELM327 or clone)',
    `STPX: ${stpx}. ${info.stpx.note}`,
    `Battery: ${info.voltage === null ? 'unknown' : `${info.voltage} V`}`,
  ];
}

function identText(mod) {
  if (!mod.responded) return [`${modLabel(mod)}: ${mod.error || 'no answer'}`];
  const lines = [modLabel(mod)];
  for (const [didHex, field] of Object.entries(ex.IDENT_DIDS)) {
    const value = field === 'coding' ? mod.coding : mod.ident[field];
    const shown = value === null ? `(${mod.errors[didHex] || 'not read'})` : field === 'fazit' ? withText(value) : value;
    lines.push(`  ${didHex} ${field.padEnd(13)}${shown}`);
  }
  if (mod.error) lines.push(`  ${mod.error}`);
  return lines;
}

function checkText(res) {
  const lines = [
    `Adapter: ${[res.adapter.sti || res.adapter.ati, res.adapter.stdi].filter(Boolean).join(', ')}, battery ${res.adapter.voltage ?? 'unknown'} V`,
    `Car: ${res.vin || 'VIN not read'}${res.platform ? `, ${res.platform.label}` : ''}`,
  ];
  if (res.error) lines.push(`Error: ${res.error}`);
  lines.push('');
  for (const c of res.checks) lines.push(`  ${c.ok ? 'ok  ' : 'FAIL'}  ${c.name}: ${c.detail}`);
  if (res.ident) {
    lines.push('', 'Modules:');
    for (const m of res.ident.modules) {
      const id = m.ident;
      lines.push(`  ${modLabel(m)}: ${m.responded ? [id.partNo, id.swVersion && `sw ${id.swVersion}`, id.systemName].filter(Boolean).join(', ') || 'answered' : m.error || 'no answer'}`);
    }
  }
  const failed = res.checks.filter((c) => !c.ok).length;
  lines.push('', failed ? `${failed} of ${res.checks.length} checks failed.` : `All ${res.checks.length} checks passed.`);
  return lines;
}

function sweepText(res) {
  const lines = [`Car: ${res.vin || 'VIN not read'}`];
  const range = res.from ? `DIDs ${res.from}-${res.to}` : `${res.total} DIDs`;
  if (res.silent) {
    lines.push(`${res.tx}/${res.rx} didn't answer the first ${res.asked} DIDs: nothing there (or the wrong rx). Stopped.`);
    return lines;
  }
  const found = Object.keys(res.dids).length;
  const refused = Object.keys(res.refused).length;
  lines.push(`${res.tx}/${res.rx}, ${range} (${res.asked} asked): ${found} found, ${refused} refused${res.stopped ? ', stopped early' : ''}`);
  for (const [k, hex] of Object.entries(res.dids).sort()) lines.push(`  ${k}  ${withText(hex) || '(empty)'}`);
  for (const [k, nrc] of Object.entries(res.refused).sort()) lines.push(`  ${k}  refused: ${nrcText(nrc)}`);
  if (res.error) lines.push(`Error: ${res.error}`);
  return lines;
}

function snapText(res, name) {
  const lines = [`Snapshot "${name}" of ${res.vin || 'a car with no VIN'}`];
  for (const m of res.modules) {
    const parts = Object.entries(m.data).map(([k, hex]) => `${k} (${size(hex)})`);
    parts.push(...Object.entries(m.errors).map(([k, e]) => `${k} ${e}`));
    lines.push(`  ${modLabel(m)}: ${parts.join('; ') || 'nothing asked'}${m.error ? `; ${m.error}` : ''}`);
  }
  return lines;
}

function changeText(c) {
  const where = `${c.name} (${c.tx}) ${c.did}`;
  if (c.added) return `${where}: only in the second (${c.after})`;
  if (c.removed) return `${where}: only in the first (${c.before})${c.error ? `, second: ${c.error}` : ''}`;
  if (c.lengthChanged) return `${where}: ${size(c.before)} -> ${size(c.after)} (${c.before} -> ${c.after})`;
  const bits = c.bits.map((b) => `bit ${b.bit}: ${b.before} -> ${b.after}`).join(', ');
  return `${where} byte ${c.byte}: ${h2(c.before)} -> ${h2(c.after)} (${bits})`;
}

// ---------- diff inputs ----------

// A saved id or a file path -> { label, data }.
function loadResult(ref, store) {
  if (/^[\w-]{1,80}$/.test(ref) && fs.existsSync(store.file(ref))) return { label: ref, data: store.load(ref).data };
  if (fs.existsSync(ref)) {
    const obj = JSON.parse(fs.readFileSync(ref, 'utf8'));
    return { label: path.basename(ref), data: obj && obj.kind && 'data' in obj ? obj.data : obj };
  }
  throw new Error(`No saved result or file called ${ref}.`);
}

// Snapshots, coding readings, checks, sweeps and identifications all diff
// as { at, vin, modules: [{ name, tx, data }] }.
function asSnapshot({ label, data }) {
  if (data && data.reading && Array.isArray(data.reading.modules)) return data.reading;
  if (data && Array.isArray(data.modules) && data.modules.every((m) => m && (m.data || !m.ident))) return data;
  if (data && Array.isArray(data.modules)) {
    const modules = data.modules.map(({ key, name, tx, rx, coding }) => ({ key, name, tx, rx, data: coding ? { '0600': coding } : {} }));
    return { at: data.at, vin: data.vin, platform: data.platform, modules };
  }
  if (data && data.dids && data.tx) return { at: data.at, vin: data.vin, modules: [{ name: data.name, tx: data.tx, rx: data.rx, data: data.dids }] };
  throw new Error(`${label} isn't a snapshot, sweep, check or identification.`);
}

function diffResult(a, b) {
  const changes = ex.diffSnapshots(a, b);
  const pid = b.platform && typeof b.platform === 'object' ? b.platform.id : b.platform;
  const platform = cat.platformById(pid) || cat.platformForVin(b.vin || a.vin);
  const templates = [];
  if (platform) {
    for (const c of changes.filter((x) => Number.isInteger(x.byte))) {
      const mod = platform.modules.find((m) => m.tx.toUpperCase() === c.tx);
      const feature = ex.featureTemplate(c, { platform: platform.id, moduleKey: c.key || (mod ? mod.key : c.tx) });
      templates.push({ feature, problems: cat.featureProblems(feature, platform) });
    }
  }
  return { platform: platform ? platform.id : null, changes, templates };
}

// ---------- commands ----------

async function run(argv, { stdout = console.log, stderr = console.error, storeDir = null, historyDir = null } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    stderr(err.message);
    if (err.usage) stderr(USAGE);
    return 2;
  }
  const out = (lines) => stdout(Array.isArray(lines) ? lines.join('\n') : lines);
  let opened = null;
  const store = () => opened || (opened = new ExploreStore(storeDir || defaultDir({ demo: opts.demo })));
  // Saved path goes to stderr with --json so stdout stays pure JSON.
  const save = (kind, name, data) => {
    const id = store().save({ kind, name, at: data.at, data });
    (opts.json ? stderr : stdout)(`Saved: ${store().file(id)}`);
    return id;
  };

  if (opts.command === 'list') {
    const items = store().list();
    if (opts.json) out(JSON.stringify(items, null, 2));
    else if (!items.length) out(`Nothing saved yet in ${store().dir}.`);
    else out(items.map((r) => `${r.at}  ${r.kind.padEnd(8)}  ${r.name.padEnd(20)}  ${r.id}`));
    return 0;
  }
  if (opts.command === 'diff') {
    const [ra, rb] = [loadResult(opts.a, store()), loadResult(opts.b, store())];
    const [a, b] = [asSnapshot(ra), asSnapshot(rb)];
    const res = diffResult(a, b);
    if (opts.json) {
      out(JSON.stringify(res, null, 2));
      return 0;
    }
    const lines = [`Comparing ${ra.label} (${a.at || '?'}) with ${rb.label} (${b.at || '?'})`];
    if (a.vin && b.vin && a.vin !== b.vin) lines.push(`Note: different cars (${a.vin} / ${b.vin}).`);
    lines.push(...res.changes.map((c) => `  ${changeText(c)}`));
    lines.push(res.changes.length ? `${res.changes.length} change${res.changes.length === 1 ? '' : 's'}.` : 'No changes.');
    if (res.templates.length) {
      lines.push('', 'Feature templates for src/codingFeatures.js (rename, set category and description, keep verified: false):');
      for (const t of res.templates) {
        if (t.problems.length) lines.push(`// Not usable yet: ${t.problems.join('; ')}`);
        lines.push(ex.featureJs(t.feature));
      }
    } else if (res.changes.some((c) => Number.isInteger(c.byte))) {
      lines.push('', 'No feature templates: this car has no coding list.');
    }
    out(lines);
    return 0;
  }

  const progress = (label) => stderr(`.. ${label}`);
  const elm = await openAdapter(opts.port);
  try {
    if (opts.command === 'adapter') {
      const info = await ex.adapterInfo(elm);
      out(opts.json ? JSON.stringify(info, null, 2) : adapterText(info));
      return 0;
    }
    if (opts.command === 'check') {
      const res = await ex.firstCarCheck(elm, { history: historyFor(opts.demo, historyDir), onProgress: progress });
      out(opts.json ? JSON.stringify(res, null, 2) : checkText(res));
      save('check', carName(res.vin), res);
      return res.error ? 1 : 0;
    }
    if (opts.command === 'ident') {
      const history = historyFor(opts.demo, historyDir);
      const res = await ex.identify(elm, (vin) => ex.identModules(vin, history), progress);
      if (res.error) throw new Error(res.error);
      out(opts.json ? JSON.stringify(res, null, 2) : [`Car: ${res.vin || 'VIN not read'}${res.platform ? ` (${res.platform})` : ''}, battery ${res.voltage ?? 'unknown'} V`, '', ...res.modules.flatMap(identText)]);
      if (!res.modules.length) stderr('No modules to identify: this car has no coding list and no remembered modules.');
      save('ident', carName(res.vin), res);
      return 0;
    }
    if (opts.command === 'dids') {
      const res = await ex.sweepDids(elm, { tx: opts.tx, rx: opts.rx }, { from: opts.from, to: opts.to, onProgress: progress });
      if (res.error && !res.asked) throw new Error(res.error);
      out(opts.json ? JSON.stringify(res, null, 2) : sweepText(res));
      save('sweep', `${opts.tx}-${opts.from}-${opts.to}`, res);
      return res.error ? 1 : 0;
    }
    if (opts.command === 'read') {
      const known = cat.PLATFORMS.flatMap((p) => p.modules).find((m) => m.tx.toUpperCase() === opts.tx);
      const modules = [{ name: known ? known.name : `Module ${opts.tx}`, tx: opts.tx, rx: opts.rx, dids: [opts.did] }];
      const res = await ex.snapshot(elm, { modules }, progress);
      if (res.error) throw new Error(res.error);
      const m = res.modules[0];
      if (opts.json) out(JSON.stringify(res, null, 2));
      else if (m.data[opts.did] !== undefined) out(`${opts.tx} ${opts.did}: ${withText(m.data[opts.did])} (${size(m.data[opts.did])})`);
      else out(`${opts.tx} ${opts.did}: ${m.errors[opts.did] || m.error || 'no answer'}`);
      return 0;
    }
    // snap
    const res = await ex.snapshot(elm, { modules: opts.modules }, progress);
    if (res.error) throw new Error(res.error);
    out(opts.json ? JSON.stringify(res, null, 2) : snapText(res, opts.name));
    if (!res.modules.length) stderr('Nothing to read: this car has no coding list. Use --dids.');
    save('snapshot', opts.name, res);
    return 0;
  } finally {
    await elm.close();
  }
}

module.exports = { run, parseArgs, USAGE };

if (require.main === module) {
  run(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err.message);
      process.exitCode = 1;
    },
  );
}
