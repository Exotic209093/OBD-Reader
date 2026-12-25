// Pure decoders for ELM327 text output (ATH1 ATS1). No I/O here.
//
// Framing says how the adapter prints a reply line with headers on:
//   can11 - "7E8 06 41 00 BE 3E A8 13"            11-bit id, ISO-TP PCI byte, data
//   can29 - "18 DA F1 10 06 41 00 BE 3E A8 13"    29-bit id (4 bytes), PCI, data
//   iso   - "48 6B 10 41 00 BE 3E B8 11 AA"        J1850 / ISO 9141-2: 3 header bytes, data, check byte
//   kwp   - "86 F1 10 41 00 BE 3E B8 11 AA"        ISO 14230-4: format byte (low 6 bits = length), target, source, data, check byte
// Every decoder takes the framing as its last argument and defaults to can11.

const hexBytes = (s) => s.trim().split(/\s+/).filter(Boolean).map((h) => parseInt(h, 16));

const FRAMINGS = { 1: 'iso', 2: 'iso', 3: 'iso', 4: 'kwp', 5: 'kwp', 6: 'can11', 7: 'can29', 8: 'can11', 9: 'can29' };
const framingFor = (protocol) => FRAMINGS[protocol] || null;
const isCan = (framing) => framing === 'can11' || framing === 'can29';

const lines = (raw) => String(raw || '').split(/[\r\n|]+/).map((l) => l.trim());
const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0');

// One non-CAN line -> { id: source address, data } or null.
function kLineMessage(bytes, framing) {
  if (bytes.length < 4) return null;
  const id = hex2(bytes[2]);
  if (framing === 'kwp' && bytes[0] & 0x80) {
    let len = bytes[0] & 0x3f;
    let start = 3;
    if (!len) {
      len = bytes[3];
      start = 4;
    }
    if (start + len <= bytes.length) return { id, data: bytes.slice(start, start + len) };
  }
  return { id, data: bytes.slice(3, -1) };
}

// Turn raw ELM output into messages: reassembled ISO-TP messages per CAN id,
// or one message per line on K-line / J1850 (multi-line answers such as a VIN
// come as several messages with a sequence byte; see parseVin).
// Returns [{ id, data: number[] }] in arrival order.
function parseMessages(raw, framing = 'can11') {
  if (!isCan(framing)) {
    return lines(raw)
      .filter((l) => /^[0-9A-F]{2}( [0-9A-F]{2}){3,}$/i.test(l))
      .map((l) => kLineMessage(hexBytes(l), framing))
      .filter((m) => m && m.data.length);
  }
  const pattern = framing === 'can29' ? /^(?:[0-9A-F]{2} ){3}[0-9A-F]{2}( [0-9A-F]{2})+$|^[0-9A-F]{8}( [0-9A-F]{2})+$/i : /^[0-9A-F]{3}( [0-9A-F]{2})+$/i;
  const messages = [];
  const open = new Map();
  for (const line of lines(raw).filter((l) => pattern.test(l))) {
    const parts = line.split(/\s+/);
    const idParts = framing === 'can29' && parts[0].length === 2 ? parts.splice(0, 4) : parts.splice(0, 1);
    const id = idParts.join('').toUpperCase();
    const bytes = parts.map((h) => parseInt(h, 16));
    const type = bytes[0] >> 4;
    if (type === 0) {
      messages.push({ id, data: bytes.slice(1, 1 + (bytes[0] & 0x0f)) });
    } else if (type === 1) {
      const len = ((bytes[0] & 0x0f) << 8) | bytes[1];
      const msg = { id, data: bytes.slice(2), len };
      open.set(id, msg);
      messages.push(msg);
    } else if (type === 2) {
      const msg = open.get(id);
      if (msg) msg.data.push(...bytes.slice(1));
    }
  }
  for (const m of messages) {
    if (m.len !== undefined) {
      m.data = m.data.slice(0, m.len);
      delete m.len;
    }
  }
  return messages;
}

