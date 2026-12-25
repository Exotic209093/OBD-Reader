// The route of a recorded drive, coloured by a reading. Loaded after drives.js
// and shares its helpers and `drive` (the open recording and the moment picked).
// Positions come from a phone's GPX file (src/gps.js); street pictures only
// after "Show streets", through the main process (src/mapTiles.js).

const worstKnock = (v) => {
  const list = [v.knock1, v.knock2, v.knock3, v.knock4].filter(isNumber);
  return list.length ? Math.max(0, -Math.min(...list)) : undefined;
};

// value: from a sample's values. atLeast: smallest top of the scale, so noise
// on a quiet drive isn't painted as if it mattered.
const ROUTE_COLOURS = [
  { key: 'speed', label: 'Road speed', zero: true, value: (v) => v.speed, fmt: (v) => speedText(v) },
  { key: 'boost', label: 'Boost', zero: true, value: (v) => (isNumber(v.boost) ? Math.max(0, v.boost) : undefined), fmt: (v) => `${v.toFixed(2)} bar`, atLeast: 0.5 },
  { key: 'knock', label: 'Timing pulled, worst cylinder', zero: true, value: worstKnock, fmt: (v) => `${v.toFixed(1)}°`, atLeast: 3 },
  { key: 'rail', label: 'Fuel pressure below target', zero: true, value: (v) => (isNumber(v.railPressure) && isNumber(v.railTarget) ? Math.max(0, v.railTarget - v.railPressure) : undefined), fmt: (v) => `${Math.round(v)} bar`, atLeast: 20 },
  { key: 'lambda', label: 'Mixture (lambda), higher is leaner', value: (v) => (isNumber(v.lambda) ? Math.min(1.3, v.lambda) : undefined), fmt: (v) => (v >= 1.3 ? '1.3 or more' : v.toFixed(2)) },
  { key: 'stft', label: 'Short fuel trim, bank 1', value: (v) => v.stft, fmt: (v) => `${v.toFixed(1)} %` },
  { key: 'throttle', label: 'Throttle', zero: true, value: (v) => v.throttle, fmt: (v) => `${Math.round(v)} %` },
  { key: 'rpm', label: 'Engine speed', zero: true, value: (v) => v.rpm, fmt: (v) => `${Math.round(v).toLocaleString('en-GB')} rpm` },
  { key: 'iat', label: 'Intake air', value: (v) => v.iat, fmt: (v) => `${Math.round(v)} °C` },
];

// Read out beside the map for the moment picked.
const ROUTE_READOUT = [
  ['Road speed', (v) => (isNumber(v.speed) ? speedText(v.speed) : null)],
  ['Engine speed', (v) => (isNumber(v.rpm) ? `${Math.round(v.rpm).toLocaleString('en-GB')} rpm` : null)],
  ['Throttle', (v) => (isNumber(v.throttle) ? `${Math.round(v.throttle)} %` : null)],
  ['Boost', (v) => (isNumber(v.boost) ? `${v.boost.toFixed(2)}${isNumber(v.boostTarget) ? ` of ${v.boostTarget.toFixed(2)}` : ''} bar` : null)],
  ['Fuel rail', (v) => (isNumber(v.railPressure) ? `${Math.round(v.railPressure)}${isNumber(v.railTarget) ? ` of ${Math.round(v.railTarget)}` : ''} bar` : null)],
  ['Lambda', (v) => (isNumber(v.lambda) ? `${v.lambda.toFixed(2)}${isNumber(v.lambdaCommanded) ? ` of ${v.lambdaCommanded.toFixed(2)}` : ''}` : null)],
  ['Timing pulled', (v) => (worstKnock(v) === undefined ? null : `${worstKnock(v).toFixed(1)}°`)],
  ['Intake air', (v) => (isNumber(v.iat) ? `${Math.round(v.iat)} °C` : null)],
];

