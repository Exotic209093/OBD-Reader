const $ = (id) => document.getElementById(id);

const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c !== null && c !== undefined && c !== false) node.append(c);
  }
  return node;
};

// replaceChildren() turns null into the text "null"; this skips empty children.
const fill = (node, ...kids) => node.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));

// Inline SVG from a trusted constant in this file (never from car or user data).
const svg = (markup) => {
  const tpl = document.createElement('template');
  tpl.innerHTML = markup.trim();
  return tpl.content.firstChild;
};

let currentReport = null;
let currentView = 'dash';
let knownCar = null; // key of the car last scanned, opened or connected to
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// Hooks for the views in their own files (drives.js, checks.js, buying.js).
const onView = {}; // view name -> run when it opens
const onReport = []; // run with every report shown
const onUnits = []; // run when mph / km/h changes

// ---------- shared ----------

function setStatus(id, text, isError = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', isError);
}

const cleanError = (err) => err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

// Speeds and distances arrive in km/h and km; these show them in the chosen units.
let units = 'km';
const KM_PER_MILE = 1.609344;
const toUnit = (km) => (units === 'mph' ? km / KM_PER_MILE : km);
const speedText = (kmh) => `${Math.round(toUnit(kmh))} ${units === 'mph' ? 'mph' : 'km/h'}`;
const distText = (km, dp = 0) => `${toUnit(km).toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp })} ${units === 'mph' ? 'miles' : 'km'}`;
const economyText = (km, litres) => (units === 'mph' ? `${Math.round(toUnit(km) / (litres / 4.54609))} mpg` : `${((litres / km) * 100).toFixed(1)} l/100 km`);
const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

let portKey = '';

// Re-reads ports; keeps the user's choice unless the cable has just appeared.
async function loadPorts() {
  const ports = await window.obd.listPorts();
  const key = ports.map((p) => p.path).join(',');
  if (key === portKey) return;
  portKey = key;
  const select = $('port');
  const previous = ports.find((p) => p.path === select.value);
  const adapter = ports.find((p) => p.likelyAdapter);
  const options = ports.map((p) => el('option', { value: p.path, ...(p.likelyAdapter ? { 'data-adapter': '' } : {}) }, p.label));
  if (!adapter) options.unshift(el('option', { value: '' }, 'USB cable not found. Plug it in'));
  fill(select, ...options);
  if (adapter && !(previous && previous.likelyAdapter)) select.value = adapter.path;
  else select.value = previous ? previous.path : '';
}

function checkPortChoice() {
  const opt = $('port').selectedOptions[0];
  if (opt && opt.value && !opt.hasAttribute('data-adapter') && /Bluetooth/.test(opt.textContent)) {
    setStatus('status', `${opt.value} is a Bluetooth link, not your OBD cable. Pick the USB cable port.`, true);
    return false;
  }
  return true;
}

function showView(name) {
  currentView = name;
  for (const t of document.querySelectorAll('.tab')) {
    t.classList.toggle('active', t.dataset.view === name);
    t.setAttribute('aria-selected', String(t.dataset.view === name));
  }
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== `view-${name}`;
  if (name === 'history') renderHistory();
  if (onView[name]) onView[name]();
  // Only the Features tab can write to the car; say so in the header.
  const writing = name === 'features';
  const tag = $('mode-tag');
  tag.textContent = writing ? 'Can write to car' : name === 'dev' ? 'Developer tools, read-only' : 'Read-only';
  tag.classList.toggle('write', writing);
  tag.title = writing
    ? 'This tab can change settings in the car, but only after you review the changes and confirm. Every change is backed up first.'
    : name === 'dev'
      ? 'Developer tools only read from the car. Nothing here writes.'
      : 'Scans never change anything. Codes are only cleared when you press Clear codes and confirm.';
  if (writing) loadPlatforms();
  if (name === 'dev') loadSaved();
}

// ---------- the instrument cluster ----------

// Simplified ISO 2575 tell-tale symbols, drawn in currentColor.
const ICONS = {
  engine: '<svg viewBox="0 0 40 32" aria-hidden="true"><path fill="currentColor" d="M9 12h4V9h-3V6h13v3h-3v3h6l3 3h2v-3h3v13h-3v-3h-2v3l-4 4H14l-3-3H8v3H5V15h3v-3z"/></svg>',
  battery: '<svg viewBox="0 0 40 32" aria-hidden="true"><path fill="currentColor" d="M9 8h4V5h4v3h6V5h4v3h4a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z"/><path class="cut" fill="none" stroke-width="2.4" d="M11.5 16.5h6M14.5 13.5v6M22.5 16.5h6"/></svg>',
  abs: '<svg viewBox="0 0 40 32" aria-hidden="true"><circle cx="20" cy="16" r="10" fill="none" stroke="currentColor" stroke-width="2.4"/><text x="20" y="19.6" text-anchor="middle" font-family="Bahnschrift, Arial, sans-serif" font-weight="700" font-size="9.5" fill="currentColor">ABS</text><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-dasharray="3 2.4" d="M7.5 6.5a14 14 0 0 0 0 19M32.5 6.5a14 14 0 0 1 0 19"/></svg>',
  airbag: '<svg viewBox="0 0 40 32" aria-hidden="true"><circle cx="13" cy="6.5" r="3.6" fill="currentColor"/><path fill="currentColor" d="M10.5 11.5c-2.2 0-3.5 1.6-3.5 3.8V23h8.2l3.3 6.5h4.4l-4-8.8h-5.2v-4.6h4.2l-2.6-4.6z"/><circle cx="27.5" cy="14" r="6.8" fill="currentColor"/></svg>',
  gearbox: '<svg viewBox="0 0 40 32" aria-hidden="true"><circle cx="20" cy="16" r="11.5" fill="none" stroke="currentColor" stroke-width="4" stroke-dasharray="4.1 4.9"/><circle cx="20" cy="16" r="8.4" fill="none" stroke="currentColor" stroke-width="2.6"/><path fill="currentColor" d="M18.6 9.8h2.8l-.4 7.8h-2zM20 19.2a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2z"/></svg>',
  coolant: '<svg viewBox="0 0 40 32" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" d="M18 4v13"/><circle cx="18" cy="19" r="3.8" fill="currentColor"/><path fill="none" stroke="currentColor" stroke-width="2" d="M21 7h5M21 11h5M21 15h4"/><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M5 26.5c2.6-1.8 4.6 1.8 7.2 0s4.6 1.8 7.2 0 4.6 1.8 7.2 0 4.6 1.8 7.2 0"/></svg>',
  ready: '<svg viewBox="0 0 40 32" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="M8 8l2.2 2.2L14 6.5M8 16.5l2.2 2.2L14 15M8 25l2.2 2.2L14 23.5"/><path fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" d="M18 8.5h14M18 17h14M18 25.5h10"/></svg>',
};

// Lamps left to right. tone: the colour a real cluster uses when it's lit.
const LAMPS = [
  { key: 'engine', name: 'Engine', tone: 'amber' },
  { key: 'battery', name: 'Battery', tone: 'red' },
  { key: 'coolant', name: 'Coolant', tone: 'red' },
  { key: 'gearbox', name: 'Gearbox', tone: 'amber' },
  { key: 'abs', name: 'ABS', tone: 'amber' },
  { key: 'airbag', name: 'Airbags', tone: 'red' },
  { key: 'ready', name: 'Self-tests', tone: 'amber' },
];

function buildLamps() {
  fill($('lamps'),
    ...LAMPS.map((l) =>
      el('div', { class: 'lamp', role: 'listitem', id: `lamp-${l.key}`, 'data-tone': l.tone }, el('span', { class: 'glyph' }, svg(ICONS[l.key])), el('span', { class: 'name' }, l.name), el('span', { class: 'said' }, '')),
    ),
  );
}

const ABS_RE = /ABS|ESP|ESC|EBCM|brake/i;
const AIRBAG_RE = /airbag|SRS|SDM|RCM/i;
const GEARBOX_RE = /transmission|gearbox|TCM|^02 /i;
const COOLANT_CODES = /^P(011[5-9]|0125|0128|0217)/;

const engineCodes = (e) => [...(e.stored || []), ...(e.permanent || [])];

// Which modules of a report belong to a lamp.
function modulesFor(report, re) {
  return (report.modules || []).filter((m) => re.test(m.name));
}

// Module-based lamp: lit if any matching module holds faults, dim if they
// answered clean, "not read" if none was reachable.
function moduleLamp(report, re, tone) {
  if (report.coverage === 'engine') return { state: 'unread', said: 'not read' };
  const mods = modulesFor(report, re);
  const answered = mods.filter((m) => m.responded && !m.error);
  const faults = answered.reduce((n, m) => n + m.faults.length, 0);
  if (faults) return { state: tone, said: plural(faults, 'fault') };
  if (answered.length) return { state: 'off', said: 'OK' };
  return { state: 'unread', said: mods.length ? 'no answer' : 'not read' };
}

// The lamp states for a report: { key: { state: off|red|amber|half|unread, said } }.
function lampStates(r) {
  const e = r.engine;
  const out = {};
  const memFaults = e.memory.faults.length;
  const confirmed = engineCodes(e).length + memFaults;
  const pending = (e.pending || []).length;
  if ((e.monitor && e.monitor.mil) || confirmed) out.engine = { state: 'amber', said: e.monitor && e.monitor.mil ? 'light on' : plural(confirmed, 'fault') };
  else if (pending) out.engine = { state: 'half', said: 'pending' };
  else out.engine = { state: 'off', said: 'OK' };

  const v = r.voltage;
  const running = e.rpm > 0;
  if (typeof v !== 'number') out.battery = { state: 'unread', said: 'not read' };
  else if (v < (running ? 13.2 : 12.2)) out.battery = { state: 'red', said: running ? 'not charging' : 'low' };
  else out.battery = { state: 'off', said: 'OK' };

  const allCodes = [...engineCodes(e), ...(e.pending || [])].map((g) => g.code).concat(e.memory.faults.map((f) => (f.sae || '').split(' ')[0]));
  if (typeof e.coolantC === 'number' && e.coolantC >= 115) out.coolant = { state: 'red', said: 'too hot' };
  else if (allCodes.some((c) => COOLANT_CODES.test(c))) out.coolant = { state: 'amber', said: 'sensor fault' };
  else if (typeof e.coolantC === 'number') out.coolant = { state: 'off', said: 'OK' };
  else out.coolant = { state: 'unread', said: 'not read' };

  // Gearbox: its own module on CAN cars; on other protocols, gearbox codes
  // reported over standard OBD (P07xx-P09xx) or a gearbox unit answering.
  const gearCodes = allCodes.filter((c) => /^P0[789]/.test(c)).length;
  if (r.coverage === 'engine') {
    const gearUnit = (r.ecus || []).some((x) => x.role === 'Gearbox');
    out.gearbox = gearCodes ? { state: 'amber', said: plural(gearCodes, 'fault') } : gearUnit ? { state: 'off', said: 'OK' } : { state: 'unread', said: 'not read' };
  } else {
    out.gearbox = moduleLamp(r, GEARBOX_RE, 'amber');
    if (gearCodes && out.gearbox.state !== 'amber') out.gearbox = { state: 'amber', said: plural(gearCodes, 'fault') };
  }
  out.abs = moduleLamp(r, ABS_RE, 'amber');
  out.airbag = moduleLamp(r, AIRBAG_RE, 'red');

  const ready = e.monitor && e.monitor.readiness;
  if (!ready || !ready.length) out.ready = { state: 'unread', said: 'not reported' };
  else {
    const waiting = ready.filter((m) => !m.complete).length;
    out.ready = waiting ? { state: 'half', said: `${waiting} not done` } : { state: 'off', said: 'all done' };
  }
  return out;
}

const LAMP_WORDS = { off: 'fine', red: 'warning', amber: 'warning', half: 'pending', unread: 'not read' };

function setLamp(key, { state, said }) {
  const lamp = $(`lamp-${key}`);
  lamp.className = `lamp ${state}`;
  lamp.querySelector('.said').textContent = said;
  lamp.setAttribute('aria-label', `${lamp.querySelector('.name').textContent}: ${said || LAMP_WORDS[state]}`);
}

// Bulb check: every lamp lights while the scan runs, like turning the key.
function bulbCheck(on) {
  $('lamps').classList.toggle('checking', on);
  if (on) for (const l of LAMPS) setLamp(l.key, { state: 'off', said: '' });
}

// Lamps settle left to right into their results (at once with reduced motion).
let settleTimers = [];
function settleLamps(states) {
  settleTimers.forEach(clearTimeout);
  settleTimers = [];
  $('lamps').classList.remove('checking');
  LAMPS.forEach((l, i) => {
    const apply = () => setLamp(l.key, states[l.key] || { state: 'unread', said: '' });
    if (reducedMotion.matches) apply();
    else settleTimers.push(setTimeout(apply, 90 * i));
  });
}

// ---------- status strip ----------

function setConn(state, text) {
  $('conn-pill').className = `pill ${state}`;
  $('conn-pill').textContent = text;
}

function facts(list) {
  return list.filter(Boolean).map((f) => (typeof f === 'string' ? el('li', {}, f) : el('li', { class: f.tone || '' }, f.text)));
}