// Final (non "response pending") reply to a request with the given service id.
function finalReply(raw, sid, framing = 'can11') {
  const msgs = parseMessages(raw, framing);
  let reply = null;
  for (const m of msgs) {
    if (m.data[0] === sid + 0x40) reply = { ok: true, ...m };
    else if (m.data[0] === 0x7f && m.data[1] === sid && m.data[2] !== 0x78) {
      reply = { ok: false, nrc: m.data[2], ...m };
    }
  }
  return reply;
}

const NRC = {
  0x10: 'general reject',
  0x11: 'service not supported',
  0x12: 'sub-function not supported',
  0x13: 'bad message length',
  0x21: 'busy, repeat request',
  0x22: 'conditions not correct',
  0x31: 'request out of range',
  0x33: 'security access denied',
  0x7e: 'not supported in active session',
  0x7f: 'not supported in active session',
};

// SAE J2012 two-byte DTC -> "P0301"
function saeDtc(b1, b2) {
  const letter = 'PCBU'[b1 >> 6];
  const d = (b1 >> 4) & 0x03;
  return `${letter}${d}${(b1 & 0x0f).toString(16)}${b2.toString(16).padStart(2, '0')}`.toUpperCase();
}

// Mode 03 / 07 / 0A. CAN: [43, count, hi, lo, hi, lo, ...] in one message.
// K-line / J1850: [43, hi, lo, hi, lo, hi, lo] per line, three codes a line,
// padded with 00 00, as many lines as needed.
function parseObdDtcs(raw, sid, framing = 'can11') {
  const out = [];
  const seen = new Set();
  for (const m of parseMessages(raw, framing)) {
    if (m.data[0] !== sid + 0x40) continue;
    const body = m.data.slice(isCan(framing) ? 2 : 1);
    for (let i = 0; i + 1 < body.length; i += 2) {
      if (body[i] === 0 && body[i + 1] === 0) continue;
      const code = saeDtc(body[i], body[i + 1]);
      if (seen.has(`${m.id}|${code}`)) continue;
      seen.add(`${m.id}|${code}`);
      out.push({ ecu: m.id, code });
    }
  }
  return out;
}

// Readiness monitors in 01 01 bytes C (supported) and D (1 = not finished yet),
// by bit. Byte B bit 3 says which table applies.
const SPARK_MONITORS = ['Catalyst', 'Heated catalyst', 'Evaporative system', 'Secondary air', null, 'Oxygen sensor', 'Oxygen sensor heater', 'EGR / VVT'];
const DIESEL_MONITORS = ['NMHC catalyst', 'NOx / SCR', null, 'Boost pressure', null, 'Exhaust gas sensor', 'Particulate filter', 'EGR / VVT'];
// Byte B bits 0-2 supported, 4-6 not finished.
const COMMON_MONITORS = ['Misfire', 'Fuel system', 'Components'];

function parseMonitorStatus(raw, framing = 'can11') {
  const m = parseMessages(raw, framing).find((x) => x.data[0] === 0x41 && x.data[1] === 0x01);
  if (!m) return null;
  const out = { mil: (m.data[2] & 0x80) !== 0, dtcCount: m.data[2] & 0x7f };
  const [b, c, dd] = m.data.slice(3, 6);
  if (dd === undefined) return out;
  const diesel = (b & 0x08) !== 0;
  const readiness = [];
  COMMON_MONITORS.forEach((name, i) => {
    if (b & (1 << i)) readiness.push({ name, complete: (b & (0x10 << i)) === 0 });
  });
  (diesel ? DIESEL_MONITORS : SPARK_MONITORS).forEach((name, i) => {
    if (name && c & (1 << i)) readiness.push({ name, complete: (dd & (1 << i)) === 0 });
  });
  return { ...out, ignition: diesel ? 'compression' : 'spark', readiness };
}

const FUEL_SYSTEM = {
  1: 'Open loop (warming up)',
  2: 'Closed loop',
  4: 'Open loop (load or deceleration)',
  8: 'Open loop (fault)',
  16: 'Closed loop (sensor fault)',
};

