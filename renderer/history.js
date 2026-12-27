// History: saved scans per car, battery trend and fault timeline.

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

onView.history = renderHistory;
