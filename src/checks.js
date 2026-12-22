// Guided checks: step-by-step tests that tell the driver what to do ("start
// the engine", "hold 2,500 rpm"), watch live data until each step has been held
// long enough, then say in plain English what the numbers mean.
//
// Read-only: a check only picks which live PIDs are polled (its `plan`).
// Pure logic, no I/O: LiveSession feeds samples to CheckRun.push(). Steps are
// timed by the samples' own clock, so tests and the demo can run faster.
const { median, mean, isNum, misfireRise, accelerationRuns } = require('./drive');
const { o2Label } = require('./decode');
const { speed, KM_PER_MILE } = require('./units');

const PID = { fuelSystem: 0x03, load: 0x04, coolant: 0x05, stft: 0x06, ltft: 0x07, stft2: 0x08, ltft2: 0x09, map: 0x0b, rpm: 0x0c, speed: 0x0d, iat: 0x0f, ambient: 0x46 };
const O2_PIDS = [0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b];

// An engine that lists nothing is still asked, so nothing is ruled out for it.
const has = (info, pid) => !info.supported || !info.supported.length || info.supported.includes(pid);
const volts = (v) => `${v.toFixed(1)} V`;
const signed = (v) => `${v > 0 ? '+' : ''}${Math.round(v)} %`;
const pick = (samples, key) => samples.map((s) => s.values[key]).filter(isNum);
const clockTime = (s) => (s >= 90 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`);

const RANK = { ok: 0, info: 1, caution: 2, stop: 3 };
const worst = (findings) => findings.reduce((a, f) => (RANK[f.severity] > RANK[a] ? f.severity : a), 'ok');

// ---- shared steps ----
// ready(values, step data) -> true (counts towards `hold` seconds), a hint for
// the driver (starts the hold again), or null (value missing: ignore it).

const WARM = 75;
const warmStep = {
  key: 'warm',
  title: 'Engine warm',
  how: 'Start the engine and let it reach normal temperature. A short drive is quickest.',
  hold: 2,
  ready: (v) => {
    if (!isNum(v.rpm)) return null;
    if (v.rpm < 400) return 'Start the engine.';
    if (!isNum(v.coolant)) return true; // car doesn't report it: trust the driver
    return v.coolant >= WARM ? true : `Coolant is ${Math.round(v.coolant)} °C. Waiting for ${WARM} °C.`;
  },
  canSkip: true,
};

const revStep = (key, how, lo, hi, hold) => ({
  key,
  title: `Hold about ${((lo + hi) / 2).toLocaleString('en-GB')} rpm`,
  how,
  hold,
  ready: (v) => {
    if (!isNum(v.rpm)) return null;
    if (v.speed > 3) return 'Stop the car first: this step is done parked.';
    if (v.rpm < lo) return `${Math.round(v.rpm)} rpm. Press the accelerator a little more.`;
    if (v.rpm > hi) return `${Math.round(v.rpm)} rpm. Ease off a little.`;
    return true;
  },
  canSkip: true,
});

const idleStep = (key, how, hold) => ({
  key,
  title: 'Idle',
  how,
  hold,
  ready: (v) => {
    if (!isNum(v.rpm)) return null;
    if (v.rpm < 400) return 'Start the engine and let it idle.';
    if (v.speed > 3) return 'Stop the car and let it idle.';
    if (v.rpm > 1300) return `${Math.round(v.rpm)} rpm. Take your foot off the accelerator.`;
    return true;
  },
});

// ---- battery and charging ----

const battery = {
  id: 'battery',
  title: 'Battery and charging',
  finds: 'A weak battery, a slow start or an alternator that isn\'t charging.',
  minutes: 2,
  where: 'Parked, engine off to begin with',
  // Voltage comes from the adapter, so it keeps reading while the engine cranks.
  plan: { fast: [PID.rpm], slow: [], voltage: 'fast' },
  readings: [['Battery', (v) => isNum(v.voltage) && volts(v.voltage)], ['Engine speed', (v) => isNum(v.rpm) && `${Math.round(v.rpm)} rpm`]],
  steps: () => [
    {
      key: 'rest',
      title: 'Engine off, ignition on',
      how: 'Leave the engine off with the ignition on. Switch off lights, heater fan and radio.',
      hold: 8,
      ready: (v) => (v.rpm > 0 ? 'Switch the engine off, then turn the ignition back on without starting it.' : isNum(v.voltage) ? true : null),
    },
    {
      key: 'start',
      title: 'Start the engine',
      how: 'Start the engine now and let it idle.',
      hold: 4,
      ready: (v) => (v.rpm > 500 ? true : 'Waiting for the engine to start.'),
    },
    {
      key: 'idle',
      title: 'Idle, everything off',
      how: 'Let it idle with lights, fan and heated screens still off.',
      hold: 12,
      ready: (v) => (!isNum(v.voltage) ? null : v.rpm > 400 ? true : 'Start the engine and let it idle.'),
    },
    {
      key: 'loaded',
      title: 'Everything on, about 2,000 rpm',
      how: 'Switch on headlights, heated rear window and full fan, then hold about 2,000 rpm.',
      hold: 10,
      ready: (v) => {
        if (!isNum(v.voltage) || !isNum(v.rpm)) return null;
        if (v.rpm < 1500) return `${Math.round(v.rpm)} rpm. Press the accelerator a little more.`;
        return v.rpm > 3000 ? `${Math.round(v.rpm)} rpm. Ease off a little.` : true;
      },
      canSkip: true,
    },
  ],
  judge: (data) => {
    const rest = median(pick(data.rest.held, 'voltage'));
    const idle = median(pick(data.idle.held, 'voltage'));
    const loaded = median(pick(data.loaded.held, 'voltage'));
    // While cranking the engine turns slowly or its computer goes quiet.
    const cranking = data.start.all.filter((s) => isNum(s.values.voltage) && !(s.values.rpm > 500));
    const dip = cranking.length ? Math.min(...pick(cranking, 'voltage')) : null;
    const sawDip = dip !== null && rest !== null && dip < rest - 0.5;
    const findings = [];
    const fixes = [];
    if (rest !== null) {
      if (rest < 11.8) findings.push({ severity: 'caution', text: `Battery very low at rest: ${volts(rest)}. It may not start the car for much longer.` });
      else if (rest < 12.2) findings.push({ severity: 'caution', text: `Battery low at rest: ${volts(rest)}. A healthy one shows 12.4 to 12.7 V, a little less with the ignition on.` });
      else if (rest < 12.4) findings.push({ severity: 'info', text: `Battery a little low at rest: ${volts(rest)}. Normal after short trips.` });
      else findings.push({ severity: 'ok', text: `Battery healthy at rest: ${volts(rest)}.` });
      if (rest < 12.2) fixes.push('Charge the battery overnight, then run this check again. If it drops back within a day or two, replace it.');
    }
    if (sawDip && dip < 9.6) {
      findings.push({ severity: 'caution', text: `Voltage fell to ${volts(dip)} while starting. Below 9.6 V points to a worn battery.` });
      fixes.push('Get a free battery test at a parts shop before winter does the test for you.');
    } else if (sawDip) findings.push({ severity: 'ok', text: `Lowest reading while starting: ${volts(dip)} (9.6 V or more is fine). A very short dip can slip between two readings.` });
    else findings.push({ severity: 'info', text: 'The start was too quick for the cable to catch the voltage dip, so it wasn\'t judged.' });

    const best = Math.max(idle ?? 0, loaded ?? 0);
    if (best > 15.2) {
      findings.push({ severity: 'caution', text: `Charging voltage too high: ${volts(best)}. Above about 15 V can damage the battery and electronics.` });
      fixes.push('Have the alternator and its voltage regulator tested.');
    } else if (loaded !== null && loaded < 13) {
      findings.push({ severity: 'caution', text: `Only ${volts(loaded)} with everything switched on. The alternator isn't keeping up.` });
      fixes.push('Check the alternator belt, then have the alternator tested.');
    } else if (best >= 13.2) {
      findings.push({ severity: 'ok', text: `Charging properly: ${volts(best)}.` });
    } else if (best > 0) {
      findings.push({ severity: 'caution', text: `Charging looks weak: ${volts(best)} with the engine running (13.5 to 14.8 V is usual).` });
      fixes.push('Newer cars lower the voltage on purpose to save fuel. Repeat the last step with everything on; if it stays under 13.2 V, have the alternator tested.');
    }
    const bad = findings.filter((f) => f.severity === 'caution').length;
    return {
      findings,
      fixes,
      numbers: [['At rest', rest], ['Lowest while starting', sawDip ? dip : null], ['Idling', idle], ['Everything on', loaded]].map(([label, v]) => ({ label, value: v === null ? 'Not measured' : volts(v) })),
      title: bad ? (findings.some((f) => f.severity === 'caution' && /harging|alternator/.test(f.text)) ? 'Charging needs attention' : 'Battery needs attention') : 'Battery and charging look fine',
    };
  },
};