function renderStrip(r) {
  const e = r.engine;
  $('car-name').textContent = r.carName || (r.make && r.make.name) || 'This car';
  $('car-rename').hidden = !r.carKey && !r.vin;
  $('car-rename-form').hidden = true;
  fill($('car-facts'),
    ...facts([r.make && r.make.name, r.vin ? `VIN ${r.vin}` : 'No VIN reported', r.protocol && `Protocol ${r.protocol.name}`, r.coverage === 'engine' ? 'Engine and emissions only' : null]),
  );
  const stored = new Set(engineCodes(e).map((g) => g.code)).size + e.memory.faults.length;
  const pending = new Set((e.pending || []).map((g) => g.code)).size;
  const ready = (e.monitor && e.monitor.readiness) || [];
  const done = ready.filter((m) => m.complete).length;
  const mil = e.monitor ? e.monitor.mil : null;
  fill($('code-facts'),
    ...facts([
      mil === null ? 'Engine light not reported' : { text: `Engine light ${mil ? 'on' : 'off'}`, tone: mil ? 'bad' : '' },
      { text: `Stored engine codes ${stored}`, tone: stored ? 'warn' : '' },
      { text: `Pending ${pending}`, tone: pending ? 'warn' : '' },
      ready.length ? { text: `Self-tests ${done} of ${ready.length} done`, tone: done < ready.length ? 'warn' : '' } : null,
    ]),
  );
  const adapter = r.adapterName ? `${r.adapterName} on ${r.adapter}` : r.adapter;
  $('conn-line').textContent = adapter;
  $('foot-adapter').textContent = adapter;
  $('foot-protocol').textContent = r.protocol ? r.protocol.name : 'Not read';
  const t = new Date(r.finishedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  setConn('ok', r.fromHistory ? `Saved scan, ${new Date(r.finishedAt).toLocaleDateString('en-GB')}` : `Scanned ${t}`);

  // Fault count beside "Fault codes" in the sidebar.
  const total = stored + pending + r.modules.reduce((n, m) => n + m.faults.length, 0);
  const count = $('nav-faults');
  count.hidden = !total;
  count.textContent = String(total);
  count.classList.toggle('bad', Boolean(r.advice && r.advice.overall === 'stop'));
}

// ---------- dashboard ----------

const TILE_ICONS = {
  battery: '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="5.5" width="15" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5.5 5.5v-2h2v2M12.5 5.5v-2h2v2M5 11h3M6.5 9.5v3M12 11h3" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  coolant: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M9 2.5v8.2a3 3 0 1 0 2 0V2.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M13 5h3M13 8h2.5M2.5 17.5c1.5-1 3 1 4.5 0s3 1 4.5 0 3 1 4.5 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  iat: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 7h9a2.5 2.5 0 1 0-2.5-2.5M2.5 11h12.5a2.5 2.5 0 1 1-2.5 2.5M2.5 15h6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  fuel: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 17.5v-13a1.5 1.5 0 0 1 1.5-1.5h6a1.5 1.5 0 0 1 1.5 1.5v13M2.5 17.5h11M5.5 6h5v3.5h-5zM12.5 8h1.8a1.2 1.2 0 0 1 1.2 1.2v4.6a1.2 1.2 0 0 0 2.4 0V7l-2.4-2.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>',
};

// What the dashboard shows: the scan's snapshot, overwritten by live readings
// while live data runs.
const dash = { values: {}, live: false };

function batteryNote(v, running) {
  if (running) return v >= 13.2 ? ['Charging', ''] : ['Not charging', 'bad'];
  if (v >= 12.6) return ['Healthy, resting', ''];
  if (v >= 12.4) return ['OK, resting', ''];
  if (v >= 12.2) return ['Low, charge it', 'warn'];
  return ['Flat or failing', 'bad'];
}

function coolantNote(c) {
  if (c < 70) return ['Warming up', ''];
  if (c <= 105) return ['Normal', ''];
  if (c < 115) return ['Hot', 'warn'];
  return ['Overheating', 'bad'];
}

const FUEL_NOTES = [
  [/^Closed loop \(sensor/, 'Oxygen sensor fault'],
  [/^Closed loop/, 'Using oxygen sensor feedback'],
  [/warming/, 'Not using the oxygen sensors yet'],
  [/load or decel/, 'Ignoring the oxygen sensors for now'],
  [/fault/, 'A fault stops the oxygen sensor feedback'],
  [/^Engine off/, 'Engine not running'],
];

function tile(key, label, value, unit, note, tone = '', extra = null, textValue = false) {
  return el(
    'div',
    { class: `tile ${tone}` },
    el('div', { class: 'k' }, svg(TILE_ICONS[key]), label),
    el('div', { class: 'row' }, el('div', {}, el('div', { class: `v ${textValue ? 'text' : ''}`, title: textValue ? value : '' }, value, unit ? el('small', {}, unit) : null), el('div', { class: 'hint' }, note)), extra),
  );
}

// Coolant range bar: 40-120 °C, cold / normal / hot / overheating.
function coolantRange(c) {
  const mark = el('span', { class: 'mark' });
  mark.style.left = `${Math.min(100, Math.max(0, ((c - 40) / 80) * 100))}%`;
  return el('div', { class: 'range', 'aria-hidden': 'true' }, el('div', { class: 'bar' }, mark), el('div', { class: 'scale' }, el('span', {}, '40'), el('span', {}, '70-105 °C'), el('span', {}, '120')));
}

function renderTiles() {
  const v = dash.values;
  const running = v.rpm > 0;
  const has = (x) => typeof x === 'number';
  const out = [];
  if (has(v.voltage)) {
    const [note, tone] = batteryNote(v.voltage, running);
    out.push(tile('battery', 'Battery', v.voltage.toFixed(1), 'V', note, tone));
  } else out.push(tile('battery', 'Battery', '–', '', 'Not read'));
  if (has(v.coolant)) {
    const [note, tone] = coolantNote(v.coolant);
    out.push(tile('coolant', 'Coolant', String(Math.round(v.coolant)), '°C', note, tone, coolantRange(v.coolant)));
  } else out.push(tile('coolant', 'Coolant', '–', '', 'Not reported'));
  if (has(v.iat)) out.push(tile('iat', 'Intake air', String(Math.round(v.iat)), '°C', v.iat > 60 ? 'Hot, heat soak' : has(v.ambient) ? `Outside ${Math.round(v.ambient)} °C` : 'Normal', v.iat > 60 ? 'warn' : ''));
  else out.push(tile('iat', 'Intake air', '–', '', 'Not reported'));
  if (v.fuelSystem) {
    const fs = String(v.fuelSystem);
    const note = (FUEL_NOTES.find(([re]) => re.test(fs)) || [null, ''])[1];
    out.push(tile('fuel', 'Fuel system', fs.replace(/ \(.*\)$/, ''), '', note, /fault/.test(fs) ? 'warn' : '', null, true));
  } else out.push(tile('fuel', 'Fuel system', '–', '', 'Not reported'));
  fill($('tiles'), ...out);
}

// ---------- dial gauges ----------

// 240° sweep, open at the bottom: 150° (lower left) clockwise to 30°.
const DIAL = { cx: 120, cy: 116, r: 96, from: 150, sweep: 240 };
const polar = (r, deg) => [DIAL.cx + r * Math.cos((deg * Math.PI) / 180), DIAL.cy + r * Math.sin((deg * Math.PI) / 180)];
const arcPath = (r, a0, a1) => {
  const [x0, y0] = polar(r, a0);
  const [x1, y1] = polar(r, a1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};

const DIALS = [
  { key: 'rpm', label: 'Engine speed', unit: 'rpm', max: 8000, minor: 500, major: 1000, label1k: true, red: 6500, fmt: (v) => Math.round(v).toLocaleString('en-GB'), idle: (v) => (v > 0 ? null : 'engine off') },
  { key: 'speed', label: 'Road speed', unit: 'km/h', max: 240, minor: 10, major: 40, conv: (v) => toUnit(v), fmt: (v) => String(Math.round(v)), idle: (v) => (v > 0 ? null : 'stopped') },
  { key: 'load', label: 'Engine load', unit: '%', max: 100, minor: 5, major: 25, fmt: (v) => String(Math.round(v)), idle: () => null },
];

const NS = 'http://www.w3.org/2000/svg';
const sv = (tag, attrs = {}, text) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined) n.textContent = text;
  return n;
};

// One dial; returns set(value) to move it.
function buildDial(d) {
  const { from, sweep, r } = DIAL;
  const at = (v) => from + (Math.min(Math.max(v, 0), d.max) / d.max) * sweep;
  const s = sv('svg', { viewBox: '0 0 240 180', role: 'img', 'aria-label': `${d.label} dial` });
  s.append(sv('path', { class: 'track', d: arcPath(r, from, from + sweep), 'stroke-width': 10 }));
  if (d.red) s.append(sv('path', { class: 'zone', d: arcPath(r + 9, at(d.red), from + sweep), stroke: 'var(--red)', 'stroke-width': 3 }));
  for (let v = 0; v <= d.max; v += d.minor) {
    const major = v % d.major === 0;
    const hot = d.red && v >= d.red;
    const [x0, y0] = polar(r - 12, at(v));
    const [x1, y1] = polar(r - (major ? 22 : 17), at(v));
    s.append(sv('line', { class: `tick ${major ? 'major' : ''} ${hot ? 'hot' : ''}`, x1: x0, y1: y0, x2: x1, y2: y1 }));
    if (major) {
      const [tx, ty] = polar(r - 34, at(v));
      s.append(sv('text', { class: `num ${hot ? 'hot' : ''}`, x: tx, y: ty }, d.label1k ? String(v / 1000) : String(v)));
    }
  }
  const arc = sv('path', { class: 'arc', d: arcPath(r, from, from + sweep), 'stroke-width': 10, pathLength: 100, 'stroke-dasharray': '100 100', 'stroke-dashoffset': 100 });
  s.append(arc);
  const value = sv('text', { class: 'value', x: DIAL.cx, y: DIAL.cy + 10 }, '–');
  const unit = sv('text', { class: 'unit', x: DIAL.cx, y: DIAL.cy + 32 }, d.unit);
  if (d.label1k) s.append(sv('text', { class: 'note', x: DIAL.cx, y: DIAL.cy - 40 }, '×1000'));
  const note = sv('text', { class: 'note', x: DIAL.cx, y: DIAL.cy + 54 }, '');
  s.append(value, unit, note);
  const fig = el('figure', { class: 'dial idle' }, s, el('figcaption', {}, d.label));
  const set = (v) => {
    const has = typeof v === 'number';
    if (has && d.conv) v = d.conv(v);
    fig.classList.toggle('idle', !has || !(v > 0));
    arc.setAttribute('stroke-dashoffset', has ? String(100 - (Math.min(Math.max(v, 0), d.max) / d.max) * 100) : '100');
    if (has && d.red) arc.style.stroke = v >= d.red ? 'var(--red)' : '';
    value.textContent = has ? d.fmt(v) : '–';
    note.textContent = has ? d.idle(v) || '' : 'not reported';
    s.setAttribute('aria-label', `${d.label}: ${has ? `${d.fmt(v)} ${d.unit}` : 'not reported'}`);
  };
  return { fig, set };
}

const dialSets = { dash: {}, live: {} };

function buildDials() {
  for (const [where, box] of [['dash', 'dials'], ['live', 'live-dials']]) {
    const figs = DIALS.map((d) => {
      const { fig, set } = buildDial(d);
      dialSets[where][d.key] = set;
      return fig;
    });
    fill($(box), ...figs);
  }
}

// Miles or kilometres everywhere on the page: dials, gauges and texts.
function applyUnits(u) {
  units = u;
  $('units').value = u;
  Object.assign(DIALS.find((d) => d.key === 'speed'), u === 'mph' ? { unit: 'mph', max: 160, minor: 10, major: 20 } : { unit: 'km/h', max: 240, minor: 10, major: 40 });
  GAUGES.find((g) => g.key === 'speed').unit = u === 'mph' ? 'mph' : 'km/h';
  buildDials();
  setDials('dash', dash.values);
  setDials('live', liveState.samples.length ? liveState.samples.at(-1).values : {});
  buildGauges(); // the next reading fills them in again
  for (const fn of onUnits) fn();
}

async function changeUnits() {
  try {
    applyUnits((await window.obd.setSetting('units', $('units').value)).units);
    // The main process writes some of a report's text; fetch it again.
    if (currentReport && currentReport.id) showReport(await window.obd.historyLoad(currentReport.id), currentReport.fromHistory);
  } catch (err) {
    setStatus('live-status', cleanError(err), true);
  }
}

function setDials(where, values) {
  for (const d of DIALS) dialSets[where][d.key](values[d.key]);
}

function renderDashTests(r) {
  const ready = (r.engine.monitor && r.engine.monitor.readiness) || [];
  fill($('dash-tests'),
    ...(ready.length
      ? ready.map((m) => el('li', { class: m.complete ? 'done' : 'waiting' }, m.name, el('span', { class: 'state' }, m.complete ? 'done' : 'not finished')))
      : [el('li', { class: 'muted' }, 'This car did not report its self-tests.')]),
  );
  $('dash-clear').hidden = !clearTargets(r).length;
  $('dash-freeze').hidden = !r.engine.freezeFrame;
  $('dash-pdf').hidden = false;
}

function renderDash(r) {
  const e = r.engine;
  dash.values = { ...(e.data || {}), voltage: r.voltage, coolant: e.coolantC ?? (e.data || {}).coolant, rpm: e.rpm ?? (e.data || {}).rpm };
  renderTiles();
  setDials('dash', dash.values);
  const a = r.advice;
  $('verdict').textContent = a ? a.verdict : 'Scan finished.';
  $('verdict').className = `verdict ${a ? a.overall : ''}`;
  $('dash-faults').hidden = !a || !a.items.length;
  $('dash-faults').textContent = a && a.items.length ? `See what to do (${plural(a.items.length, 'item')})` : '';
  renderDashTests(r);
  settleLamps(lampStates(r));
}

function renderCluster(r) {
  renderStrip(r);
  renderDash(r);
}

// ---------- fault code lookup ----------

async function runLookup(ev) {
  ev.preventDefault();
  const box = $('lookup-result');
  const q = $('lookup').value.trim();
  if (!q) return (box.hidden = true);
  const res = await window.obd.lookupCode(q);
  box.hidden = false;
  if (!res.valid) {
    return fill(box, el('p', {}, 'Type a code like P0130, C0035, B1000 or U0100, or a 5-digit VAG number like 16684.'));
  }
  const fam = res.family;
  const famText = fam ? `${fam.group || fam.system}. ${fam.generic ? 'Standard code: means the same on every car.' : 'Set by the car maker: the meaning depends on the make.'}` : null;
  if (!res.found) {
    return fill(box, el('div', { class: 'head' }, el('span', { class: 'code' }, res.query)), el('h3', {}, 'Not in this app\'s list yet'), famText ? el('p', { class: 'sub' }, famText) : null);
  }
  fill(box,
    el('div', { class: 'head' }, el('span', { class: 'code' }, res.sae || res.query), el('span', { class: `badge ${res.severity}` }, SEVERITY[res.severity].label)),
    el('h3', {}, res.title),
    res.what ? el('p', {}, res.what) : null,
    res.fixes.length ? el('ul', {}, res.fixes.map((f) => el('li', {}, f))) : null,
    res.cost ? el('p', { class: 'sub' }, `Rough cost: ${res.cost}`) : null,
    famText ? el('p', { class: 'sub' }, famText) : null,
  );
}


// ---------- car names ----------

function openRename(form, input, current) {
  form.hidden = false;
  input.value = current || '';
  input.focus();
  input.select();
}

async function saveCarName(car, name) {
  await window.obd.nameCar(car, name);
  if (currentReport && (currentReport.carKey || currentReport.vin) === car) {
    currentReport = await window.obd.historyLoad(currentReport.id);
    renderCluster(currentReport);
  }
  if (currentView === 'history') renderHistory();
}

// ---------- scan report ----------

const SEVERITY = {
  stop: { label: 'Stop' },
  caution: { label: 'Fix soon' },
  info: { label: 'Note' },
  ok: { label: 'All good' },
};

function chips(flags) {
  return flags.map((f) => {
    const tone = f === 'failing now' ? 'now' : f === 'pending' ? 'pending' : '';
    return el('span', { class: `chip ${tone}` }, f);
  });
}

function codeCell(f) {
  return el('td', {}, el('div', { class: 'code' }, f.number || f.sae), f.number && f.sae ? el('div', { class: 'sub' }, f.sae) : null);
}

function faultTable(faults, withWhen) {
  const head = el('tr', {}, el('th', {}, 'Code'), el('th', {}, 'Meaning'), el('th', {}, 'Status'), withWhen ? el('th', {}, 'When') : null);
  const rows = faults.map((f) =>
    el(
      'tr',
      {},
      codeCell(f),
      el('td', {}, f.description || el('span', { class: 'sub' }, `Not in this app's list yet (raw ${f.hex})`)),
      el('td', {}, chips(f.flags)),
      withWhen ? el('td', {}, f.time || '–', f.mileageKm ? el('div', { class: 'sub' }, distText(f.mileageKm)) : null) : null,
    ),
  );
  return el('table', {}, el('thead', {}, head), el('tbody', {}, rows));
}

function renderAdvice(advice) {
  const box = $('advice');
  if (!advice || !advice.items.length) {
    return fill(box, el('li', { class: 'advice-none' }, 'Nothing to do. No faults found in what this scan could read.'));
  }
  fill(box,
    ...advice.items.map((a) => {
      const where = [a.code, a.module].filter(Boolean).join(', ');
      return el(
        'li',
        { class: a.severity },
        el(
          'details',
          a.severity !== 'info' ? { open: '' } : {},
          el(
            'summary',
            {},
            el('div', { class: 'head' }, el('span', { class: 'title' }, a.title), el('span', { class: `badge ${a.severity}` }, SEVERITY[a.severity].label), a.active ? el('span', { class: 'chip now' }, 'happening now') : null),
            where ? el('div', { class: 'where' }, where) : null,
          ),
          el(
            'div',
            { class: 'more' },
            a.what ? el('p', { class: 'what' }, a.what) : null,
            a.fixes && a.fixes.length ? el('ul', { class: 'fixes' }, a.fixes.map((f) => el('li', {}, f))) : null,
            a.cost ? el('p', { class: 'cost' }, `Rough cost: ${a.cost}`) : null,
            a.kind === 'misfire' ? repairForm() : null,
          ),
        ),
      );
    }),
  );
}

// "I've fixed it": notes the repair for this car so the misfire advice reads
// the slowly-falling 10-drive average in that light.
function repairForm() {
  if (!currentReport || !currentReport.id) return null;
  const note = el('input', { type: 'text', class: 'repair-note', placeholder: 'What was done, for example new coils and plugs', maxlength: '200', 'aria-label': 'What was repaired' });
  const button = el('button', { class: 'ghost small' }, 'Mark as repaired today');
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      showReport(await window.obd.markRepaired(currentReport.id, note.value.trim()), currentReport.fromHistory);
      setStatus('status', 'Repair noted. Scan again after a few drives to check the misfire has gone.');
    } catch (err) {
      setStatus('status', cleanError(err), true);
      button.disabled = false;
    }
  });
  return el('div', { class: 'repair no-print' }, note, button);
}