const TILE = 256;
const MAX_TILE_ZOOM = 18;
const MIN_VIEW_ZOOM = 2;
const MAX_VIEW_ZOOM = 19;
const NEAR_PX = 24; // how close the pointer must be to the route to pick a moment

// moved: the user has dragged or zoomed, so a resize must not fit the route again.
const routeMap = { id: null, colour: 'speed', streets: false, view: null, moved: false, canvas: null, tiles: new Map(), world: [], failed: false };

// Web Mercator, the whole world as 0..1 in both directions.
function toWorld([lat, lon]) {
  const s = Math.sin((lat * Math.PI) / 180);
  return { x: (lon + 180) / 360, y: 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI) };
}

function mixColour(stops, f) {
  const at = Math.min(0.9999, Math.max(0, f)) * (stops.length - 1);
  const [a, b] = [stops[Math.floor(at)], stops[Math.floor(at) + 1]];
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * (at % 1))).join(',')})`;
}
const heatStops = () => ['--heat-0', '--heat-1', '--heat-2'].map((n) => cssVar(n).trim().slice(1).match(/../g).map((h) => parseInt(h, 16)));

// The chosen reading along the route: { spec, values, lo, hi, top (index of the highest) }.
function routeScale(rec) {
  const has = ROUTE_COLOURS.filter((c) => rec.samples.some((s, i) => rec.gps.route[i] && isNumber(c.value(s.values))));
  const spec = has.find((c) => c.key === routeMap.colour) || has[0];
  if (!spec) return null;
  const values = rec.samples.map((s, i) => (rec.gps.route[i] ? spec.value(s.values) : undefined));
  let top = -1;
  let lo = Infinity;
  values.forEach((v, i) => {
    if (!isNumber(v)) return;
    if (top < 0 || v > values[top]) top = i;
    if (v < lo) lo = v;
  });
  if (spec.zero) lo = 0;
  const hi = Math.max(values[top], spec.atLeast || 0, lo + 1e-6);
  return { has, spec, values, lo, hi, top };
}

// ---- the panel ----

async function addRoute(button) {
  button.disabled = true;
  setStatus('drives-status', '');
  try {
    const rec = await window.obd.addGps(drive.rec.id);
    if (rec) {
      drive.rec = rec;
      drive.cursor = Math.min(drive.cursor, rec.samples.length - 1);
      routeMap.id = null;
      renderDrive();
    }
  } catch (err) {
    setStatus('drives-status', cleanError(err), true);
  } finally {
    button.disabled = false;
  }
}

function matchText({ by, coverage }) {
  const part = coverage < 0.95 ? ` It covers ${Math.round(coverage * 100)} % of the drive.` : '';
  return by === 'speed'
    ? `Lined up with the car by comparing the two speeds.${part}`
    : `Lined up by clock only, because the speeds couldn't be compared well. Positions can be a few seconds out.${part}`;
}

