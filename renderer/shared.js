// Helpers and state every view uses. Loaded first; the files after it share
// one global scope (plain scripts, no build step), so names must be unique.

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

// Hooks for the views, each in its own file.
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

// Module data as shown in Features and the developer panel.
const didKey = (d) => (typeof d === 'number' ? d : parseInt(d, 16)).toString(16).toUpperCase().padStart(4, '0');
const hexByte = (n) => n.toString(16).toUpperCase().padStart(2, '0');
const bytesOf = (hex) => hex.match(/../g) || [];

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
}
