// The warning lamps and the status strip at the top.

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