// ---- warm-up and thermostat ----

const WARMUP_LIMIT = 1200; // seconds: a sound thermostat gets there well before
const JUMP = 15; // °C between two readings: coolant can't do that, a sensor can

const warmup = {
  id: 'warmup',
  title: 'Warm-up and thermostat',
  finds: 'A thermostat stuck open, an engine that runs too hot, or a jumpy temperature sensor.',
  minutes: 15,
  where: 'Start with a cold engine, then drive normally',
  plan: { fast: [PID.coolant, PID.rpm, PID.speed], slow: [PID.iat, PID.ambient] },
  blocked: (info) => (has(info, PID.coolant) ? null : 'This car doesn\'t report its coolant temperature.'),
  readings: [['Coolant', (v) => isNum(v.coolant) && `${Math.round(v.coolant)} °C`], ['Outside or intake air', (v) => isNum(v.ambient ?? v.iat) && `${Math.round(v.ambient ?? v.iat)} °C`]],
  steps: () => [
    {
      key: 'cold',
      title: 'Cold start',
      how: 'Start the engine from cold.',
      hold: 3,
      ready: (v) => {
        if (!isNum(v.coolant) || !isNum(v.rpm)) return null;
        if (v.coolant >= 50) return `Coolant is already ${Math.round(v.coolant)} °C. Come back when the car has stood for a few hours.`;
        return v.rpm > 400 ? true : 'Start the engine.';
      },
    },
    {
      key: 'heat',
      title: 'Drive until it is warm',
      how: 'Drive normally. This step ends by itself when the coolant reaches 80 °C.',
      hold: 5,
      limit: WARMUP_LIMIT,
      progress: (v) => (isNum(v.coolant) ? (v.coolant - 20) / 60 : null),
      ready: (v) => (!isNum(v.coolant) ? null : v.coolant >= 80 ? true : `${Math.round(v.coolant)} °C so far.`),
    },
    {
      key: 'steady',
      title: 'Keep driving',
      how: 'Carry on for two more minutes to see that the temperature settles.',
      hold: 120,
      limit: 240,
      ready: (v) => (isNum(v.coolant) ? true : null),
      canSkip: true,
    },
  ],
  judge: (data) => {
    const all = [...data.cold.all, ...data.heat.all, ...data.steady.all].filter((s) => isNum(s.values.coolant));
    const start = data.cold.held.length ? data.cold.held[0] : all[0];
    const at80 = all.find((s) => s.values.coolant >= 80);
    const seconds = at80 && start ? (at80.t - start.t) / 1000 : null;
    const top = all.length ? Math.max(...pick(all, 'coolant')) : null;
    const settled = median(pick(data.steady.held, 'coolant'));
    const jumps = all.filter((s, i) => i && s.t - all[i - 1].t < 5000 && Math.abs(s.values.coolant - all[i - 1].values.coolant) >= JUMP).length;
    const findings = [];
    const fixes = [];
    if (jumps) {
      findings.push({ severity: 'caution', text: `The temperature reading jumped ${JUMP} °C or more between readings ${jumps === 1 ? 'once' : `${jumps} times`}. Coolant can't change that fast, so the sensor or its plug is faulty.` });
      fixes.push('Check the coolant temperature sensor\'s connector for corrosion, then replace the sensor (usually £15-40 for the part).');
    }
    if (top !== null && top >= 112) {
      findings.push({ severity: top >= 118 ? 'stop' : 'caution', text: `Coolant reached ${Math.round(top)} °C. That is too hot.` });
      fixes.push('Check the coolant level with the engine cold, and that the radiator fan comes on. Don\'t keep driving it if it climbs again.');
    } else if (seconds === null) {
      findings.push({ severity: 'caution', text: `Never reached 80 °C (highest ${top === null ? 'not read' : `${Math.round(top)} °C`}). The thermostat is probably stuck open.` });
      fixes.push('Replace the thermostat: a cold engine uses more fuel, wears faster and gives a weak heater.');
    } else if (settled !== null && settled < 78) {
      findings.push({ severity: 'caution', text: `Reached 80 °C, then fell back to ${Math.round(settled)} °C while driving. The thermostat may not be closing fully.` });
      fixes.push('Replace the thermostat if the needle also drops on a motorway.');
    } else {
      findings.push({ severity: 'ok', text: `Reached 80 °C in ${clockTime(seconds)} and stayed in the normal range.` });
    }
    const title = jumps ? 'Temperature sensor needs attention' : top >= 112 ? 'Engine runs too hot' : seconds === null || (settled !== null && settled < 78) ? 'Thermostat needs attention' : 'Warm-up looks normal';
    return {
      title,
      findings,
      fixes,
      numbers: [
        { label: 'Started at', value: start ? `${Math.round(start.values.coolant)} °C` : 'Not read' },
        { label: 'Time to 80 °C', value: seconds === null ? 'Not reached' : clockTime(seconds) },
        { label: 'Highest', value: top === null ? 'Not read' : `${Math.round(top)} °C` },
      ],
    };
  },
};