const OBD_STANDARDS = {
  1: 'OBD-II (California)',
  2: 'OBD (US federal)',
  3: 'OBD and OBD-II',
  4: 'OBD-I',
  5: 'Not OBD compliant',
  6: 'EOBD (Europe)',
  7: 'EOBD and OBD-II',
  8: 'EOBD and OBD',
  9: 'EOBD, OBD and OBD-II',
  10: 'JOBD (Japan)',
  11: 'JOBD and OBD-II',
  12: 'JOBD and EOBD',
  13: 'JOBD, EOBD and OBD-II',
  17: 'Engine manufacturer diagnostics',
  18: 'Engine manufacturer diagnostics enhanced',
  19: 'Heavy duty OBD (child/partial)',
  20: 'Heavy duty OBD',
  21: 'World-wide harmonized OBD',
  23: 'Heavy duty Euro OBD stage I without NOx',
  24: 'Heavy duty Euro OBD stage I with NOx',
  25: 'Heavy duty Euro OBD stage II without NOx',
  26: 'Heavy duty Euro OBD stage II with NOx',
  28: 'Brazil OBD phase 1',
  29: 'Brazil OBD phase 2',
  30: 'Korean OBD',
  31: 'India OBD I',
  32: 'India OBD II',
  33: 'Heavy duty Euro OBD stage VI',
};

const FUEL_TYPES = {
  1: 'Petrol',
  2: 'Methanol',
  3: 'Ethanol',
  4: 'Diesel',
  5: 'LPG',
  6: 'CNG',
  7: 'Propane',
  8: 'Electric',
  9: 'Bi-fuel petrol',
  10: 'Bi-fuel methanol',
  11: 'Bi-fuel ethanol',
  12: 'Bi-fuel LPG',
  13: 'Bi-fuel CNG',
  14: 'Bi-fuel propane',
  15: 'Bi-fuel electricity',
  16: 'Bi-fuel electric and combustion',
  17: 'Hybrid petrol',
  18: 'Hybrid ethanol',
  19: 'Hybrid diesel',
  20: 'Hybrid electric',
  21: 'Hybrid electric and combustion',
  22: 'Hybrid regenerative',
  23: 'Bi-fuel diesel',
};

const trim = ([a]) => ((a - 128) * 100) / 128;
const o2Volts = ([a]) => a / 200;
const lambda = ([a, b]) => ((a * 256 + b) * 2) / 65536;
const catTemp = ([a, b]) => (a * 256 + b) / 10 - 40;