function routePanel(rec) {
  const add = el('button', {}, 'Add GPS file');
  add.addEventListener('click', () => addRoute(add));
  if (!rec.gps) {
    routeMap.canvas = null;
    return el('section', { class: 'panel', id: 'drive-route' },
      el('header', { class: 'panel-head' }, el('h2', {}, 'Route'), add),
      el('p', { class: 'sub' }, 'See where on the drive each reading happened. Record the drive with a GPS logging app on your phone, save it as a GPX file and add it here. It stays on this computer.'));
  }
  // Streets are asked for again for every drive that is opened.
  if (routeMap.id !== rec.id) Object.assign(routeMap, { id: rec.id, streets: false, view: null, moved: false, failed: false });
  routeMap.world = rec.gps.route.map((p) => p && toWorld(p));
  const scale = (routeMap.scale = routeScale(rec));

  const colour = el('select', { id: 'route-colour', 'aria-label': 'Colour the route by' }, scale ? scale.has.map((c) => el('option', { value: c.key }, c.label)) : []);
  if (scale) colour.value = scale.spec.key;
  const canvas = (routeMap.canvas = el('canvas', { id: 'route-map', role: 'img', 'aria-label': 'Route of the drive' }));
  const button = (text, run, attrs = {}) => {
    const b = el('button', { class: 'small', ...attrs }, text);
    b.addEventListener('click', run);
    return b;
  };
  const streets = button(routeMap.streets ? 'Hide streets' : 'Show streets', () => {
    routeMap.streets = !routeMap.streets;
    routeMap.failed = false;
    routeMap.tiles.clear();
    streets.textContent = routeMap.streets ? 'Hide streets' : 'Show streets';
    drawRoute();
  }, { id: 'route-streets', title: 'Downloads the street map from OpenStreetMap, which can tell roughly where the drive was' });
  colour.addEventListener('change', () => {
    routeMap.colour = colour.value;
    routeMap.scale = routeScale(rec);
    fillRouteKey();
    drawRoute();
  });
  routePointer(canvas);
  const remove = button('Remove route', async () => {
    if (!confirm('Remove the route from this drive? The recording itself stays.')) return;
    try {
      drive.rec = await window.obd.removeGps(rec.id);
      renderDrive();
    } catch (err) {
      setStatus('drives-status', cleanError(err), true);
    }
  });
  requestAnimationFrame(() => {
    if (routeMap.canvas !== canvas) return;
    fillRouteKey();
    drawRoute();
  });
  return el('section', { class: 'panel', id: 'drive-route' },
    el('header', { class: 'panel-head' }, el('h2', {}, 'Route'), el('div', { class: 'actions' }, streets, remove)),
    el('div', { class: 'route-tools' }, el('label', { for: 'route-colour' }, 'Colour by'), colour,
      button('+', () => zoomRoute(1), { 'aria-label': 'Zoom in' }), button('−', () => zoomRoute(-1), { 'aria-label': 'Zoom out' }),
      button('Whole route', () => {
        routeMap.moved = false;
        drawRoute();
      })),
    el('div', { class: 'route-pair' },
      el('div', { class: 'route-box' }, canvas, el('p', { class: 'route-credit', id: 'route-credit', hidden: '' }, 'Map © OpenStreetMap contributors')),
      el('dl', { class: 'spec route-readout', id: 'route-readout' })),
    el('div', { class: 'route-key', id: 'route-key' }),
    el('p', { class: 'sub' }, `Point at the route to read that moment here and in the graphs below. Drag to move the map. ${matchText(rec.gps.match)}`));
}

// The colour scale, and a way to jump to where the reading was highest.
function fillRouteKey() {
  const { scale } = routeMap;
  if (!scale) return fill($('route-key'), el('span', { class: 'sub' }, 'No readings along this route.'));
  const { spec, values, lo, hi, top } = scale;
  const jump = el('button', { class: 'link', id: 'route-top' }, `Highest: ${spec.fmt(values[top])}`);
  jump.addEventListener('click', () => setCursor(top));
  fill($('route-key'), el('span', {}, spec.fmt(lo)), el('span', { class: 'route-bar', 'aria-hidden': 'true' }), el('span', {}, spec.fmt(hi)), jump);
}

function fillRouteReadout() {
  const now = drive.rec.samples[drive.cursor];
  const rows = ROUTE_READOUT.map(([label, get]) => [label, get(now.values)]).filter(([, text]) => text !== null);
  fill($('route-readout'), rows.flatMap(([label, text]) => [el('dt', {}, label), el('dd', {}, text)]));
}

// ---- moving about ----

function fitRoute(w, h) {
  const points = routeMap.world.filter(Boolean);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const min = (l) => l.reduce((a, b) => Math.min(a, b), Infinity);
  const max = (l) => l.reduce((a, b) => Math.max(a, b), -Infinity);
  const [x0, x1, y0, y1] = [min(xs), max(xs), min(ys), max(ys)];
  const pad = 28;
  const zoom = Math.log2(Math.min((w - 2 * pad) / (TILE * Math.max(x1 - x0, 1e-9)), (h - 2 * pad) / (TILE * Math.max(y1 - y0, 1e-9))));
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, zoom: Math.min(17, Math.max(MIN_VIEW_ZOOM, zoom)) };
}

