// Live data: polls mode 01 PIDs and (CAN cars) mode 06 misfire counters.
// Works on every OBD-II protocol: CAN cars get grouped requests to the engine
// (7E0), K-line and J1850 cars one PID per request, which is slower (about
// 5-10 readings a second in total), so they get a shorter list.
//
// Read-only: requests go through scan.js's recorder(), so only READ_SIDS can
// reach the car.
//
// Plain sessions on CAN cars log everything the car offers: see fullLog.js.
// What is below is for guided checks and for K-line and J1850 cars.
const d = require('./decode');
const { init, link, recorder, readVehicleInfo, carKeyFor } = require('./scan');
const { profileForVin } = require('./makes');
const { FullLog } = require('./fullLog');

const { PIDS, parsePids } = d;

// Oxygen sensors: narrowband voltages (14-1B) and wideband lambda (24-2B).
const O2_PIDS = [0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x24, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x2b];
const FAST = [0x0c, 0x0d, 0x0b, 0x11, 0x04, 0x0f];
// 03 (fuel system: open or closed loop) feeds the dashboard's fuel system tile.
const SLOW = [0x05, 0x42, 0x03, 0x0e, 0x06, 0x07, 0x08, 0x09, 0x10, 0x5e, 0x5c, 0x46];
const SLOW_KLINE = 6; // values a K-line car has time for

// How long the engine may stay silent before the session ends. Starting the
// engine can silence it for a few seconds.
const GIVE_UP_MS = 15000;
const NO_LOG = { push() {} }; // live sessions keep no transcript

const hex = (n) => n.toString(16).padStart(2, '0').toUpperCase();

class LiveSession {
  // options.hint: protocol the car used last time (see link()).
  // options.plan: what a guided check polls instead of the usual list
  //   ({ fast, slow: PIDs, voltage: 'fast', misfires: every n rounds }), so
  //   the few values it needs come in as often as the car allows.
  // options.clock: time stamps for samples (the demo runs faster than real time).
  constructor(elm, onData, { hint = null, plan = null, clock = Date.now, giveUpMs = GIVE_UP_MS } = {}) {
    this.elm = recorder(elm, NO_LOG);
    this.onData = onData;
    this.hint = hint;
    this.plan = plan;
    this.clock = clock;
    this.giveUpMs = giveUpMs;
    this.running = false;
    this.multi = true;
    this.grouped = false; // a grouped request has worked on this car
    this.framing = 'can11';
  }

  // One missed reply (the engine being started, a loose plug) isn't the end of
  // the session: start() gives up when nothing has answered for a while.
  async ask(cmd, timeoutMs) {
    try {
      return await this.elm.send(cmd, timeoutMs);
    } catch (err) {
      if (/^Timeout/.test(err.message)) return '';
      throw err;
    }
  }

  // For adapter commands that don't go through ask(): a timeout is "no reply".
  async quiet(run) {
    try {
      return await run();
    } catch (err) {
      if (/^Timeout/.test(err.message)) return '';
      throw err;
    }
  }

  async request(pids) {
    if (!pids.length) return {};
    if (this.multi && d.isCan(this.framing)) {
      const values = {};
      for (let i = 0; i < pids.length; i += 6) {
        Object.assign(values, parsePids(await this.ask(`01${pids.slice(i, i + 6).map(hex).join('')}`, 3000), this.framing));
      }
      if (Object.keys(values).length) this.grouped = true;
      // No answer from a car that took grouped requests before: it's silent for
      // now. Otherwise it may not accept them; fall back to one at a time.
      if (this.grouped) return values;
    }
    const values = {};
    const timeout = d.isCan(this.framing) ? 2000 : 4000;
    for (const p of pids) Object.assign(values, parsePids(await this.ask(`01${hex(p)}`, timeout), this.framing));
    if (Object.keys(values).length) this.multi = false;
    return values;
  }

  // Battery voltage measured by the adapter at the diagnostic socket: for cars
  // that don't report it (PID 42), and while the engine computer is silent.
  async adapterVoltage() {
    const voltage = d.parseVoltage(await this.ask('ATRV', 2000));
    return typeof voltage === 'number' ? { voltage } : {};
  }