// ---- fuel mixture ----

const TRIM_LIMIT = 10; // percent either way that is normal

// What one bank's trims at idle and at 2,500 rpm point to.
function judgeTrims(idle, revs) {
  const off = (v) => v !== null && Math.abs(v) > TRIM_LIMIT;
  if (!off(idle) && !off(revs)) return { severity: 'ok', cause: 'normal' };
  if (idle > TRIM_LIMIT && revs !== null && revs <= TRIM_LIMIT && revs < idle - 5) return { severity: 'caution', cause: 'leak' };
  if (revs > TRIM_LIMIT && idle !== null && idle <= TRIM_LIMIT) return { severity: 'caution', cause: 'supply' };
  if ((idle ?? revs) > TRIM_LIMIT) return { severity: 'caution', cause: revs === null ? 'lean-unsure' : 'lean' };
  return { severity: 'caution', cause: 'rich' };
}

const TRIM_CAUSES = {
  leak: {
    text: 'adds extra fuel at idle but not when revved. That is the pattern of an air leak: unmeasured air matters most when the engine breathes least.',
    fix: 'Look and listen for split hoses between the air filter and the engine, and check the oil breather hoses. A garage can find leaks with a smoke test (about £50-100).',
  },
  supply: {
    text: 'adds extra fuel when revved but not at idle. It may not be getting enough fuel, or the air flow meter reads low.',
    fix: 'Clean the air flow meter with proper MAF cleaner first (about £10). Then have the fuel pressure checked: a tired pump or blocked filter does this.',
  },
  lean: {
    text: 'adds extra fuel all the time, so it is running lean at every speed.',
    fix: 'Clean the air flow meter, check for a blowing exhaust before the first oxygen sensor, then have the fuel pressure checked.',
  },
  'lean-unsure': {
    text: 'adds extra fuel at idle. Without the 2,500 rpm step it can\'t say whether that is an air leak or a lack of fuel.',
    fix: 'Run the check again and hold 2,500 rpm for the last step.',
  },
  rich: {
    text: 'takes fuel away, so it is getting too much: a leaking injector, a stuck fuel vapour valve, high fuel pressure or a faulty air flow meter.',
    fix: 'If the oil smells of petrol or its level has risen, don\'t put it off. Have the injectors and fuel pressure checked.',
  },
};