function renderComparison(c) {
  $('comparison-sect').hidden = !c;
  if (!c) return fill($('comparison'), );
  const list = (title, items, tone) =>
    el('div', { class: `cmp ${tone}` }, el('h3', {}, title), items.length ? el('ul', {}, items.map((i) => el('li', {}, i.label, el('span', { class: 'sub' }, `, ${i.module}`)))) : el('p', { class: 'sub' }, 'None'));
  const mf = c.misfires.filter((m) => m.before !== null && m.before !== m.now);
  fill($('comparison'),
    el('p', { class: 'sub' }, `Compared with the scan of ${when(c.previousAt)}.`),
    el('div', { class: 'cmp-grid' }, list('New', c.added, 'bad'), list('Gone', c.gone, 'ok'), list('Still there', c.still, '')),
    mf.length ? el('p', { class: 'sub' }, `Misfire averages: ${mf.map((m) => `cylinder ${m.cylinder} ${m.before} → ${m.now}`).join(', ')}`) : null,
  );
}

function renderCoverage(r) {
  const box = $('coverage');
  if (r.coverage !== 'engine') return fill(box, );
  const tool = r.make && r.make.name ? r.make.tool : null;
  fill(box,
    el(
      'div',
      { class: 'coverage' },
      el('strong', {}, 'Engine and emissions only on this car'),
      el('p', {}, `This car talks ${r.protocol.name}, which only lets a standard cable reach the engine and emissions systems${(r.ecus || []).some((x) => x.role === 'Gearbox') ? ' (and here the gearbox)' : ''}. ABS, airbags and the other modules need ${tool || 'a diagnostic tool made for this make'}.`),
    ),
  );
}

const STATUS_WORD = { stored: 'stored', pending: 'pending', permanent: 'permanent' };

function renderEngine(r) {
  const e = r.engine;
  const box = $('engine-faults');
  const parts = [];
  if (e.memory.faults.length) parts.push(el('div', { class: 'faults-group' }, el('h3', {}, `${e.memory.name} fault memory`), faultTable(e.memory.faults, true)));
  else if (e.memory.error) parts.push(el('p', { class: 'sub' }, `Could not read the engine's own fault memory (${e.memory.error}).`));
  const obd = (r.view && r.view.obdCodes) || [];
  if (obd.length) {
    parts.push(
      el(
        'div',
        { class: 'faults-group' },
        el('h3', {}, e.memory.obdOnly ? 'Engine codes (standard OBD-II)' : 'Standard OBD-II codes'),
        el(
          'table',
          {},
          el('thead', {}, el('tr', {}, el('th', {}, 'Code'), el('th', {}, 'Meaning'), el('th', {}, 'Status'), el('th', {}, 'Reported by'))),
          el('tbody', {}, obd.map((c) => el('tr', {}, el('td', {}, el('div', { class: 'code' }, c.code)), el('td', {}, c.description || el('span', { class: 'sub' }, c.family || 'Not in this app\'s list yet')), el('td', {}, c.kinds.map((k) => el('span', { class: `chip ${k === 'pending' ? 'pending' : ''}` }, STATUS_WORD[k]))), el('td', { class: 'sub' }, c.unit)))),
        ),
      ),
    );
  }
  if (!parts.length) parts.push(el('p', { class: 'none' }, 'No fault codes stored in the engine.'));
  if (e.freezeFrame) parts.push(freezeFrame(e.freezeFrame));
  fill(box, ...parts);

  renderEngineData(r);
  renderMisfires(e);
  renderReadiness(e.monitor);
}

function renderEngineData(r) {
  const rows = (r.view && r.view.dataRows) || [];
  const box = $('engine-data');
  if (!rows.length) return fill(box, el('p', { class: 'sub' }, 'This car did not report any values.'));
  const groups = [...new Set(rows.map((x) => x.group))];
  fill(box,
    el('p', { class: 'sub' }, r.engine.rpm > 0 ? 'Values at the moment of the scan, engine running.' : 'Values at the moment of the scan, engine off. Start the engine and use the Live tab to watch them move.'),
    el(
      'div',
      { class: 'data-groups' },
      groups.map((g) => el('div', {}, el('h3', {}, g), el('dl', { class: 'spec' }, rows.filter((x) => x.group === g).flatMap((x) => [el('dt', {}, x.label), el('dd', {}, x.text)])))),
    ),
  );
}

function renderMisfires(e) {
  if (!e.misfires.length) {
    return fill($('misfires'), el('p', { class: 'sub' }, currentReport && currentReport.protocol && !/CAN/.test(currentReport.protocol.name) ? 'Misfire counters are only readable on CAN cars. Misfires still show up as engine codes (P0300 to P0312).' : 'This engine does not report misfire counters.'));
  }
  const max = Math.max(10, ...e.misfires.map((m) => m.recent || 0));
  fill($('misfires'),
    el('div', { class: 'mf head' }, el('span', {}, 'Cylinder'), el('span', {}, 'Average over the last 10 drives'), el('span', { class: 'n' }, 'Avg'), el('span', { class: 'n' }, 'Now')),
    ...e.misfires.map((m) => {
      const n = m.recent || 0;
      const tone = n >= 20 ? 'bad' : n >= 5 ? 'warn' : '';
      const bar = el('div', { class: `fill ${tone}` });
      bar.style.width = `${Math.max(2, (n / max) * 100)}%`;
      const now = m.current === null || m.current === undefined ? '–' : String(m.current);
      return el('div', { class: 'mf' }, `Cylinder ${m.cylinder}`, el('div', { class: 'track' }, bar), el('span', { class: 'n' }, String(n)), el('span', { class: `n now ${m.current >= 5 ? 'bad' : ''}`, title: 'This drive' }, now));
    }),
  );
}

const FREEZE_FIELDS = [
  ['rpm', 'Engine speed', (v) => `${Math.round(v)} rpm`],
  ['speed', 'Road speed', (v) => speedText(v)],
  ['load', 'Engine load', (v) => `${Math.round(v)} %`],
  ['throttle', 'Throttle', (v) => `${Math.round(v)} %`],
  ['map', 'Manifold pressure', (v) => `${v} kPa`],
  ['coolant', 'Coolant', (v) => `${v} °C`],
  ['iat', 'Intake air', (v) => `${v} °C`],
  ['stft', 'Short-term fuel trim', (v) => `${v.toFixed(1)} %`],
  ['ltft', 'Long-term fuel trim', (v) => `${v.toFixed(1)} %`],
];

function freezeFrame(ff) {
  const rows = FREEZE_FIELDS.filter(([k]) => ff.values[k] !== undefined).flatMap(([k, label, fmt]) => [el('dt', {}, label), el('dd', {}, fmt(ff.values[k]))]);
  return el('div', { class: 'freeze' }, el('h3', {}, `Conditions when ${ff.dtc} was stored`), rows.length ? el('dl', { class: 'spec' }, rows) : el('p', { class: 'sub' }, 'The engine kept no values with it.'));
}

function renderReadiness(monitor) {
  const box = $('readiness');
  if (!monitor || !monitor.readiness || !monitor.readiness.length) {
    return fill(box, el('p', { class: 'sub' }, 'This car did not report its self-tests.'));
  }
  const waiting = monitor.readiness.filter((r) => !r.complete).length;
  fill(box,
    el('p', { class: waiting ? 'warn' : 'ok' }, waiting ? `${waiting} of ${monitor.readiness.length} not finished yet. Normal for a while after codes are cleared or the battery is disconnected; they finish with driving.` : 'All finished.'),
    el('ul', {}, monitor.readiness.map((r) => el('li', { class: `chip ${r.complete ? 'done' : 'pending'}` }, `${r.name}: ${r.complete ? 'done' : 'not yet'}`))),
  );
}

function renderModules(r) {
  const box = $('module-list');
  if (r.coverage === 'engine') {
    return fill(box, el('p', { class: 'sub' }, `Not read on this car. ${r.protocol.name} only gives a standard cable the engine and emissions systems.`));
  }
  const make = r.make;
  const note = make && !make.verified ? el('p', { class: 'sub' }, `The module list for ${make.name || 'this car'} hasn't been checked on a real car yet, so "No answer" may only mean a different address. For full coverage use ${make.tool}.`) : null;
  fill(box,
    ...(note ? [note] : []),
    ...r.modules.map((m) => {
      let state;
      if (m.skipped) state = el('span', { class: 'state', title: 'Didn\'t answer in recent scans. Tick "Search every address again" to re-check it.' }, 'Skipped');
      else if (!m.responded) state = el('span', { class: 'state' }, 'No answer');
      else if (m.error) state = el('span', { class: 'state' }, `Could not read (${m.error})`);
      else if (!m.faults.length) state = el('span', { class: 'state ok' }, 'No faults');
      else state = el('span', { class: 'state bad' }, plural(m.faults.length, 'fault'));
      return el('div', { class: 'module' }, el('div', { class: 'grow' }, el('strong', {}, m.name), m.found ? el('span', { class: 'sub' }, ' (found by search)') : null, m.faults.length ? el('div', { class: 'faults' }, faultTable(m.faults, false)) : null), state);
    }),
  );
}

function renderAbout(r) {
  const rows = [];
  const add = (k, v) => v && rows.push(el('dt', {}, k), el('dd', {}, v));
  add('Car', r.carName);
  add('Make', r.make && r.make.name ? r.make.name : 'Not known (no VIN)');
  add('VIN', r.vin || 'Not reported by the car');
  add('Protocol', r.protocol ? r.protocol.name : null);
  add('Answered', (r.ecus || []).map((x) => `${x.role} (${x.id})`).join(', '));
  add('Adapter', r.adapterName ? `${r.adapterName} (${r.adapter})` : r.adapter);
  const info = r.engine.info || {};
  add('Engine software', (info.calibrations || []).map((c) => c.text).join(', '));
  add('Software check numbers', (info.cvns || []).map((c) => c.cvn).join(', '));
  add('Unit names', (info.ecuNames || []).map((c) => c.text).join(', '));
  add('Values supported', r.engine.supported ? plural(r.engine.supported.length, 'value') : null);
  if (r.startedAt && r.finishedAt) add('Scan took', `${Math.round((new Date(r.finishedAt) - new Date(r.startedAt)) / 1000)} seconds`);
  if (r.search) add('Module search', r.search.remembered ? `Used the ${plural(r.search.found, 'module')} found before` : `Found ${plural(r.search.found, 'extra module')}`);
  fill($('summary'), ...rows);
}

function showReport(report, fromHistory = false) {
  currentReport = { ...report, fromHistory };
  knownCar = report.carKey || report.vin || null;
  $('report-title').textContent = `${fromHistory ? 'Saved scan from' : 'Scanned'} ${when(report.finishedAt)}`;
  renderCluster(report);
  renderAdvice(report.advice);
  renderComparison(report.comparison);
  renderCoverage(report);
  renderEngine(report);
  renderModules(report);
  renderAbout(report);
  renderCleared(report.cleared, report.comparison);
  for (const fn of onReport) fn(currentReport);
  for (const part of document.querySelectorAll('.report-part')) part.hidden = false;
  for (const id of ['no-report-faults', 'no-report-tests', 'no-report-info']) $(id).hidden = true;
  for (const id of ['copy', 'save-txt', 'save-pdf']) $(id).hidden = false;
  $('clear-open').hidden = !clearTargets(report).length;
  $('clear-panel').hidden = true;
}

// Everything "Clear all codes" clears: the engine (OBD mode 04, always, as it
// also resets the misfire counters and freeze frame) and every module that was
// read and holds faults.
function clearTargets(report) {
  if (!report || !report.engine) return [];
  const e = report.engine;
  const engineCodes = new Set([...e.stored, ...e.pending].map((g) => g.code)).size || e.memory.faults.length;
  const out = [{ key: 'engine', label: 'Engine', detail: engineCodes ? `${plural(engineCodes, 'code')}${e.misfires.length ? ' and misfire counters' : ''}` : e.misfires.length ? 'misfire counters' : 'no codes stored' }];
  for (const m of report.modules) {
    if (m.faults.length && m.protocol && m.tx) {
      out.push({ key: m.tx, label: m.name, detail: plural(m.faults.length, 'code'), target: { name: m.name, tx: m.tx, rx: m.rx, protocol: m.protocol } });
    }
  }
  return out;
}

function openClearPanel() {
  const items = clearTargets(currentReport);
  fill($('clear-list'), ...items.map((t) => el('div', { class: 'clear-item' }, el('span', { class: 'grow' }, t.label), el('span', { class: 'sub' }, t.detail))));
  $('clear-panel').hidden = false;
  $('clear-run').focus();
}

async function runClear() {
  const port = $('port').value;
  if (!port) return setStatus('status', 'Plug in the USB cable first.', true);
  if (!checkPortChoice()) return;
  const items = clearTargets(currentReport);
  const targets = { engine: true, modules: items.filter((t) => t.target).map((t) => t.target) };
  for (const id of ['scan', 'clear-run', 'clear-open']) $(id).disabled = true;
  try {
    const report = await window.obd.clear(port, targets, { search: $('search').checked });
    if (!report) return setStatus('status', 'Nothing was cleared.');
    if (report.error) return setStatus('status', report.error, true);
    showReport(report);
    const done = report.cleared.results.filter((r) => r.ok).length;
    setStatus('status', `Codes cleared: ${done} of ${report.cleared.results.length}, then rescanned. Anything still listed came back or couldn't be cleared.`);
  } catch (err) {
    setStatus('status', cleanError(err), true);
  } finally {
    for (const id of ['scan', 'clear-run', 'clear-open']) $(id).disabled = false;
  }
}

