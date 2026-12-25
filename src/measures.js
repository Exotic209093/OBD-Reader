// Engine measuring values some car makers offer next to the OBD-II PIDs, read
// with UDS service 22 (read-only). Only used in live sessions (fullLog.js),
// and only the ones the engine computer in front of us really answers.
//
// Simos 18: numbers and scaling from the public logging lists of VW_Flash
// (logs/csv/parameters_22.csv) and SimosTools (PID/PIDList22-USA.csv); where
// those two disagree (gear, valve lift) the value is left out. The hardware
// numbers are the ones VW_Flash (data/box_codes.csv) lists with Simos 18
// software. NOT yet confirmed on a car: fullLog.js compares the manifold
// pressure with the standard reading before it trusts any of them.
const isotp = require('./isotp');

// tier: 1 = every round, 2 = in turn, 3 = slow.
// value = raw * scale + offset
const v = (did, bytes, key, scale, { offset = 0, signed = false, tier = 2 } = {}) => ({ did, bytes, key, scale, offset, signed, tier });

const SIMOS18 = [
  v(0x39c0, 2, 'map', 0.1, { tier: 1 }), // kPa absolute; the OBD-II reading stops at 255
  v(0x39c1, 2, 'mapTarget', 0.1, { tier: 1 }),
  v(0x202a, 2, 'chargePressure', 0.1, { tier: 1 }), // kPa absolute, before the throttle
  v(0x2029, 2, 'chargePressureTarget', 0.1, { tier: 1 }),
  v(0x2027, 2, 'railPressure', 0.1, { tier: 1 }), // bar
  v(0x293b, 2, 'railTarget', 0.1, { tier: 1 }),
  v(0x10c0, 2, 'lambda', 1 / 1024, { tier: 1 }),
  v(0x200a, 2, 'knock1', 0.01, { signed: true, tier: 1 }), // degrees, below 0 = timing pulled
  v(0x200b, 2, 'knock2', 0.01, { signed: true, tier: 1 }),
  v(0x200c, 2, 'knock3', 0.01, { signed: true, tier: 1 }),
  v(0x200d, 2, 'knock4', 0.01, { signed: true, tier: 1 }),
  v(0x39a2, 2, 'wastegate', -0.01, { offset: 100, tier: 1 }),
  v(0x437c, 2, 'torque', 0.1, { signed: true, tier: 1 }), // Nm
  v(0x4380, 2, 'torqueRequest', 0.1, { signed: true }),
  v(0x39a3, 2, 'wastegateTarget', -0.01, { offset: 100 }),
  v(0x2032, 2, 'maf', 1 / 3.6), // sent in kg/h, kept in g/s like PID 10
  v(0x1040, 2, 'turboSpeed', 1 / 163.84), // thousand rpm
  v(0x13a0, 2, 'injectionTime', 1 / 250), // ms, direct injection
  v(0x209a, 2, 'fuelPumpVolume', 0.01), // % of the high-pressure pump
  v(0x2025, 2, 'lowFuelPressure', 0.001), // bar
  v(0x2932, 2, 'lowFuelTarget', 0.001),
  v(0x2028, 2, 'lowFuelPumpDuty', 0.01),
  v(0x201e, 2, 'intakeCam', -0.1, { offset: 30, signed: true }),
  v(0x201a, 2, 'exhaustCam', 0.1, { offset: -24, signed: true }),
  v(0x202f, 2, 'oilTemp', 0.1, { offset: -273.14, tier: 3 }),
];

const ENGINES = [{ id: 'simos18', name: 'Simos 18', make: 'vag', hardware: /^06K90(?:7425|6071)/, values: SIMOS18 }];

const engineFor = (make, hardware) => ENGINES.find((e) => e.make === make && e.hardware.test(String(hardware || '').trim())) || null;

const didHex = (did) => did.toString(16).toUpperCase().padStart(4, '0');
const requestHex = (list) => `22${list.map((x) => didHex(x.did)).join('')}`;
const replyBytes = (list) => 1 + list.reduce((n, x) => n + 2 + x.bytes, 0);

function decode(spec, bytes) {
  let raw = bytes.reduce((n, b) => n * 256 + b, 0);
  if (spec.signed && raw >= 2 ** (8 * spec.bytes - 1)) raw -= 2 ** (8 * spec.bytes);
  return raw * spec.scale + spec.offset;
}

// The reverse, for the simulated engine.
function encode(spec, value) {
  const top = 2 ** (8 * spec.bytes);
  const [min, max] = spec.signed ? [-top / 2, top / 2 - 1] : [0, top - 1];
  const raw = Math.min(max, Math.max(min, Math.round((value - spec.offset) / spec.scale)));
  return isotp.fromHex((raw < 0 ? raw + top : raw).toString(16).padStart(spec.bytes * 2, '0'));
}

// Reply payloads (62 DID data DID data ...) -> { key: value }. The reply must
// match the request exactly: right numbers, right lengths, nothing left over.
function parseReply(messages, list) {
  for (const m of messages) {
    if (m.data[0] !== 0x62 || m.data.length < replyBytes(list)) continue;
    const out = {};
    let i = 1;
    for (const spec of list) {
      if (m.data[i] * 256 + m.data[i + 1] !== spec.did) return {};
      out[spec.key] = decode(spec, m.data.slice(i + 2, i + 2 + spec.bytes));
      i += 2 + spec.bytes;
    }
    // Padding is allowed after a single frame's data only if the adapter shows it.
    return m.data.length === i ? out : {};
  }
  return {};
}

module.exports = { ENGINES, SIMOS18, engineFor, requestHex, replyBytes, parseReply, encode, didHex };