// Mode 01/02 PIDs this app decodes. pid: [bytes, key, decode]. A null key means
// decode returns several values: { key: value }.
// Oxygen sensor keys are by PID (o2_14 ...) since which bank/sensor a PID is
// depends on PID 13 vs 1D; o2Label() names them.
const PIDS = {
  0x03: [2, 'fuelSystem', ([a]) => FUEL_SYSTEM[a] || (a ? `Status ${a}` : 'Engine off')],
  0x04: [1, 'load', ([a]) => (a * 100) / 255],
  0x05: [1, 'coolant', ([a]) => a - 40],
  0x06: [1, 'stft', trim],
  0x07: [1, 'ltft', trim],
  0x08: [1, 'stft2', trim],
  0x09: [1, 'ltft2', trim],
  0x0a: [1, 'fuelPressure', ([a]) => a * 3],
  0x0b: [1, 'map', ([a]) => a],
  0x0c: [2, 'rpm', ([a, b]) => (a * 256 + b) / 4],
  0x0d: [1, 'speed', ([a]) => a],
  0x0e: [1, 'timing', ([a]) => a / 2 - 64],
  0x0f: [1, 'iat', ([a]) => a - 40],
  0x10: [2, 'maf', ([a, b]) => (a * 256 + b) / 100],
  0x11: [1, 'throttle', ([a]) => (a * 100) / 255],
  0x14: [2, 'o2_14', o2Volts],
  0x15: [2, 'o2_15', o2Volts],
  0x16: [2, 'o2_16', o2Volts],
  0x17: [2, 'o2_17', o2Volts],
  0x18: [2, 'o2_18', o2Volts],
  0x19: [2, 'o2_19', o2Volts],
  0x1a: [2, 'o2_1A', o2Volts],
  0x1b: [2, 'o2_1B', o2Volts],
  0x1c: [1, 'obdStandard', ([a]) => OBD_STANDARDS[a] || `Type ${a}`],
  0x1f: [2, 'runtime', ([a, b]) => a * 256 + b],
  0x21: [2, 'distanceMil', ([a, b]) => a * 256 + b],
  0x23: [2, 'railPressure', ([a, b]) => (a * 256 + b) / 10], // bar
  0x24: [4, 'lambda_24', lambda],
  0x25: [4, 'lambda_25', lambda],
  0x26: [4, 'lambda_26', lambda],
  0x27: [4, 'lambda_27', lambda],
  0x28: [4, 'lambda_28', lambda],
  0x29: [4, 'lambda_29', lambda],
  0x2a: [4, 'lambda_2A', lambda],
  0x2b: [4, 'lambda_2B', lambda],
  0x2c: [1, 'egrCommanded', ([a]) => (a * 100) / 255],
  0x2e: [1, 'evapPurge', ([a]) => (a * 100) / 255],
  0x2f: [1, 'fuelLevel', ([a]) => (a * 100) / 255],
  0x30: [1, 'warmupsSinceClear', ([a]) => a],
  0x31: [2, 'distanceSinceClear', ([a, b]) => a * 256 + b],
  0x33: [1, 'baro', ([a]) => a],
  0x34: [4, 'lambda_34', lambda],
  0x35: [4, 'lambda_35', lambda],
  0x36: [4, 'lambda_36', lambda],
  0x37: [4, 'lambda_37', lambda],
  0x38: [4, 'lambda_38', lambda],
  0x39: [4, 'lambda_39', lambda],
  0x3a: [4, 'lambda_3A', lambda],
  0x3b: [4, 'lambda_3B', lambda],
  0x3c: [2, 'catTemp1', catTemp],
  0x3d: [2, 'catTemp2', catTemp],
  0x42: [2, 'voltage', ([a, b]) => (a * 256 + b) / 1000],
  0x43: [2, 'absLoad', ([a, b]) => ((a * 256 + b) * 100) / 255],
  0x44: [2, 'lambdaCommanded', ([a, b]) => ((a * 256 + b) * 2) / 65536],
  0x45: [1, 'throttleRelative', ([a]) => (a * 100) / 255],
  0x46: [1, 'ambient', ([a]) => a - 40],
  0x47: [1, 'throttleB', ([a]) => (a * 100) / 255],
  0x49: [1, 'pedal', ([a]) => (a * 100) / 255],
  0x4a: [1, 'pedalE', ([a]) => (a * 100) / 255],
  0x4c: [1, 'throttleCommanded', ([a]) => (a * 100) / 255],
  0x4d: [2, 'timeMil', ([a, b]) => a * 256 + b],
  0x4e: [2, 'timeSinceClear', ([a, b]) => a * 256 + b],
  // Highest values the car can report; 0 = the usual ones. Only the pressure is used (kPa).
  0x4f: [4, null, (b) => (b[3] ? { mapMax: b[3] * 10 } : {})],
  0x51: [1, 'fuelType', ([a]) => FUEL_TYPES[a] || `Type ${a}`],
  0x5c: [1, 'oilTemp', ([a]) => a - 40],
  0x5e: [2, 'fuelRate', ([a, b]) => (a * 256 + b) / 20],
  0x61: [1, 'torqueRequestPct', ([a]) => a - 125],
  0x62: [1, 'torquePct', ([a]) => a - 125],
  0x63: [2, 'torqueReference', ([a, b]) => a * 256 + b],
  // Fuel rail: byte A says which of the values are real.
  0x6d: [11, null, (b) => ({ ...(b[0] & 1 ? { railTarget: (b[1] * 256 + b[2]) / 10 } : {}), ...(b[0] & 2 ? { railPressure: (b[3] * 256 + b[4]) / 10 } : {}) })],
  // Manifold pressure that isn't limited to 255 kPa.
  0x87: [5, null, (b) => (b[0] & 1 ? { map: (b[1] * 256 + b[2]) / 32 } : {})],
};