const mixture = {
  id: 'mixture',
  title: 'Fuel mixture',
  finds: 'Air leaks, a tired fuel pump, a dirty air flow meter or a leaking injector.',
  minutes: 3,
  where: 'Parked, engine warm, in neutral with the handbrake on',
  plan: { fast: [PID.rpm, PID.stft, PID.ltft, PID.stft2, PID.ltft2], slow: [PID.coolant, PID.fuelSystem, PID.speed] },
  blocked: (info) => {
    if (info.ignition === 'compression') return 'This is a diesel. Diesels don\'t trim their fuel mixture this way.';
    return has(info, PID.stft) && has(info, PID.ltft) ? null : 'This car doesn\'t report its fuel trims.';
  },
  readings: [
    ['Engine speed', (v) => isNum(v.rpm) && `${Math.round(v.rpm)} rpm`],
    ['Correction, bank 1', (v) => isNum(v.stft) && isNum(v.ltft) && signed(v.stft + v.ltft)],
    ['Correction, bank 2', (v) => isNum(v.stft2) && isNum(v.ltft2) && signed(v.stft2 + v.ltft2)],
  ],
  steps: () => [warmStep, idleStep('idle', 'Let it idle with the air conditioning off.', 20), revStep('revs', 'Hold the accelerator steady at about 2,500 rpm.', 2100, 2900, 20)],
  judge: (data) => {
    const total = (samples, s, l) => {
      const list = samples.filter((x) => isNum(x.values[s]) && isNum(x.values[l])).map((x) => x.values[s] + x.values[l]);
      return list.length ? mean(list) : null;
    };
    const banks = [['bank 1', 'stft', 'ltft'], ['bank 2', 'stft2', 'ltft2']]
      .map(([name, s, l]) => ({ name, idle: total(data.idle.held, s, l), revs: total(data.revs.held, s, l) }))
      .filter((b) => b.idle !== null || b.revs !== null)
      .map((b) => ({ ...b, ...judgeTrims(b.idle, b.revs) }));
    if (!banks.length) return { title: 'No fuel trims read', findings: [{ severity: 'info', text: 'The engine sent no fuel trim values.' }], fixes: [], numbers: [] };
    const one = banks.length === 1;
    const off = banks.filter((b) => b.cause !== 'normal');
    // Both banks saying the same is one finding, not two.
    const same = !one && banks.every((b) => b.cause === banks[0].cause);
    const findings = (same ? banks.slice(0, 1) : banks).map((b) => {
      const who = one ? 'The engine' : same ? 'On both sides (banks), the engine' : `On ${b.name}, the engine`;
      const small = (same ? banks : [b]).map((x) => signed(x.idle ?? x.revs)).join(' and ');
      return { severity: b.severity, text: b.cause === 'normal' ? `${who} needs only small corrections (${small}). Up to 10 % either way is normal.` : `${who} ${TRIM_CAUSES[b.cause].text}` };
    });
    if (!one && off.length === 1) findings.push({ severity: 'info', text: `Only ${off[0].name} is affected, so look at parts that serve that side alone: its injectors, exhaust joint, oxygen sensor and intake gaskets.` });
    const names = { leak: 'Looks like an air leak', supply: 'Short of fuel when revved', lean: 'Running lean', 'lean-unsure': 'Running lean at idle', rich: 'Running rich' };
    return {
      title: off.length ? names[off[0].cause] : 'Fuel mixture looks fine',
      findings,
      fixes: [...new Set(off.map((b) => TRIM_CAUSES[b.cause].fix))],
      numbers: banks.flatMap((b) => [['at idle', b.idle], ['at 2,500 rpm', b.revs]].map(([when, v]) => ({ label: `${one ? 'Correction' : `Correction, ${b.name}`} ${when}`, value: v === null ? 'Not measured' : signed(v) }))),
    };
  },
};

