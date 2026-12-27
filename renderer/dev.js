// Developer panel.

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
  if (!on && currentView === 'dev') showView('dash');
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

function templateForm(index, d) {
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
      form = templateForm(i, d);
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
onView.dev = loadSaved;