// Bank/sensor names for the oxygen sensor PIDs. PID 13 layout (two banks of
// up to four) is the usual one; PID 1D layout (four banks of two) is used when
// the car reports 1D and not 13.
const O2_LAYOUT_13 = ['Bank 1 sensor 1', 'Bank 1 sensor 2', 'Bank 1 sensor 3', 'Bank 1 sensor 4', 'Bank 2 sensor 1', 'Bank 2 sensor 2', 'Bank 2 sensor 3', 'Bank 2 sensor 4'];
const O2_LAYOUT_1D = ['Bank 1 sensor 1', 'Bank 1 sensor 2', 'Bank 2 sensor 1', 'Bank 2 sensor 2', 'Bank 3 sensor 1', 'Bank 3 sensor 2', 'Bank 4 sensor 1', 'Bank 4 sensor 2'];

// key like 'o2_14', 'lambda_24' or 'lambda_34' -> 'Bank 1 sensor 1'
function o2Label(key, layout = '13') {
  const m = /^(o2|lambda)_([0-9A-F]{2})$/i.exec(key);
  if (!m) return null;
  const pid = parseInt(m[2], 16);
  const i = pid - (m[1] === 'o2' ? 0x14 : pid >= 0x34 ? 0x34 : 0x24);
  return (layout === '1D' ? O2_LAYOUT_1D : O2_LAYOUT_13)[i] || null;
}

// Parse a (possibly multi-PID, CAN only) mode 01 reply into { key: value }.
function parsePids(raw, framing = 'can11') {
  const out = {};
  for (const m of parseMessages(raw, framing)) {
    if (m.data[0] !== 0x41) continue;
    let i = 1;
    while (i < m.data.length) {
      const spec = PIDS[m.data[i]];
      if (!spec) break;
      const [len, key, fn] = spec;
      const bytes = m.data.slice(i + 1, i + 1 + len);
      if (bytes.length < len) break;
      // First answer wins: with several ECUs answering, the engine is first.
      const got = key === null ? fn(bytes) : { [key]: fn(bytes) };
      for (const [k, v] of Object.entries(got)) if (!(k in out)) out[k] = v;
      i += 1 + len;
    }
  }
  return out;
}

// Supported-PID bitmaps (01 00, 01 20, 01 40 ... and 09 00): union of every
// ECU's answer. Bit 31 of the reply to `base` means PID base+1.
function parseSupported(raw, base = 0x00, framing = 'can11', mode = 0x01) {
  const out = new Set();
  for (const m of parseMessages(raw, framing)) {
    if (m.data[0] !== mode + 0x40 || m.data[1] !== base || m.data.length < 6) continue;
    const bits = m.data.slice(2, 6);
    for (let i = 0; i < 32; i++) {
      if (bits[i >> 3] & (0x80 >> (i & 7))) out.add(base + i + 1);
    }
  }
  return out;
}

// Mode 02 freeze frame reply: 42 <pid> <frame> <data>.
// PID 02 is the code that stored the frame (00 00 = no frame).
function parseFreezeFrame(raw, pid, framing = 'can11') {
  const m = parseMessages(raw, framing).find((x) => x.data[0] === 0x42 && x.data[1] === pid);
  if (!m) return null;
  const bytes = m.data.slice(3);
  if (pid === 0x02) return bytes.length >= 2 && (bytes[0] || bytes[1]) ? saeDtc(bytes[0], bytes[1]) : null;
  const spec = PIDS[pid];
  if (!spec || bytes.length < spec[0]) return null;
  return { [spec[1]]: spec[2](bytes.slice(0, spec[0])) };
}

