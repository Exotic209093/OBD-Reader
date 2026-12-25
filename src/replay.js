// Fake adapter that replays replies captured from a 2016 Audi S1 on 2026-10-26.
// Used by tests and by `npm start -- --demo`.
const isotp = require('./isotp');
const { toPids } = require('./demoEngine');
const { SIMOS18, encode } = require('./measures');

const R = (...lines) => lines.join('\r');
const h2 = (b) => b.toString(16).toUpperCase().padStart(2, '0');
// "010C0D" -> [0x0c, 0x0d]
const pidList = (cmd) => (cmd.slice(2).match(/../g) || []).map((h) => parseInt(h, 16));

const ENGINE_LIST = R('7E8 03 7F 19 78', '7E8 10 0F 59 02 FF 00 3A E2', '7E8 21 60 00 3B 15 60 00 40', '7E8 22 77 65 AA AA AA AA AA');

const ext = (dtc, status, l2, l3, l4) =>
  R(
    '7E8 03 7F 19 78',
    `7E8 10 3C 59 06 ${dtc} ${status}`,
    '7E8 21 01 02 01 02 FF 01 4A',
    l2,
    l3,
    l4,
    '7E8 24 63 39 FB 71 20 96 28',
    '7E8 25 11 0E 04 11 80 08 1D',
  );

const REPLIES = {
  ATI: 'ELM327 v1.4b',
  ATZ: 'ELM327 v1.4b',
  // The demo adapter is an OBDLink (STN chip), so demo coding uses STPX.
  STI: 'STN1130 v4.6.4',
  STDI: 'OBDLink SX r4.2',
  ATRV: '11.7V',
  '7DF:0100': R('SEARCHING...', '7E8 06 41 00 BE 3E A8 13'),
  '7DF:0101': '7E8 06 41 01 00 07 E1 21',
  '7DF:0105': '7E8 03 41 05 3F',
  '7DF:010C': '7E8 04 41 0C 00 00',
  '7DF:0902': R('7E8 10 14 49 02 01 57 41 55', '7E8 21 5A 5A 5A 38 58 34 47', '7E8 22 42 30 31 32 33 34 35'),
  '7DF:03': '7E8 02 43 00',
  '7DF:07': '7E8 02 47 00',
  '7DF:0A': 'NO DATA',
  '7DF:06A2': R('7E8 10 13 46 A2 0B 24 00 37', '7E8 21 00 00 FF FF A2 0C 24', '7E8 22 00 00 00 00 FF FF AA'),
  '7DF:06A3': R('7E8 10 13 46 A3 0B 24 00 01', '7E8 21 00 00 FF FF A3 0C 24', '7E8 22 00 00 00 00 FF FF AA'),
  '7DF:06A4': R('7E8 10 13 46 A4 0B 24 00 02', '7E8 21 00 00 FF FF A4 0C 24', '7E8 22 00 00 00 00 FF FF AA'),
  '7DF:06A5': R('7E8 10 13 46 A5 0B 24 00 01', '7E8 21 00 00 FF FF A5 0C 24', '7E8 22 00 00 00 00 FF FF AA'),
  '7E0:19022D': ENGINE_LIST,
  '7E0:1906003AE2FF': ext('00 3A E2', '60', '7E8 22 CD 00 00 6A B4 74 A0', '7E8 23 70 20 84 23 45 84 37', ''),
  '7E0:1906003B15FF': ext('00 3B 15', '60', '7E8 22 CD 00 00 6A B4 74 A0', '7E8 23 70 20 55 5D 45 84 38', ''),
  '7E0:1906004077FF': ext('00 40 77', '65', '7E8 22 D0 00 00 6A B4 75 38', '7E8 23 70 2A 48 3C 59 87 3D', ''),
  '713:19022D': R('77D 03 7F 19 78', '77D 10 17 59 02 99 00 04 89', '77D 21 10 00 04 8A 10 00 04', '77D 22 8B 10 00 02 71 08 00', '77D 23 03 8D 08 AA AA AA AA'),
  '715:19022D': R('77F 03 7F 19 78', '77F 03 59 02 99'),
  '714:19022D': R('77E 10 0B 59 02 99 C2 35 00', '77E 21 10 13 06 53 10 AA AA'),
  '712:19022D': R('77C 10 17 59 02 99 10 A8 00', '77C 21 10 10 B5 00 10 10 9A', '77C 22 00 10 10 9B 00 10 10', '77C 23 6B 00 10 AA AA AA AA'),
  '70A:19022D': R('774 10 0F 59 02 19 C1 01 20', '774 21 10 C4 02 20 10 D0 03', '774 22 10 10 AA AA AA AA AA'),
  '70C:19022D': R('776 10 0B 59 02 19 00 02 04', '776 21 10 01 7C 04 10 AA AA'),
  // Synthetic, for the developer tools' DID sweep: 09 won't read 00A0
  // without security access.
  '70E:2200A0': '778 03 7F 22 33',
};