// ---- oxygen sensors and catalytic converter ----

const RICH = 0.6;
const LEAN = 0.3;

// How far a sensor swings, and how often it goes from lean to rich or back.
function swing(samples, key) {
  const list = pick(samples, key);
  if (list.length < 5) return null;
  let side = null;
  let switches = 0;
  for (const v of list) {
    const now = v >= RICH ? 'rich' : v <= LEAN ? 'lean' : null;
    if (now && side && now !== side) switches++;
    if (now) side = now;
  }
  const seconds = (samples.at(-1).t - samples[0].t) / 1000;
  return { min: Math.min(...list), max: Math.max(...list), switches, perMinute: seconds > 0 ? (switches / seconds) * 60 : 0, perSecond: seconds > 0 ? list.length / seconds : 0 };
}

const oxygen = {
  id: 'oxygen',
  title: 'Oxygen sensors',
  finds: 'A lazy or dead oxygen sensor and signs of a worn catalytic converter.',
  minutes: 3,
  where: 'Parked, engine warm, in neutral with the handbrake on',
  plan: { fast: [...O2_PIDS, PID.rpm], slow: [PID.coolant, PID.speed] },
  blocked: (info) => (O2_PIDS.some((p) => has(info, p)) ? null : 'This car doesn\'t report oxygen sensor voltages. Many newer cars use a wideband front sensor instead, which this check can\'t judge.'),
  readings: [['Engine speed', (v) => isNum(v.rpm) && `${Math.round(v.rpm)} rpm`], ['First sensor', (v) => isNum(v.o2_14) && `${v.o2_14.toFixed(2)} V`]],
  steps: () => [warmStep, revStep('revs', 'Hold the accelerator steady at about 2,500 rpm.', 2000, 3000, 30)],
  judge: (data, info) => {
    const held = data.revs.held;
    const sensors = O2_PIDS.map((p) => `o2_${p.toString(16).toUpperCase()}`)
      .map((key) => ({ key, name: o2Label(key, info.o2Layout), s: swing(held, key) }))
      .filter((x) => x.s && x.name);
    const front = sensors.filter((x) => /sensor 1$/.test(x.name));
    const findings = [];
    const fixes = [];
    for (const f of front) {
      const span = f.s.max - f.s.min;
      const range = `${f.s.min.toFixed(2)} to ${f.s.max.toFixed(2)} V`;
      f.good = f.s.max >= RICH && f.s.min <= LEAN && f.s.switches >= 2;
      if (f.good) findings.push({ severity: 'ok', text: `${f.name} swings properly (${range}).` });
      else if (span < 0.1) findings.push({ severity: 'caution', text: `${f.name} is stuck (${range}). It should swing between about 0.1 and 0.9 V.` });
      else findings.push({ severity: 'caution', text: `${f.name} is lazy: it only moves from ${range}. It should swing between about 0.1 and 0.9 V.` });
    }
    if (front.some((f) => !f.good)) fixes.push('Check the sensor\'s plug and wiring for heat damage first, then replace the sensor (usually £40-120 for the part).');
    for (const rear of sensors.filter((x) => /sensor 2$/.test(x.name))) {
      const own = front.find((f) => f.name.slice(0, 6) === rear.name.slice(0, 6));
      if (!own || !own.good) continue; // nothing to compare it with
      if (rear.s.switches >= Math.max(4, own.s.switches * 0.6)) {
        findings.push({ severity: 'caution', text: `${rear.name} swings as much as the front one. After a healthy catalytic converter it should stay fairly steady, so the converter may be worn.` });
        fixes.push('Fix any misfires or mixture faults first, then have the catalytic converter tested before buying one.');
      } else findings.push({ severity: 'ok', text: `${rear.name} stays steady, so the catalytic converter is doing its job.` });
    }
    if (!front.length) findings.push({ severity: 'info', text: 'The front sensor isn\'t reported as a voltage (probably a wideband sensor), so only a scan for fault codes can judge it.' });
    else if (front[0].s.perSecond < 2) findings.push({ severity: 'info', text: `This car only gives about ${front[0].s.perSecond.toFixed(1)} readings a second per sensor. That shows a dead or stuck sensor, but not a slightly slow one.` });
    const bad = findings.find((f) => f.severity === 'caution');
    return {
      title: !bad ? (front.length ? 'Oxygen sensors look fine' : 'Front oxygen sensor not reported') : /converter/.test(bad.text) ? 'Catalytic converter may be worn' : 'Oxygen sensor needs attention',
      findings,
      fixes,
      numbers: sensors.map((x) => ({ label: x.name, value: `${x.s.min.toFixed(2)} to ${x.s.max.toFixed(2)} V, ${x.s.switches} switches` })),
    };
  },
};