// Mode 09 payload for one info type, per ECU. CAN: one message [49, type,
// count, data...]. K-line / J1850: one line per 4 bytes [49, type, seq, b1..b4].
function infoPayloads(raw, type, framing = 'can11') {
  const byEcu = new Map();
  for (const m of parseMessages(raw, framing)) {
    if (m.data[0] !== 0x49 || m.data[1] !== type) continue;
    if (!byEcu.has(m.id)) byEcu.set(m.id, []);
    byEcu.get(m.id).push(m);
  }
  const out = [];
  for (const [ecu, msgs] of byEcu) {
    const data = isCan(framing)
      ? msgs[0].data.slice(3)
      : msgs.sort((a, b) => a.data[2] - b.data[2]).flatMap((m) => m.data.slice(3));
    out.push({ ecu, data });
  }
  return out;
}

const ascii = (bytes) => String.fromCharCode(...bytes.filter((b) => b >= 0x20 && b < 0x7f)).trim();

function parseVin(raw, framing = 'can11') {
  const [first] = infoPayloads(raw, 0x02, framing);
  if (!first) return null;
  const vin = ascii(first.data);
  // Some ECUs pad with zeros or spaces before the 17 characters.
  return vin.length > 17 ? vin.slice(-17) : vin || null;
}

// Mode 09 text items split into fixed-size records: calibration ids (04, 16
// characters each) and ECU name (0A, 20 characters).
function parseInfoText(raw, type, size, framing = 'can11') {
  const out = [];
  for (const { ecu, data } of infoPayloads(raw, type, framing)) {
    for (let i = 0; i < data.length; i += size) {
      const text = ascii(data.slice(i, i + size));
      if (text) out.push({ ecu, text });
    }
  }
  return out;
}

// Mode 09 06 calibration verification numbers: 4 bytes each, shown as hex.
function parseCvns(raw, framing = 'can11') {
  const out = [];
  for (const { ecu, data } of infoPayloads(raw, 0x06, framing)) {
    for (let i = 0; i + 3 < data.length; i += 4) out.push({ ecu, cvn: data.slice(i, i + 4).map(hex2).join('') });
  }
  return out;
}

function parseCoolant(raw, framing = 'can11') {
  const m = parseMessages(raw, framing).find((x) => x.data[0] === 0x41 && x.data[1] === 0x05);
  return m ? m.data[2] - 40 : null;
}

function parseRpm(raw, framing = 'can11') {
  const m = parseMessages(raw, framing).find((x) => x.data[0] === 0x41 && x.data[1] === 0x0c);
  return m ? ((m.data[2] << 8) | m.data[3]) / 4 : null;
}

// What kind of unit answered, from its reply address. CAN 11-bit: 7E8-7EF
// are OBD units (7E8 usually engine, 7E9 gearbox). 29-bit: last byte of
// 18DAF1xx. K-line / J1850 (SAE J2178 physical addresses): 10-17 engine,
// 18-1F gearbox, 28-2F brakes.
function ecuRole(id, framing = 'can11') {
  let n;
  if (framing === 'can11') {
    n = parseInt(id, 16) - 0x7e8;
    return n === 0 ? 'Engine' : n === 1 ? 'Gearbox' : n >= 0 && n < 8 ? 'Other OBD unit' : 'Module';
  }
  n = parseInt(String(id).slice(-2), 16);
  if (framing === 'can29') return n === 0x10 ? 'Engine' : n === 0x18 ? 'Gearbox' : 'Other OBD unit';
  if (n >= 0x10 && n <= 0x17) return 'Engine';
  if (n >= 0x18 && n <= 0x1f) return 'Gearbox';
  if (n >= 0x28 && n <= 0x2f) return 'Brakes';
  return 'Other OBD unit';
}

// ELM protocol numbers (ATDPN, "A" prefix = found by auto search).
const PROTOCOLS = {
  1: 'SAE J1850 PWM (older Ford)',
  2: 'SAE J1850 VPW (older GM)',
  3: 'ISO 9141-2 (K-line)',
  4: 'KWP2000 slow init (K-line)',
  5: 'KWP2000 fast init (K-line)',
  6: 'CAN 11-bit 500k',
  7: 'CAN 29-bit 500k',
  8: 'CAN 11-bit 250k',
  9: 'CAN 29-bit 250k',
  10: 'SAE J1939 (trucks)',
  11: 'User CAN 11-bit',
  12: 'User CAN 29-bit',
};