// S1 engine data with the engine off, for the scan's engine data section in
// the demo. Synthetic: the 2026-10-26 capture predates that section.
const S1_ENGINE_OFF = {
  0x03: [0x00, 0x00],
  0x04: [0x00],
  0x06: [0x80],
  0x07: [0x83],
  0x0b: [0x63],
  0x0d: [0x00],
  0x0e: [0x80],
  0x0f: [0x2a],
  0x11: [0x26],
  0x15: [0x5a, 0xff],
  0x1c: [0x06],
  0x1f: [0x00, 0x00],
};

// K-line (ISO 9141-2) reply line from engine address 10 with headers on:
// 48 6B 10 <data> <checksum>.
function kline(...data) {
  const bytes = [0x48, 0x6b, 0x10, ...data];
  return [...bytes, bytes.reduce((a, b) => a + b, 0) & 0xff].map(h2).join(' ');
}

// 01 00-style supported-PID bitmap reply bytes for a list of PIDs.
function bitmap(pids, base = 0x00) {
  const out = [0, 0, 0, 0];
  for (const p of pids) {
    const i = p - base - 1;
    if (i >= 0 && i < 32) out[i >> 3] |= 0x80 >> (i & 7);
  }
  return out;
}

// One mode 01 reply (several PIDs on CAN) in the adapter's text format.
function formatPids(raw, pids, framing = 'can11') {
  const known = pids.filter((p) => raw[p]);
  if (!known.length) return 'NO DATA';
  if (framing === 'iso') return R(...known.map((p) => kline(0x41, p, ...raw[p])));
  const data = [0x41, ...known.flatMap((p) => [p, ...raw[p]])];
  if (data.length <= 7) return `7E8 0${data.length} ${data.map(h2).join(' ')}`;
  const lines = [`7E8 10 ${h2(data.length)} ${data.slice(0, 6).map(h2).join(' ')}`];
  for (let i = 6, n = 1; i < data.length; i += 7, n++) {
    lines.push(`7E8 2${(n & 0xf).toString(16).toUpperCase()} ${data.slice(i, i + 7).map(h2).join(' ')}`);
  }
  return R(...lines);
}

// One payload from the engine as the adapter prints it (headers on).
function engineFrames(payload) {
  const frames = isotp.segment(payload, 0xaa);
  if (frames.length === 1) frames[0] = frames[0].slice(0, 1 + payload.length);
  return R(...frames.map((f) => `7E8 ${f.map(h2).join(' ')}`));
}