  // from, count: only some of the cylinders (0 = the first).
  async misfires(from = 0, count = 8) {
    if (!d.isCan(this.framing)) return [];
    const counts = [];
    for (let i = from; i < Math.min(8, from + count); i++) {
      const mid = 0xa2 + i;
      const m = d.parseMisfire(await this.ask(`06${hex(mid)}`, 3000), mid, this.framing);
      if (!m) break;
      counts.push({ cylinder: i + 1, current: m.current, recent: m.recent });
    }
    return counts;
  }

  // Connect on whatever protocol the car talks, then pick the PIDs it supports.
  async connect() {
    await init(this.elm);
    const l = await link(this.elm, { hint: this.hint });
    if (l.error) throw new Error(l.error);
    this.protocol = l.protocol;
    this.framing = d.framingFor(l.protocol);
    const can = d.isCan(this.framing);
    const ecus = [...new Set(d.parseMessages(l.probe, this.framing).filter((m) => m.data[0] === 0x41).map((m) => m.id))].map((id) => ({ id }));
    const vin = d.parseVin(await this.ask('0902', 8000), this.framing);
    const monitor = d.parseMonitorStatus(await this.ask('0101', 5000), this.framing);
    let probe = l.probe;
    if (l.protocol === 6) {
      for (const c of ['ATSH7E0', 'ATCRA7E8', 'ATFCSH7E0', 'ATFCSD300000', 'ATFCSM1', 'ATST 32']) await this.elm.send(c, 2000);
      probe = await this.elm.send('0100', 3000);
    }
    const supported = d.parseSupported(probe, 0x00, this.framing);
    for (const base of [0x20, 0x40, 0x60, 0x80]) {
      if (!supported.has(base)) break;
      for (const p of d.parseSupported(await this.elm.send(`01${hex(base)}`, 4000), base, this.framing)) supported.add(p);
    }
    // An ECU that lists nothing still gets asked for the basics.
    const has = (p) => !supported.size || supported.has(p);
    this.o2Layout = supported.has(0x1d) && !supported.has(0x13) ? '1D' : '13';
    if (this.plan) {
      // Oxygen sensor PIDs a car doesn't list would only slow the others down.
      this.fast = this.plan.fast.filter(has);
      this.slow = this.plan.slow.filter(has);
      this.misfireEvery = can ? this.plan.misfires || 0 : 0;
      this.voltage = this.plan.voltage || null;
      return this.info(l, { can, vin, monitor, ecus, supported });
    }
    if (can) {
      this.full = new FullLog(this, supported, profileForVin(vin).id);
      const info = await this.info(l, { can, vin, monitor, ecus, supported });
      return { ...info, logging: await this.full.prepare() };
    }
    // K-line: the oxygen sensors ride with the fast list (they switch quickly
    // and are the main reason to watch live data on an older car).
    this.fast = [...FAST, ...O2_PIDS].filter(has).filter((p) => PIDS[p]);
    this.slow = SLOW.filter(has).filter((p) => PIDS[p]).slice(0, SLOW_KLINE);
    this.misfireEvery = 0;
    this.voltage = this.slow.includes(0x42) ? null : 'slow';
    return this.info(l, { can, vin, monitor, ecus, supported });
  }

  // What the car is, for recordings (the same car key a scan gives it) and
  // for deciding which checks it can do.
  async info(l, { can, vin, monitor, ecus, supported }) {
    const list = [...supported].sort((a, b) => a - b);
    const make = profileForVin(vin);
    const report = { vin, protocol: { number: l.protocol, name: d.PROTOCOLS[l.protocol] }, ecus, engine: { supported: list } };
    // Without a VIN the key is a fingerprint that includes the calibration ids.
    if (!vin) report.engine.info = await readVehicleInfo(this.elm, this.framing);
    return {
      protocol: l.protocol,
      name: d.PROTOCOLS[l.protocol],
      can,
      o2Layout: this.o2Layout,
      supported: list,
      vin,
      carKey: carKeyFor(report),
      make: make.make || null,
      ignition: monitor ? monitor.ignition || null : null,
    };
  }