function parseProtocol(raw) {
  const m = raw.trim().match(/^A?([1-9A-C])$/i);
  return m ? parseInt(m[1], 16) : null;
}

function parseVoltage(raw) {
  const m = raw.match(/(\d+(?:\.\d+)?)V/);
  return m ? parseFloat(m[1]) : null;
}

// Mode 06 misfire monitor for one cylinder MID (A2 = cyl 1 ...).
// TID 0B = average misfires over last 10 driving cycles, TID 0C = current cycle.
// CAN only: K-line / J1850 mode 06 uses test ids with a different layout.
function parseMisfire(raw, mid, framing = 'can11') {
  if (!isCan(framing)) return null;
  const m = parseMessages(raw, framing).find((x) => x.data[0] === 0x46 && x.data[1] === mid);
  if (!m) return null;
  const res = { recent: null, current: null };
  const body = m.data.slice(1);
  for (let i = 0; i + 8 < body.length; i += 9) {
    if (body[i] !== mid) continue;
    const value = (body[i + 3] << 8) | body[i + 4];
    if (body[i + 1] === 0x0b) res.recent = value;
    if (body[i + 1] === 0x0c) res.current = value;
  }
  return res;
}

const STATUS_BITS = [
  [0x01, 'failing now'],
  [0x04, 'pending'],
  [0x08, 'confirmed'],
  [0x20, 'failed since clear'],
  [0x80, 'warning lamp'],
];

function describeStatus(status) {
  return STATUS_BITS.filter(([bit]) => status & bit).map(([, label]) => label);
}

// GMLAN and KWP2000 status bits aren't confirmed against a real car yet; only
// the warning lamp bit is labelled. The raw byte is kept on each fault.
const describeOemStatus = (status) => (status & 0x80 ? ['reported', 'warning lamp'] : ['reported']);

// Status bits that mean the fault actually happened (not just "not tested yet").
const isReal = (status) => (status & 0xad) !== 0;

// UDS 19 02 reply -> [{ dtc: [b0,b1,b2], status }]
function parseUdsDtcs(data) {
  const out = [];
  for (let i = 3; i + 3 < data.length; i += 4) {
    out.push({ dtc: data.slice(i, i + 3), status: data[i + 3] });
  }
  return out;
}

// VCDS-style display number for a VAG UDS DTC, plus SAE form when it maps.
function vagDtcId([b0, b1, b2]) {
  const hex = [b0, b1, b2].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  if (b0 === 0) {
    const num = (b1 << 8) | b2;
    // Legacy VAG numbering: 16384 + decimal P0xxx number.
    const sae = num >= 16384 && num < 16384 + 1000 ? `P${String(num - 16384).padStart(4, '0')}` : null;
    return { hex, number: String(num).padStart(5, '0'), sae };
  }
  return { hex, number: null, sae: `${saeDtc(b0, b1)} ${b2.toString(16).padStart(2, '0').toUpperCase()}` };
}

// Read `n` bits MSB-first starting at absolute bit offset.
function readBits(bytes, offset, n) {
  let v = 0;
  for (let i = 0; i < n; i++) {
    const bit = offset + i;
    v = (v << 1) | ((bytes[bit >> 3] >> (7 - (bit & 7))) & 1);
  }
  return v;
}

// UDS 19 06 extended data (VAG layout): mileage (km) and a bit-packed
// timestamp (year-2000:7 month:4 day:5 hour:5 min:6 sec:6).
function parseVagExtData(data) {
  if (data[0] !== 0x59 || data[1] !== 0x06) return null;
  const e = data.slice(6);
  if (e.length < 15) return null;
  const mileageKm = (e[5] << 16) | (e[6] << 8) | e[7];
  const base = 9 * 8 + 7;
  const year = 2000 + readBits(e, base, 7);
  const month = readBits(e, base + 7, 4);
  const day = readBits(e, base + 11, 5);
  const hour = readBits(e, base + 16, 5);
  const minute = readBits(e, base + 21, 6);
  const second = readBits(e, base + 27, 6);
  const pad = (n) => String(n).padStart(2, '0');
  const valid = month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour < 24 && minute < 60;
  return {
    mileageKm,
    time: valid ? `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}` : null,
  };
}

