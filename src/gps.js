// A phone's GPS track (GPX file) matched to a recorded drive. Pure functions,
// no I/O: recordings.js stores the result, the renderer draws it.
//
// Points are { t (ms), lat, lon, speed (km/h or null) }.

const MAX_POINTS = 200000;
const STEP_MS = 500; // grid the two speeds are compared on
const SEARCH_MS = 120000; // how far apart the two clocks may be
const HOUR_MS = 3600000;
const MAX_GAP_MS = 10000; // no position is made up across a longer gap
const MIN_COMPARE = 60; // grid steps (30 s) of both speeds needed to compare them
const GOOD = 0.8; // correlation at which the speeds are clearly the same drive

const fail = (text) => Object.assign(new Error(text), { code: 'GPS' });

// ---- the file ----

const inner = (xml, tag) => {
  const m = xml.match(new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>([^<]*)<`, 'i'));
  return m ? m[1].trim() : null;
};
const attr = (head, name) => {
  const m = head.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i'));
  return m && m[1].trim() !== '' ? Number(m[1]) : NaN;
};

function parseGpx(text) {
  if (!/<(?:\w+:)?gpx\b/i.test(text)) throw fail("This isn't a GPX file. Export the track from your phone's GPS app as GPX.");
  const pieces = text.split(/<(?:\w+:)?trkpt\b/i).slice(1);
  if (!pieces.length) throw fail('This GPX file has no recorded track in it.');
  if (pieces.length > MAX_POINTS) throw fail('This GPX file is too long. Export only the drive you want.');
  const points = [];
  for (const piece of pieces) {
    const end = piece.indexOf('>');
    const head = piece.slice(0, end);
    const lat = attr(head, 'lat');
    const lon = attr(head, 'lon');
    const body = head.endsWith('/') ? '' : piece.slice(end + 1).split(/<\/(?:\w+:)?trkpt/i)[0];
    const t = Date.parse(inner(body, 'time') || '');
    if (!(Math.abs(lat) <= 85) || !(Math.abs(lon) <= 180) || !Number.isFinite(t)) continue;
    const given = inner(body, 'speed');
    const speed = given === null || given === '' ? NaN : Number(given) * 3.6; // m/s in GPX
    points.push({ t, lat, lon, speed: speed >= 0 ? speed : null });
  }
  points.sort((a, b) => a.t - b.t);
  const out = points.filter((p, i) => !i || p.t > points[i - 1].t);
  if (out.length < 2) throw fail('The points in this GPX file have no times, so they can\'t be matched to the drive. Export a recorded track, not a planned route.');
  return withSpeeds(out);
}

const RAD = Math.PI / 180;
function metres(a, b) {
  const s = Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lon - a.lon) * RAD) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(s)));
}

// Speed from the distance between the neighbouring points where the file has none.
function withSpeeds(points) {
  return points.map((p, i) => {
    if (p.speed !== null) return p;
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(points.length - 1, i + 1)];
    return { ...p, speed: b.t - a.t <= 2 * MAX_GAP_MS ? (metres(a, b) / (b.t - a.t)) * 3600 : null };
  });
}

// ---- matching ----

// Value at time t between two readings, or null in a gap. next: where to start
// looking (times are asked for in order), kept in `state`.
function reader(list, value) {
  let i = 0;
  return (t) => {
    while (i < list.length - 1 && list[i + 1].t <= t) i++;
    const a = list[i];
    const b = list[i + 1];
    if (!a || t < a.t) return null;
    if (t === a.t) return value(a, a, 0);
    if (!b || b.t - a.t > MAX_GAP_MS) return null;
    return value(a, b, (t - a.t) / (b.t - a.t));
  };
}

// Speeds on an even grid starting at `from`; NaN where unknown.
function grid(list, from, steps) {
  const at = reader(list, (a, b, f) => a.speed + (b.speed - a.speed) * f);
  return Float64Array.from({ length: steps }, (_, i) => at(from + i * STEP_MS) ?? NaN);
}

// Correlation of car[i] with gps[i + shift], or null with too little to go on.
function correlation(car, gps, shift) {
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = Math.max(0, -shift); i < car.length && i + shift < gps.length; i++) {
    const x = car[i];
    const y = gps[i + shift];
    if (Number.isNaN(x) || Number.isNaN(y)) continue;
    n++;
    sx += x;
    sy += y;
    sxx += x * x;
    syy += y * y;
    sxy += x * y;
  }
  const vx = n * sxx - sx * sx;
  const vy = n * syy - sy * sy;
  // Under about 3 km/h of spread the car was standing: nothing to compare.
  if (n < MIN_COMPARE || vx < n * n * 9 || vy < n * n * 9) return null;
  return { n, r: (n * sxy - sx * sy) / Math.sqrt(vx * vy) };
}

// How much of the drive has a position when the GPS clock is `offset` ahead.
function coverage(samples, points, offset) {
  const at = reader(points, () => true);
  let hit = 0;
  for (const s of samples) if (at(s.t + offset)) hit++;
  return hit / samples.length;
}

// Lines the track up with the drive. Laptop and phone clocks differ by a second
// or more, which is a long way at speed, so the two speeds decide. Returns
// { offset (ms the GPS clock is ahead), by: 'speed' | 'clock', r, coverage }.
function align(samples, points) {
  const car = samples.filter((s) => Number.isFinite(s.values.speed)).map((s) => ({ t: s.t, speed: s.values.speed }));
  const gps = points.filter((p) => p.speed !== null);
  let best = null;
  if (car.length > 1 && gps.length > 1) {
    const steps = Math.ceil((car.at(-1).t - car[0].t) / STEP_MS) + 1;
    const a = grid(car, car[0].t, steps);
    const reach = SEARCH_MS / STEP_MS;
    const tryAround = (base) => {
      const b = grid(gps, car[0].t + base - SEARCH_MS, steps + 2 * reach);
      for (let k = 0; k <= 2 * reach; k++) {
        const c = correlation(a, b, k);
        // Enough of the drive must be in the comparison, or a few seconds could win.
        if (c && c.n >= steps * 0.3 && (!best || c.r > best.r)) best = { r: c.r, offset: base - SEARCH_MS + k * STEP_MS };
      }
    };
    tryAround(0);
    // Some apps write local time as if it were UTC: whole hours out.
    if (!best || best.r < GOOD) {
      const near = best;
      best = null;
      for (let h = -14; h <= 14; h++) if (h) tryAround(h * HOUR_MS);
      if (!best || best.r < GOOD) best = near;
    }
  }
  const bySpeed = best && best.r >= GOOD;
  const offset = bySpeed ? best.offset : 0;
  const covered = coverage(samples, points, offset);
  if (covered < 0.1) throw fail("This GPS file doesn't cover the drive. Check it was recorded at the same time.");
  return { offset, by: bySpeed ? 'speed' : 'clock', r: best ? best.r : null, coverage: covered };
}

// The part of the track that belongs to the drive, on the car log's clock.
// Anything before and after isn't kept.
function trackFor(samples, points) {
  const match = align(samples, points);
  const from = samples[0].t - MAX_GAP_MS;
  const to = samples.at(-1).t + MAX_GAP_MS;
  const kept = points.map((p) => ({ t: p.t - match.offset, lat: p.lat, lon: p.lon })).filter((p) => p.t >= from && p.t <= to);
  return { match, points: kept };
}

// [lat, lon] for every sample, or null where the GPS had a gap.
function locate(samples, points) {
  const at = reader(points, (a, b, f) => [a.lat + (b.lat - a.lat) * f, a.lon + (b.lon - a.lon) * f]);
  return samples.map((s) => at(s.t));
}

module.exports = { parseGpx, align, trackFor, locate, metres };
