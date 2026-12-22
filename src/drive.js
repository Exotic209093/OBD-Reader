// What a stretch of live data says: trip summary, acceleration times and
// things worth a look. Pure functions over samples { t (ms), values, misfires };
// no I/O, so recordings, live sessions and tests all use the same code.
const { KM_PER_MILE } = require('./units');

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const mph = (v) => v * KM_PER_MILE;

function median(list) {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

// A longer gap than this between samples (a lost connection) isn't counted
// towards time, distance or fuel.
const MAX_GAP_MS = 5000;

// ---- fuel ----

const PETROL_AIR_FUEL = 14.4; // stoichiometric, E10 petrol is a little lower
const PETROL_GRAMS_PER_LITRE = 745;

// Litres per hour: what the car reports (PID 5E), or for petrol engines an
// estimate from the air flow, which the engine matches with fuel. Diesels run
// lean by a varying amount, so air flow says nothing about their fuel.
function fuelRate(v, ignition) {
  if (isNum(v.fuelRate)) return v.fuelRate;
  if (ignition !== 'spark' || !isNum(v.maf)) return null;
  // Fuel is cut while slowing down in gear.
  if (/load or decel/.test(v.fuelSystem || '') && isNum(v.load) && v.load < 25) return 0;
  return (v.maf / PETROL_AIR_FUEL / PETROL_GRAMS_PER_LITRE) * 3600;
}

// ---- acceleration ----

const RUNS = [
  { key: '0-30mph', label: '0 to 30 mph', units: 'mph', from: 0, to: mph(30) },
  { key: '0-60mph', label: '0 to 60 mph', units: 'mph', from: 0, to: mph(60) },
  { key: '30-50mph', label: '30 to 50 mph', units: 'mph', from: mph(30), to: mph(50) },
  { key: '50-70mph', label: '50 to 70 mph', units: 'mph', from: mph(50), to: mph(70) },
  { key: '0-50km', label: '0 to 50 km/h', units: 'km', from: 0, to: 50 },
  { key: '0-100km', label: '0 to 100 km/h', units: 'km', from: 0, to: 100 },
  { key: '80-120km', label: '80 to 120 km/h', units: 'km', from: 80, to: 120 },
];
const STOPPED = 1; // km/h
const DIP = 3; // km/h the reading may fall (gear changes) before a climb ends
const MIN_RATE = 3; // km/h gained per second: slower isn't an acceleration run

// Stretches where the car keeps gaining speed, as [first, last] point indexes.
function climbs(points) {
  const out = [];
  let start = 0;
  let peak = 0;
  for (let i = 1; i <= points.length; i++) {
    const p = points[i];
    const broken = !p || p.v < points[peak].v - DIP || p.t - points[i - 1].t > 2000;
    if (broken) {
      if (peak > start) out.push([start, peak]);
      start = i;
      peak = i;
    } else {
      // Waiting at a standstill: the climb starts at the last stopped reading.
      if (p.v <= STOPPED) start = i;
      if (p.v > points[peak].v || p.v <= STOPPED) peak = i;
    }
  }
  return out;
}

// When the speed first reached `target`, between two readings.
function crossing(points, target) {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a.v < target && b.v >= target) return a.t + ((target - a.v) / (b.v - a.v)) * (b.t - a.t);
  }
  return null;
}

// The car left somewhere between the last stopped reading and the first moving
// one: run the first bit of acceleration backwards to 0.
function launchTime(points) {
  const [a, b, c] = points;
  if (!b) return null;
  if (!c || c.v <= b.v) return (a.t + b.t) / 2;
  const back = b.t - (b.v * (c.t - b.t)) / (c.v - b.v);
  return Math.min(b.t, Math.max(a.t, back));
}

