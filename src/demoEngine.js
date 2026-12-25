// Simulated engines for the demo and tests: each scenario is a function of
// time (seconds) returning engine values, which ReplayElm turns into real PID
// replies. Synthetic, NOT recorded from a car.
//
// A value of null for `rpm` means the engine computer doesn't answer, as
// happens while the starter pulls the battery down.

const u8 = (v) => Math.min(255, Math.max(0, Math.round(v)));
const u16 = (v) => {
  const n = Math.min(65535, Math.max(0, Math.round(v)));
  return [n >> 8, n & 0xff];
};
const pct = (v) => [u8((v * 255) / 100)];
const trim = (v) => [u8(128 + (v * 128) / 100)];
const temp = (v) => [u8(v + 40)];
const o2 = (v) => [u8(v * 200), 0xff];

// Engine value -> [PID, reply bytes]: the reverse of PIDS in decode.js.
const ENCODE = {
  fuelSystem: [0x03, (v) => [v, 0]],
  load: [0x04, pct],
  coolant: [0x05, temp],
  stft: [0x06, trim],
  ltft: [0x07, trim],
  stft2: [0x08, trim],
  ltft2: [0x09, trim],
  map: [0x0b, (v) => [u8(v)]],
  rpm: [0x0c, (v) => u16(v * 4)],
  speed: [0x0d, (v) => [u8(v)]],
  timing: [0x0e, (v) => [u8((v + 64) * 2)]],
  iat: [0x0f, temp],
  maf: [0x10, (v) => u16(v * 100)],
  throttle: [0x11, pct],
  o2_14: [0x14, o2],
  o2_15: [0x15, o2],
  o2_18: [0x18, o2],
  o2_19: [0x19, o2],
  baro: [0x33, (v) => [u8(v)]],
  voltage: [0x42, (v) => u16(v * 1000)],
  ambient: [0x46, temp],
};

// { pid: bytes } for ReplayElm's formatPids().
function toPids(values) {
  const out = {};
  for (const [key, [pid, encode]] of Object.entries(ENCODE)) if (values[key] !== undefined && values[key] !== null) out[pid] = encode(values[key]);
  return out;
}

const wave = (t, period, phase = 0) => Math.sin(((t + phase) / period) * 2 * Math.PI);
const CLOSED = 2; // fuel system status: closed loop
const DECEL = 4; // open loop: engine load or slowing down

const WARM = { coolant: 90, iat: 24, ambient: 12, baro: 101, voltage: 14.1, fuelSystem: CLOSED, ltft: 2, ltft2: 1.5, timing: 12 };

// Bank 1's front sensor is lazy (hovers near 0.45 V), as on the Boxster demo
// car with its pending P0130; bank 2's switches as it should.
const sensors = (t) => ({
  o2_14: 0.46 + 0.05 * wave(t, 9),
  o2_15: 0.68 + 0.02 * wave(t, 11),
  o2_18: wave(t, 2.4) > 0 ? 0.82 : 0.12,
  o2_19: 0.7 + 0.02 * wave(t, 13),
});

const running = (t, rpm, more = {}) => ({
  ...WARM,
  ...sensors(t),
  rpm: rpm + 12 * wave(t, 1.7),
  speed: 0,
  stft: 2 * wave(t, 3),
  stft2: 2 * wave(t, 3.3),
  load: 18 + rpm / 200,
  throttle: 12 + rpm / 250,
  map: 32 + rpm / 150,
  maf: rpm / 280,
  ...more,
});

const GEARS = [18, 33, 50, 70, 200]; // km/h at which the demo changes up
const RPM_PER_KMH = [150, 88, 58, 42, 33];
const gearRpm = (kmh) => Math.max(850, kmh * RPM_PER_KMH[GEARS.findIndex((g) => kmh <= g)] || 850);

// One lap of a short drive: wait, pull away hard, cruise, brake, wait again.
const LAP = 75;
function lapSpeed(s) {
  if (s < 6) return 0;
  if (s < 20) return 190 * (1 - Math.exp(-(s - 6) / 12));
  const top = 190 * (1 - Math.exp(-14 / 12));
  if (s < 28) return top - (s - 20) * 5;
  if (s < 52) return top - 40 + 3 * wave(s, 12);
  if (s < 66) return (top - 40) * (1 - (s - 52) / 14);
  return 0;
}

