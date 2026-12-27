// Live data: gauges, graphs and the live session itself (guided checks use it too).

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

// ---------- wiring ----------

$('live-toggle').addEventListener('click', toggleLive);
$('live-csv').addEventListener('click', saveLiveCsv);
$('live-open').addEventListener('click', () => liveState.saved && openDrive(liveState.saved.id));
$('units').addEventListener('change', changeUnits);
$('live-reset').addEventListener('click', () => {
  liveState.peaks = {};
});
buildGauges();