// Best time for each run: [{ key, label, units, seconds, plusMinus, at }].
// plusMinus is the time between readings: the true time can be that far off.
function accelerationRuns(samples) {
  const points = samples.filter((s) => isNum(s.values.speed)).map((s) => ({ t: s.t, v: s.values.speed }));
  const best = new Map();
  for (const [i0, i1] of points.length > 1 ? climbs(points) : []) {
    const climb = points.slice(i0, i1 + 1);
    const interval = median(climb.slice(1).map((p, i) => p.t - climb[i].t)) / 1000;
    for (const run of RUNS) {
      const from = run.from === 0 ? (climb[0].v <= STOPPED ? launchTime(climb) : null) : crossing(climb, run.from);
      const to = crossing(climb, run.to);
      if (from === null || to === null || to <= from) continue;
      const seconds = (to - from) / 1000;
      if ((run.to - run.from) / seconds < MIN_RATE) continue;
      const known = best.get(run.key);
      if (known && known.seconds <= seconds) continue;
      best.set(run.key, { key: run.key, label: run.label, units: run.units, seconds, plusMinus: Math.max(0.1, interval), at: from });
    }
  }
  return RUNS.filter((r) => best.has(r.key)).map((r) => best.get(r.key));
}

// ---- things worth a look ----

// Conditions that must hold for `hold` seconds before they count.
const CONDITIONS = [
  {
    key: 'overheating',
    severity: 'stop',
    hold: 3,
    when: (v) => (isNum(v.coolant) ? v.coolant >= 115 : null),
    title: 'Engine overheating',
    what: (v) => `Coolant reached ${Math.round(v.coolant)} °C. Stop when it is safe, switch the engine off and let it cool before opening anything.`,
  },
  {
    key: 'hot',
    severity: 'caution',
    hold: 5,
    when: (v) => (isNum(v.coolant) ? v.coolant >= 110 && v.coolant < 115 : null),
    title: 'Coolant running hot',
    what: (v) => `Coolant reached ${Math.round(v.coolant)} °C; about 85 to 105 °C is normal. Check the coolant level when it's cold, and that the fan runs.`,
  },
  {
    key: 'charging',
    severity: 'caution',
    hold: 10,
    when: (v) => (isNum(v.voltage) && isNum(v.rpm) ? v.rpm > 500 && v.voltage < 12.8 : null),
    title: 'Battery not being charged',
    what: (v) => `Only ${v.voltage.toFixed(1)} V with the engine running. Some newer cars drop this low on purpose for short spells; run the battery check to be sure.`,
  },
  {
    key: 'overcharging',
    severity: 'caution',
    hold: 5,
    when: (v) => (isNum(v.voltage) ? v.voltage > 15.3 : null),
    title: 'Charging voltage too high',
    what: (v) => `${v.voltage.toFixed(1)} V. Above about 15 V can damage the battery and electronics; have the alternator tested.`,
  },
  {
    key: 'trims',
    severity: 'info',
    hold: 20,
    when: (v) => {
      if (!isNum(v.stft) || !isNum(v.ltft)) return null;
      return (!isNum(v.coolant) || v.coolant >= 70) && Math.abs(v.stft + v.ltft) > 15;
    },
    title: 'Fuel mixture a long way off',
    what: (v) => `The engine is ${v.stft + v.ltft > 0 ? 'adding' : 'removing'} ${Math.abs(Math.round(v.stft + v.ltft))} % fuel to keep the mixture right (up to 10 % is normal). Run the fuel mixture check to see where it comes from.`,
  },
];

const MISFIRE_STEPS = [5, 20, 100, 500];

// Feed samples in order; push() returns the events that just started.
class Watcher {
  constructor() {
    this.state = new Map();
    this.first = new Map(); // cylinder -> misfire count at the start
    this.told = new Map(); // cylinder -> how many of MISFIRE_STEPS were reported
    this.events = [];
  }

