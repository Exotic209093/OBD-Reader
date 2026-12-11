// Clears stored fault codes, only when the user asks for it from the app.
// Uses the same protocol each module was read with; no session or security
// changes, so modules that only allow clearing in a dealer session refuse
// and say so.
const d = require('./decode');
const { init, link, target, request, recorder, READ_SIDS } = require('./scan');

// Clear services: 04 OBD/GMLAN clear, 14 UDS/KWP clear.
const CLEAR_SIDS = [...READ_SIDS, 0x04, 0x14];

const CLEARERS = {
  uds: { req: '14FFFFFF', sid: 0x14 },
  kwp: { req: '14FF00', sid: 0x14 },
  gmlan: { req: '04', sid: 0x04 },
};

const HEX3 = /^[0-9A-F]{3}$/;

// Targets come from the renderer, so check them before anything is sent.
function checkTargets({ engine, modules = [] }) {
  if (typeof engine !== 'boolean') throw new Error('Bad clear request');
  for (const m of modules) {
    if (!m || typeof m.name !== 'string' || !HEX3.test(m.tx) || !HEX3.test(m.rx) || !CLEARERS[m.protocol]) {
      throw new Error(`Can't clear ${m && m.name}: unknown address or protocol`);
    }
  }
}

function outcome(name, reply) {
  if (!reply) return { name, ok: false, error: 'no answer' };
  if (reply.ok) return { name, ok: true };
  const why = {
    0x22: 'refused: conditions not correct (switch the engine off, ignition on)',
    0x33: 'refused: needs security access (use a dealer tool)',
    0x7e: 'refused: needs a dealer diagnostic session',
    0x7f: 'refused: needs a dealer diagnostic session',
  }[reply.nrc];
  return { name, ok: false, error: why || `refused (${d.NRC[reply.nrc] || `NRC 0x${reply.nrc.toString(16)}`})` };
}

// targets: { engine: bool (OBD mode 04 to all engine/emissions ECUs),
//            modules: [{ name, tx, rx, protocol }] from a scan report }
// options.hint: protocol the car used last time (see link()).
async function clearFaults(adapter, targets, onProgress = () => {}, { hint = null } = {}) {
  checkTargets(targets);
  const transcript = [];
  const elm = recorder(adapter, transcript, CLEAR_SIDS);
  await init(elm);
  const l = await link(elm, { hint });
  if (l.error) throw new Error(l.error);
  const framing = d.framingFor(l.protocol);
  const can11 = l.protocol === 6;

  const results = [];
  if (targets.engine) {
    onProgress('Clearing engine codes');
    // Mode 04 goes to every OBD unit. On CAN 11-bit the default header is
    // already 7DF after a reset, but set it in case; other protocols keep
    // their own default functional header.
    if (can11) {
      await elm.send('ATSH7DF');
      await elm.send('ATCRA');
    }
    results.push(outcome('Engine (OBD)', await request(elm, '04', 0x04, 3, framing)));
  }
  // Module addresses are 11-bit CAN ids, read on a CAN 11-bit 500k scan.
  for (const m of can11 ? targets.modules : []) {
    onProgress(`Clearing ${m.name}`);
    try {
      await target(elm, m);
      const { req, sid } = CLEARERS[m.protocol];
      results.push(outcome(m.name, await request(elm, req, sid)));
    } catch (err) {
      results.push({ name: m.name, ok: false, error: `adapter error: ${err.message}` });
    }
  }
  if (!can11) {
    for (const m of targets.modules) results.push({ name: m.name, ok: false, error: 'not reachable on this car\'s protocol' });
  } else {
    await elm.send('ATFCSM0');
    await elm.send('ATCRA');
  }
  return { at: new Date().toISOString(), protocol: l.protocol, results, transcript };
}

module.exports = { clearFaults, CLEAR_SIDS };