// Simulated engine for the live dashboard demo (not recorded data). The
// K-line demo car's front oxygen sensor on bank 1 is lazy (hovers around
// 0.45 V instead of switching), to show what the P0130 advice describes.
function simulatePids(pids, t = Date.now() / 1000, framing = 'can11') {
  const wave = (Math.sin(t / 3) + 1) / 2;
  const rpm = 900 + wave * 2600;
  const maf = Math.round((3 + wave * 90) * 100);
  const sw = (phase) => [Math.sin(t * 2.6 + phase) > 0 ? 160 + Math.round(wave * 15) : 20 + Math.round(wave * 10), 0xff];
  const raw = {
    0x03: [2, 0], // fuel system: closed loop
    0x04: [Math.round(20 + wave * 150)],
    0x05: [130],
    0x06: [128 + Math.round(Math.sin(t) * 4)],
    0x07: [131],
    0x08: [128 + Math.round(Math.cos(t) * 4)],
    0x09: [130],
    0x0b: [Math.round(35 + wave * 170)],
    0x0c: [(rpm * 4) >> 8, (rpm * 4) & 0xff],
    0x0d: [Math.round(30 + wave * 50)],
    0x0e: [Math.round(128 + 20 + wave * 10)],
    0x0f: [62],
    0x10: [maf >> 8, maf & 0xff],
    0x11: [Math.round(30 + wave * 180)],
    0x14: [88 + Math.round(Math.sin(t / 5) * 6), 0xff],
    0x15: [135, 0xff],
    0x18: sw(0.7),
    0x19: [140, 0xff],
    0x33: [101],
    0x42: [0x36, 0x6a],
  };
  return formatPids(raw, pids, framing);
}

// Simulated coding modules (synthetic, NOT recorded from the car): each keeps
// its session and DID values, so a write shows up in later reads. Answers
// 10 / 22 / 2E / 3E, sent plainly, via STPX, or as raw ISO-TP frames.
const SIM_SIDS = [0x10, 0x22, 0x2e, 0x3e];

class CodingSim {
  // modules: { tx: { rx, dids: { 'F187': hex, '0600': hex } } }
  // options: voltage (ATRV once a coding session asked STI: a charger is on),
  //   flowControl (frames a module answers a first frame / block with),
  //   pending (write answered 7F 2E 78 first), refuse (NRC for every write),
  //   ignoreWrites (say yes but keep the old value), mangle (say yes but
  //   store the last byte inverted).
  constructor(modules, options = {}) {
    this.modules = {};
    for (const [tx, m] of Object.entries(modules)) this.modules[tx] = { rx: m.rx, session: 1, dids: { ...m.dids } };
    this.options = { flowControl: [[0x30, 0x00, 0x00]], ...options };
    this.inbound = null;
    this.writes = [];
  }

  knows(tx) {
    return Boolean(this.modules[tx]);
  }

  rx(tx) {
    return this.modules[tx].rx;
  }

  // One request -> reply payloads, or null for services not simulated.
  request(tx, req) {
    const mod = this.modules[tx];
    const [sid] = req;
    const no = (nrc) => [[0x7f, sid, nrc]];
    if (!SIM_SIDS.includes(sid)) return null;
    if (sid === 0x10) {
      if (req.length !== 2 || (req[1] !== 0x01 && req[1] !== 0x03)) return no(0x12);
      mod.session = req[1];
      return [[0x50, req[1], 0x00, 0x32, 0x01, 0xf4]];
    }
    if (sid === 0x3e) return req[1] === 0x00 ? [[0x7e, 0x00]] : no(0x12);
    if (req.length < 3) return no(0x13);
    const did = isotp.toHex(req.slice(1, 3));
    const stored = mod.dids[did];
    if (sid === 0x22) return req.length === 3 && stored ? [[0x62, req[1], req[2], ...isotp.fromHex(stored)]] : no(0x31);
    if (mod.session !== 0x03) return no(0x7f);
    if (!stored || did.startsWith('F1')) return no(0x31);
    const data = req.slice(3);
    if (data.length * 2 !== stored.length) return no(0x13);
    if (this.options.refuse) return no(this.options.refuse);
    this.writes.push({ tx, did, hex: isotp.toHex(data) });
    if (this.options.mangle) data[data.length - 1] ^= 0xff;
    if (!this.options.ignoreWrites) mod.dids[did] = isotp.toHex(data);
    return [...(this.options.pending ? [[0x7f, 0x2e, 0x78]] : []), [0x6e, req[1], req[2]]];
  }

