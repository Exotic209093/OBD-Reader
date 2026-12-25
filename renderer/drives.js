// Drives: recorded live sessions and guided check results. Loaded after
// renderer.js and shares its helpers ($, el, fill, setStatus, units...).

const WHEN_SHORT = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
const duration = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.round(s)} s`);
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

// A check's result: what it found, what to do, the numbers behind it.
function resultBlock(result) {
  return el(
    'div',
    { class: 'check-verdict' },
    el('div', { class: 'head' }, el('h3', {}, result.title), el('span', { class: `badge ${result.badge ? '' : result.overall}` }, result.badge || SEVERITY[result.overall].label)),
    el('ul', { class: 'findings' }, result.findings.map((f) => el('li', { class: f.severity }, f.text))),
    result.fixes.length ? el('div', {}, el('h4', {}, 'What to do'), el('ul', { class: 'fixes' }, result.fixes.map((f) => el('li', {}, f)))) : null,
    result.numbers.length ? el('dl', { class: 'spec' }, result.numbers.flatMap((n) => [el('dt', {}, n.label), el('dd', {}, n.value)])) : null,
  );
}

// ---- list ----

function driveRow(rec) {
  const s = rec.summary || {};
  const open = el('button', { class: 'ghost small' }, 'Open');
  const del = el('button', { class: 'ghost small danger' }, 'Delete');
  open.addEventListener('click', () => openDrive(rec.id));
  del.addEventListener('click', async () => {
    if (!confirm('Delete this recording?')) return;
    await window.obd.removeRecording(rec.id);
    if (drive.rec && drive.rec.id === rec.id) closeDrive();
    renderDrives();
  });
  const what = rec.result ? el('span', { class: `result-mark ${rec.result.overall}` }, `${rec.title}: ${rec.result.title}`) : rec.title || 'Drive';
  return el(
    'tr',
    {},
    el('td', {}, new Date(rec.startedAt).toLocaleString('en-GB', WHEN_SHORT)),
    el('td', {}, what, el('div', { class: 'sub' }, rec.carName)),
    el('td', { class: 'num' }, duration(s.seconds || 0)),
    el('td', { class: 'num' }, s.km > 0.05 ? distText(s.km, 1) : '–'),
    el('td', { class: 'num' }, s.peaks && s.peaks.speed > 0 ? speedText(s.peaks.speed) : '–'),
    el('td', { class: 'num' }, s.events && s.events.length ? el('span', { class: 'warn-text' }, String(s.events.length)) : '–'),
    el('td', { class: 'row-actions' }, open, del),
  );
}

async function renderDrives() {
  const box = $('drive-list');
  try {
    const list = await window.obd.recordings();
    if (!list.length) return fill(box, el('div', { class: 'empty-note' }, 'No drives yet. Press Start on Live data and it is recorded here by itself.'));
    fill(box,
      el('table', {},
        el('thead', {}, el('tr', {}, el('th', {}, 'Started'), el('th', {}, 'What'), el('th', { class: 'num' }, 'Length'), el('th', { class: 'num' }, 'Distance'), el('th', { class: 'num' }, 'Top speed'), el('th', { class: 'num' }, 'Alerts'), el('th', {}, ''))),
        el('tbody', {}, list.map(driveRow))),
    );
  } catch (err) {
    setStatus('drives-status', cleanError(err), true);
  }
}

// ---- one drive ----

// Strips from top to bottom. zero: the scale starts at 0.
const STRIPS = [
  { key: 'speed', label: 'Road speed', zero: true, conv: (v) => toUnit(v), fmt: (v) => speedText(v) },
  { key: 'rpm', label: 'Engine speed', zero: true, fmt: (v) => `${Math.round(v).toLocaleString('en-GB')} rpm` },
  { key: 'load', label: 'Engine load', zero: true, fmt: (v) => `${Math.round(v)} %` },
  { key: 'boost', label: 'Boost', fmt: (v) => `${v.toFixed(2)} bar` },
  { key: 'coolant', label: 'Coolant', fmt: (v) => `${Math.round(v)} °C` },
  { key: 'voltage', label: 'Battery', fmt: (v) => `${v.toFixed(1)} V` },
  { key: 'throttle', label: 'Throttle', zero: true, fmt: (v) => `${Math.round(v)} %` },
  { key: 'stft', label: 'Short trim, bank 1', fmt: (v) => `${v.toFixed(1)} %` },
  { key: 'ltft', label: 'Long trim, bank 1', fmt: (v) => `${v.toFixed(1)} %` },
  { key: 'stft2', label: 'Short trim, bank 2', fmt: (v) => `${v.toFixed(1)} %` },
  { key: 'ltft2', label: 'Long trim, bank 2', fmt: (v) => `${v.toFixed(1)} %` },
  { key: 'iat', label: 'Intake air', fmt: (v) => `${Math.round(v)} °C` },
  { key: 'oilTemp', label: 'Oil', fmt: (v) => `${Math.round(v)} °C` },
  { key: 'maf', label: 'Air flow', zero: true, fmt: (v) => `${v.toFixed(1)} g/s` },
  { key: 'timing', label: 'Ignition timing', fmt: (v) => `${v.toFixed(1)}°` },
  { key: 'boostTarget', label: 'Boost asked for', fmt: (v) => `${v.toFixed(2)} bar` },
  { key: 'chargeBoost', label: 'Boost before throttle', fmt: (v) => `${v.toFixed(2)} bar` },
  { key: 'railPressure', label: 'Fuel rail pressure', zero: true, fmt: (v) => `${Math.round(v)} bar` },
  { key: 'railTarget', label: 'Rail pressure asked for', zero: true, fmt: (v) => `${Math.round(v)} bar` },
  { key: 'lambda', label: 'Mixture (lambda)', fmt: (v) => v.toFixed(3) },
  { key: 'lambdaCommanded', label: 'Mixture asked for', fmt: (v) => v.toFixed(3) },
  ...[1, 2, 3, 4].map((n) => ({ key: `knock${n}`, label: `Timing pulled, cyl ${n}`, fmt: (v) => `${v.toFixed(1)}°` })),
  { key: 'torque', label: 'Torque', fmt: (v) => `${Math.round(v)} Nm` },
  { key: 'torqueRequest', label: 'Torque asked for', fmt: (v) => `${Math.round(v)} Nm` },
  { key: 'wastegate', label: 'Wastegate', zero: true, fmt: (v) => `${Math.round(v)} %` },
  { key: 'wastegateTarget', label: 'Wastegate asked for', zero: true, fmt: (v) => `${Math.round(v)} %` },
  { key: 'turboSpeed', label: 'Turbo speed', zero: true, fmt: (v) => `${Math.round(v)} thousand rpm` },
  { key: 'injectionTime', label: 'Injection time', zero: true, fmt: (v) => `${v.toFixed(2)} ms` },
  ...['14', '15', '16', '17', '18', '19', '1A', '1B'].map((p) => ({ key: `o2_${p}`, o2: true, zero: true, fmt: (v) => `${v.toFixed(2)} V` })),
];
const FIRST_STRIPS = 6;
const GAP_MS = 5000; // a longer silence breaks the line

const drive = { rec: null, strips: [], cursor: 0, all: false };

function closeDrive() {
  drive.rec = null;
  $('drive-open').hidden = true;
  $('drive-list').hidden = false;
}

async function openDrive(id) {
  try {
    drive.rec = await window.obd.recording(id);
    drive.all = false;
    drive.cursor = 0;
    if (currentView !== 'drives') showView('drives');
    $('drive-open').hidden = false;
    $('drive-list').hidden = true;
    setStatus('drives-status', '');
    renderDrive();
    document.querySelector('main').scrollTop = 0;
  } catch (err) {
    setStatus('drives-status', cleanError(err), true);
  }
}

function summaryCards(rec) {
  const s = rec.summary;
  const out = [card('Length', duration(s.seconds))];
  if (s.km > 0.05) out.push(card('Distance', distText(s.km, 1)));
  if (s.movingKmh) out.push(card('Average while moving', speedText(s.movingKmh)));
  if (s.peaks.speed > 0) out.push(card('Top speed', speedText(s.peaks.speed)));
  if (s.idleSeconds > 5) out.push(card('Standing with the engine on', duration(s.idleSeconds)));
  if (s.litres !== null && s.km > 1) out.push(card(s.fuelEstimated ? 'Fuel economy (rough)' : 'Fuel economy', economyText(s.km, s.litres)));
  if (isNumber(s.peaks.rpm)) out.push(card('Highest engine speed', `${Math.round(s.peaks.rpm).toLocaleString('en-GB')} rpm`));
  if (s.peaks.boost > 0.1) out.push(card('Highest boost', `${s.peaks.boost.toFixed(2)} bar`));
  if (isNumber(s.peaks.coolant)) out.push(card('Highest coolant', `${Math.round(s.peaks.coolant)} °C`, s.peaks.coolant >= 110 ? 'warn' : ''));
  if (isNumber(s.lowestRunning)) out.push(card('Lowest battery, engine on', `${s.lowestRunning.toFixed(1)} V`, s.lowestRunning < 12.8 ? 'warn' : ''));
  return el('div', { class: 'cards' }, out);
}

function eventsPanel(rec) {
  const events = rec.summary.events;
  if (!events.length) return null;
  return el('section', { class: 'panel' }, el('header', { class: 'panel-head' }, el('h2', {}, 'Worth a look')),
    el('ul', { class: 'events' }, events.map((e) => {
      const at = el('button', { class: 'link', title: 'Show this moment in the graphs' }, clock((e.t - rec.samples[0].t) / 1000));
      at.addEventListener('click', () => {
        setCursor(rec.samples.findIndex((s) => s.t >= e.t));
        $('drive-graphs').scrollIntoView({ block: 'start', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
      });
      return el('li', { class: e.severity }, at, el('div', {}, el('strong', {}, e.title), el('div', { class: 'sub' }, e.what)));
    })));
}

function runsPanel(rec) {
  const runs = rec.summary.runs.filter((r) => r.units === units);
  if (!runs.length) return null;
  return el('section', { class: 'panel' }, el('header', { class: 'panel-head' }, el('h2', {}, 'Acceleration')),
    el('dl', { class: 'spec' }, runs.flatMap((r) => [el('dt', {}, r.label), el('dd', {}, `${r.seconds.toFixed(1)} s, give or take ${r.plusMinus.toFixed(1)} s`)])));
}

function renderDrive() {
  const rec = drive.rec;
  const back = el('button', {}, 'All drives');
  back.addEventListener('click', () => {
    closeDrive();
    renderDrives();
  });
  const csv = el('button', {}, 'Save CSV');
  csv.addEventListener('click', async () => {
    try {
      const file = await window.obd.saveRecordingCsv(rec.id);
      if (file) setStatus('drives-status', `Saved ${file}`);
    } catch (err) {
      setStatus('drives-status', cleanError(err), true);
    }
  });
  const graphs = el('section', { class: 'panel', id: 'drive-graphs' });
  const pair = [eventsPanel(rec), runsPanel(rec)].filter(Boolean);
  fill($('drive-open'),
    el('header', { class: 'view-head' },
      el('div', {}, el('h3', { class: 'drive-title' }, `${rec.title || 'Drive'}, ${when(rec.startedAt)}`), el('p', { class: 'sub' }, `${rec.carName}. ${rec.protocol}.`)),
      el('div', { class: 'actions' }, back, csv)),
    rec.result ? el('section', { class: 'panel' }, resultBlock(rec.result)) : null,
    el('section', { class: 'panel' }, summaryCards(rec)),
    pair.length === 2 ? el('div', { class: 'dash-pair' }, pair) : pair[0],
    routePanel(rec),
    graphs,
  );
  renderGraphs(graphs);
}

// Room beside the line for the scale ends, and for half the dot at the right (CSS px).
const STRIP_LEFT = 40;
const STRIP_RIGHT = 6;

function renderGraphs(box) {
  const { rec } = drive;
  const names = rec.o2Layout === '1D' ? O2_1D : O2_13;
  // Values that never change tell nothing in a graph, except the main ones.
  const present = STRIPS.filter((s, i) => {
    const list = rec.samples.map((x) => x.values[s.key]).filter(isNumber);
    return list.length > 1 && (i < FIRST_STRIPS || Math.max(...list) !== Math.min(...list));
  });
  const shown = drive.all ? present : present.slice(0, FIRST_STRIPS);
  const more = el('button', { class: 'small' }, drive.all ? 'Show fewer' : `Show all ${present.length} values`);
  more.addEventListener('click', () => {
    drive.all = !drive.all;
    renderGraphs(box);
  });
  const slider = el('input', { type: 'range', id: 'drive-time', min: '0', max: String(rec.samples.length - 1), value: String(drive.cursor), 'aria-label': 'Moment in the drive' });
  slider.addEventListener('input', () => setCursor(Number(slider.value)));
  drive.strips = shown.map((spec) => {
    const canvas = el('canvas', { height: '64', role: 'img', 'aria-label': `${spec.label || names[spec.key]} over the drive` });
    const value = el('span', { class: 'v' }, '');
    const move = (ev) => {
      const rect = canvas.getBoundingClientRect();
      const t0 = rec.samples[0].t;
      const t = t0 + ((ev.clientX - rect.left - STRIP_LEFT) / (rect.width - STRIP_LEFT - STRIP_RIGHT)) * (rec.samples.at(-1).t - t0);
      const i = rec.samples.findIndex((s) => s.t >= t);
      setCursor(i < 0 ? rec.samples.length - 1 : i);
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerdown', move);
    return { ...spec, canvas, value, row: el('div', { class: 'strip-row' }, el('div', { class: 'strip-k' }, spec.label || names[spec.key], value), canvas) };
  });
  fill(box,
    el('header', { class: 'panel-head' }, el('h2', {}, 'Replay'), present.length > FIRST_STRIPS ? more : null),
    el('p', { class: 'sub' }, 'Move along any graph, or use the slider, to read every value at that moment.'),
    el('div', { class: 'strips' }, drive.strips.map((s) => s.row)),
    el('div', { class: 'strip-row strip-time' }, el('div', { class: 'strip-k' }, 'Time', el('span', { class: 'v', id: 'drive-clock' }, '')), slider),
  );
  setCursor(drive.cursor);
}

function drawStrip(spec) {
  const { canvas } = spec;
  const samples = drive.rec.samples;
  const dpr = devicePixelRatio;
  const w = (canvas.width = canvas.clientWidth * dpr);
  const h = (canvas.height = canvas.clientHeight * dpr);
  const ctx = canvas.getContext('2d');
  const conv = spec.conv || ((v) => v);
  const points = samples.filter((s) => isNumber(s.values[spec.key])).map((s) => ({ t: s.t, v: conv(s.values[spec.key]) }));
  if (points.length < 2) return;
  const vs = points.map((p) => p.v);
  let lo = Math.min(...vs);
  let hi = Math.max(...vs);
  if (spec.zero) lo = Math.min(0, lo);
  if (hi - lo < 1e-6) (lo -= 1), (hi += 1);
  const pad = 6 * dpr;
  const t0 = samples[0].t;
  const span = Math.max(1, samples.at(-1).t - t0);
  const left = STRIP_LEFT * dpr;
  const x = (t) => left + ((t - t0) / span) * (w - left - STRIP_RIGHT * dpr);
  const y = (v) => h - pad - ((v - lo) / (hi - lo)) * (h - 2 * pad);
  ctx.strokeStyle = cssVar('--rule-soft');
  ctx.lineWidth = dpr;
  for (const v of [lo, hi]) {
    ctx.beginPath();
    ctx.moveTo(left, y(v));
    ctx.lineTo(w, y(v));
    ctx.stroke();
  }
  ctx.strokeStyle = SERIES[0];
  ctx.lineWidth = 2 * dpr;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  points.forEach((p, i) => (i && p.t - points[i - 1].t <= GAP_MS * Math.max(1, span / 3600000) ? ctx.lineTo(x(p.t), y(p.v)) : ctx.moveTo(x(p.t), y(p.v))));
  ctx.stroke();
  // Scale ends, left of the line.
  ctx.font = `${11 * dpr}px Bahnschrift, sans-serif`;
  const digits = hi - lo < 3 ? 2 : hi - lo < 20 ? 1 : 0;
  for (const [v, base] of [[hi, pad + 9 * dpr], [lo, h - pad - 2 * dpr]]) {
    const text = v.toLocaleString('en-GB', { maximumFractionDigits: digits });
    ctx.fillStyle = cssVar('--ink-2');
    ctx.fillText(text, 2 * dpr, base);
  }
  const now = samples[drive.cursor];
  ctx.strokeStyle = cssVar('--ink-2');
  ctx.lineWidth = dpr;
  ctx.beginPath();
  ctx.moveTo(x(now.t), 0);
  ctx.lineTo(x(now.t), h);
  ctx.stroke();
  if (isNumber(now.values[spec.key])) {
    ctx.beginPath();
    ctx.arc(x(now.t), y(conv(now.values[spec.key])), 4 * dpr, 0, Math.PI * 2);
    ctx.fillStyle = SERIES[0];
    ctx.strokeStyle = cssVar('--panel');
    ctx.lineWidth = 2 * dpr;
    ctx.fill();
    ctx.stroke();
  }
}

let cursorQueued = false;
function setCursor(i) {
  drive.cursor = Math.min(Math.max(0, i), drive.rec.samples.length - 1);
  if (cursorQueued) return;
  cursorQueued = true;
  requestAnimationFrame(() => {
    cursorQueued = false;
    if (!drive.rec || !$('drive-time')) return;
    const now = drive.rec.samples[drive.cursor];
    const at = (now.t - drive.rec.samples[0].t) / 1000;
    $('drive-time').value = String(drive.cursor);
    $('drive-time').setAttribute('aria-valuetext', duration(at));
    $('drive-clock').textContent = clock(at);
    for (const s of drive.strips) {
      const v = now.values[s.key];
      s.value.textContent = isNumber(v) ? s.fmt(v) : '–';
      drawStrip(s);
    }
    drawRoute();
  });
}

window.addEventListener('resize', () => {
  if (drive.rec && currentView === 'drives') setCursor(drive.cursor);
});
onView.drives = () => (drive.rec ? setCursor(drive.cursor) : renderDrives());
onUnits.push(() => {
  if (drive.rec) renderDrive();
  else if (currentView === 'drives') renderDrives();
});