// ---- misfires ----

const REAL_MISFIRE = 5;

const misfire = {
  id: 'misfire',
  title: 'Misfires',
  finds: 'Which cylinder is misfiring, and whether it happens at idle or when revved.',
  minutes: 3,
  where: 'Parked, in neutral with the handbrake on',
  plan: { fast: [PID.rpm], slow: [PID.coolant, PID.speed], misfires: 5 },
  blocked: (info) => (info.can === false ? 'Misfire counters can only be read on CAN cars (most from 2008 on). On this car misfires show up as fault codes P0300 to P0312.' : null),
  readings: [['Engine speed', (v) => isNum(v.rpm) && `${Math.round(v.rpm)} rpm`]],
  steps: () => [idleStep('idle', 'Let it idle. A cold engine is fine, and often shows a misfire best.', 45), revStep('revs', 'Hold the accelerator steady at about 2,500 rpm.', 2000, 3000, 30)],
  judge: (data) => {
    const idle = misfireRise(data.idle.held);
    const revs = misfireRise(data.revs.held);
    if (!idle.length && !revs.length) {
      return { title: 'No misfire counters', findings: [{ severity: 'info', text: 'This engine doesn\'t report misfire counters. Misfires show up as fault codes P0300 to P0312 instead.' }], fixes: [], numbers: [] };
    }
    const cylinders = [...new Set([...idle, ...revs].map((m) => m.cylinder))].sort((a, b) => a - b);
    const count = (list, c) => (list.find((m) => m.cylinder === c) || { count: 0 }).count;
    const rows = cylinders.map((c) => ({ c, idle: count(idle, c), revs: count(revs, c), total: count(idle, c) + count(revs, c) }));
    const bad = rows.filter((r) => r.total >= REAL_MISFIRE);
    const some = rows.filter((r) => r.total > 0 && r.total < REAL_MISFIRE);
    const speeds = pick(data.idle.held, 'rpm');
    const avg = mean(speeds);
    const wobble = speeds.length > 5 ? Math.sqrt(mean(speeds.map((v) => (v - avg) ** 2))) : null;
    const findings = [];
    const fixes = [];
    if (bad.length === 1) {
      const [r] = bad;
      findings.push({ severity: 'caution', text: `Cylinder ${r.c} misfired ${r.total} times (${r.idle} at idle, ${r.revs} when revved).` });
      fixes.push(`Swap the coil on cylinder ${r.c} with a neighbour and run this again. If the misfire moves with it, the coil is faulty; if it stays, change the spark plug, then check the injector.`);
    } else if (bad.length) {
      findings.push({ severity: 'caution', text: `Several cylinders are misfiring: ${bad.map((r) => `${r.c} (${r.total})`).join(', ')}. That points to something they share.` });
      fixes.push('Change the spark plugs if they are due, then run the fuel mixture check to look for an air leak or low fuel pressure.');
    }
    if (some.length) findings.push({ severity: 'info', text: `An odd misfire on cylinder ${some.map((r) => r.c).join(' and ')}. One or two now and then are normal.` });
    if (!bad.length && !some.length) findings.push({ severity: 'ok', text: 'No misfires on any cylinder.' });
    if (wobble !== null && wobble > 60 && !bad.length) {
      findings.push({ severity: 'info', text: `The idle wanders (about ${Math.round(wobble)} rpm either way) without misfires. A dirty throttle body or a small air leak can do that.` });
    }
    return {
      title: bad.length === 1 ? `Cylinder ${bad[0].c} is misfiring` : bad.length ? 'Several cylinders are misfiring' : 'No real misfires',
      findings,
      fixes,
      numbers: rows.map((r) => ({ label: `Cylinder ${r.c}`, value: `${r.idle} at idle, ${r.revs} revved` })),
    };
  },
};

