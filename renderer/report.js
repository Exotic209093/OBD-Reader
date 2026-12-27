// The scan report (Faults, Tests, Info), running a scan, clearing codes, exports,
// the fault code lookup, car names and the Console log.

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

// ---------- wiring ----------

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