  push({ t, values, misfires }) {
    const fresh = [];
    for (const c of CONDITIONS) {
      const now = c.when(values);
      if (now === null) continue; // not reported in this sample: keep waiting
      const s = this.state.get(c.key) || { since: null, told: false };
      this.state.set(c.key, s);
      if (!now) {
        s.since = null;
        s.told = false;
        continue;
      }
      if (s.since === null) s.since = t;
      if (!s.told && t - s.since >= c.hold * 1000) {
        s.told = true;
        fresh.push({ key: c.key, t, severity: c.severity, title: c.title, what: c.what(values) });
      }
    }
    for (const m of misfires || []) {
      if (!isNum(m.current)) continue;
      // A lower count means the engine started a new drive: count from there.
      if (!this.first.has(m.cylinder) || m.current < this.first.get(m.cylinder)) this.first.set(m.cylinder, m.current);
      const more = m.current - this.first.get(m.cylinder);
      const step = MISFIRE_STEPS.filter((n) => more >= n).length;
      if (step <= (this.told.get(m.cylinder) || 0)) continue;
      this.told.set(m.cylinder, step);
      fresh.push({
        key: `misfire-${m.cylinder}`,
        t,
        severity: 'caution',
        title: `Cylinder ${m.cylinder} is misfiring`,
        what: `${more} misfires since recording started. If the engine light flashes, ease off: unburnt fuel damages the catalytic converter.`,
      });
    }
    this.events.push(...fresh);
    return fresh;
  }
}

// ---- trip summary ----

const PEAKS = ['rpm', 'speed', 'boost', 'load', 'coolant', 'oilTemp', 'iat', 'maf'];

// Misfires added while recording: { cylinder: count } for the ones that rose.
function misfireRise(samples) {
  const seen = new Map();
  for (const s of samples) {
    for (const m of s.misfires || []) {
      if (!isNum(m.current)) continue;
      const e = seen.get(m.cylinder) || { last: m.current, rise: 0 };
      if (m.current > e.last) e.rise += m.current - e.last;
      e.last = m.current;
      seen.set(m.cylinder, e);
    }
  }
  return [...seen].map(([cylinder, e]) => ({ cylinder, count: e.rise }));
}

function summarise(samples, { ignition = null } = {}) {
  if (!samples.length) return null;
  let runningMs = 0;
  let idleMs = 0;
  let movingMs = 0;
  let km = 0;
  let litres = 0;
  let fuelMs = 0;
  let sawSpeed = false;
  const peaks = {};
  let lowestRunning = null;
  for (let i = 0; i < samples.length; i++) {
    const { t, values: v } = samples[i];
    for (const k of PEAKS) if (isNum(v[k]) && (peaks[k] === undefined || v[k] > peaks[k])) peaks[k] = v[k];
    if (isNum(v.voltage) && v.rpm > 500 && (lowestRunning === null || v.voltage < lowestRunning)) lowestRunning = v.voltage;
    if (!i) continue;
    const dt = t - samples[i - 1].t;
    if (!(dt > 0) || dt > MAX_GAP_MS) continue;
    if (v.rpm > 0) runningMs += dt;
    if (isNum(v.speed)) {
      sawSpeed = true;
      const before = samples[i - 1].values.speed;
      km += ((isNum(before) ? (before + v.speed) / 2 : v.speed) * dt) / 3600000;
      if (v.speed > STOPPED) movingMs += dt;
      else if (v.rpm > 0) idleMs += dt;
    }
    const rate = fuelRate(v, ignition);
    if (rate !== null) {
      litres += (rate * dt) / 3600000;
      fuelMs += dt;
    }
  }
  const seconds = (samples.at(-1).t - samples[0].t) / 1000;
  const reportsFuel = samples.some((s) => isNum(s.values.fuelRate));
  const watcher = new Watcher();
  for (const s of samples) watcher.push(s);
  return {
    samples: samples.length,
    seconds,
    perSecond: seconds > 0 ? (samples.length - 1) / seconds : null,
    runningSeconds: runningMs / 1000,
    idleSeconds: sawSpeed ? idleMs / 1000 : null,
    km: sawSpeed ? km : null,
    movingKmh: movingMs ? km / (movingMs / 3600000) : null,
    // Only when fuel was known for most of the trip; a part figure would flatter it.
    litres: fuelMs > 0 && fuelMs >= runningMs * 0.8 ? litres : null,
    fuelEstimated: !reportsFuel,
    peaks,
    lowestRunning,
    misfires: misfireRise(samples),
    runs: accelerationRuns(samples),
    events: watcher.events,
  };
}

module.exports = { summarise, accelerationRuns, misfireRise, fuelRate, Watcher, median, mean, isNum, RUNS };