function renderCleared(cleared, comparison) {
  const box = $('cleared');
  if (!cleared) return fill(box, );
  const mf = comparison ? comparison.misfires.filter((m) => m.before !== null) : [];
  fill(box,
    el(
      'div',
      { class: 'cleared' },
      el('strong', {}, `Codes cleared at ${new Date(cleared.at).toLocaleTimeString('en-GB')}`),
      ...cleared.results.map((r) => el('div', {}, el('span', { class: r.ok ? 'ok' : 'bad' }, r.ok ? '✓ ' : '✗ '), r.name, r.ok ? '' : `: ${r.error}`)),
      mf.length ? el('div', { class: 'sub' }, `Misfire averages before and after: ${mf.map((m) => `cylinder ${m.cylinder} ${m.before} → ${m.now ?? '–'}`).join(', ')}`) : null,
    ),
  );
}

// A failed scan puts the last result back, or says nothing was read.
function scanFailed() {
  bulbCheck(false);
  if (currentReport) return renderCluster(currentReport);
  for (const l of LAMPS) setLamp(l.key, { state: 'unread', said: '' });
  setConn('bad', 'Not connected');
  $('verdict').textContent = 'Nothing read. See the message above.';
}

// Adapter log for the Console view, capped so a long live session stays light.
const LOG_MAX = 5000;
const logLines = [];
let logQueued = false;
function clearLog() {
  logLines.length = 0;
  $('log').textContent = '';
}
function addLog(line) {
  logLines.push(line);
  if (logLines.length > LOG_MAX) logLines.splice(0, logLines.length - LOG_MAX);
  if (logQueued) return;
  logQueued = true;
  requestAnimationFrame(() => {
    logQueued = false;
    $('log').textContent = logLines.join('\n');
  });
}

async function runScan() {
  const port = $('port').value;
  if (!port) return setStatus('status', 'Plug in the USB cable first, then press Scan car.', true);
  if (!checkPortChoice()) return;
  $('scan').disabled = true;
  clearLog();
  $('verdict').textContent = 'Checking every warning light…';
  $('verdict').className = 'verdict';
  setConn('busy', 'Scanning…');
  bulbCheck(true);
  setStatus('status', 'Starting…');
  try {
    const report = await window.obd.scan(port, { search: $('search').checked });
    if (report.error) {
      scanFailed();
      return setStatus('status', report.error, true);
    }
    showReport(report);
    setStatus('status', `Scan finished at ${new Date(report.finishedAt).toLocaleTimeString('en-GB')} and saved to History. Nothing was changed in the car.`);
  } catch (err) {
    scanFailed();
    setStatus('status', cleanError(err), true);
  } finally {
    $('scan').disabled = false;
  }
}

async function exportReport(kind) {
  if (!currentReport) return;
  const { fromHistory, ...report } = currentReport;
  try {
    if (kind === 'copy') {
      await window.obd.copyReport(report);
      setStatus('status', 'Report copied. Paste it into a message or forum post.');
    } else {
      const file = await window.obd.saveReport(report, kind);
      if (file) setStatus('status', `Saved ${file}`);
    }
  } catch (err) {
    setStatus('status', cleanError(err), true);
  }
}

// ---------- history ----------

// Line colours for charts: data series, not warnings, so not the lamp colours.
const SERIES = ['#38c6ec', '#46cf73', '#a77bf3', '#f2b33d', '#ff7aa8', '#9aa6b2'];