  // One raw frame (ATCAF0) -> { fc: frames } | { replies } | {} (nothing yet),
  // or null when it isn't something simulated.
  frame(tx, f) {
    const type = f[0] >> 4;
    if (type === 0) {
      const replies = this.request(tx, f.slice(1, 1 + (f[0] & 0x0f)));
      return replies && { replies };
    }
    const fcs = this.options.flowControl;
    const cts = fcs.find((x) => x[0] === 0x30);
    if (type === 1) {
      this.inbound = cts ? { tx, len: ((f[0] & 0x0f) << 8) | f[1], data: f.slice(2, 8), sn: 1, block: 0, bs: cts[1] } : null;
      return { fc: fcs };
    }
    const m = this.inbound;
    if (type !== 2 || !m || m.tx !== tx) return {};
    // A frame out of sequence drops the message, as a real module would.
    if ((f[0] & 0x0f) !== (m.sn & 0x0f)) {
      this.inbound = null;
      return {};
    }
    m.sn++;
    m.data.push(...f.slice(1, 8));
    if (m.data.length >= m.len) {
      this.inbound = null;
      return { replies: this.request(tx, m.data.slice(0, m.len)) || [] };
    }
    if (m.bs && ++m.block === m.bs) {
      m.block = 0;
      return { fc: fcs };
    }
    return {};
  }
}

// 2001 Porsche Boxster S (986) on ISO 9141-2 K-line, ignition on, engine off.
// Shaped on a real read of 2026-12-10 through an OBDLink EX (12.0 V, MIL off,
// no stored codes, P0130 pending, no VIN over OBD); the byte values of the
// engine data and readiness are synthetic.
const BOXSTER_PIDS = [0x01, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x13, 0x14, 0x15, 0x18, 0x19, 0x1c];
const BOXSTER_ENGINE_OFF = {
  0x03: [0x00, 0x00],
  0x04: [0x00],
  0x05: [0x3c],
  0x06: [0x80],
  0x07: [0x86],
  0x08: [0x80],
  0x09: [0x83],
  0x0c: [0x00, 0x00],
  0x0d: [0x00],
  0x0e: [0x80],
  0x0f: [0x3b],
  0x10: [0x00, 0x00],
  0x11: [0x24],
  0x13: [0x33],
  0x14: [0x5a, 0xff],
  0x15: [0x5a, 0xff],
  0x18: [0x5a, 0xff],
  0x19: [0x5a, 0xff],
  0x1c: [0x06],
};
const BOXSTER_REPLIES = {
  ATI: 'ELM327 v1.4b',
  ATZ: 'ELM327 v1.4b',
  STI: 'STN2232 v5.12.4',
  STDI: 'OBDLink EX r2.7.1',
  ATRV: '12.0V',
  ATDPN: 'A3',
  '7DF:0100': R('SEARCHING...', kline(0x41, 0x00, ...bitmap(BOXSTER_PIDS))),
  // MIL off, no codes; misfire/fuel/components supported and done; catalyst,
  // evap, secondary air, oxygen sensor and heater supported, evap not done.
  '7DF:0101': kline(0x41, 0x01, 0x00, 0x07, 0x6d, 0x04),
  '7DF:03': kline(0x43, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00),
  '7DF:07': kline(0x47, 0x01, 0x30, 0x00, 0x00, 0x00, 0x00),
  '7DF:0A': 'NO DATA',
  '7DF:0902': 'NO DATA',
  '7DF:0900': 'NO DATA',
  '7DF:020200': kline(0x42, 0x02, 0x00, 0x00, 0x00),
  '7DF:04': kline(0x44),
};
for (const [pid, bytes] of Object.entries(BOXSTER_ENGINE_OFF)) BOXSTER_REPLIES[`7DF:01${h2(Number(pid))}`] = kline(0x41, Number(pid), ...bytes);

const ascii = (s) => Buffer.from(s, 'latin1').toString('hex').toUpperCase();