// KWP2000 18 reply: [58, count, (hi, lo, status) * count]
function parseKwpDtcs(data) {
  const out = [];
  for (let i = 2; i + 2 < data.length; i += 3) {
    if (data[i] === 0 && data[i + 1] === 0) continue;
    out.push({ dtc: [data[i], data[i + 1], 0], status: data[i + 2] });
  }
  return out;
}

// CAN ids seen in raw adapter output (e.g. ATMA bus monitor).
function frameIds(raw) {
  const ids = new Set();
  for (const line of raw.split(/[\r\n]+/)) {
    const m = line.trim().match(/^([0-9A-F]{3}) [0-9A-F]{2}/i);
    if (m) ids.add(m[1].toUpperCase());
  }
  return [...ids];
}

// UDS 22 reply carrying a text DID (e.g. F197 system name) -> trimmed string.
function parseAsciiDid(data, did) {
  if (data[0] !== 0x62 || ((data[1] << 8) | data[2]) !== did) return null;
  const text = String.fromCharCode(...data.slice(3).filter((b) => b >= 0x20 && b < 0x7f)).trim();
  return text || null;
}

// Raw CAN frames (ATCAF0 output): [{ id, data }] with every byte kept.
function parseFrames(raw) {
  return raw
    .split(/[\r\n|]+/)
    .map((l) => l.trim())
    .filter((l) => /^[0-9A-F]{3}( [0-9A-F]{2})+$/i.test(l))
    .map((l) => {
      const [id, ...rest] = l.split(/\s+/);
      return { id: id.toUpperCase(), data: rest.map((h) => parseInt(h, 16)) };
    });
}

// GMLAN A9 81 reply, sent with ATCAF0 so PCI bytes are visible.
// The module answers on its UUDT id with one frame per DTC:
// [81, hi, lo, failure type, status], ending with an all-zero DTC.
// A refusal comes back on the normal reply id as [03, 7F, A9, nrc].
function parseGmlanDtcs(raw, uudt) {
  let refused = null;
  const dtcs = [];
  let any = false;
  for (const f of parseFrames(raw)) {
    if (f.id === uudt && f.data[0] === 0x81 && f.data.length >= 5) {
      any = true;
      const [, hi, lo, ftb, status] = f.data;
      if (hi === 0 && lo === 0) continue;
      dtcs.push({ dtc: [hi, lo, ftb], status });
    } else if (f.data[1] === 0x7f && f.data[2] === 0xa9 && f.data[3] !== 0x78) {
      refused = f.data[3];
    }
  }
  if (any) return { ok: true, dtcs };
  if (refused !== null) return { ok: false, nrc: refused };
  return null;
}

// SAE code plus failure type byte when set (GM, non-VAG UDS) ("P0134" / "P0420 71").
function saeDtcId([hi, lo, ftb]) {
  const hex = [hi, lo, ftb].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const sae = saeDtc(hi, lo);
  return { hex, number: null, sae: ftb ? `${sae} ${ftb.toString(16).padStart(2, '0').toUpperCase()}` : sae };
}

module.exports = {
  hexBytes,
  FRAMINGS,
  framingFor,
  isCan,
  parsePids,
  parseSupported,
  parseInfoText,
  parseCvns,
  o2Label,
  ecuRole,
  FUEL_SYSTEM,
  OBD_STANDARDS,
  FUEL_TYPES,
  parseMessages,
  parseFrames,
  parseGmlanDtcs,
  saeDtcId,
  finalReply,
  NRC,
  saeDtc,
  parseObdDtcs,
  parseMonitorStatus,
  PIDS,
  parseFreezeFrame,
  parseVin,
  parseCoolant,
  parseRpm,
  PROTOCOLS,
  parseProtocol,
  parseVoltage,
  parseMisfire,
  describeStatus,
  describeOemStatus,
  parseKwpDtcs,
  frameIds,
  parseAsciiDid,
  isReal,
  parseUdsDtcs,
  vagDtcId,
  parseVagExtData,
};
