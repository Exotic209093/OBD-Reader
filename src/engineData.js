// Labels, units and grouping for the engine data a scan reads (mode 01), so
// the app and the text report show the same names. The renderer gets these
// rows from the main process (report.view.dataRows); it can't load this file.
const { o2Label } = require('./decode');
const { describe, codeFamily } = require('./codes');
const units = require('./units');

const round = (v, dp = 0) => (Math.round(v * 10 ** dp) / 10 ** dp).toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const pct = (v) => `${round(v)} %`;
const signedPct = (v) => `${v > 0 ? '+' : ''}${round(v, 1)} %`;
const degC = (v) => `${round(v)} °C`;
const kpa = (v) => `${round(v)} kPa`;
const text = (v) => String(v);
const minutes = (v) => (v >= 120 ? `${round(v / 60, 1)} hours` : `${round(v)} min`);
const seconds = (v) => (v >= 120 ? `${Math.floor(v / 60)} min ${v % 60} s` : `${v} s`);

// [key, label, format(value, units), group]
const FIELDS = [
  ['rpm', 'Engine speed', (v) => (v ? `${round(v)} rpm` : 'Not running'), 'Running'],
  ['speed', 'Road speed', (v, u) => units.speed(v, u), 'Running'],
  ['coolant', 'Coolant', degC, 'Running'],
  ['oilTemp', 'Oil', degC, 'Running'],
  ['iat', 'Intake air', degC, 'Running'],
  ['ambient', 'Outside air', degC, 'Running'],
  ['load', 'Engine load', pct, 'Running'],
  ['absLoad', 'Absolute load', pct, 'Running'],
  ['throttle', 'Throttle', pct, 'Running'],
  ['throttleRelative', 'Throttle (relative)', pct, 'Running'],
  ['torqueReference', 'Reference torque', (v) => `${round(v)} Nm`, 'Running'],
  ['pedal', 'Accelerator pedal', pct, 'Running'],
  ['timing', 'Ignition timing', (v) => `${round(v, 1)}° before top dead centre`, 'Running'],
  ['runtime', 'Running since start', seconds, 'Running'],
  ['voltage', 'Engine computer supply', (v) => `${round(v, 2)} V`, 'Running'],

  ['fuelSystem', 'Fuel system', text, 'Fuel and air'],
  ['stft', 'Short-term fuel trim, bank 1', signedPct, 'Fuel and air'],
  ['ltft', 'Long-term fuel trim, bank 1', signedPct, 'Fuel and air'],
  ['stft2', 'Short-term fuel trim, bank 2', signedPct, 'Fuel and air'],
  ['ltft2', 'Long-term fuel trim, bank 2', signedPct, 'Fuel and air'],
  ['maf', 'Air flow', (v) => `${round(v, 1)} g/s`, 'Fuel and air'],
  ['map', 'Manifold pressure', kpa, 'Fuel and air'],
  ['baro', 'Air pressure', kpa, 'Fuel and air'],
  ['fuelPressure', 'Fuel pressure', kpa, 'Fuel and air'],
  ['railPressure', 'Fuel rail pressure', (v) => `${round(v)} bar`, 'Fuel and air'],
  ['fuelRate', 'Fuel use', (v) => `${round(v, 1)} l/h`, 'Fuel and air'],
  ['fuelLevel', 'Fuel level', pct, 'Fuel and air'],
  ['lambdaCommanded', 'Mixture asked for (lambda)', (v) => round(v, 3), 'Fuel and air'],
  ['egrCommanded', 'Exhaust gas recirculation asked for', pct, 'Fuel and air'],
  ['evapPurge', 'Fuel vapour purge', pct, 'Fuel and air'],
  ['catTemp1', 'Catalyst, bank 1', degC, 'Fuel and air'],
  ['catTemp2', 'Catalyst, bank 2', degC, 'Fuel and air'],

  ['distanceMil', 'Driven with the light on', (v, u) => units.distance(v, u), 'Since codes were cleared'],
  ['timeMil', 'Engine time with the light on', minutes, 'Since codes were cleared'],
  ['distanceSinceClear', 'Driven since codes were cleared', (v, u) => units.distance(v, u), 'Since codes were cleared'],
  ['warmupsSinceClear', 'Warm-ups since codes were cleared', (v) => round(v), 'Since codes were cleared'],
  ['timeSinceClear', 'Engine time since codes were cleared', minutes, 'Since codes were cleared'],

  ['obdStandard', 'OBD standard', text, 'About the car'],
  ['fuelType', 'Fuel', text, 'About the car'],
];

const GROUPS = ['Running', 'Fuel and air', 'Oxygen sensors', 'Since codes were cleared', 'About the car'];

// Rows for an engine section of a report: [{ key, label, text, group }].
// Coolant and rpm come from their own fields (read before engine data existed).
// unit: 'mph' (mph and miles) or 'km'.
function dataRows(engine, unit = 'km') {
  if (!engine) return [];
  const data = { ...(engine.data || {}) };
  if (data.coolant === undefined && typeof engine.coolantC === 'number') data.coolant = engine.coolantC;
  if (data.rpm === undefined && typeof engine.rpm === 'number') data.rpm = engine.rpm;
  const rows = [];
  for (const [key, label, fmt, group] of FIELDS) {
    if (data[key] === undefined || data[key] === null) continue;
    rows.push({ key, label, text: fmt(data[key], unit), group });
  }
  const layout = engine.o2Layout || '13';
  for (const key of Object.keys(data).filter((k) => /^(o2|lambda)_/.test(k)).sort()) {
    const where = o2Label(key, layout);
    if (!where) continue;
    const v = data[key];
    rows.push({ key, label: where, text: key.startsWith('o2') ? `${round(v, 2)} V` : `lambda ${round(v, 3)}`, group: 'Oxygen sensors' });
  }
  return rows.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));
}

// Standard OBD-II codes (modes 03, 07, 0A) as one list: each code once, with
// every kind it was reported as and the unit that reported it. Codes the
// engine's own fault memory already lists are left out (shown there).
function obdCodes(report) {
  const e = report && report.engine;
  if (!e) return [];
  const roles = new Map((report.ecus || []).map((x) => [x.id, x.role]));
  const inMemory = (code) => ((e.memory && e.memory.faults) || []).some((f) => f.sae && f.sae.startsWith(code));
  const out = new Map();
  for (const [kind, list] of [['stored', e.stored], ['permanent', e.permanent], ['pending', e.pending]]) {
    for (const g of list || []) {
      if (inMemory(g.code)) continue;
      if (!out.has(g.code)) {
        const fam = codeFamily(g.code);
        out.set(g.code, {
          code: g.code,
          kinds: [],
          unit: roles.get(g.ecu) || (g.ecu ? `Unit ${g.ecu}` : 'Engine'),
          description: describe({ sae: g.code }),
          family: fam ? `${fam.group || fam.system}${fam.generic ? '' : ', meaning set by the car maker'}` : null,
        });
      }
      const row = out.get(g.code);
      if (!row.kinds.includes(kind)) row.kinds.push(kind);
    }
  }
  return [...out.values()];
}

module.exports = { dataRows, obdCodes, FIELDS, GROUPS };