// Demo S1 modules 09 / 17 / 46 with made-up but plausible long codings
// (30 / 18 / 10 bytes) and identification (the IDENT_DIDS in explore.js;
// 46 has no F18C serial). 09's coding starts with 08, the A1 8X model code
// (docs/coding-research.md). 09 also has two made-up adaptation-like DIDs,
// 00A1 / 00A2, so a developer DID sweep finds something; the real 8X
// adaptation DIDs are unknown.
const DEMO_MODULES = {
  '70E': {
    rx: '778',
    dids: {
      F187: ascii('8X0907063AH'),
      F189: ascii('0560'),
      F191: ascii('8X0907063A'),
      F1A3: ascii('H07'),
      F197: ascii('BCM PQ25 H+4'),
      F19E: ascii('EV_BCMPQ25HELLA'),
      F1A2: ascii('001017'),
      F18C: ascii('00000521601734'),
      F17C: ascii('HLA-HEL11.08.1501234567'),
      F1AA: ascii('J519  '),
      '0600': '08180A3E0C00A00800040040E80C00102D08003000001400000000000000',
      '00A1': '1E',
      '00A2': '0A',
    },
  },
  '714': {
    rx: '77E',
    dids: {
      F187: ascii('8X0920930H'),
      F189: ascii('0711'),
      F191: ascii('8X0920930H'),
      F1A3: ascii('H18'),
      F197: ascii('KOMBI'),
      F19E: `${ascii('EV_KombiPQ25VDO')}0000`,
      F1A2: ascii('002005'),
      F18C: ascii('VDX12345678901'),
      F17C: ascii('VDO-BOS14.08.1500987654'),
      F1AA: ascii('J285'),
      '0600': '090E2100000C000701000000000000000000',
    },
  },
  '70A': {
    rx: '774',
    dids: {
      F187: ascii('8X0959433AB'),
      F189: ascii('0104'),
      F191: ascii('8X0959433A'),
      F1A3: ascii('H04'),
      F197: ascii('KSG PQ25'),
      F19E: ascii('EV_KSGPQ25'),
      F1A2: ascii('001003'),
      F17C: ascii('HLA-KSG10.08.1500456789'),
      F1AA: ascii('J393'),
      '0600': '018D08000C0000000000',
    },
  },
};

const createDemoCoding = (options = {}) => new CodingSim(DEMO_MODULES, { voltage: '12.6V', ...options });

// Shared by every demo adapter so a demo write shows up on later reads.
let demoCoding = null;

class ReplayElm {
  // delayMs mimics adapter round-trip time so the live demo doesn't spin.
  // options.coding: a CodingSim (tests), or null for none. The default demo
  // replies get the shared demo coding.
  // options.framing: how replies are printed ('can11' or 'iso' for the K-line demo car).
  // options.live: a live dashboard session; K-line cars then get simulated
  //   engine data (CAN demo live data comes from the 7E0 simulation).
  // options.engine: a simulated engine (demoEngine.js SCENARIOS), a function of
  //   seconds since the start by options.clock: answers engine data, misfire
  //   counters and the battery voltage.
  // options.pids: static engine data { pid: bytes } that answers any mode 01
  //   request not in `replies` (the scan's engine data section).
  constructor(onLog = () => {}, delayMs = 0, replies = REPLIES, { coding, framing = 'can11', live = false, pids, engine = null, clock = Date.now } = {}) {
    this.header = '7DF';
    this.onLog = onLog;
    this.delayMs = delayMs;
    this.replies = replies;
    this.framing = framing;
    this.live = live;
    this.engine = engine;
    this.clock = clock;
    this.startedAt = clock();
    this.pids = pids !== undefined ? pids : replies === REPLIES ? S1_ENGINE_OFF : null;
    this.caf = true;
    this.responses = true;
    this.codingSession = false;
    if (coding !== undefined) this.sim = coding;
    else this.sim = replies === REPLIES ? demoCoding || (demoCoding = createDemoCoding()) : null;
  }