// What a Simos 18 engine computer adds (measures.js).
const simos = (t, { rpm, load, pull, slowing, map }) => ({
  hardware: '06K907425B ',
  map,
  mapTarget: pull ? 200 : map,
  chargePressure: Math.max(100, map + 4),
  chargePressureTarget: pull ? 205 : 100,
  railPressure: (pull ? 196 : 90) + 3 * wave(t, 2),
  railTarget: pull ? 200 : 90,
  lambda: slowing ? 2 : pull ? 0.86 : 1 + 0.01 * wave(t, 1.3),
  knock1: 0,
  knock2: 0,
  knock3: pull ? -1.5 : 0,
  knock4: 0,
  wastegate: pull ? 62 : 10,
  wastegateTarget: pull ? 60 : 10,
  torque: slowing ? -20 : load * 3.7,
  torqueRequest: slowing ? -20 : load * 3.8,
  turboSpeed: pull ? 140 : 40,
  injectionTime: load / 22,
  oilTemp: Math.min(96, 70 + t / 8),
});

const SCENARIOS = {
  // Live data in the demo.
  drive(t) {
    const s = t % LAP;
    const v = lapSpeed(s);
    const pull = s >= 6 && s < 20;
    const slowing = (s >= 20 && s < 28) || (s >= 52 && s < 66);
    const rpm = gearRpm(v);
    const load = pull ? 88 : slowing ? 12 : v > 0 ? 38 : 20;
    return running(t, rpm, {
      speed: v,
      load,
      throttle: pull ? 85 : slowing ? 8 : v > 0 ? 24 : 12,
      map: pull ? 195 : slowing ? 28 : v > 0 ? 72 : 34,
      maf: (rpm * load) / 2400,
      fuelSystem: slowing ? DECEL : CLOSED,
      coolant: Math.min(91, 78 + t / 6),
      misfires: [Math.floor(t / 11), 0, 0, 0],
      ...simos(t, { rpm, load, pull, slowing, map: pull ? 195 : slowing ? 28 : v > 0 ? 72 : 34 }),
    });
  },
  battery(t) {
    if (t < 14) return { rpm: 0, voltage: 12.45 - t * 0.004, coolant: 14 };
    if (t < 15.4) return { rpm: null, voltage: 10.1 + (t - 14) * 0.6 };
    if (t < 42) return running(t, 880, { voltage: 14.3, coolant: 16 });
    return running(t, 2050, { voltage: 13.9, coolant: 22 });
  },
  warmup(t) {
    const v = lapSpeed(t % LAP);
    return running(t, t < 1 ? 0 : gearRpm(v), { speed: v, coolant: 14 + 77 * (1 - Math.exp(-t / 190)) });
  },
  // Air leak: lots of correction at idle, little when revved.
  mixture(t) {
    const revved = t > 30;
    return running(t, revved ? 2500 : 820, { stft: (revved ? 1 : 6) + wave(t, 3), ltft: revved ? 3 : 10, stft2: (revved ? 1 : 5) + wave(t, 4), ltft2: revved ? 3 : 9 });
  },
  oxygen(t) {
    return running(t, t > 6 ? 2500 : 820);
  },
  misfire(t) {
    return running(t, t > 50 ? 2500 : 790 + 40 * wave(t, 2.1), { misfires: [Math.floor(t / 4), 0, 1, 0] });
  },
  acceleration(t) {
    const v = t < 5 ? 0 : 215 * (1 - Math.exp(-(t - 5) / 12));
    return running(t, t < 5 ? 850 : gearRpm(v), { speed: v, load: t < 5 ? 20 : 92, throttle: t < 5 ? 12 : 90 });
  },
};

// How much faster than real life each demo runs, so nobody waits ten minutes.
const SPEED_UP = { drive: 1, warmup: 20, acceleration: 1 };
const speedUp = (id) => SPEED_UP[id] || 4;

// A clock that starts now and runs `factor` times faster.
function fastClock(factor, now = Date.now) {
  const start = now();
  return () => start + (now() - start) * factor;
}

module.exports = { SCENARIOS, toPids, speedUp, fastClock };