// ---- acceleration timer ----

const acceleration = {
  id: 'acceleration',
  title: 'Acceleration timer',
  finds: 'Times from a standstill, to compare before and after a repair or service.',
  minutes: 1,
  where: 'Private road or track, or within the speed limit. A passenger works the laptop',
  plan: { fast: [PID.speed, PID.rpm], slow: [] },
  blocked: (info) => (has(info, PID.speed) ? null : 'This car doesn\'t report its road speed.'),
  readings: [['Road speed', (v, units) => isNum(v.speed) && speed(v.speed, units)], ['Engine speed', (v) => isNum(v.rpm) && `${Math.round(v.rpm)} rpm`]],
  steps: (info, units) => {
    const target = units === 'mph' ? 60 * KM_PER_MILE : 100;
    return [
      {
        key: 'stopped',
        title: 'Stop',
        how: 'Come to a complete stop with the engine running.',
        hold: 2,
        ready: (v) => (!isNum(v.speed) ? null : v.speed > 0 ? `${speed(v.speed, units)}. Stop first.` : v.rpm > 400 ? true : 'Start the engine.'),
      },
      {
        key: 'go',
        title: `Go, up to ${units === 'mph' ? '60 mph' : '100 km/h'}`,
        how: 'When the road is clear, accelerate as hard as you want to. Lifting off ends the run.',
        hold: 0,
        limit: 180,
        progress: (v) => (isNum(v.speed) ? v.speed / target : null),
        // Done at the target, or once the car has clearly stopped accelerating.
        ready: (v, step) => {
          if (!isNum(v.speed)) return null;
          step.top = Math.max(step.top || 0, v.speed);
          if (v.speed >= target || (step.top > 25 && v.speed < step.top - 8)) return true;
          return step.top > 2 ? 'Timing…' : 'Ready when you are.';
        },
      },
    ];
  },
  judge: (data, info, units) => {
    // The launch is timed from the last stopped reading, which is in step one.
    const runs = accelerationRuns([...data.stopped.held, ...data.go.all]).filter((r) => r.units === units && r.label.startsWith('0'));
    if (!runs.length) return { title: 'No run timed', findings: [{ severity: 'info', text: 'The car didn\'t accelerate far enough for a time.' }], fixes: [], numbers: [] };
    const best = runs.at(-1);
    return {
      title: `${best.label} in ${best.seconds.toFixed(1)} s`,
      badge: 'Timed', // a time is neither good nor bad
      findings: [{ severity: 'info', text: `Accurate to about ${best.plusMinus.toFixed(1)} s, as the car sends its speed ${(1 / best.plusMinus).toFixed(0)} times a second at most. Hills, wind and passengers change the time more than most repairs do.` }],
      fixes: [],
      numbers: runs.map((r) => ({ label: r.label, value: `${r.seconds.toFixed(1)} s` })),
    };
  },
};