  // The 2001 Boxster S demo car (K-line).
  static boxster(onLog = () => {}, delayMs = 0, { live = false, engine = null, clock = Date.now } = {}) {
    return new ReplayElm(onLog, delayMs, BOXSTER_REPLIES, { coding: null, framing: 'iso', live, pids: BOXSTER_ENGINE_OFF, engine, clock });
  }

  // The simulated engine's reply, or null for anything it doesn't simulate.
  engineReply(cmd) {
    if (!this.engine) return null;
    const now = this.engine((this.clock() - this.startedAt) / 1000);
    if (cmd === 'ATRV') return typeof now.voltage === 'number' ? `${now.voltage.toFixed(1)}V` : null;
    if (/^01(?!00$|20$|40$|01$)(?:[0-9A-F]{2})+$/.test(cmd)) return now.rpm === null ? 'NO DATA' : formatPids(toPids(now), pidList(cmd), this.framing);
    const read = this.framing === 'can11' && now.rpm !== null ? this.measuringValues(cmd, now) : null;
    if (read !== null) return read;
    const mid = this.framing === 'can11' ? (cmd.match(/^06A([2-9])$/) || [])[1] : null;
    if (!mid || !now.misfires) return null;
    const count = now.misfires[Number(mid) - 2];
    if (count === undefined) return 'NO DATA';
    const [hi, lo] = [h2(count >> 8), h2(count & 0xff)];
    return R(`7E8 10 13 46 A${mid} 0B 24 00 01`, `7E8 21 00 00 FF FF A${mid} 0C 24`, `7E8 22 ${hi} ${lo} 00 00 FF FF AA`);
  }

  // Service 22 on the simulated engine: its hardware number and the Simos 18
  // values the scenario has, plain or as one long STPX request.
  measuringValues(cmd, now) {
    const px = cmd.match(/^STPX H:7E0, D:(22(?:[0-9A-F]{4})+)(?:, R:\d+)?$/);
    if (px && !/STN/.test(this.replies.STI || '')) return null;
    const hex = px ? px[1] : this.header === '7E0' && /^22(?:[0-9A-F]{4}){1,3}$/.test(cmd) ? cmd : null;
    if (!hex || !now.hardware) return null;
    const out = [0x62];
    for (const id of hex.slice(2).match(/.{4}/g)) {
      const did = parseInt(id, 16);
      const spec = SIMOS18.find((x) => x.did === did);
      if (did === 0xf191) out.push(0xf1, 0x91, ...Buffer.from(now.hardware));
      else if (spec && typeof now[spec.key] === 'number') out.push(did >> 8, did & 0xff, ...encode(spec, now[spec.key]));
      else return '7E8 03 7F 22 31';
    }
    return engineFrames(out);
  }

  // Replay a scan saved with its transcript ([header, command, reply] rows).
  static fromTranscript(transcript, at = { ATI: 'ELM327 v1.4b', ATRV: '12.5V' }) {
    const replies = { ...at };
    for (const [header, cmd, out] of transcript) replies[cmd === 'ATMA' ? cmd : `${header}:${cmd}`] = out;
    return new ReplayElm(() => {}, 0, replies);
  }

  async open() {}

  async close() {}

  async monitor() {
    return this.replies.ATMA || '';
  }