// at: { x, y } on the canvas that stays put, or the middle.
function zoomRoute(by, at = null) {
  const { canvas, view } = routeMap;
  if (!canvas || !view) return;
  const zoom = Math.min(MAX_VIEW_ZOOM, Math.max(MIN_VIEW_ZOOM, view.zoom + by));
  if (at) {
    const dx = at.x - canvas.clientWidth / 2;
    const dy = at.y - canvas.clientHeight / 2;
    const shift = 1 / (TILE * 2 ** view.zoom) - 1 / (TILE * 2 ** zoom);
    view.x += dx * shift;
    view.y += dy * shift;
  }
  view.zoom = zoom;
  routeMap.moved = true;
  drawRoute();
}

const onCanvas = (p, { canvas, view }) => {
  const size = TILE * 2 ** view.zoom;
  return { x: (p.x - view.x) * size + canvas.clientWidth / 2, y: (p.y - view.y) * size + canvas.clientHeight / 2 };
};

function nearestMoment(at) {
  let best = -1;
  let dist = NEAR_PX ** 2;
  routeMap.world.forEach((p, i) => {
    if (!p) return;
    const c = onCanvas(p, routeMap);
    const d = (c.x - at.x) ** 2 + (c.y - at.y) ** 2;
    if (d < dist) [best, dist] = [i, d];
  });
  return best;
}

function routePointer(canvas) {
  let from = null;
  const at = (ev) => {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };
  const pick = (ev) => {
    const i = nearestMoment(at(ev));
    if (i >= 0) setCursor(i);
  };
  canvas.addEventListener('pointerdown', (ev) => {
    if (!routeMap.view) return;
    canvas.setPointerCapture(ev.pointerId);
    from = { ...at(ev), view: { ...routeMap.view }, moved: false };
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!routeMap.view) return;
    if (!from) return pick(ev);
    const now = at(ev);
    if (!from.moved && Math.hypot(now.x - from.x, now.y - from.y) < 4) return;
    from.moved = true;
    routeMap.moved = true;
    const size = TILE * 2 ** from.view.zoom;
    routeMap.view = { ...from.view, x: from.view.x - (now.x - from.x) / size, y: from.view.y - (now.y - from.y) / size };
    drawRoute();
  });
  const end = (ev) => {
    if (from && !from.moved) pick(ev);
    from = null;
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', () => (from = null));
  // A pinch on the touchpad arrives as Ctrl + wheel; a plain wheel scrolls the page.
  canvas.addEventListener('wheel', (ev) => {
    if (!ev.ctrlKey) return;
    ev.preventDefault();
    zoomRoute(-ev.deltaY / 100, at(ev));
  }, { passive: false });
}

// ---- drawing ----

async function loadTile(key, z, x, y) {
  const { tiles, id } = routeMap;
  tiles.set(key, null);
  try {
    const bytes = await window.obd.mapTile(z, x, y);
    const picture = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    if (routeMap.id !== id || !routeMap.streets) return;
    tiles.set(key, picture);
    drawRoute();
  } catch {
    if (routeMap.id !== id || !routeMap.streets || routeMap.failed) return;
    routeMap.failed = true;
    setStatus('drives-status', "The street map couldn't be loaded. Check the internet connection, then press Hide streets and Show streets. The route works without it.", true);
  }
}

