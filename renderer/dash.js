// Dashboard: tiles, dials and the summary of the last scan.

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