  async send(cmd) {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    // "010C 1": the count of frames to wait for changes nothing here.
    if (this.caf) cmd = cmd.replace(/^((?:[0-9A-F]{2})+) [1-9A-F]$/, '$1');
    let out;
    const simulated = () => (out = this.simulate(cmd)) !== null;
    if (cmd.startsWith('ATSH')) {
      this.header = cmd.slice(4);
      out = 'OK';
    } else if ((out = this.engineReply(cmd)) !== null) {
      // Simulated engine answered.
    } else if (cmd.startsWith('AT')) {
      out = this.adapterCommand(cmd);
    } else if (this.live && this.framing !== 'can11' && /^01(?!00$|01$|20$|40$)[0-9A-F]+$/.test(cmd)) {
      out = simulatePids(pidList(cmd), Date.now() / 1000, this.framing);
    } else if (this.replies[`${this.header}:${cmd}`]) {
      out = this.replies[`${this.header}:${cmd}`];
    } else if (cmd.startsWith('ST')) {
      out = this.stnCommand(cmd);
    } else if (simulated()) {
      // Simulated coding module answered.
    } else if (this.header === '7E0' && cmd.startsWith('06')) {
      out = this.replies[`7DF:${cmd}`] || 'NO DATA';
    } else if (this.header === '7E0' && cmd.startsWith('01')) {
      out = simulatePids(pidList(cmd));
    } else if (this.pids && /^01(?:[0-9A-F]{2})+$/.test(cmd)) {
      out = formatPids(this.pids, pidList(cmd), this.framing);
    } else {
      out = 'NO DATA';
    }
    this.onLog(`> ${cmd}\n${out}`);
    return out;
  }

  adapterCommand(cmd) {
    if (cmd === 'ATZ') {
      // A reset puts everything back to defaults, as on a real adapter.
      this.header = '7DF';
      this.caf = true;
      this.responses = true;
    } else if (cmd === 'ATCAF0' || cmd === 'ATCAF1') {
      this.caf = cmd === 'ATCAF1';
    } else if (cmd === 'ATR0' || cmd === 'ATR1') {
      this.responses = cmd === 'ATR1';
    } else if (cmd === 'ATRV' && this.codingSession && this.sim && this.sim.options.voltage) {
      // Demo coding pretends a charger is on: coding needs 12.4 V and the
      // recorded scan was at 11.7 V. Only coding asks STI, so scans keep 11.7.
      return this.sim.options.voltage;
    }
    return this.replies[cmd] || 'OK';
  }

  // STN commands: identity, and STPX on an STN adapter. An ELM says "?".
  stnCommand(cmd) {
    if (cmd === 'STI' || cmd === 'STDI') {
      this.codingSession = true;
      return this.replies[cmd] || '?';
    }
    const px = cmd.match(/^STPX H:([0-9A-F]{3}), D:((?:[0-9A-F]{2})+), R:1$/i);
    if (!px || !/STN/.test(this.replies.STI || '') || !this.sim || !this.sim.knows(px[1].toUpperCase())) return '?';
    const tx = px[1].toUpperCase();
    return this.format(tx, this.sim.request(tx, isotp.fromHex(px[2])) || []);
  }

  // Coding requests to a simulated module, or null to fall back to replies.
  simulate(cmd) {
    if (!this.sim || !this.sim.knows(this.header)) return null;
    // A trailing " 1" is the ELM's "wait for one reply" count.
    const bytes = isotp.fromHex(cmd.split(' ')[0]);
    if (!bytes) return null;
    if (this.caf) {
      const replies = this.sim.request(this.header, bytes);
      return replies && this.format(this.header, replies);
    }
    const r = this.sim.frame(this.header, bytes);
    if (!r) return null;
    if (!this.responses) return '';
    const rx = this.sim.rx(this.header);
    if (r.fc) return R(...r.fc.map((f) => `${rx} ${[...f, ...Array(8 - f.length).fill(0xaa)].map(h2).join(' ')}`));
    return r.replies ? this.format(this.header, r.replies, true) : 'NO DATA';
  }

  // Reply payloads as ELM output (headers on). With formatting on the ELM
  // hides single-frame padding; raw (ATCAF0) shows all 8 bytes.
  format(tx, payloads, raw = false) {
    const rx = this.sim.rx(tx);
    const lines = [];
    for (const p of payloads) {
      const frames = isotp.segment(p, 0xaa);
      if (!raw && frames.length === 1) frames[0] = frames[0].slice(0, 1 + p.length);
      for (const f of frames) lines.push(`${rx} ${f.map(h2).join(' ')}`);
    }
    return lines.length ? R(...lines) : 'NO DATA';
  }
}

module.exports = { ReplayElm, simulatePids, formatPids, kline, bitmap, CodingSim, createDemoCoding, BOXSTER_REPLIES };