function drawStreets(ctx, w, h) {
  const { view, tiles } = routeMap;
  const z = Math.min(MAX_TILE_ZOOM, Math.max(0, Math.round(view.zoom)));
  const count = 2 ** z;
  const size = (TILE * 2 ** view.zoom) / count;
  const left = view.x * count - w / 2 / size;
  const topEdge = view.y * count - h / 2 / size;
  ctx.save();
  // The street map is made for white paper: turn it dark so the route stands out.
  ctx.filter = 'invert(1) hue-rotate(180deg) saturate(.5) brightness(.85) contrast(.85)';
  for (let x = Math.max(0, Math.floor(left)); x <= Math.min(count - 1, Math.floor(left + w / size)); x++) {
    for (let y = Math.max(0, Math.floor(topEdge)); y <= Math.min(count - 1, Math.floor(topEdge + h / size)); y++) {
      const key = `${z}-${x}-${y}`;
      if (!tiles.has(key)) loadTile(key, z, x, y);
      const picture = tiles.get(key);
      if (picture) ctx.drawImage(picture, (x - left) * size, (y - topEdge) * size, size + 0.5, size + 0.5);
    }
  }
  ctx.restore();
}

function drawRoute() {
  const { canvas, world, scale } = routeMap;
  if (!canvas || !canvas.isConnected || !canvas.clientWidth || !drive.rec || !drive.rec.gps) return;
  const dpr = devicePixelRatio;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  if (!routeMap.view || !routeMap.moved) routeMap.view = fitRoute(w, h);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.fillStyle = cssVar('--chrome');
  ctx.fillRect(0, 0, w, h);
  $('route-credit').hidden = !routeMap.streets;
  if (routeMap.streets) drawStreets(ctx, w, h);

  const points = world.map((p) => p && onCanvas(p, routeMap));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // A dark edge keeps every colour readable on top of the streets.
  ctx.strokeStyle = cssVar('--chrome');
  ctx.lineWidth = 9;
  ctx.beginPath();
  points.forEach((p, i) => p && (i && points[i - 1] ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.stroke();
  ctx.lineWidth = 5;
  const stops = heatStops();
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    if (!a || !b) continue;
    const v = scale ? scale.values[i] : undefined;
    ctx.strokeStyle = isNumber(v) ? mixColour(stops, (v - scale.lo) / (scale.hi - scale.lo)) : cssVar('--ink-3');
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  const label = (p, text) => {
    ctx.font = '13px Bahnschrift, sans-serif';
    const wide = ctx.measureText(text).width + 10;
    // Of the places around the point, the one that hides least of the route.
    const places = [[11, -26], [-wide - 11, -26], [11, 8], [-wide - 11, 8], [-wide / 2, -34], [-wide / 2, 14]].map(([dx, dy]) => {
      const x = Math.min(w - wide - 4, Math.max(4, p.x + dx));
      const y = Math.min(h - 24, Math.max(4, p.y + dy));
      return { x, y, hides: points.filter((q) => q && q.x > x - 4 && q.x < x + wide + 4 && q.y > y - 4 && q.y < y + 24).length };
    });
    const { x, y } = places.reduce((best, at) => (at.hides < best.hides ? at : best));
    ctx.fillStyle = cssVar('--panel');
    ctx.fillRect(x, y, wide, 20);
    ctx.fillStyle = cssVar('--ink');
    ctx.fillText(text, x + 5, y + 14);
  };
  const inside = (p) => p && p.x >= 0 && p.y >= 0 && p.x <= w && p.y <= h;
  if (scale && inside(points[scale.top]) && scale.values[scale.top] > scale.lo) {
    const p = points[scale.top];
    ctx.strokeStyle = cssVar('--ink');
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 9, 0, Math.PI * 2);
    ctx.stroke();
    label(p, `Highest ${scale.spec.fmt(scale.values[scale.top])}`);
  }
  const now = points[drive.cursor];
  if (inside(now)) {
    ctx.beginPath();
    ctx.arc(now.x, now.y, 6, 0, Math.PI * 2);
    ctx.fillStyle = cssVar('--ink');
    ctx.strokeStyle = cssVar('--chrome');
    ctx.lineWidth = 2;
    ctx.fill();
    ctx.stroke();
  }
  fillRouteReadout();
}