// Resting battery voltage per saved scan (engine-off scans only), one line per
// car, oldest on the left, with the healthy 12.4-12.7 V band shaded.
function renderBatteryTrend(items) {
  const box = $('battery-trend');
  const points = items.filter((h) => typeof h.voltage === 'number' && !h.engineRunning).reverse();
  if (points.length < 2) return fill(box, el('p', { class: 'sub' }, 'Needs two or more scans with the engine off.'));
  const canvas = el('canvas', { height: '160', role: 'img', 'aria-label': 'Battery voltage over time' });
  const cars = [...new Set(points.map((p) => p.car))];
  const latest = points.at(-1);
  fill(box,
    canvas,
    el('div', { class: 'legend' }, cars.map((c, i) => {
      const s = el('span', {}, (points.find((p) => p.car === c) || {}).carName || 'Car');
      s.style.setProperty('--c', SERIES[i % SERIES.length]);
      return s;
    })),
    el('p', { class: 'sub' }, `Latest ${latest.voltage.toFixed(1)} V on ${new Date(latest.at).toLocaleDateString('en-GB')}, ${plural(points.length, 'scan')}.`),
  );
  const dpr = devicePixelRatio;
  const w = (canvas.width = Math.max(300, box.clientWidth) * dpr);
  const h = (canvas.height = 160 * dpr);
  const ctx = canvas.getContext('2d');
  const lo = Math.min(11.5, ...points.map((p) => p.voltage)) - 0.1;
  const hi = Math.max(13, ...points.map((p) => p.voltage)) + 0.1;
  const y = (v) => h - ((v - lo) / (hi - lo)) * h;
  const t0 = new Date(points[0].at).getTime();
  const span = Math.max(1, new Date(latest.at).getTime() - t0);
  const pad = 40 * dpr;
  const x = (p) => pad + ((new Date(p.at).getTime() - t0) / span) * (w - pad - 10 * dpr);
  ctx.fillStyle = cssVar('--green-wash');
  ctx.fillRect(pad, y(12.7), w - pad, y(12.4) - y(12.7));
  ctx.fillStyle = cssVar('--ink-2');
  ctx.font = `${12 * dpr}px Bahnschrift, sans-serif`;
  for (const v of [12, 12.5, 13]) ctx.fillText(`${v} V`, 0, y(v) + 4 * dpr);
  cars.forEach((car, i) => {
    const line = points.filter((p) => p.car === car);
    const colour = SERIES[i % SERIES.length];
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath();
    line.forEach((p, j) => (j ? ctx.lineTo(x(p), y(p.voltage)) : ctx.moveTo(x(p), y(p.voltage))));
    ctx.stroke();
    for (const p of line) {
      ctx.fillStyle = p.voltage < 12.2 ? cssVar('--lamp-red') : colour;
      ctx.beginPath();
      ctx.arc(x(p), y(p.voltage), 3.5 * dpr, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

function carBlock(car, scans) {
  const first = scans[0];
  const title = el('h2', {}, first.carName);
  const rename = el('button', { class: 'link' }, first.named ? 'Rename' : 'Name this car');
  const input = el('input', { type: 'text', maxlength: '60', placeholder: 'For example: 2001 Boxster S', 'aria-label': 'Car name' });
  const form = el('form', { class: 'rename', hidden: '' }, input, el('button', { type: 'submit', class: 'small primary' }, 'Save name'), el('button', { type: 'button', class: 'ghost small' }, 'Cancel'));
  rename.addEventListener('click', () => openRename(form, input, first.named ? first.carName : ''));
  form.querySelector('button[type=button]').addEventListener('click', () => (form.hidden = true));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await saveCarName(car, input.value);
    } catch (err) {
      setStatus('status', cleanError(err), true);
    }
  });
  const facts = [first.make || 'Make not known', first.protocol, first.coverage === 'engine' ? 'Engine and emissions only' : null, plural(scans.length, 'saved scan')].filter(Boolean);
  return el(
    'section',
    { class: 'car-block' },
    el('header', {}, title, car ? rename : null),
    form,
    el('p', { class: 'facts' }, `${facts.join('. ')}.`),
    el(
      'table',
      {},
      el('thead', {}, el('tr', {}, el('th', {}, 'Scanned'), el('th', {}, 'Result'), el('th', {}, 'Faults'), el('th', {}, 'Battery'), el('th', {}, ''))),
      el(
        'tbody',
        {},
        scans.map((h) => {
          const sev = SEVERITY[h.overall] || SEVERITY.info;
          const open = el('button', { class: 'ghost small' }, 'Open');
          const del = el('button', { class: 'ghost small danger' }, 'Delete');
          open.addEventListener('click', async () => {
            showReport(await window.obd.historyLoad(h.id), true);
            setStatus('status', 'Showing a saved scan. Press Scan car for a new one.');
            showView('dash');
          });
          del.addEventListener('click', async () => {
            if (!confirm('Delete this saved scan?')) return;
            await window.obd.historyRemove(h.id);
            renderHistory();
          });
          return el(
            'tr',
            {},
            el('td', {}, when(h.at)),
            el('td', {}, el('span', { class: `result-mark ${h.overall || ''}` }, sev.label)),
            el('td', {}, String(h.faults)),
            el('td', { class: 'sub' }, typeof h.voltage === 'number' ? `${h.voltage.toFixed(1)} V${h.engineRunning ? ', running' : ''}` : '–'),
            el('td', { class: 'row-actions' }, open, del),
          );
        }),
      ),
    ),
    car && scans.length > 1 ? timelineBlock(car) : null,
  );
}

// ---- fault timeline: one row per fault, one column per scan ----

const TIMELINE_SCANS = 14; // newest columns shown
const SEEN = [['seen', 'stored'], ['gone', 'not there'], ['unread', 'not read']];

function timelineTable({ scans, faults }) {
  if (!faults.length) return el('p', { class: 'sub' }, 'No faults in any saved scan of this car.');
  const from = Math.max(0, scans.length - TIMELINE_SCANS);
  const cols = scans.slice(from);
  const cell = (s, i) => {
    const [cls, word] = SEEN[s === null ? 2 : s ? 0 : 1];
    return el('td', { class: cols[i].cleared ? 'after-clear' : '' }, el('span', { class: `dot ${cls}`, title: `${when(cols[i].at)}: ${word}` }, el('span', { class: 'visually-hidden' }, word)));
  };
  const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  // The time goes under the date; with seconds only if two scans share a minute.
  const minute = (iso) => iso.slice(0, 16);
  const close = new Set(cols.map((s) => minute(s.at))).size < cols.length;
  const time = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', ...(close ? { second: '2-digit' } : {}) });
  return el('div', {},
    el('div', { class: 'timeline-scroll' },
      el('table', { class: 'timeline' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Fault'), cols.map((s) => el('th', { class: s.cleared ? 'after-clear' : '', title: `${when(s.at)}${s.cleared ? ', after clearing the codes' : ''}` }, day(s.at), el('div', { class: 'at' }, time(s.at)))), el('th', {}, 'Now'))),
        el('tbody', {}, faults.map((f) => el('tr', {},
          el('td', {}, el('span', { class: 'code' }, f.code), el('div', { class: 'sub' }, [f.label, f.module].filter(Boolean).join(', '))),
          f.seen.slice(from).map(cell),
          el('td', {}, f.now ? el('span', { class: 'chip pending' }, f.cameBack ? 'came back' : 'stored') : el('span', { class: 'chip done' }, 'gone'))))))),
    el('p', { class: 'timeline-key sub' }, SEEN.map(([cls, word]) => el('span', {}, el('span', { class: `dot ${cls}` }), word)), cols.some((s) => s.cleared) ? el('span', {}, el('span', { class: 'clear-line' }), 'codes cleared just before this scan') : null),
  );
}

function timelineBlock(car) {
  const body = el('div', {});
  const box = el('details', { class: 'timeline-box' }, el('summary', {}, 'Fault timeline'), body);
  box.addEventListener('toggle', async () => {
    if (!box.open || body.hasChildNodes()) return;
    try {
      fill(body, timelineTable(await window.obd.faultTimeline(car)));
    } catch (err) {
      fill(body, el('p', { class: 'sub' }, cleanError(err)));
    }
  });
  return box;
}

async function renderHistory() {
  const items = await window.obd.historyList();
  renderBatteryTrend(items);
  const box = $('history-list');
  if (!items.length) {
    return fill(box, el('div', { class: 'empty' }, el('h2', {}, 'No saved scans yet'), el('p', {}, 'Every scan is saved here automatically, grouped by car. Go to Scan and press Scan car.')));
  }
  const cars = new Map();
  for (const h of items) {
    const key = h.car || `scan-${h.id}`;
    if (!cars.has(key)) cars.set(key, []);
    cars.get(key).push(h);
  }
  fill(box, ...[...cars].map(([key, scans]) => carBlock(scans[0].car ? key : null, scans)));
}

// ---------- live ----------

const GAUGES = [
  { key: 'rpm', label: 'Engine speed', unit: 'rpm', fmt: (v) => Math.round(v).toLocaleString('en-GB') },
  { key: 'speed', label: 'Road speed', unit: 'km/h', fmt: (v) => Math.round(toUnit(v)) },
  { key: 'boost', label: 'Boost', unit: 'bar', fmt: (v) => v.toFixed(2) },
  { key: 'throttle', label: 'Throttle', unit: '%', fmt: (v) => Math.round(v) },
  { key: 'load', label: 'Engine load', unit: '%', fmt: (v) => Math.round(v) },
  { key: 'coolant', label: 'Coolant', unit: '°C', fmt: (v) => Math.round(v), warn: (v) => v > 110 },
  { key: 'oilTemp', label: 'Oil', unit: '°C', fmt: (v) => Math.round(v), warn: (v) => v > 130 },
  { key: 'iat', label: 'Intake air', unit: '°C', fmt: (v) => Math.round(v), warn: (v) => v > 60 },
  { key: 'voltage', label: 'Battery', unit: 'V', fmt: (v) => v.toFixed(1), warn: (v) => v < 13.2 },
  { key: 'timing', label: 'Ignition timing', unit: '°', fmt: (v) => v.toFixed(1) },
  { key: 'stft', label: 'Short trim, bank 1', unit: '%', fmt: (v) => v.toFixed(1), warn: (v) => Math.abs(v) > 10 },
  { key: 'ltft', label: 'Long trim, bank 1', unit: '%', fmt: (v) => v.toFixed(1), warn: (v) => Math.abs(v) > 10 },
  { key: 'stft2', label: 'Short trim, bank 2', unit: '%', fmt: (v) => v.toFixed(1), warn: (v) => Math.abs(v) > 10 },
  { key: 'ltft2', label: 'Long trim, bank 2', unit: '%', fmt: (v) => v.toFixed(1), warn: (v) => Math.abs(v) > 10 },
  { key: 'maf', label: 'Air flow', unit: 'g/s', fmt: (v) => v.toFixed(1) },
  // Full logging; low: the lowest value is the one to watch.
  { key: 'boostTarget', label: 'Boost asked for', unit: 'bar', fmt: (v) => v.toFixed(2) },
  { key: 'chargeBoost', label: 'Boost before throttle', unit: 'bar', fmt: (v) => v.toFixed(2) },
  { key: 'railPressure', label: 'Fuel rail pressure', unit: 'bar', fmt: (v) => Math.round(v) },
  { key: 'railTarget', label: 'Rail pressure asked for', unit: 'bar', fmt: (v) => Math.round(v) },
  { key: 'lambda', label: 'Mixture (lambda)', unit: '', fmt: (v) => v.toFixed(2) },
  { key: 'lambdaCommanded', label: 'Mixture asked for', unit: '', fmt: (v) => v.toFixed(2) },
  ...[1, 2, 3, 4].map((n) => ({ key: `knock${n}`, label: `Timing pulled, cyl ${n}`, unit: '°', low: true, fmt: (v) => v.toFixed(1), warn: (v) => v <= -3 })),
  { key: 'torque', label: 'Torque', unit: 'Nm', fmt: (v) => Math.round(v) },
  { key: 'torqueRequest', label: 'Torque asked for', unit: 'Nm', fmt: (v) => Math.round(v) },
  { key: 'wastegate', label: 'Wastegate', unit: '%', fmt: (v) => Math.round(v) },
  { key: 'turboSpeed', label: 'Turbo speed', unit: 'rpm', fmt: (v) => `${Math.round(v)}k` },
];

// Oxygen sensor names by PID for the usual (PID 13) layout; live:info says
// when a car uses the other one.
const O2_13 = { o2_14: 'Bank 1 sensor 1', o2_15: 'Bank 1 sensor 2', o2_16: 'Bank 1 sensor 3', o2_17: 'Bank 1 sensor 4', o2_18: 'Bank 2 sensor 1', o2_19: 'Bank 2 sensor 2', o2_1A: 'Bank 2 sensor 3', o2_1B: 'Bank 2 sensor 4' };
const O2_1D = { o2_14: 'Bank 1 sensor 1', o2_15: 'Bank 1 sensor 2', o2_16: 'Bank 2 sensor 1', o2_17: 'Bank 2 sensor 2', o2_18: 'Bank 3 sensor 1', o2_19: 'Bank 3 sensor 2', o2_1A: 'Bank 4 sensor 1', o2_1B: 'Bank 4 sensor 2' };

// samples: every reading of the current/last session, for Save CSV (about 2
// hours at the usual rate before the oldest are dropped).
const MAX_SAMPLES = 20000;
const liveState = { running: false, series: { rpm: [], boost: [], boostTarget: [] }, o2: {}, o2Names: O2_13, peaks: {}, lastMisfires: {}, samples: [], sawMisfires: false, check: null, saved: null };

function buildGauges() {
  fill($('gauges'),
    ...GAUGES.map((g) => el('div', { class: 'gauge', id: `g-${g.key}`, hidden: '' }, el('div', { class: 'k' }, g.label), el('div', { class: 'v' }, '–', g.unit ? el('span', { class: 'unit' }, g.unit) : null), el('div', { class: 'peak' }, ''))),
  );
}

function drawChart(canvas, lines, { min = 0, max, window: span = 60000, guides = [] }) {
  const dpr = devicePixelRatio;
  const w = (canvas.width = canvas.clientWidth * dpr);
  const h = (canvas.height = canvas.clientHeight * dpr);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = cssVar('--rule-soft');
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(0, (h * i) / 4);
    ctx.lineTo(w, (h * i) / 4);
    ctx.stroke();
  }
  const all = lines.flatMap((l) => l.points);
  const top = Math.max(max, ...all.map((p) => p.v));
  const y = (v) => h - ((v - min) / (top - min)) * h;
  for (const g of guides) {
    ctx.setLineDash([4 * dpr, 4 * dpr]);
    ctx.strokeStyle = cssVar('--rule');
    ctx.beginPath();
    ctx.moveTo(0, y(g));
    ctx.lineTo(w, y(g));
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // The newest reading is "now" (the demo's clock can run faster than real time).
  const now = Math.max(...all.map((p) => p.t), 0);
  // Until a full window has been recorded, stretch what there is across the width.
  const oldest = Math.min(...all.map((p) => p.t), now);
  span = Math.min(span, Math.max(10000, now - oldest));
  for (const { points, colour } of lines) {
    if (points.length < 2) continue;
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath();
    points.forEach((p, i) => {
      const x = w - ((now - p.t) / span) * w;
      if (i === 0) ctx.moveTo(x, y(p.v));
      else ctx.lineTo(x, y(p.v));
    });
    ctx.stroke();
  }
  // Labels last, on a patch of panel colour, so a line can't cross them.
  ctx.font = `${11 * dpr}px Bahnschrift, sans-serif`;
  for (const g of guides) {
    ctx.fillStyle = cssVar('--panel');
    ctx.fillRect(0, y(g) - 14 * dpr, ctx.measureText(`${g}`).width + 6 * dpr, 13 * dpr);
    ctx.fillStyle = cssVar('--ink-2');
    ctx.fillText(`${g}`, 2 * dpr, y(g) - 3 * dpr);
  }
}

// Dashboard graph: four signals on one time axis, each scaled to its own
// range (engine speed 0-8000 rpm, load and throttle 0-100 %, oxygen sensor 0-1 V).
const DASH_LINES = [
  { key: 'rpm', label: 'Engine speed', max: 8000, fmt: (v) => `${Math.round(v).toLocaleString('en-GB')} rpm` },
  { key: 'load', label: 'Engine load', max: 100, fmt: (v) => `${Math.round(v)} %` },
  { key: 'o2_14', label: 'Oxygen sensor', max: 1, fmt: (v) => `${v.toFixed(2)} V` },
  { key: 'throttle', label: 'Throttle', max: 100, fmt: (v) => `${Math.round(v)} %` },
];

function updateDashLive(t, values) {
  Object.assign(dash.values, values);
  renderTiles();
  setDials('dash', dash.values);
  setDials('live', values);
  dash.series = dash.series || {};
  for (const l of DASH_LINES) {
    if (typeof values[l.key] !== 'number') continue;
    const s = (dash.series[l.key] = dash.series[l.key] || []);
    s.push({ t, v: (values[l.key] / l.max) * 100 });
    while (s.length && t - s[0].t > 60000) s.shift();
  }
  if (currentView !== 'dash') return;
  const shown = DASH_LINES.map((l, i) => ({ ...l, colour: SERIES[i] })).filter((l) => dash.series[l.key] && dash.series[l.key].length);
  $('dash-graph-empty').hidden = true;
  $('dash-graph').hidden = false;
  drawChart($('dash-graph'), shown.map((l) => ({ points: dash.series[l.key], colour: l.colour })), { min: 0, max: 100 });
  fill($('dash-legend'),
    ...shown.map((l) => {
      const v = dash.values[l.key];
      const sp = el('span', {}, `${l.label}${typeof v === 'number' ? ` ${l.fmt(v)}` : ''}`);
      sp.style.setProperty('--c', l.colour);
      return sp;
    }),
  );
}

function onLiveData({ t, values, misfires }) {
  updateDashLive(t, values);
  liveState.samples.push({ t, values, misfires });
  if (liveState.samples.length > MAX_SAMPLES) liveState.samples.shift();
  setStatus('live-status', `Updated ${new Date(t).toLocaleTimeString('en-GB')}. ${plural(liveState.samples.length, 'reading')} recorded.`);
  for (const g of GAUGES) {
    const v = values[g.key];
    if (v === undefined) continue;
    const box = $(`g-${g.key}`);
    box.hidden = false;
    box.querySelector('.v').firstChild.textContent = g.fmt(v);
    box.classList.toggle('warn', Boolean(g.warn && g.warn(v)));
    const peak = liveState.peaks[g.key];
    if (peak === undefined || (g.low ? v < peak : v > peak)) liveState.peaks[g.key] = v;
    box.querySelector('.peak').textContent = `${g.low ? 'Lowest' : 'Highest'} ${g.fmt(liveState.peaks[g.key])}`;
  }
  for (const key of ['rpm', 'boost', 'boostTarget']) {
    if (values[key] === undefined) continue;
    const s = liveState.series[key];
    s.push({ t, v: values[key] });
    while (s.length && t - s[0].t > 60000) s.shift();
  }
  $('chart-boost-wrap').hidden = !liveState.series.boost.length;
  drawChart($('chart-rpm'), [{ points: liveState.series.rpm, colour: SERIES[0] }], { max: 4000 });
  const target = liveState.series.boostTarget;
  if (liveState.series.boost.length) drawChart($('chart-boost'), [...(target.length ? [{ points: target, colour: SERIES[3] }] : []), { points: liveState.series.boost, colour: SERIES[1] }], { min: -1, max: 1.5, guides: [0] });
  if (target.length) {
    fill($('boost-legend'), ...[['Boost', 1], ['Asked for', 3]].map(([label, i]) => {
      const s = el('span', {}, label);
      s.style.setProperty('--c', SERIES[i]);
      return s;
    }));
  } else fill($('boost-legend'));

  // Oxygen sensors (narrowband volts): the main thing to watch on an older car.
  const o2Keys = Object.keys(values).filter((k) => /^o2_/.test(k)).sort();
  if (o2Keys.length) {
    for (const k of o2Keys) {
      const s = (liveState.o2[k] = liveState.o2[k] || []);
      s.push({ t, v: values[k] });
      while (s.length && t - s[0].t > 20000) s.shift();
    }
    const keys = Object.keys(liveState.o2).sort();
    $('chart-o2-wrap').hidden = false;
    drawChart($('chart-o2'), keys.map((k, i) => ({ points: liveState.o2[k], colour: SERIES[i % SERIES.length] })), { min: 0, max: 1, window: 20000, guides: [0.1, 0.45, 0.9] });
    fill($('o2-legend'),
      ...keys.map((k, i) => {
        const last = liveState.o2[k].at(-1);
        const s = el('span', {}, `${liveState.o2Names[k] || k}: ${last ? last.v.toFixed(2) : '–'} V`);
        s.style.setProperty('--c', SERIES[i % SERIES.length]);
        return s;
      }),
    );
  }

  if (misfires && misfires.length) {
    liveState.sawMisfires = true;
    fill($('live-misfires'),
      ...misfires.map((m) => {
        const prev = liveState.lastMisfires[m.cylinder];
        const rising = prev !== undefined && m.current > prev;
        liveState.lastMisfires[m.cylinder] = m.current;
        return el('div', { class: `lm ${rising ? 'rising' : ''} ${m.current > 0 ? 'some' : ''}` }, el('div', { class: 'k' }, `Cylinder ${m.cylinder}`), el('div', { class: 'v' }, String(m.current ?? '–')));
      }),
    );
  }
}

// What full logging found on this car.
function loggingText(l) {
  if (!l) return '';
  const extra = l.engineValues ? ` Also logging ${l.engineValues} values straight from the ${l.engine} engine computer.` : '';
  return `${extra}${l.mapLimit ? ` This car's boost reading stops at about ${((l.mapLimit - 100) / 100).toFixed(2)} bar.` : ''}`;
}

function onLiveInfo(info) {
  liveState.o2Names = info.o2Layout === '1D' ? O2_1D : O2_13;
  const slow = !/CAN/.test(info.name);
  $('live-meta').textContent = `Connected over ${info.name}.${slow ? ' This protocol sends one value at a time, so readings update about once a second.' : ''}${loggingText(info.logging)}`;
  $('live-misfire-sect').hidden = slow;
  knownCar = info.carKey;
  // The strip names the car on the cable, not the last one scanned.
  if (currentReport && (currentReport.carKey || currentReport.vin) === info.carKey) return;
  $('conn-line').textContent = info.adapter;
  $('foot-adapter').textContent = info.adapter;
  $('foot-protocol').textContent = info.name;
  $('car-name').textContent = info.carName;
  $('car-rename').hidden = true;
  fill($('car-facts'), ...facts([info.make, info.vin ? `VIN ${info.vin}` : 'No VIN reported', `Protocol ${info.name}`, 'Not scanned for faults yet']));
  fill($('code-facts'));
}

async function toggleLive() {
  if (!liveState.running) return startLive();
  $('live-toggle').disabled = true;
  await window.obd.liveStop();
}

// Something worth telling the driver during a live session.
function onLiveAlert(event) {
  $('live-alerts').hidden = false;
  $('live-alerts').prepend(el('li', { class: event.severity }, el('strong', {}, event.title), el('div', { class: 'sub' }, event.what)));
  if (currentView === 'dash') setStatus('status', `${event.title}. ${event.what}`, true);
}

// Plain live data, or a guided check by its id. Returns true once it runs.
async function startLive(check = null) {
  const statusId = check ? 'check-status' : 'live-status';
  const refuse = (text) => {
    setStatus(statusId, text, true);
    return false;
  };
  const port = $('port').value;
  if (!port) return refuse('Plug in the USB cable first, then press Start.');
  if (!checkPortChoice()) return refuse($('status').textContent);
  liveState.check = check;
  liveState.saved = null;
  fill($('live-alerts'));
  $('live-alerts').hidden = true;
  $('live-open').hidden = true;
  liveState.series = { rpm: [], boost: [], boostTarget: [] };
  liveState.o2 = {};
  liveState.peaks = {};
  liveState.lastMisfires = {};
  liveState.samples = [];
  $('live-csv').hidden = true;
  $('chart-o2-wrap').hidden = true;
  buildGauges();
  dash.series = {};
  setStatus(statusId, 'Connecting…');
  setConn('busy', 'Connecting…');
  try {
    await window.obd.liveStart(port, check ? { check } : {});
    liveState.running = true;
    $('live-toggle').textContent = 'Stop';
    $('dash-live').textContent = 'Stop live data';
    setConn('ok', 'Live');
    setStatus('status', check ? 'A guided check is running. You can scan the car when it ends.' : 'Live data is running. Stop it to scan the car.');
    $('scan').disabled = true;
    return true;
  } catch (err) {
    setConn('bad', 'Not connected');
    return refuse(cleanError(err));
  }
}

window.obd.onLiveData(onLiveData);
window.obd.onLiveInfo(onLiveInfo);
window.obd.onLiveAlert(onLiveAlert);
window.obd.onLiveError((msg) => {
  setStatus(liveState.check ? 'check-status' : 'live-status', msg, true);
  if (currentView === 'dash') setStatus('status', msg, true);
});
window.obd.onLiveStopped(({ recording }) => {
  liveState.running = false;
  liveState.saved = recording;
  $('live-open').hidden = !recording;
  $('live-toggle').textContent = 'Start';
  $('live-toggle').disabled = false;
  $('dash-live').textContent = 'Start live data';
  if (currentReport) renderStrip(currentReport);
  else setConn('', 'Not connected');
  if (!$('status').classList.contains('error')) setStatus('status', currentReport ? 'Press Scan car for a new scan.' : 'Press Scan car to read the car\'s fault codes.');
  $('scan').disabled = false;
  $('live-csv').hidden = !liveState.samples.length;
  if (!$('live-status').classList.contains('error')) setStatus('live-status', recording ? `Stopped. ${plural(recording.summary.samples, 'reading')} saved to Drives.` : 'Stopped. Too short to keep.');
});

async function saveLiveCsv() {
  try {
    // The recording has every reading; this page only keeps the latest ones.
    const file = liveState.saved ? await window.obd.saveRecordingCsv(liveState.saved.id) : await window.obd.saveLiveCsv(liveState.samples);
    if (file) setStatus('live-status', `Saved ${file}`);
  } catch (err) {
    setStatus('live-status', cleanError(err), true);
  }
}

// ---------- features (coding) ----------
// The page only ever sends { featureId, value } or raw { module, did, hex }. The main
// process plans from its own reading and asks for confirmation in a native dialog.

const CATEGORY_ORDER = ['Lights', 'Locking', 'Instruments', 'Comfort', 'Infotainment'];
const coding = {
  reading: null,
  pending: new Map(), // featureId -> value
  raw: new Map(), // `${moduleKey}:${did}` -> { module, did, hex }
  rawSel: null, // { key, index }
  busy: false,
  platformsLoaded: false,
};

const didKey = (d) => (typeof d === 'number' ? d : parseInt(d, 16)).toString(16).toUpperCase().padStart(4, '0');
const hexByte = (n) => n.toString(16).toUpperCase().padStart(2, '0');
const bytesOf = (hex) => hex.match(/../g) || [];
const moduleOf = (key) => (coding.reading ? coding.reading.modules.find((m) => m.key === key) : null);
const featureById = (id) => (coding.reading ? coding.reading.features.find((f) => f.id === id) : null);
const canWrite = () => Boolean(coding.reading && coding.reading.platform && coding.reading.platform.writable);
const optionLabel = (f, v) => {
  const o = f.options.find((x) => x.value === v);
  return o ? o.label : 'Unknown';
};
const rawChangedBytes = () => {
  let n = 0;
  for (const [key, r] of coding.raw) {
    const [modKey, did] = key.split(':');
    const orig = bytesOf(moduleOf(modKey).data[did]);
    bytesOf(r.hex).forEach((b, i) => { if (b.toUpperCase() !== orig[i].toUpperCase()) n++; });
  }
  return n;
};
const pendingCount = () => coding.pending.size + rawChangedBytes();

async function loadPlatforms() {
  if (coding.platformsLoaded) return;
  try {
    const list = await window.obd.codingPlatforms();
    coding.platformsLoaded = true;
    $('coding-platforms').replaceChildren(
      el('div', { class: 'k' }, 'Cars with a settings list'),
      ...list.map((p) =>
        el('div', { class: 'platform' }, el('span', {}, p.label), el('span', { class: `badge ${p.verified ? 'ok' : 'caution'}` }, p.verified ? 'checked on a real car' : 'not yet checked on a car'), p.writable ? null : el('span', { class: 'sub' }, 'look only, no changes yet')),
      ),
    );
  } catch {
    // The explainer works without the list.
  }
}

// Why a feature's control is switched off, or null if it can be changed.
function featureLock(f) {
  const m = moduleOf(f.module);
  if (!canWrite()) return 'Changes are switched off for this car until it has been checked on a real car.';
  if (!f.available) return f.reason || 'Not available on this car.';
  if (!m || !m.responded) return "This part of the car didn't answer when it was read.";
  if (!m.codeable) return "This part of the car can't be changed with this app.";
  if (f.current === null || f.current === undefined) return "The car has a setting here that the app doesn't recognise, so it is left alone.";
  if (coding.raw.has(`${f.module}:${didKey(f.did)}`)) return 'Already being changed under Advanced: raw coding. Discard that change first.';
  return null;
}

function featureRow(f) {
  const lock = featureLock(f);
  const row = el('div', { class: 'feature' });
  const state = el('span', { class: 'f-state' });
  const value = () => (coding.pending.has(f.id) ? coding.pending.get(f.id) : f.current);
  const sync = () => {
    const changed = coding.pending.has(f.id);
    row.classList.toggle('changed', changed);
    state.textContent = changed ? `${optionLabel(f, value())} (now ${optionLabel(f, f.current)})` : optionLabel(f, f.current);
  };
  const change = (v) => {
    if (v === f.current) coding.pending.delete(f.id);
    else coding.pending.set(f.id, v);
    sync();
    renderTray();
    renderRaw();
  };

  let control;
  if (f.options.length === 2) {
    const [off, on] = f.options;
    const input = el('input', { type: 'checkbox', 'aria-label': f.name });
    input.checked = value() === on.value;
    input.disabled = Boolean(lock);
    input.addEventListener('change', () => change(input.checked ? on.value : off.value));
    control = el('label', { class: 'switch' }, input, el('span', { class: 'slider' }));
  } else {
    const select = el('select', { 'aria-label': f.name, class: 'f-select' }, f.options.map((o) => el('option', { value: String(o.value) }, o.label)));
    if (value() === null || value() === undefined) {
      select.prepend(el('option', { value: '' }, 'Unknown'));
      select.value = '';
    } else {
      select.value = String(value());
    }
    select.disabled = Boolean(lock);
    select.addEventListener('change', () => change(Number(select.value)));
    control = select;
  }

  const mod = moduleOf(f.module);
  row.append(
    el(
      'div',
      { class: 'f-info' },
      el('div', { class: 'f-name' }, el('strong', {}, f.name), f.verified ? null : el('span', { class: 'badge caution', title: 'The location of this setting comes from public research and has not been tried on a real car yet.' }, 'unverified'), mod ? el('span', { class: 'chip' }, mod.name) : null),
      f.description ? el('div', { class: 'sub' }, f.description) : null,
      f.needs ? el('div', { class: 'sub' }, `Needs: ${f.needs}`) : null,
      lock ? el('div', { class: 'lock' }, lock) : null,
    ),
    el('div', { class: 'f-control' }, state, control),
  );
  sync();
  return row;
}

function renderCar() {
  const r = coding.reading;
  const box = $('coding-car');
  box.hidden = !r;
  if (!r) return;
  const p = r.platform;
  const answered = r.modules.filter((m) => m.responded).length;
  const v = r.voltage;
  const voltOk = typeof v === 'number' && v >= 12.4;
  const tile = (k, main, sub, tone = '') => el('div', { class: 'card' }, el('div', { class: 'k' }, k), el('div', { class: `v ${tone}` }, main), sub ? el('div', { class: 'sub' }, sub) : null);
  box.replaceChildren(
    el(
      'section',
      { class: 'cards car-strip' },
      tile('Car', p ? p.label : 'Not in the list', p ? (p.verified ? 'Checked on a real car' : 'Not yet checked on a real car') : 'No coding list for this car yet', p ? '' : 'warn'),
      tile('Battery', typeof v === 'number' ? `${v.toFixed(1)} V` : '-', voltOk ? 'Good enough to write' : 'Needs 12.4 V or more to write', voltOk ? 'ok' : 'warn'),
      tile('Parts of the car read', `${answered} of ${r.modules.length}`, answered < r.modules.length ? "The others didn't answer" : 'All answered'),
      tile('VIN', r.vin || '-', ''),
    ),
  );
}

function renderList() {
  const r = coding.reading;
  const box = $('coding-list');
  if (!r) return box.replaceChildren();
  if (!r.platform) {
    return box.replaceChildren(el('div', { class: 'panel' }, el('strong', {}, 'No coding list for this car yet'), el('p', { class: 'sub' }, "The app doesn't know which settings this car has, so nothing is shown here and nothing can be changed.")));
  }
  const out = [];
  if (!r.platform.writable) {
    out.push(el('div', { class: 'note' }, "Writes are off for this car until it has been checked on a real car. You can look at its settings, but not change them."));
  }
  if (!r.features.length) out.push(el('div', { class: 'none muted' }, 'No settings in the list for the parts of this car that answered.'));
  const cats = [...new Set(r.features.map((f) => f.category))].sort((a, b) => {
    const ia = CATEGORY_ORDER.indexOf(a);
    const ib = CATEGORY_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  for (const cat of cats) {
    out.push(el('h2', {}, cat), el('div', { class: 'feature-group' }, r.features.filter((f) => f.category === cat).map(featureRow)));
  }
  box.replaceChildren(...out);
}

// ---- pending tray + review ----

function featureBytes(f) {
  const m = moduleOf(f.module);
  const hex = m && m.data && m.data[didKey(f.did)];
  if (!hex) return null;
  const before = parseInt(bytesOf(hex)[f.byte], 16);
  let after = before;
  for (const g of coding.reading.features) {
    if (coding.pending.has(g.id) && g.module === f.module && didKey(g.did) === didKey(f.did) && g.byte === f.byte) after = (after & ~g.mask & 0xff) | coding.pending.get(g.id);
  }
  return { before, after };
}

function renderReview() {
  const rows = [];
  for (const [id, value] of coding.pending) {
    const f = featureById(id);
    const b = featureBytes(f);
    rows.push(el('tr', {}, el('td', {}, el('strong', {}, f.name), el('div', { class: 'sub' }, (moduleOf(f.module) || {}).name || f.module)), el('td', {}, optionLabel(f, f.current)), el('td', {}, optionLabel(f, value)), el('td', { class: 'code sub' }, b ? `byte ${f.byte}: ${hexByte(b.before)} → ${hexByte(b.after)}` : '-')));
  }
  for (const [key, r] of coding.raw) {
    const [modKey, did] = key.split(':');
    const m = moduleOf(modKey);
    const orig = bytesOf(m.data[did]);
    bytesOf(r.hex).forEach((b, i) => {
      if (b.toUpperCase() === orig[i].toUpperCase()) return;
      rows.push(el('tr', {}, el('td', {}, el('strong', {}, 'Raw coding'), el('div', { class: 'sub' }, m.name)), el('td', { class: 'code' }, orig[i].toUpperCase()), el('td', { class: 'code' }, b.toUpperCase()), el('td', { class: 'code sub' }, `data ${did.toUpperCase()}, byte ${i}`)));
    });
  }
  $('coding-review').replaceChildren(
    el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Setting'), el('th', {}, 'Now'), el('th', {}, 'After'), el('th', {}, 'Raw bytes'))), el('tbody', {}, rows)),
    el('p', { class: 'sub' }, "Nothing is written yet. You'll be asked to confirm once more, and the old values are saved first."),
  );
}

function renderTray() {
  const n = pendingCount();
  $('coding-tray').hidden = n === 0;
  $('coding-tray-count').textContent = `${n} change${n === 1 ? '' : 's'} ready`;
  if (!n) $('coding-review').hidden = true;
  else if (!$('coding-review').hidden) renderReview();
  $('coding-review-btn').textContent = $('coding-review').hidden ? 'Review' : 'Hide review';
}

function discardPending() {
  coding.pending.clear();
  coding.raw.clear();
  coding.rawSel = null;
  renderList();
  renderRaw();
  renderTray();
}

// ---- advanced: raw coding ----

function setRawByte(m, did, orig, index, value) {
  const key = `${m.key}:${did}`;
  const cur = coding.raw.has(key) ? coding.raw.get(key).hex : orig;
  const arr = bytesOf(cur);
  arr[index] = hexByte(value);
  const next = arr.join('');
  if (next.toUpperCase() === orig.toUpperCase()) coding.raw.delete(key);
  else coding.raw.set(key, { module: m.key, did, hex: next });
  renderRaw();
  renderList();
  renderTray();
}

function rawBlock(m, did, orig) {
  const key = `${m.key}:${did}`;
  const cur = coding.raw.has(key) ? coding.raw.get(key).hex : orig;
  const was = bytesOf(orig);
  const now = bytesOf(cur);
  const featureTouches = [...coding.pending.keys()].some((id) => {
    const f = featureById(id);
    return f && f.module === m.key && didKey(f.did) === did;
  });
  let why = null;
  if (!canWrite()) why = 'Read only for this car.';
  else if (!m.codeable) why = "This part of the car can't be changed with this app.";
  else if (featureTouches) why = 'This data is already being changed from the list above. Discard that first.';
  const sel = coding.rawSel && coding.rawSel.key === key ? coding.rawSel.index : null;

  const grid = el(
    'div',
    { class: 'bytes' },
    now.map((b, i) => {
      const btn = el('button', { class: `byte${b.toUpperCase() !== was[i].toUpperCase() ? ' changed' : ''}${sel === i ? ' sel' : ''}`, title: `Byte ${i}` }, b.toUpperCase());
      btn.addEventListener('click', () => {
        coding.rawSel = sel === i ? null : { key, index: i };
        renderRaw();
      });
      return btn;
    }),
  );
  let bits = null;
  if (sel !== null) {
    const val = parseInt(now[sel], 16);
    bits = el(
      'div',
      { class: 'bits' },
      el('span', { class: 'sub' }, `Byte ${sel} (${hexByte(parseInt(was[sel], 16))} when read), bits 7 to 0`),
      [7, 6, 5, 4, 3, 2, 1, 0].map((bit) => {
        const input = el('input', { type: 'checkbox' });
        input.checked = Boolean((val >> bit) & 1);
        input.disabled = Boolean(why);
        input.addEventListener('change', () => setRawByte(m, did, orig, sel, val ^ (1 << bit)));
        return el('label', { class: 'bit' }, input, String(bit));
      }),
    );
  }
  return el('div', { class: 'raw-block' }, el('div', { class: 'raw-title' }, el('strong', {}, m.name), el('span', { class: 'sub' }, ` · data ${did.toUpperCase()} · ${was.length} bytes`)), why ? el('div', { class: 'lock' }, why) : null, grid, bits);
}

function renderRaw() {
  const r = coding.reading;
  const mods = r ? r.modules.filter((m) => m.responded && m.data && Object.keys(m.data).length) : [];
  $('coding-raw').hidden = !mods.length;
  $('coding-raw-body').replaceChildren(...mods.flatMap((m) => Object.entries(m.data).map(([did, hex]) => rawBlock(m, did, hex))));
}

// ---- actions ----

function codingPort() {
  const port = $('port').value;
  if (!port) {
    setStatus('coding-status', 'Plug in the USB cable first.', true);
    return null;
  }
  if (!checkPortChoice()) {
    setStatus('coding-status', $('status').textContent, true);
    return null;
  }
  return port;
}

function setCodingBusy(b) {
  coding.busy = b;
  $('view-features').classList.toggle('working', b);
  for (const id of ['coding-read', 'coding-backups-btn', 'coding-write', 'coding-discard']) $(id).disabled = b;
  $('scan').disabled = b || liveState.running;
}

function renderCodingAll() {
  renderCar();
  renderList();
  renderRaw();
  renderTray();
}

async function readCar() {
  if (coding.busy) return;
  const port = codingPort();
  if (!port) return;
  if (pendingCount() && !confirm('Discard your pending changes and read the car again?')) return;
  setCodingBusy(true);
  setStatus('coding-status', 'Starting…');
  try {
    const reading = await window.obd.codingRead(port);
    if (reading && reading.error) return setStatus('coding-status', reading.error, true);
    coding.reading = reading;
    coding.pending.clear();
    coding.raw.clear();
    coding.rawSel = null;
    $('coding-intro').hidden = true;
    $('coding-results').hidden = true;
    $('coding-backups').hidden = true;
    renderCodingAll();
    const usable = reading.features.filter((f) => f.available).length;
    setStatus('coding-status', reading.platform ? `Read ${new Date(reading.at).toLocaleTimeString()}. ${usable} setting${usable === 1 ? '' : 's'} available. Nothing has been changed.` : 'Read finished. No coding list for this car yet.');
  } catch (err) {
    setStatus('coding-status', cleanError(err), true);
  } finally {
    setCodingBusy(false);
  }
}

function openBackupsButton() {
  const b = el('button', { class: 'ghost' }, 'Open Backups');
  b.addEventListener('click', toggleBackups);
  return b;
}

function showResults(results, names, heading) {
  const failed = results.filter((r) => !r.ok);
  const box = $('coding-results');
  box.replaceChildren(
    el('h3', {}, failed.length ? 'Not everything went through' : `${heading}: written and checked`),
    ...results.map((r) => {
      const m = moduleOf(r.module);
      const what = names.get(r.module);
      return el(
        'div',
        { class: 'result' },
        el('span', { class: r.ok ? 'ok' : 'bad' }, r.ok ? '✓ ' : '✗ '),
        el('strong', {}, m ? m.name : String(r.module)),
        what ? el('span', { class: 'sub' }, ` · ${what.join(', ')}`) : null,
        el('div', { class: r.ok ? 'sub' : 'bad' }, r.ok ? 'Written, then read back from the car to check it.' : `Not written: ${r.error || 'the car did not accept it'}.${r.readback ? ' The car stored something different from what was sent. Use Backups to put the old setting back.' : ''}`),
      );
    }),
    el('p', {}, failed.length ? "Anything marked ✗ is unchanged unless it says otherwise. You can restore earlier settings from Backups." : 'Now switch the ignition off, wait about 10 seconds, then switch it on again so the car picks up the new settings.'),
    ...(failed.length ? [el('div', { class: 'actions' }, openBackupsButton())] : []),
  );
  box.hidden = false;
  box.scrollIntoView({ block: 'start' });
}

async function writeNow() {
  if (coding.busy || !pendingCount()) return;
  const port = codingPort();
  if (!port) return;
  const changes = [
    ...[...coding.pending].map(([featureId, value]) => ({ featureId, value })),
    ...[...coding.raw.values()].map((r) => ({ module: r.module, did: r.did, hex: r.hex })),
  ];
  const names = new Map();
  const note = (mod, name) => names.set(mod, [...(names.get(mod) || []), name]);
  for (const id of coding.pending.keys()) note(featureById(id).module, featureById(id).name);
  for (const r of coding.raw.values()) note(r.module, 'raw coding');
  setCodingBusy(true);
  setStatus('coding-status', 'Waiting for your confirmation…');
  try {
    const res = await window.obd.codingWrite(port, changes);
    if (!res) return setStatus('coding-status', 'Cancelled. Nothing was written.');
    coding.reading = res.reading;
    discardPending();
    renderCar();
    showResults(res.results, names, 'Changes');
    setStatus('coding-status', res.results.every((r) => r.ok) ? 'Done. The settings below are what the car now reports.' : 'Some changes did not go through. See the details above.', !res.results.every((r) => r.ok));
    if (!$('coding-backups').hidden) loadBackups();
  } catch (err) {
    setStatus('coding-status', cleanError(err), true);
  } finally {
    setCodingBusy(false);
  }
}

// ---- backups ----

async function toggleBackups() {
  const panel = $('coding-backups');
  if (!panel.hidden) return (panel.hidden = true);
  if (!coding.reading || !coding.reading.vin) return setStatus('coding-status', "Read the car first, so the app knows which car's backups to show.", true);
  loadBackups();
}

async function loadBackups() {
  try {
    const list = await window.obd.codingBackups(coding.reading.vin);
    renderBackups(Array.isArray(list) ? list : []);
  } catch (err) {
    setStatus('coding-status', cleanError(err), true);
  }
}

function renderBackups(list) {
  const panel = $('coding-backups');
  panel.hidden = false;
  const byModule = new Map();
  for (const rec of [...list].sort((a, b) => String(b.at).localeCompare(String(a.at)))) {
    const k = rec.name || rec.module;
    byModule.set(k, [...(byModule.get(k) || []), rec]);
  }
  panel.replaceChildren(
    el('h3', {}, 'Backups'),
    el('p', { class: 'sub' }, 'Saved automatically: the original settings the first time each part of the car was read, and the settings before every change. Restore puts a saved version back on the car.'),
    ...(byModule.size
      ? [...byModule].map(([name, recs]) =>
          el(
            'div',
            { class: 'backup-group' },
            el('strong', {}, name),
            recs.map((rec) => {
              const restore = el('button', { class: 'ghost small' }, 'Restore…');
              restore.disabled = !canWrite() || coding.busy;
              restore.addEventListener('click', () => restoreBackup(rec));
              const original = rec.original === true || /orig/i.test(String(rec.reason));
              return el('div', { class: 'backup' }, el('span', { class: 'grow' }, new Date(rec.at).toLocaleString()), el('span', { class: `badge ${original ? 'ok' : ''}` }, original ? 'Original' : 'Before a change'), restore);
            }),
          ),
        )
      : [el('div', { class: 'none muted' }, 'No backups yet for this car.')]),
  );
}

async function restoreBackup(rec) {
  if (coding.busy) return;
  const port = codingPort();
  if (!port) return;
  if (pendingCount() && !confirm('Discard your pending changes and restore this backup?')) return;
  setCodingBusy(true);
  setStatus('coding-status', 'Waiting for your confirmation…');
  try {
    const res = await window.obd.codingRestore(port, rec.id);
    if (!res) return setStatus('coding-status', 'Cancelled. Nothing was changed.');
    coding.reading = res.reading;
    discardPending();
    renderCar();
    showResults(res.results, new Map([[rec.module, ['restored from backup']]]), 'Restore');
    setStatus('coding-status', res.results.every((r) => r.ok) ? 'Restored. The settings below are what the car now reports.' : 'The restore did not fully go through. See the details above.', !res.results.every((r) => r.ok));
    loadBackups();
  } catch (err) {
    setStatus('coding-status', cleanError(err), true);
  } finally {
    setCodingBusy(false);
  }
}

// ---------- developer panel (hidden; read-only) ----------

const NRC_NAMES = {
  '10': 'general reject', '11': 'service not supported', '12': 'sub-function not supported', '13': 'incorrect length',
  '14': 'response too long', '21': 'busy, repeat request', '22': 'conditions not correct', '24': 'request sequence error',
  '25': 'no response from subnet', '26': 'failure prevents execution', '31': 'request out of range', '33': 'security access denied',
  '35': 'invalid key', '36': 'exceeded attempts', '37': 'time delay not expired', '70': 'upload/download not accepted', '78': 'response pending',
  '7E': 'sub-function not supported in session', '7F': 'service not supported in session',
};
const dev = { visible: false, busy: false, modules: [], platformId: '', snaps: { a: null, b: null }, cmp: null };

const nrcText = (v) => {
  const k = (typeof v === 'number' ? v.toString(16) : String(v)).replace(/^0x/i, '').toUpperCase().padStart(2, '0');
  return `${k} ${NRC_NAMES[k] || 'unknown'}`;
};
const hexVal = (v) => (typeof v === 'number' ? hexByte(v) : String(v));
const asciiOf = (hex) =>
  bytesOf(hex).map((b) => { const n = parseInt(b, 16); return n >= 0x20 && n < 0x7f ? String.fromCharCode(n) : '.'; }).join('');
const mono = (text, extra = '') => el('span', { class: `mono ${extra}` }, text);
const orDash = (v) => (v === null || v === undefined || v === '' ? '-' : String(v));
const card = (label, value, tone = '', extraClass = '') =>
  el('div', { class: `card ${extraClass}` }, el('div', { class: 'k' }, label), el('div', { class: `v ${tone}` }, value));
const countDids = (snap) => (snap.modules || []).reduce((n, m) => n + Object.keys(m.data || {}).length, 0);

function setDevVisible(on, persist) {
  dev.visible = on;
  $('tab-dev').hidden = !on;
  if (!on && currentView === 'dev') showView('scan');
  if (persist) {
    try {
      localStorage.setItem('obd-dev', on ? '1' : '0');
    } catch {}
  }
}

function initDev() {
  let stored = null;
  try {
    stored = localStorage.getItem('obd-dev');
  } catch {}
  setDevVisible(stored === '1', false);
  window.obd.devEnabled().then((flag) => flag && setDevVisible(true, false)).catch(() => {});
}

function updateCompare() {
  $('dev-compare').disabled = dev.busy || !(dev.snaps.a && dev.snaps.b);
}

function setDevBusy(b) {
  dev.busy = b;
  for (const btn of document.querySelectorAll('#view-dev .dev-act')) btn.disabled = b;
  $('dev-cancel').hidden = !b;
  $('scan').disabled = b || liveState.running;
  updateCompare();
}

// Runs one adapter job: checks the port, shows progress on the status line, and never throws.
async function devRun(label, fn) {
  if (dev.busy) return null;
  const port = $('port').value;
  if (!port) {
    setStatus('dev-status', 'Plug in the USB cable first.', true);
    return null;
  }
  if (!checkPortChoice()) {
    setStatus('dev-status', $('status').textContent, true);
    return null;
  }
  setDevBusy(true);
  setStatus('dev-status', `${label}…`);
  try {
    const result = await fn(port);
    // Several backend jobs return { error } instead of throwing when the car doesn't connect.
    if (result && result.error) {
      setStatus('dev-status', /cancelled/i.test(result.error) ? 'Cancelled.' : result.error, !/cancelled/i.test(result.error));
      return null;
    }
    setStatus('dev-status', result && result.stopped ? 'Stopped. Partial results below.' : 'Done.');
    return result || null;
  } catch (err) {
    const msg = cleanError(err);
    const cancelled = /cancelled/i.test(msg);
    setStatus('dev-status', cancelled ? 'Cancelled.' : msg, !cancelled);
    return null;
  } finally {
    setDevBusy(false);
  }
}

function devError(msg) {
  setStatus('dev-status', msg, true);
}

// ---- adapter ----

function adapterCards(info) {
  const stpx = info.stpx || {};
  return el(
    'div',
    {},
    el(
      'div',
      { class: 'cards dev-cards' },
      card('ATI', orDash(info.ati)),
      card('STI', orDash(info.sti)),
      card('STDI', orDash(info.stdi)),
      card('Firmware', orDash(info.firmware)),
      card('STN', info.stn ? 'yes' : 'no', info.stn ? 'ok' : 'warn'),
      card('STPX expected', stpx.expected === true ? 'yes' : stpx.expected === false ? 'no' : 'unknown', stpx.expected === true ? 'ok' : 'warn'),
      card('Voltage', info.voltage === null || info.voltage === undefined ? '-' : `${info.voltage} V`),
    ),
    stpx.note ? el('p', { class: 'sub' }, stpx.note) : null,
  );
}

function renderAdapter(info) {
  $('dev-adapter-out').replaceChildren(adapterCards(info));
}

// ---- identification table (first-car check and Identify) ----

function identTable(modules) {
  const head = ['Module', 'tx / rx', 'Part no', 'SW', 'HW', 'System', 'ODX file', 'Coding'];
  return el(
    'div',
    { class: 'dev-scroll' },
    el(
      'table',
      { class: 'dev-table' },
      el('thead', {}, el('tr', {}, head.map((h) => el('th', {}, h)))),
      el(
        'tbody',
        {},
        modules.map((m) => {
          const id = m.ident || {};
          if (m.responded === false) {
            return el('tr', {}, el('td', {}, m.name), el('td', {}, mono(`${m.tx}/${m.rx}`)), el('td', { colspan: '6', class: 'muted' }, 'no answer'));
          }
          return el(
            'tr',
            {},
            el('td', {}, m.name),
            el('td', {}, mono(`${m.tx}/${m.rx}`)),
            el('td', {}, mono(orDash(id.partNo))),
            el('td', {}, mono(orDash(id.swVersion))),
            el('td', {}, mono(orDash(id.hwPartNo || id.hwVersion))),
            el('td', {}, orDash(id.systemName)),
            el('td', {}, mono(orDash(id.odxFile))),
            el('td', {}, m.coding ? `${m.coding.length / 2} B` : '-'),
          );
        }),
      ),
    ),
  );
}

function adoptModules(modules) {
  dev.modules = (modules || []).filter((m) => m && m.responded !== false && m.tx && m.rx).map((m) => ({ name: m.name, tx: m.tx, rx: m.rx }));
  const select = $('dev-sweep-mod');
  const previous = select.value;
  select.replaceChildren(el('option', { value: '' }, 'Custom (type tx / rx)'), ...dev.modules.map((m) => el('option', { value: `${m.tx}/${m.rx}` }, `${m.name} (${m.tx}/${m.rx})`)));
  select.value = dev.modules.some((m) => `${m.tx}/${m.rx}` === previous) ? previous : '';
}

function renderCheck(r) {
  const platform = r.platform ? r.platform.label || r.platform.id || String(r.platform) : 'not recognised';
  dev.platformId = r.platform && r.platform.id ? r.platform.id : typeof r.platform === 'string' ? r.platform : '';
  const modules = (r.ident && r.ident.modules) || [];
  adoptModules(modules);
  $('dev-check-out').replaceChildren(
    el(
      'div',
      { class: 'dev-checks' },
      (r.checks || []).map((c) =>
        el('div', { class: 'result' }, el('span', { class: c.ok ? 'ok' : 'bad' }, c.ok ? '✓ ' : '✗ '), el('strong', {}, c.name), c.detail ? el('span', { class: 'sub' }, ` · ${c.detail}`) : null),
      ),
    ),
    el('div', { class: 'cards dev-cards' }, card('VIN', orDash(r.vin), '', 'mono-v'), card('Platform', platform), card('Saved as', orDash(r.id), '', 'mono-v')),
    r.adapter ? adapterCards(r.adapter) : null,
    modules.length ? identTable(modules) : null,
  );
}

async function runAdapter() {
  const info = await devRun('Checking the adapter', (port) => window.obd.devAdapter(port));
  if (info) renderAdapter(info);
}

async function runCheck() {
  const r = await devRun('Running the first-car check', (port) => window.obd.devCheck(port));
  if (!r) return;
  renderCheck(r);
  loadSaved();
}

// ---- identify (platform modules + custom addresses) ----

function customRow(tx = '', rx = '') {
  const row = el('div', { class: 'dev-row' }, el('label', {}, 'tx ', el('input', { class: 'mono dev-tx', size: '4', maxlength: '3', value: tx })), el('label', {}, 'rx ', el('input', { class: 'mono dev-rx', size: '4', maxlength: '3', value: rx })));
  const remove = el('button', { class: 'ghost small' }, 'Remove');
  remove.addEventListener('click', () => row.remove());
  row.append(remove);
  return row;
}

function customModules() {
  const out = [];
  for (const row of document.querySelectorAll('#dev-custom .dev-row')) {
    const tx = row.querySelector('.dev-tx').value.trim();
    const rx = row.querySelector('.dev-rx').value.trim();
    if (!tx && !rx) continue;
    if (!/^[0-9a-fA-F]{3}$/.test(tx) || !/^[0-9a-fA-F]{3}$/.test(rx)) return null;
    out.push({ name: `Custom ${tx.toUpperCase()}`, tx: tx.toUpperCase(), rx: rx.toUpperCase() });
  }
  return out;
}

async function runIdentify() {
  const extra = customModules();
  if (!extra) return devError('Custom addresses are 3 hex digits each, like 70E and 778.');
  const r = await devRun('Identifying modules', (port) => window.obd.devIdentify(port, extra));
  if (!r) return;
  adoptModules(r.modules);
  $('dev-ident-out').replaceChildren(identTable(r.modules || []));
  loadSaved();
}

// ---- DID explorer ----

function renderSweep(r) {
  const dids = Object.entries(r.dids || {}).sort(([a], [b]) => parseInt(a, 16) - parseInt(b, 16));
  const refused = Object.entries(r.refused || {}).sort(([a], [b]) => parseInt(a, 16) - parseInt(b, 16));
  const out = [];
  if (r.stopped) out.push(el('div', { class: 'note' }, `Stopped early: ${r.asked} of ${r.total} DIDs asked.`));
  if (r.silent) out.push(el('div', { class: 'note' }, 'The module did not answer at all. Check the addresses, and that the ignition is on.'));
  out.push(el('p', { class: 'sub' }, `${r.tx}/${r.rx} · ${dids.length} readable · ${refused.length} refused · saved as ${orDash(r.id)}`));
  if (dids.length) {
    out.push(
      el(
        'div',
        { class: 'dev-scroll' },
        el(
          'table',
          { class: 'dev-table' },
          el('thead', {}, el('tr', {}, ['DID', 'Len', 'Data (hex)', 'ASCII'].map((h) => el('th', {}, h)))),
          el('tbody', {}, dids.map(([did, hex]) => el('tr', {}, el('td', {}, mono(did, 'code')), el('td', {}, String(hex.length / 2)), el('td', { class: 'hexcell' }, mono(hex)), el('td', {}, mono(asciiOf(hex)))))),
        ),
      ),
    );
  }
  if (refused.length) {
    out.push(el('h4', { class: 'dev-h' }, 'Refused'), el('div', { class: 'dev-refused' }, refused.map(([did, nrc]) => el('div', {}, mono(did, 'code'), el('span', { class: 'sub' }, `  ${nrcText(nrc)}`)))));
  }
  $('dev-sweep-out').replaceChildren(...out);
}

async function runSweep() {
  const tx = $('dev-sweep-tx').value.trim();
  const rx = $('dev-sweep-rx').value.trim();
  const from = $('dev-sweep-from').value.trim();
  const to = $('dev-sweep-to').value.trim();
  if (!/^[0-9a-fA-F]{3}$/.test(tx) || !/^[0-9a-fA-F]{3}$/.test(rx)) return devError('tx and rx are 3 hex digits, like 70E and 778.');
  if (!/^[0-9a-fA-F]{1,4}$/.test(from) || !/^[0-9a-fA-F]{1,4}$/.test(to)) return devError('from and to are hex numbers from 0000 to FFFF.');
  const lo = parseInt(from, 16);
  const hi = parseInt(to, 16);
  if (lo > hi) return devError('"from" must not be above "to".');
  const r = await devRun(`Sweeping ${tx.toUpperCase()}/${rx.toUpperCase()} ${from.toUpperCase()}-${to.toUpperCase()}`, (port) => window.obd.devSweep(port, { tx: tx.toUpperCase(), rx: rx.toUpperCase(), from: lo, to: hi }));
  if (!r) return;
  renderSweep(r);
  loadSaved();
}

// ---- find a setting (snapshot A / B / compare) ----

function snapInfo(which) {
  const s = dev.snaps[which];
  $(`dev-snap-${which}-info`).textContent = s ? `${s.id}${s.modules ? ` · ${s.modules.length} modules, ${countDids(s)} DIDs` : ''}` : '';
  updateCompare();
}

async function takeSnapshot(which) {
  const name = $(`dev-snap-${which}-name`).value.trim();
  if (!/^[\w-]{1,40}$/.test(name)) return devError('Snapshot name: 1-40 letters, digits, - or _.');
  const extra = [];
  for (const part of $('dev-snap-dids').value.split(/[\s,]+/).filter(Boolean)) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return devError(`"${part}" is not a hex DID (0000-FFFF).`);
    extra.push(parseInt(part, 16));
  }
  // Main picks the modules and their catalogue DIDs from the car's VIN; extra DIDs are added to each.
  const r = await devRun(`Taking snapshot ${which.toUpperCase()}`, (port) => window.obd.devSnapshot(port, { name, extraDids: [...new Set(extra)] }));
  if (!r) return;
  dev.snaps[which] = r;
  snapInfo(which);
  setStatus('dev-status', which === 'a' ? 'Snapshot A saved. Now change one setting in the car, then take snapshot B.' : 'Snapshot B saved. Press Compare.');
  loadSaved();
}

function bitsText(d) {
  return (d.bits || []).map((b) => `bit ${b.bit} (${hexVal(b.mask)}): ${b.before}→${b.after}`).join(', ');
}

function templateForm(index, d, row) {
  const moduleDefault = d.key || (String(d.name).match(/^(\w+)\s/) || [])[1] || '';
  const name = el('input', { class: 'dev-in-name', size: '24', maxlength: '80', placeholder: 'Setting name' });
  const category = el('select', { class: 'dev-select' }, ['Lights', 'Locking', 'Instruments', 'Comfort', 'Infotainment'].map((c) => el('option', { value: c }, c)));
  const moduleKey = el('input', { class: 'mono', size: '5', maxlength: '16', value: moduleDefault });
  const platform = el('input', { class: 'mono', size: '10', maxlength: '40', value: dev.platformId });
  const out = el('div', {});
  const go = el('button', { class: 'primary small' }, 'Generate');
  go.addEventListener('click', async () => {
    try {
      const { text } = await window.obd.devTemplate(dev.cmp.a, dev.cmp.b, index, { platform: platform.value.trim(), moduleKey: moduleKey.value.trim(), name: name.value, category: category.value });
      const copy = el('button', { class: 'ghost small' }, 'Copy');
      copy.addEventListener('click', async () => {
        try {
          await window.obd.devCopy(text);
          copy.textContent = 'Copied';
        } catch (err) {
          copy.textContent = 'Copy failed';
        }
        setTimeout(() => (copy.textContent = 'Copy'), 1500);
      });
      out.replaceChildren(el('pre', { class: 'dev-pre' }, text), el('div', { class: 'actions' }, copy));
      setStatus('dev-status', 'Template generated. It is unverified until written and read back on a real car.');
    } catch (err) {
      setStatus('dev-status', cleanError(err), true);
    }
  });
  return el(
    'tr',
    { class: 'dev-detail' },
    el(
      'td',
      { colspan: '6' },
      el(
        'div',
        { class: 'dev-form' },
        el('label', {}, 'Name ', name),
        el('label', {}, 'Category ', category),
        el('label', {}, 'Module key ', moduleKey),
        el('label', {}, 'Platform ', platform),
        go,
      ),
      out,
    ),
  );
}

function renderDiff(list) {
  if (!list.length) {
    $('dev-diff-out').replaceChildren(el('div', { class: 'none muted' }, 'No differences between A and B. Did the setting change, and is its DID in the snapshot (try the extra DIDs)?'));
    return;
  }
  const rows = list.flatMap((d, i) => {
    if (!Number.isInteger(d.byte)) {
      const what = d.lengthChanged ? `length changed: ${orDash(d.before)} → ${orDash(d.after)}` : d.added ? `only in B: ${orDash(d.after)}` : `only in A: ${orDash(d.before)}`;
      return [el('tr', {}, el('td', {}, d.name), el('td', {}, mono(didKey(d.did), 'code')), el('td', { colspan: '4', class: d.lengthChanged ? 'bad' : 'muted' }, d.error ? `${what} (${d.error})` : what))];
    }
    const make = el('button', { class: 'ghost small' }, 'Make feature template');
    const row = el('tr', {}, el('td', {}, d.name), el('td', {}, mono(didKey(d.did), 'code')), el('td', {}, mono(String(d.byte))), el('td', {}, mono(bitsText(d))), el('td', {}, mono(`${hexVal(d.before)} → ${hexVal(d.after)}`)), el('td', { class: 'row-actions' }, make));
    let form = null;
    make.addEventListener('click', () => {
      if (form) {
        form.remove();
        form = null;
        return;
      }
      form = templateForm(i, d, row);
      row.after(form);
    });
    return [row];
  });
  $('dev-diff-out').replaceChildren(
    el('p', { class: 'sub' }, `${list.length} changed byte${list.length === 1 ? '' : 's'}`),
    el('div', { class: 'dev-scroll' }, el('table', { class: 'dev-table' }, el('thead', {}, el('tr', {}, ['Module', 'DID', 'Byte', 'Bits changed', 'Before → after', ''].map((h) => el('th', {}, h)))), el('tbody', {}, rows))),
  );
}

async function runCompare() {
  if (!dev.snaps.a || !dev.snaps.b) return;
  try {
    dev.cmp = { a: dev.snaps.a.id, b: dev.snaps.b.id };
    renderDiff(await window.obd.devDiff(dev.cmp.a, dev.cmp.b));
    setStatus('dev-status', 'Compared.');
  } catch (err) {
    devError(cleanError(err));
  }
}

// ---- saved results ----

async function loadSaved() {
  try {
    const list = await window.obd.devList();
    renderSaved(Array.isArray(list) ? list : []);
  } catch (err) {
    devError(cleanError(err));
  }
}

function renderSaved(list) {
  const box = $('dev-saved-out');
  if (!list.length) return box.replaceChildren(el('div', { class: 'none muted' }, 'Nothing saved yet.'));
  box.replaceChildren(
    ...list.map((item) => {
      const { id, kind, name } = item;
      const when = item.at ? new Date(item.at).toLocaleString() : null;
      const view = el('button', { class: 'ghost small' }, 'View JSON');
      const actions = el('span', { class: 'row-actions' });
      const holder = el('div', {});
      view.addEventListener('click', async () => {
        if (holder.firstChild) return holder.replaceChildren();
        try {
          const rec = await window.obd.devLoad(id);
          // Transcripts are long and stay in the file: show their size instead.
          const text = JSON.stringify(rec, (k, v) => (k === 'transcript' && Array.isArray(v) ? `[${v.length} lines, kept in the file]` : v), 2);
          holder.replaceChildren(el('pre', { class: 'dev-pre' }, text.length > 60000 ? `${text.slice(0, 60000)}\n… (truncated)` : text));
        } catch (err) {
          devError(cleanError(err));
        }
      });
      actions.append(view);
      if (kind === 'snapshot') {
        for (const which of ['a', 'b']) {
          const use = el('button', { class: 'ghost small' }, `Use as ${which.toUpperCase()}`);
          use.addEventListener('click', () => {
            dev.snaps[which] = { id };
            snapInfo(which);
          });
          actions.append(use);
        }
      }
      return el('div', { class: 'dev-saved' }, el('div', { class: 'dev-saved-row' }, kind ? el('span', { class: 'chip' }, kind) : null, el('strong', {}, name || ''), mono(id, 'grow sub'), when ? el('span', { class: 'sub' }, when) : null, actions), holder);
    }),
  );
}

// ---------- wiring ----------

const STATUS_ID = { features: 'coding-status', dev: 'dev-status', live: 'live-status', checks: 'check-status', drives: 'drives-status' };
window.obd.onProgress((label) => setStatus(currentView === 'features' ? 'coding-status' : currentView === 'dev' ? 'dev-status' : 'status', `${label}…`));
window.obd.onLog(addLog);
for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => showView(t.dataset.view));
$('refresh').addEventListener('click', () => {
  portKey = '';
  loadPorts();
});
$('port').addEventListener('change', checkPortChoice);
window.obd.onAppError((msg) => setStatus(STATUS_ID[currentView] || 'status', msg, true));
$('coding-read').addEventListener('click', readCar);
$('coding-backups-btn').addEventListener('click', toggleBackups);
$('coding-write').addEventListener('click', writeNow);
$('coding-discard').addEventListener('click', discardPending);
$('coding-review-btn').addEventListener('click', () => {
  $('coding-review').hidden = !$('coding-review').hidden;
  renderTray();
});
// Notice the cable being plugged in or out.
setInterval(loadPorts, 3000);
$('scan').addEventListener('click', runScan);
$('copy').addEventListener('click', () => exportReport('copy'));
$('save-txt').addEventListener('click', () => exportReport('txt'));
$('save-pdf').addEventListener('click', () => exportReport('pdf'));
$('clear-open').addEventListener('click', openClearPanel);
$('clear-cancel').addEventListener('click', () => ($('clear-panel').hidden = true));
$('clear-run').addEventListener('click', runClear);
$('lookup-form').addEventListener('submit', runLookup);
$('lookup').addEventListener('input', () => {
  if (!$('lookup').value.trim()) $('lookup-result').hidden = true;
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') $('lookup-result').hidden = true;
});
document.addEventListener('click', (ev) => {
  if (!$('lookup-form').contains(ev.target)) $('lookup-result').hidden = true;
});
$('dash-live').addEventListener('click', toggleLive);
$('dash-faults').addEventListener('click', () => showView('faults'));
$('dash-clear').addEventListener('click', () => {
  showView('faults');
  openClearPanel();
});
$('dash-freeze').addEventListener('click', () => {
  showView('faults');
  const ff = document.querySelector('.freeze');
  if (ff) ff.scrollIntoView({ block: 'start', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
});
$('dash-pdf').addEventListener('click', () => exportReport('pdf'));
$('log-copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText(logLines.join('\n'));
  setStatus('status', 'Log copied.');
});
$('car-rename').addEventListener('click', () => openRename($('car-rename-form'), $('car-rename-input'), currentReport && currentReport.carNamed ? currentReport.carName : ''));
$('car-rename-cancel').addEventListener('click', () => ($('car-rename-form').hidden = true));
$('car-rename-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!currentReport) return;
  try {
    await saveCarName(currentReport.carKey || currentReport.vin, $('car-rename-input').value);
    setStatus('status', 'Car name saved.');
  } catch (err) {
    setStatus('status', cleanError(err), true);
  }
});
$('live-toggle').addEventListener('click', toggleLive);
$('live-csv').addEventListener('click', saveLiveCsv);
$('live-open').addEventListener('click', () => liveState.saved && openDrive(liveState.saved.id));
$('units').addEventListener('change', changeUnits);
$('live-reset').addEventListener('click', () => {
  liveState.peaks = {};
});
buildLamps();
for (const l of LAMPS) setLamp(l.key, { state: 'unread', said: '' });
buildDials();
setDials('dash', {});
setDials('live', {});
renderTiles();
// Developer panel: hidden unless --dev or Ctrl+Shift+D (remembered in localStorage).
$('dev-adapter-btn').addEventListener('click', runAdapter);
$('dev-check-btn').addEventListener('click', runCheck);
$('dev-ident-btn').addEventListener('click', runIdentify);
$('dev-custom-add').addEventListener('click', () => $('dev-custom').append(customRow()));
$('dev-sweep-btn').addEventListener('click', runSweep);
$('dev-sweep-mod').addEventListener('change', () => {
  const [tx, rx] = $('dev-sweep-mod').value.split('/');
  if (tx && rx) {
    $('dev-sweep-tx').value = tx;
    $('dev-sweep-rx').value = rx;
  }
});
$('dev-snap-a').addEventListener('click', () => takeSnapshot('a'));
$('dev-snap-b').addEventListener('click', () => takeSnapshot('b'));
$('dev-compare').addEventListener('click', runCompare);
$('dev-saved-refresh').addEventListener('click', loadSaved);
$('dev-cancel').addEventListener('click', () => window.obd.devCancel());
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'd') {
    e.preventDefault();
    setDevVisible(!dev.visible, true);
    if (dev.visible) showView('dev');
  }
});
initDev();
buildGauges();
loadPorts();
window.obd.settings().then((s) => applyUnits(s.units));