const CHECKS = [battery, warmup, mixture, oxygen, misfire, acceleration];
const checkById = (id) => CHECKS.find((c) => c.id === id) || null;

// What the page needs to list the checks.
const checkList = () => CHECKS.map(({ id, title, finds, minutes, where }) => ({ id, title, finds, minutes, where }));

// One run of a check. info: LiveSession's connect info ({ supported, can, ignition, o2Layout }).
class CheckRun {
  constructor(id, info, { units = 'km' } = {}) {
    this.def = checkById(id);
    if (!this.def) throw new Error('Unknown check.');
    this.info = info;
    this.units = units;
    this.steps = this.def.steps(info, units);
    this.status = this.steps.map(() => 'todo');
    this.data = Object.fromEntries(this.steps.map((s) => [s.key, { held: [], all: [] }]));
    this.i = 0;
    this.status[0] = 'now';
    this.stepAt = null;
    this.holdFrom = null;
    this.progress = 0;
    this.hint = '';
    this.values = {};
    this.done = false;
    this.result = null;
    const blocked = this.def.blocked && this.def.blocked(info);
    if (blocked) this.end({ title: 'This check can\'t run on this car', findings: [{ severity: 'info', text: blocked }], fixes: [], numbers: [], blocked: true });
  }

  push(sample) {
    if (this.done) return this.state();
    const step = this.steps[this.i];
    const kept = this.data[step.key];
    const { t, values } = sample;
    this.values = { ...this.values, ...values };
    if (this.stepAt === null) this.stepAt = t;
    kept.all.push(sample);
    const ready = step.ready(values, kept);
    if (ready === true) {
      if (this.holdFrom === null) this.holdFrom = t;
      kept.held.push(sample);
      this.hint = step.hold ? 'Good, hold it there.' : '';
    } else if (ready !== null) {
      this.holdFrom = null;
      kept.held = [];
      this.hint = ready;
    }
    const held = this.holdFrom === null ? 0 : (t - this.holdFrom) / 1000;
    const custom = step.progress ? step.progress(values, kept) : undefined;
    if (custom === undefined) this.progress = step.hold ? held / step.hold : 0;
    else if (custom !== null) this.progress = custom;
    this.progress = Math.min(1, Math.max(0, this.progress));
    if (this.holdFrom !== null && held >= step.hold) this.next('done');
    else if (step.limit && (t - this.stepAt) / 1000 >= step.limit) this.next('late');
    return this.state();
  }

  next(status) {
    this.status[this.i] = status;
    this.i++;
    this.stepAt = null;
    this.holdFrom = null;
    this.progress = 0;
    this.hint = '';
    if (this.i >= this.steps.length) this.finish();
    else this.status[this.i] = 'now';
  }

  skip() {
    if (this.done || !this.steps[this.i].canSkip) return this.state();
    this.data[this.steps[this.i].key].held = [];
    this.next('skipped');
    return this.state();
  }

  finish() {
    if (!this.done) this.end(this.def.judge(this.data, this.info, this.units));
  }

  end(result) {
    this.done = true;
    this.result = { overall: worst(result.findings), ...result };
  }

  state() {
    const step = this.steps[this.i];
    return {
      id: this.def.id,
      title: this.def.title,
      steps: this.steps.map((s, i) => ({ title: s.title, status: this.status[i] })),
      how: step ? step.how : '',
      hint: this.hint,
      canSkip: Boolean(!this.done && step && step.canSkip),
      progress: this.progress,
      readings: this.def.readings.map(([label, fmt]) => ({ label, text: fmt(this.values, this.units) || null })).filter((r) => r.text),
      done: this.done,
      result: this.result,
    };
  }
}

module.exports = { CHECKS, CheckRun, checkById, checkList, judgeTrims, swing };
