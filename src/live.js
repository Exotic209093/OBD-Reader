// Live data: polls mode 01 PIDs and (CAN cars) mode 06 misfire counters.
// Works on every OBD-II protocol: CAN cars get grouped requests to the engine
// (7E0), K-line and J1850 cars one PID per request, which is slower (about
// 5-10 readings a second in total), so they get a shorter list.
const d = require('./decode');
const { init, link } = require('./scan');

const { PIDS, parsePids } = d;

// Oxygen sensors: narrowband voltages (14-1B) and wideband lambda (24-2B).
const O2_PIDS = [0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x24, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x2b];
const FAST = [0x0c, 0x0d, 0x0b, 0x11, 0x04, 0x0f];
// 03 (fuel system: open or closed loop) feeds the dashboard's fuel system tile.
const SLOW = [0x05, 0x42, 0x03, 0x0e, 0x06, 0x07, 0x08, 0x09, 0x10, 0x5c, 0x46];

const hex = (n) => n.toString(16).padStart(2, '0').toUpperCase();

class LiveSession {
  // options.hint: protocol the car used last time (see link()).
  constructor(elm, onData, { hint = null } = {}) {
    this.elm = elm;
    this.onData = onData;
    this.hint = hint;
    this.running = false;
    this.multi = true;
    this.framing = 'can11';
  }

  async request(pids) {
    if (!pids.length) return {};
    if (this.multi && d.isCan(this.framing)) {
      const values = {};
      for (let i = 0; i < pids.length; i += 6) {
        Object.assign(values, parsePids(await this.elm.send(`01${pids.slice(i, i + 6).map(hex).join('')}`, 3000), this.framing));
      }
      if (Object.keys(values).length) return values;
      this.multi = false; // ECU doesn't accept grouped requests; fall back.
    }
    const values = {};
    const timeout = d.isCan(this.framing) ? 2000 : 4000;
    for (const p of pids) Object.assign(values, parsePids(await this.elm.send(`01${hex(p)}`, timeout), this.framing));
    return values;
  }

  async misfires() {
    if (!d.isCan(this.framing)) return [];
    const counts = [];
    for (const [i, mid] of [0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9].entries()) {
      const m = d.parseMisfire(await this.elm.send(`06${hex(mid)}`, 3000), mid, this.framing);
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
    let probe = l.probe;
    if (l.protocol === 6) {
      for (const c of ['ATSH7E0', 'ATCRA7E8', 'ATFCSH7E0', 'ATFCSD300000', 'ATFCSM1', 'ATST 32']) await this.elm.send(c, 2000);
      probe = await this.elm.send('0100', 3000);
    }
    const supported = d.parseSupported(probe, 0x00, this.framing);
    for (const base of [0x20, 0x40]) {
      if (!supported.has(base)) break;
      for (const p of d.parseSupported(await this.elm.send(`01${hex(base)}`, 4000), base, this.framing)) supported.add(p);
    }
    // An ECU that lists nothing still gets asked for the basics.
    const has = (p) => !supported.size || supported.has(p);
    this.o2Layout = supported.has(0x1d) && !supported.has(0x13) ? '1D' : '13';
    const can = d.isCan(this.framing);
    // K-line: the oxygen sensors ride with the fast list (they switch quickly
    // and are the main reason to watch live data on an older car).
    this.fast = [...FAST, ...(can ? [] : O2_PIDS)].filter(has).filter((p) => PIDS[p]);
    this.slow = [...SLOW, ...(can ? O2_PIDS : [])].filter(has).filter((p) => PIDS[p]);
    if (!can) this.slow = this.slow.slice(0, 6);
    return { protocol: this.protocol, name: d.PROTOCOLS[this.protocol], o2Layout: this.o2Layout, supported: [...supported] };
  }

  async start() {
    this.running = true;
    const info = await this.connect();
    if (this.onInfo) this.onInfo(info);
    const { baro = 101 } = await this.request([0x33]);
    let tick = 0;
    let slow = {};
    let misfires = [];
    while (this.running) {
      const fast = await this.request(this.fast);
      if (!Object.keys(fast).length && tick === 0) throw new Error('The engine computer is not answering. Is the ignition on?');
      if (tick % 4 === 0) slow = await this.request(this.slow);
      if (tick % 20 === 0) misfires = await this.misfires();
      const v = { ...slow, ...fast };
      if (v.map !== undefined) v.boost = (v.map - baro) / 100;
      this.onData({ t: Date.now(), values: v, misfires });
      tick++;
    }
  }

  stop() {
    this.running = false;
  }
}

// Recorded live samples -> CSV, one row per sample, misfires as this-drive counts.
const CSV_COLUMNS = ['rpm', 'speed', 'boost', 'throttle', 'load', 'coolant', 'iat', 'voltage', 'timing', 'stft', 'ltft', 'maf', 'stft2', 'ltft2', 'oilTemp', 'ambient'];

function samplesToCsv(samples) {
  const cylinders = Math.max(0, ...samples.map((s) => (s.misfires || []).length));
  const cyl = Array.from({ length: cylinders }, (_, i) => i + 1);
  const o2 = [...new Set(samples.flatMap((s) => Object.keys(s.values).filter((k) => /^(o2|lambda)_/.test(k))))].sort();
  const num = (v, dp = 2) => (typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v * 10 ** dp) / 10 ** dp) : '');
  const rows = [['time', ...CSV_COLUMNS, ...o2, ...cyl.map((n) => `misfires_cyl${n}`)].join(',')];
  for (const s of samples) {
    const mf = cyl.map((n) => {
      const m = (s.misfires || []).find((x) => x.cylinder === n);
      return num(m && m.current);
    });
    rows.push([new Date(s.t).toISOString(), ...CSV_COLUMNS.map((k) => num(s.values[k])), ...o2.map((k) => num(s.values[k], 3)), ...mf].join(','));
  }
  return `${rows.join('\r\n')}\r\n`;
}

module.exports = { LiveSession, parsePids, PIDS, samplesToCsv, O2_PIDS };