  async start() {
    this.running = true;
    const info = await this.connect();
    if (this.onInfo) this.onInfo(info);
    if (this.full) return this.full.run();
    const { baro = 101 } = this.fast.includes(0x0b) ? await this.request([0x33]) : {};
    let tick = 0;
    let slow = {};
    let slowDue = 0;
    let volts = {};
    let misfires = [];
    let heard = Date.now();
    while (this.running) {
      const fast = await this.request(this.fast);
      if (Object.keys(fast).length) heard = Date.now();
      else {
        if (tick === 0) throw new Error('The engine computer is not answering. Is the ignition on?');
        if (Date.now() - heard > this.giveUpMs) throw new Error('The engine computer stopped answering. Is the ignition still on?');
        // Old readings aren't shown as if they were new; re-read them once it's back.
        slow = {};
        slowDue = tick + 1;
      }
      if (tick >= slowDue) {
        slow = await this.request(this.slow);
        slowDue = tick + 4;
      }
      if (this.voltage === 'fast' || (this.voltage === 'slow' && tick % 4 === 0)) volts = await this.adapterVoltage();
      if (this.misfireEvery && tick % this.misfireEvery === 0) {
        const m = await this.misfires();
        if (m.length) misfires = m;
      }
      const v = { ...slow, ...volts, ...fast };
      if (v.map !== undefined) v.boost = (v.map - baro) / 100;
      this.onData({ t: this.clock(), values: v, misfires });
      tick++;
    }
  }

  stop() {
    this.running = false;
  }
}

// Recorded live samples -> CSV, one row per sample, misfires as this-drive counts.
const CSV_COLUMNS = ['rpm', 'speed', 'boost', 'throttle', 'load', 'coolant', 'iat', 'voltage', 'timing', 'stft', 'ltft', 'maf', 'stft2', 'ltft2', 'oilTemp', 'ambient'];
// Columns full logging adds, in this order; ones the car doesn't have are left out.
const EXTRA_COLUMNS = [
  'boostTarget', 'chargeBoost', 'chargeBoostTarget', 'map', 'mapTarget', 'lambda', 'lambdaCommanded', 'railPressure', 'railTarget',
  'knock1', 'knock2', 'knock3', 'knock4', 'torque', 'torqueRequest', 'wastegate', 'wastegateTarget', 'turboSpeed', 'injectionTime',
];
// Never columns: already there under another name.
const NOT_COLUMNS = new Set(['chargePressure', 'chargePressureTarget', 'fuelSystem']);

// route: [lat, lon] or null for each sample, when the drive has one.
function samplesToCsv(samples, route = null) {
  // Not Math.max(...samples): a long drive has more samples than a call takes arguments.
  const cylinders = samples.reduce((n, s) => Math.max(n, (s.misfires || []).length), 0);
  const cyl = Array.from({ length: cylinders }, (_, i) => i + 1);
  const seen = new Set();
  for (const s of samples) for (const k of Object.keys(s.values)) if (/^(o2|lambda)_/.test(k)) seen.add(k);
  const o2 = [...seen].sort();
  const others = new Set();
  let fuelSystem = false;
  for (const s of samples) {
    if (s.values.fuelSystem !== undefined) fuelSystem = true;
    for (const [k, v] of Object.entries(s.values)) if (typeof v === 'number' && !seen.has(k) && !CSV_COLUMNS.includes(k) && !NOT_COLUMNS.has(k)) others.add(k);
  }
  const extra = [...EXTRA_COLUMNS.filter((k) => others.has(k)), ...[...others].filter((k) => !EXTRA_COLUMNS.includes(k)).sort()];
  const text = (v) => (v === undefined || v === null ? '' : `"${String(v).replace(/"/g, '""')}"`);
  const num = (v, dp = 2) => (typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v * 10 ** dp) / 10 ** dp) : '');
  const rows = [['time', ...CSV_COLUMNS, ...extra, ...(fuelSystem ? ['fuelSystem'] : []), ...o2, ...cyl.map((n) => `misfires_cyl${n}`), ...(route ? ['lat', 'lon'] : [])].join(',')];
  for (const [i, s] of samples.entries()) {
    const at = route ? (route[i] || [null, null]).map((v) => num(v, 6)) : [];
    const mf = cyl.map((n) => {
      const m = (s.misfires || []).find((x) => x.cylinder === n);
      return num(m && m.current);
    });
    rows.push([new Date(s.t).toISOString(), ...CSV_COLUMNS.map((k) => num(s.values[k])), ...extra.map((k) => num(s.values[k], 3)), ...(fuelSystem ? [text(s.values.fuelSystem)] : []), ...o2.map((k) => num(s.values[k], 3)), ...mf, ...at].join(','));
  }
  return `${rows.join('\r\n')}\r\n`;
}

module.exports = { LiveSession, parsePids, PIDS, samplesToCsv, O2_PIDS };
