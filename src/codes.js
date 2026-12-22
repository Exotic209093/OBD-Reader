// Known codes with plain-English advice. VAG numbers are VCDS-style; SAE codes
// apply to any make (the S1 notes call out VAG-specific causes).
// severity: 'stop' (don't drive), 'caution' (drive gently, fix soon), 'info'.
// Costs are rough UK figures (parts / garage fitted) and only a guide.
// SAE entries cover generic (SAE J2012 / ISO 15031-6) codes; families that share
// wording (sensor circuits, O2 sensors, coils, wheel sensors...) come from the
// small factories below. codeFamily() describes any well-formed code, known or not.

const MOT = 'An engine warning light that stays on is an MOT failure.';
const PLUG = 'Check the plug is fully clipped on and the pins are clean, dry and not corroded.';
const WIRES = 'Follow the wiring back from the part and look for chafing, heat damage or chewed wires.';
const ONE_OFF = 'If it was a one-off (for example after a flat battery or jump start), clear the code and scan again after a few drives.';

const misfire = (cyl) => ({
  title: `Cylinder ${cyl} misfire`,
  severity: 'caution',
  what: `Cylinder ${cyl} didn't fire properly. You feel it as a judder or hesitation, often under load at mid revs. On some cars (VW/Audi, for example) repeated misfires make the engine shut the cylinder off and light EPC. If the engine light flashes, ease off: unburnt fuel can overheat the catalytic converter.`,
  fixes: [
    `Swap the cylinder ${cyl} coil pack with a neighbour, clear codes, drive. If the misfire moves, the coil is bad.`,
    'Replace spark plugs if they are due (usually every 2-4 years / 37k miles, sooner if tuned).',
    'If coil and plugs are fine: injector, compression or intake valve carbon (garage diagnosis).',
  ],
  cost: 'Coil pack £25-45 each, plug set £30-50; garage fitting £80-150',
});

const VAG = {
  '15074': {
    title: 'Cylinder disabled',
    sae: 'P130A',
    severity: 'caution',
    what: 'The engine switched a cylinder off to protect itself and the catalytic converter after repeated misfires. This is what turns on the EPC light and cuts power.',
    fixes: ['Fix the underlying misfire (see the cylinder misfire fault).'],
    cost: 'Depends on the misfire cause',
  },
  '15125': { ...misfire(1), sae: 'P0301' },
  '15126': { ...misfire(2), sae: 'P0302' },
  '15127': { ...misfire(3), sae: 'P0303' },
  '15128': { ...misfire(4), sae: 'P0304' },
  '16503': {
    title: 'Coolant temperature sensor signal intermittent',
    sae: 'P0119',
    severity: 'caution',
    what: 'The coolant temperature sensor (G62) signal keeps dropping out. Symptoms: hard cold starts, high or hunting idle, temp gauge jumping, radiator fan running oddly.',
    fixes: [
      'Check the sensor plug for corrosion or a broken clip and the wiring for chafing.',
      'Replace the G62 sensor (cheap part, needs a little coolant drained).',
      'Watch the temperature gauge until fixed; pull over if it goes into the red.',
    ],
    cost: 'Sensor £15-30; garage £60-120',
  },
  '16400': {
    title: 'Camshaft/crankshaft position mismatch',
    sae: 'P0016',
    severity: 'stop',
    what: 'Cam and crank timing disagree. On the 2.0 TFSI this can mean a stretched timing chain or failing tensioner, which can wreck the engine if it jumps.',
    fixes: ['Avoid driving; have the timing chain and tensioner inspected.'],
    cost: 'Chain kit fitted £600-1,200',
  },
  '16683': {
    title: 'Turbo boost not reached',
    sae: 'P0299',
    severity: 'caution',
    what: 'The turbo isn\'t making the boost asked for. Usually a boost leak, split hose, diverter valve or wastegate problem.',
    fixes: ['Check intercooler hoses and the diverter valve; smoke test for boost leaks.'],
    cost: 'Hose/DV £30-150; turbo work much more',
  },
};

// ---------------------------------------------------------------- factories

// Builds { code: entry } from [code, ...args] rows.
const family = (rows, make) => Object.fromEntries(rows.map(([code, ...args]) => [code, make(...args)]));

// Sensor circuit families (J2012 "circuit", "range/performance", "low", "high",
// "intermittent"). base: { name, part, effect, replace, rangeWhat, rangeFixes,
// cost, severity, suffix }.
const KIND_TITLE = {
  circuit: 'circuit',
  range: 'range/performance',
  low: 'circuit low',
  high: 'circuit high',
  intermittent: 'circuit intermittent',
};
function sensor(base, kind) {
  const opener = {
    circuit: `The engine computer sees an electrical fault in the ${base.part} circuit: the wiring, the plug or the part itself.`,
    range: `The ${base.part} signal is within its normal limits but doesn't make sense compared with the other sensors. ${base.rangeWhat || ''}`.trim(),
    low: `The ${base.part} signal is stuck below its normal range. That usually means a wiring fault (a short to earth or a broken supply) or a failed part.`,
    high: `The ${base.part} signal is stuck above its normal range. That usually means an unplugged connector, a broken wire or a failed part.`,
    intermittent: `The ${base.part} signal keeps dropping out. That usually means a loose plug, corroded pins or a wire that loses contact as the engine moves.`,
  }[kind];
  const fixes = kind === 'range' && base.rangeFixes
    ? base.rangeFixes
    : [PLUG, WIRES, base.replace];
  const entry = {
    title: `${base.name} ${KIND_TITLE[kind]}${base.suffix || ''}`,
    severity: base.severity || 'caution',
    what: [opener, base.effect].filter(Boolean).join(' '),
    fixes,
  };
  if (base.cost) entry.cost = base.cost;
  return entry;
}
// codes: { circuit: 'P0100', range: 'P0101', ... }
const sensorFamily = (base, codes) => Object.fromEntries(Object.entries(codes).map(([kind, code]) => [code, sensor(base, kind)]));

// Oxygen (lambda) sensors by bank and sensor position.
const BANKS = 'Bank 1 is the side of the engine with cylinder 1, and a four-cylinder engine only has bank 1. On V and flat engines which side is bank 1 depends on the engine, so confirm it for your car before buying a sensor.';
const O2_FIX_WIRING = 'Check the sensor plug and wiring for heat damage, melted insulation or corrosion; the wires run close to the hot exhaust.';
function o2(bank, pos, kind) {
  const up = pos === 1;
  const where = up
    ? `before the catalytic converter (bank ${bank}, sensor 1). The engine uses this sensor to set the fuel mixture`
    : `after the catalytic converter (bank ${bank}, sensor 2). This sensor checks that the converter is working`;
  const replace = `If the wiring is fine, replace the sensor. Buy the right one for this position (bank ${bank}, sensor ${pos}).`;
  const k = {
    circuit: {
      title: 'Oxygen sensor circuit',
      what: 'The signal from this oxygen sensor is missing or not believable.',
      fixes: [O2_FIX_WIRING, 'Check for exhaust leaks near the sensor.', replace],
    },
    low: {
      title: 'Oxygen sensor circuit low voltage',
      what: 'The sensor\'s voltage stays low, which reads as a lean mixture (too much air). It can be a genuine lean condition, such as an air or exhaust leak, or a sensor or wiring fault.',
      fixes: [O2_FIX_WIRING, 'Look for exhaust leaks before the sensor and air leaks into the intake; both can make a good sensor read lean.', replace],
    },
    high: {
      title: 'Oxygen sensor circuit high voltage',
      what: 'The sensor\'s voltage stays high, which reads as a rich mixture (too much fuel). Often a sensor or wiring fault; sometimes the engine really is running rich.',
      fixes: [O2_FIX_WIRING, 'Check for other fuel codes; a leaking injector or high fuel pressure can make it read rich.', replace],
    },
    slow: {
      title: 'Oxygen sensor slow response',
      what: 'The sensor switches between rich and lean too slowly. Sensors slow down with age and contamination from oil or coolant.',
      fixes: [O2_FIX_WIRING, 'Fix any misfire codes first; misfires and burning oil or coolant foul sensors.', replace],
    },
    none: {
      title: 'Oxygen sensor no activity detected',
      what: 'The sensor isn\'t switching at all. Common causes are a dead sensor, a dead sensor heater or a wiring fault.',
      fixes: [O2_FIX_WIRING, 'Check the sensor heater fuse; a dead heater often sets this code too.', replace],
    },
    heater: {
      title: 'Oxygen sensor heater circuit',
      what: 'The sensor\'s built-in heater isn\'t working. The sensor only reads properly when hot, so readings are poor for longer after a cold start.',
      fixes: ['Check the fuse for the oxygen sensor heaters.', O2_FIX_WIRING, 'The heater is part of the sensor, so if the fuse and wiring are fine, replace the sensor.'],
    },
    heaterLow: {
      title: 'Oxygen sensor heater control circuit low',
      what: 'The circuit that powers the sensor\'s built-in heater reads too low, often a shorted wire or a failed heater.',
      fixes: ['Check the fuse for the oxygen sensor heaters.', O2_FIX_WIRING, 'The heater is part of the sensor, so if the fuse and wiring are fine, replace the sensor.'],
    },
    heaterHigh: {
      title: 'Oxygen sensor heater control circuit high',
      what: 'The circuit that powers the sensor\'s built-in heater reads too high, often an open circuit: a broken wire, unplugged connector or failed heater.',
      fixes: ['Check the fuse for the oxygen sensor heaters.', O2_FIX_WIRING, 'The heater is part of the sensor, so if the fuse and wiring are fine, replace the sensor.'],
    },
    heaterRes: {
      title: 'Oxygen sensor heater resistance',
      what: 'The resistance of the sensor\'s built-in heater is outside its normal range, so the heater has probably failed.',
      fixes: [O2_FIX_WIRING, 'The heater is part of the sensor, so if the wiring is fine, replace the sensor.'],
    },
    stuckLean: {
      title: 'Oxygen sensor signal stuck lean',
      what: 'The sensor reads lean (too much air) all the time. It can be a real air leak or a failed sensor.',
      fixes: ['Look for air leaks into the intake and exhaust leaks before the sensor.', O2_FIX_WIRING, replace],
    },
    stuckRich: {
      title: 'Oxygen sensor signal stuck rich',
      what: 'The sensor reads rich (too much fuel) all the time. It can be a real rich mixture, such as a leaking injector, or a failed sensor.',
      fixes: ['Check for other fuel or misfire codes and fix those first.', O2_FIX_WIRING, replace],
    },
  }[kind];
  return {
    title: `${k.title} (bank ${bank}, sensor ${pos})`,
    severity: up ? 'caution' : 'info',
    what: `This oxygen (lambda) sensor sits ${where}. ${k.what} ${up ? 'Fuel economy can drop and the car may fail the MOT emissions test.' : 'It won\'t hurt the engine, but the engine light is on.'} ${BANKS}`,
    fixes: k.fixes,
    cost: up ? 'Sensor £30-120 (wideband types cost more); garage fitted £90-220' : 'Sensor £25-80; garage fitted £80-180',
  };
}

const coil = (letter, cyl) => ({
  title: `Ignition coil ${letter} circuit`,
  severity: 'caution',
  what: `The engine computer sees an electrical fault in the circuit for ignition coil ${letter} (usually cylinder ${cyl}). That cylinder is likely to misfire, so you may feel a judder and see misfire codes too.`,
  fixes: [
    'Check the coil plug is clipped on and its pins are clean.',
    'On engines with one coil per cylinder, swap the coil with a neighbour, clear codes and drive. If the fault moves, replace the coil.',
    'If it stays put, the wiring between the coil and the engine computer needs checking.',
  ],
  cost: 'Coil £25-60; garage fitted £70-150',
});

const injector = (cyl) => ({
  title: `Cylinder ${cyl} injector circuit`,
  severity: 'caution',
  what: `The engine computer sees an electrical fault in the fuel injector circuit for cylinder ${cyl}. That cylinder may not get fuel, so expect a misfire, rough running and less power.`,
  fixes: [
    'Check the injector plug is clipped on and its pins are clean.',
    WIRES,
    'A garage can measure the injector\'s resistance; replace the injector if it has failed.',
  ],
  cost: 'Petrol injector £40-150; diesel injectors cost more and may need coding to the engine',
});

const glowPlug = (cyl) => ({
  title: `Cylinder ${cyl} glow plug circuit`,
  severity: 'caution',
  what: `Diesel engines use glow plugs to heat the cylinders for starting. The glow plug circuit for cylinder ${cyl} has a fault, usually a burnt-out plug. The car may be slow to start and smoke when cold.`,
  fixes: [
    'Check the connector on top of the glow plug.',
    'A garage can test the plug\'s resistance and replace it.',
    'Glow plugs can seize in the head and snap, so a diesel specialist is worth it if they are old.',
  ],
  cost: 'Glow plug £10-30 each; garage £80-200, much more if a plug snaps in the head',
});

const WHEEL_ABS = 'The ABS and traction/stability control may be switched off. Your brakes still work normally, but the wheels can lock under hard braking, so leave more room. An ABS warning light that stays on is an MOT failure.';
function wheelSensor(corner, kind) {
  return {
    title: `${corner} wheel speed sensor ${kind === 'range' ? 'range/performance' : 'circuit'}`,
    severity: 'caution',
    what: (kind === 'range'
      ? `The ${corner.toLowerCase()} wheel speed sensor signal is erratic or doesn't match the other wheels. Common causes are dirt or rust on the sensor or its toothed ring, a worn wheel bearing, or very different tyre sizes. `
      : `The ${corner.toLowerCase()} wheel speed sensor signal is missing, usually a damaged sensor wire (it flexes with the suspension) or a failed sensor. `) + WHEEL_ABS,
    fixes: [
      'Check the sensor wire near the wheel for damage and the plug for corrosion.',
      'Remove and clean the sensor tip; check the toothed ring (or magnetic bearing seal) for rust, cracks or damage.',
      'Check for wheel bearing play, then replace the sensor if needed.',
    ],
    cost: 'Sensor £15-60; garage fitted £60-150',
  };
}

const solenoidKind = {
  circuit: ['', 'has a fault'],
  performance: [' performance or stuck off', 'isn\'t working as expected or is stuck off'],
  stuckOn: [' stuck on', 'is stuck on'],
  electrical: [' electrical', 'has an electrical fault'],
  intermittent: [' intermittent', 'has an intermittent fault'],
};
const shiftSolenoid = (letter, kind) => ({
  title: `Shift solenoid ${letter}${solenoidKind[kind][0]}`,
  severity: 'caution',
  what: `Shift solenoids are valves inside an automatic gearbox that change gear. Solenoid ${letter} ${solenoidKind[kind][1]}. The gearbox may shift harshly or stay in one gear (limp mode).`,
  fixes: [
    'Check the gearbox fluid level and condition if your car has a dipstick or a garage can check it.',
    'Check the plug and wiring at the gearbox.',
    'A gearbox specialist can test the solenoid; on many gearboxes it can be replaced without removing the gearbox.',
  ],
});

const gearRatio = (gear) => ({
  title: `${gear} incorrect ratio`,
  severity: 'caution',
  what: `The gearbox computer compared the gearbox input and output speeds and ${gear.toLowerCase()} isn't giving the right ratio. That usually means slipping: low or old fluid, a solenoid or valve fault, or wear inside the gearbox. If it slips badly, stop driving: slipping causes more damage.`,
  fixes: [
    'Check the gearbox fluid level and condition first.',
    'Read the gearbox module for other codes, such as solenoid faults.',
    'A gearbox specialist can road test and diagnose it.',
  ],
  cost: 'Fluid and filter service £150-400; internal repair much more',
});

const tccKind = {
  circuit: ['circuit', 'has a fault'],
  performance: ['performance or stuck off', 'isn\'t locking up when it should'],
  stuckOn: ['stuck on', 'is staying locked when it shouldn\'t, which can make the engine stall when you stop'],
  electrical: ['electrical', 'has an electrical fault'],
  intermittent: ['intermittent', 'has an intermittent fault'],
};
const tcc = (kind) => ({
  title: `Torque converter clutch ${tccKind[kind][0]}`,
  severity: 'caution',
  what: `The torque converter clutch locks the engine to an automatic gearbox at cruising speed to save fuel. It ${tccKind[kind][1]}. You may notice higher revs at a steady speed, judder or worse economy.`,
  fixes: [
    'Check the gearbox fluid level and condition.',
    'Check the plug and wiring at the gearbox.',
    'A gearbox specialist can test the solenoid and torque converter.',
  ],
});

const camTiming = (cam, bank, kind) => {
  const name = cam === 'A' ? 'intake' : 'exhaust';
  const what = {
    circuit: `The engine computer sees an electrical fault in the variable valve timing solenoid for the ${name} camshaft. You may notice a rough idle or less power.`,
    advanced: `The ${name} camshaft timing is further advanced than asked for, or the system is slow to respond. Variable valve timing runs on engine oil pressure, so low or dirty oil is a common cause.`,
    retarded: `The ${name} camshaft timing is further retarded than asked for. Variable valve timing runs on engine oil pressure, so low or dirty oil is a common cause.`,
  }[kind];
  const fixes = kind === 'circuit'
    ? ['Check the plug on the timing solenoid (on the front or top of the engine).', WIRES, 'A garage can test the solenoid and replace it if needed.']
    : [
      'Check the oil level now and top up with the correct grade.',
      'If the oil is old or the wrong grade, change it, clear the code and see if it returns.',
      'Check the timing solenoid and its filter screen; if those are fine, have the timing chain checked for stretch.',
    ];
  const title = {
    circuit: `Camshaft timing solenoid circuit (${name}, bank ${bank})`,
    advanced: `Camshaft timing over-advanced or system performance (${name}, bank ${bank})`,
    retarded: `Camshaft timing over-retarded (${name}, bank ${bank})`,
  }[kind];
  return { title, severity: 'caution', what, fixes, cost: 'Solenoid £30-100; garage fitted £90-250; timing chain work much more' };
};

const correlation = (title, detail) => ({
  title,
  severity: 'stop',
  what: `The camshaft and crankshaft positions disagree${detail}. That can mean the timing chain or belt has stretched or jumped a tooth. If it slips further, the valves can hit the pistons and wreck the engine.`,
  fixes: [
    'Avoid driving until it has been checked.',
    'Check the oil level; low oil pressure can upset chain tensioners and variable valve timing.',
    'Have a garage check the cam and crank sensors and the timing chain/belt and tensioner.',
  ],
  cost: 'Sensor £15-60; timing chain or belt kit fitted £400-1,500',
});

const lostComm = (module, effect, severity = 'caution') => ({
  title: `Lost communication with ${module}`,
  severity,
  what: `The car's modules share messages over a wiring network (CAN bus). Another module stopped hearing from the ${module}. ${effect} A batch of these codes together often follows a flat battery, a jump start or the battery being disconnected.`,
  fixes: [
    ONE_OFF,
    'Check the battery and its terminals; low voltage causes many network faults.',
    `Check the fuses for the ${module} and look for water getting in near it.`,
    'If it keeps coming back, a garage can check the network wiring and the module.',
  ],
});

const catalyst = (bank, kind) => {
  const t = {
    main: ['Catalytic converter efficiency below threshold', 'The catalytic converter isn\'t cleaning the exhaust as well as it should. The oxygen sensor after the converter is reading almost the same as the one before it.'],
    warmup: ['Warm-up catalytic converter efficiency below threshold', 'The small catalytic converter near the engine (used while warming up) isn\'t cleaning the exhaust well enough.'],
    mainCat: ['Main catalytic converter efficiency below threshold', 'The main catalytic converter isn\'t cleaning the exhaust well enough.'],
    heated: ['Heated catalyst efficiency below threshold', 'The electrically heated catalytic converter isn\'t working well enough. Few cars have one.'],
    heatedTemp: ['Heated catalyst temperature below threshold', 'The electrically heated catalytic converter isn\'t getting hot enough. Few cars have one.'],
    heaterCircuit: ['Catalyst heater control circuit', 'The heater circuit for the electrically heated catalytic converter has a fault. Few cars have one.'],
  }[kind];
  const heated = kind.startsWith('heat');
  const entry = {
    title: `${t[0]} (bank ${bank})`,
    severity: 'info',
    what: `${t[1]} Converters wear out with age, and misfires or oil burning damage them faster. It won't stop the car, but it will fail the MOT emissions test. ${BANKS}`,
    fixes: heated
      ? ['Have a garage check the heater wiring and fuse.', 'Fix any other engine codes first.']
      : [
        'Fix any misfire, fuel trim or oxygen sensor codes first; they can cause this or damage the converter.',
        'Check for exhaust leaks around the converter and the rear oxygen sensor.',
        'Have the rear oxygen sensor checked before buying a converter; a lazy sensor can set this code.',
        'If all of that is fine, the converter needs replacing.',
      ],
  };
  if (!heated) entry.cost = 'Aftermarket converter £150-500 fitted; genuine or manifold-mounted converters can be £800+';
  return entry;
};

// ---------------------------------------------------------------- sensor bases

const MAF = {
  name: 'Mass air flow (MAF) sensor',
  part: 'mass air flow sensor',
  effect: 'You may notice hesitation, poor power, a rough idle or stalling.',
  replace: 'If wiring is fine, try MAF cleaner spray (not carb cleaner), then replace the sensor if it still fails.',
  rangeWhat: 'Common causes are a dirty sensor, an air leak after the sensor, or a blocked air filter.',
  rangeFixes: [
    'Check the air filter and the ducting between the filter and the engine for splits or loose clips.',
    'Clean the sensor with MAF cleaner spray (not carb cleaner) and let it dry fully.',
    'Look for vacuum leaks; if all of that is fine, replace the sensor.',
  ],
  cost: 'Cleaner £8-12; sensor £40-150; garage fitted £80-250',
};
const MAP_SENSOR = {
  name: 'Manifold pressure (MAP) sensor',
  part: 'manifold absolute pressure sensor',
  effect: 'You may notice poor running, hesitation or a rough idle.',
  replace: 'If wiring is fine, check its vacuum hose (if it has one), then replace the sensor.',
  rangeWhat: 'Common causes are a split vacuum hose, an intake or boost leak, or a dirty sensor.',
  rangeFixes: [
    'Check the sensor\'s vacuum hose (if fitted) for splits or a loose fit.',
    'Look for intake or boost leaks; a smoke test finds these quickly.',
    'Clean the sensor tip of oil; replace it if the fault returns.',
  ],
  cost: 'Sensor £20-80; garage fitted £60-150',
};
const IAT = {
  name: 'Intake air temperature sensor',
  part: 'intake air temperature sensor',
  effect: 'The engine may run slightly rich or lean and start less well. On many cars this sensor is built into the MAF sensor.',
  replace: 'If wiring is fine, replace the sensor (or the MAF sensor if it is built in).',
  rangeWhat: 'The reading doesn\'t match what the engine expects after a cold start.',
  cost: 'Sensor £10-40 (more if part of the MAF); garage fitted £50-120',
};
const ECT = {
  name: 'Coolant temperature sensor',
  part: 'coolant temperature sensor',
  effect: 'The engine may be hard to start, idle high, use more fuel, and the radiator fan may run all the time. Watch the temperature gauge; pull over if it goes into the red.',
  replace: 'If wiring is fine, replace the sensor (cheap part, needs a little coolant drained).',
  rangeWhat: 'Common causes are a thermostat stuck open, low coolant or a failing sensor.',
  rangeFixes: [
    'Check the coolant level when the engine is cold.',
    'Check the thermostat; one stuck open keeps the engine cold and sets this code.',
    'Replace the sensor if the coolant and thermostat are fine.',
  ],
  cost: 'Sensor £15-30; garage £60-120',
};
const THROTTLE = (letter) => ({
  name: `Throttle/pedal position sensor ${letter}`,
  part: `throttle or accelerator pedal position sensor ${letter}`,
  effect: 'The engine may go into reduced-power (limp) mode, idle oddly or respond badly to the pedal. Drive gently and avoid situations where you need full power.',
  replace: 'Clean the throttle body; if the fault stays, replace the throttle body (or pedal) that contains the sensor.',
  rangeWhat: 'Common causes are a dirty or worn throttle body or a worn pedal sensor.',
  rangeFixes: [
    'Clean the throttle body of carbon (a garage may need to re-learn it afterwards).',
    PLUG,
    'Replace the throttle body or pedal assembly that contains the sensor.',
  ],
  cost: 'Throttle body £80-250 or pedal £40-150; garage fitted £120-400',
});
const PEDAL = (letter) => ({
  name: `Accelerator pedal position sensor ${letter}`,
  part: `accelerator pedal position sensor ${letter}`,
  effect: 'The engine may go into reduced-power (limp) mode or respond badly to the pedal. Drive gently.',
  replace: 'If wiring is fine, replace the accelerator pedal assembly (the sensor is built in).',
  cost: 'Pedal assembly £40-150; garage fitted £80-250',
});
const RAIL = {
  name: 'Fuel rail pressure sensor',
  part: 'fuel rail pressure sensor',
  effect: 'The engine may lose power, go into limp mode, be hard to start or cut out.',
  replace: 'If wiring is fine, replace the sensor (on some diesels it comes only with the fuel rail).',
  rangeWhat: 'It can be the sensor itself or a real fuel pressure problem, such as a blocked fuel filter or weak pump.',
  rangeFixes: [
    'On diesels, replace the fuel filter if it is due; a blocked filter is a common cause.',
    PLUG,
    'A garage can compare the sensor reading with a gauge before replacing the sensor or pump.',
  ],
  cost: 'Sensor £30-120; garage fitted £90-250',
};
const KNOCK = (n, bank) => ({
  name: `Knock sensor ${n}`,
  suffix: bank === 1 ? ' (bank 1 or single sensor)' : ` (bank ${bank})`,
  part: 'knock sensor',
  effect: 'The engine computer retards the ignition timing to be safe, so you may notice less power and worse economy.',
  replace: 'If wiring is fine, replace the sensor. On some V engines it sits under the intake manifold, which adds labour.',
  rangeWhat: 'It can be a loose or over-tightened sensor, real knocking from poor fuel, or a failed sensor.',
  rangeFixes: [
    'Use the fuel grade your handbook asks for (many turbo engines need 98 RON super unleaded).',
    'Check the sensor is bolted down to the correct torque and the plug is clean.',
    'Replace the sensor if the fault returns.',
  ],
  cost: 'Sensor £20-60; garage fitted £80-200 (more if under the intake manifold)',
});
const CRANK = {
  name: 'Crankshaft position sensor A',
  part: 'crankshaft position sensor',
  effect: 'The engine computer uses this sensor to time the spark and fuel. The engine may cut out, refuse to start, or the rev counter may drop to zero while driving. Avoid busy roads until it is fixed.',
  replace: 'If wiring is fine, replace the sensor.',
  rangeWhat: 'Common causes are a dirty or loose sensor, a damaged toothed ring on the flywheel or crank, or a failing sensor.',
  rangeFixes: [
    PLUG,
    'Remove the sensor and clean any metal debris off its tip.',
    'Replace the sensor; if the fault returns, a garage can check the toothed ring.',
  ],
  cost: 'Sensor £15-60; garage fitted £60-150',
};
const CAM = (bank) => ({
  name: 'Camshaft position sensor A',
  suffix: bank === 1 ? ' (bank 1 or single sensor)' : ` (bank ${bank})`,
  part: 'camshaft position sensor',
  effect: 'Starting may take longer, and the engine may run in a back-up mode with less power.',
  replace: 'If wiring is fine, replace the sensor.',
  rangeWhat: 'It can be the sensor, or the cam timing really being out (check for timing codes such as P0016).',
  rangeFixes: [
    'Check the oil level; variable valve timing problems can set this code.',
    PLUG,
    'Replace the sensor; if the fault returns, have the timing chain or belt checked.',
  ],
  cost: 'Sensor £15-60; garage fitted £60-150',
});
const BOOST = {
  name: 'Turbo boost pressure sensor A',
  part: 'turbo boost pressure sensor',
  effect: 'The engine may go into limp mode with less power.',
  replace: 'If wiring is fine, clean the sensor tip of oil and replace it if needed.',
  rangeWhat: 'It can be an oily or failing sensor, or a real boost leak.',
  rangeFixes: [
    'Check the intercooler hoses and clips for splits or oil leaks.',
    'Remove and clean the sensor of oil.',
    'Replace the sensor if the reading still doesn\'t match a gauge.',
  ],
  cost: 'Sensor £20-80; garage fitted £60-150',
};
const VSS = {
  name: 'Vehicle speed sensor A',
  part: 'vehicle speed sensor',
  effect: 'The speedometer may stop working, cruise control may not work, and automatic gearboxes may shift oddly.',
  replace: 'If wiring is fine, replace the sensor. On cars that take road speed from the ABS, check for ABS wheel speed codes instead.',
  rangeWhat: 'The road speed doesn\'t match engine speed and gear, often a failing sensor or an ABS wheel sensor fault.',
  rangeFixes: [
    'Scan the ABS module for wheel speed sensor codes; many cars take road speed from there.',
    PLUG,
    'Replace the sensor if the fault returns.',
  ],
  cost: 'Sensor £15-50; garage fitted £60-130',
};
const EGR_SENSOR = (letter) => ({
  name: `EGR sensor ${letter}`,
  part: `exhaust gas recirculation (EGR) position sensor ${letter}`,
  effect: 'The EGR valve may be switched off, so you may notice rough running or less power.',
  replace: 'If wiring is fine, replace the EGR valve (the sensor is usually built in).',
  cost: 'EGR valve £60-300; garage fitted £150-500',
});
const OIL = {
  name: 'Oil pressure sensor/switch',
  part: 'oil pressure sensor',
  effect: 'Check the oil level now. If the red oil warning light comes on while driving, stop safely and switch off straight away.',
  replace: 'If wiring is fine, replace the sensor; a garage can check real oil pressure with a gauge first.',
  rangeWhat: 'It can be the sensor, or real low oil pressure.',
  rangeFixes: [
    'Check the oil level and top up.',
    'Have a garage check the real oil pressure with a gauge.',
    'Replace the sensor if the pressure is fine.',
  ],
  cost: 'Sensor £10-40; garage fitted £50-120',
};
const EXH_PRESSURE = {
  name: 'Exhaust pressure sensor',
  part: 'exhaust pressure sensor',
  effect: 'Mainly on diesels. The engine may lose power and particulate filter cleaning may not run.',
  replace: 'Check the sensor\'s rubber pipes for splits or blockage, then replace the sensor.',
  rangeWhat: 'Common causes are a split or blocked sensor pipe, or a failed sensor.',
  rangeFixes: [
    'Check the sensor\'s rubber pipes for splits, blockage or being swapped over.',
    PLUG,
    'Replace the sensor if the pipes are fine.',
  ],
  cost: 'Sensor £20-80; garage fitted £70-150',
};
const DPF_SENSOR = {
  name: 'Particulate filter pressure sensor A',
  part: 'diesel particulate filter (DPF) pressure sensor',
  effect: 'Without this reading the engine can\'t tell how full the filter is, so it may go into limp mode and stop the filter cleaning itself.',
  replace: 'Check the sensor\'s rubber pipes for splits or blockage, then replace the sensor.',
  rangeWhat: 'Common causes are a split, blocked or swapped sensor pipe, a failed sensor, or a genuinely blocked filter.',
  rangeFixes: [
    'Check the sensor\'s two rubber pipes for splits, blockage or being swapped over.',
    PLUG,
    'Replace the sensor; if the reading is still high, the filter itself may be blocked.',
  ],
  cost: 'Sensor £20-80; garage fitted £70-150',
};
const EVAP_SENSOR = {
  name: 'Fuel vapour (EVAP) pressure sensor',
  part: 'fuel tank vapour pressure sensor',
  severity: 'info',
  effect: 'This only affects the fuel vapour leak checks; the engine runs normally.',
  replace: 'If wiring is fine, replace the sensor (usually on or near the fuel tank).',
  cost: 'Sensor £20-80; garage fitted £80-200',
};
const FUEL_LEVEL = {
  name: 'Fuel level sensor A',
  part: 'fuel level sensor',
  severity: 'info',
  effect: 'The fuel gauge may read wrong, so don\'t trust it until fixed. Fill up early.',
  replace: 'If wiring is fine, replace the fuel level sender in the tank.',
  cost: 'Sender £30-120; garage fitted £100-250',
};
const AC_SENSOR = {
  name: 'A/C refrigerant pressure sensor A',
  part: 'air conditioning pressure sensor',
  severity: 'info',
  effect: 'The air conditioning may not work, and on some cars the radiator fan runs differently.',
  replace: 'If wiring is fine, have the A/C gas level checked, then replace the sensor.',
  cost: 'Sensor £20-60; garage fitted £60-150 (plus a re-gas if opened)',
};
const TFT = {
  name: 'Gearbox fluid temperature sensor A',
  part: 'gearbox fluid temperature sensor',
  effect: 'An automatic gearbox may shift harshly or late.',
  replace: 'A gearbox specialist can test the sensor; it is often part of the internal wiring loom.',
  rangeWhat: 'Often the sensor, or low or overheated fluid.',
  rangeFixes: ['Check the gearbox fluid level and condition.', PLUG, 'A gearbox specialist can test and replace the sensor.'],
};
const CAT_TEMP = (bank) => ({
  name: 'Catalyst temperature sensor',
  suffix: ` (bank ${bank})`,
  part: 'catalytic converter temperature sensor',
  severity: 'info',
  effect: 'Few petrol cars have one; on diesels it is often called the exhaust temperature sensor.',
  replace: 'If wiring is fine, replace the sensor.',
  cost: 'Sensor £20-80; garage fitted £70-160',
});

// ---------------------------------------------------------------- SAE table

const SAE = {
  // Fuel and air metering
  ...sensorFamily(MAF, { circuit: 'P0100', range: 'P0101', low: 'P0102', high: 'P0103', intermittent: 'P0104' }),
  ...sensorFamily(MAP_SENSOR, { circuit: 'P0105', range: 'P0106', low: 'P0107', high: 'P0108', intermittent: 'P0109' }),
  ...sensorFamily(IAT, { circuit: 'P0110', range: 'P0111', low: 'P0112', high: 'P0113', intermittent: 'P0114' }),
  ...sensorFamily(ECT, { circuit: 'P0115', range: 'P0116', low: 'P0117', high: 'P0118', intermittent: 'P0119' }),
  ...sensorFamily(THROTTLE('A'), { circuit: 'P0120', range: 'P0121', low: 'P0122', high: 'P0123', intermittent: 'P0124' }),
  ...sensorFamily(THROTTLE('B'), { circuit: 'P0220', range: 'P0221', low: 'P0222', high: 'P0223', intermittent: 'P0224' }),
  ...sensorFamily(THROTTLE('C'), { circuit: 'P0225', range: 'P0226', low: 'P0227', high: 'P0228', intermittent: 'P0229' }),
  ...sensorFamily(PEDAL('D'), { low: 'P2122', high: 'P2123' }),
  ...sensorFamily(PEDAL('E'), { low: 'P2127', high: 'P2128' }),
  ...sensorFamily(RAIL, { circuit: 'P0190', range: 'P0191', low: 'P0192', high: 'P0193' }),
  ...sensorFamily(BOOST, { range: 'P0236', low: 'P0237', high: 'P0238' }),
  P0125: {
    title: 'Coolant temperature too low for closed-loop fuel control',
    severity: 'caution',
    what: 'The engine took too long to warm up enough to start fine-tuning its fuel mixture. A thermostat stuck open is the usual cause; a faulty coolant temperature sensor or low coolant can also do it.',
    fixes: ['Check the coolant level when cold.', 'Watch the temperature gauge: if it stays low or drops on the motorway, the thermostat is stuck open.', 'Replace the thermostat, or the coolant temperature sensor if the thermostat is fine.'],
    cost: 'Thermostat £15-80; garage fitted £100-300',
  },
  P0128: {
    title: 'Coolant below thermostat regulating temperature',
    severity: 'caution',
    what: 'The engine is taking too long to reach normal temperature. Almost always a thermostat stuck partly open. You may notice a weak heater, the temperature gauge sitting low and worse fuel economy. It won\'t overheat the engine, but it should be fixed.',
    fixes: [
      'Check the coolant level when cold.',
      'Watch the temperature gauge on a long drive; if it drops on the motorway, the thermostat is stuck open.',
      'Replace the thermostat (and its seal). If the fault returns, check the coolant temperature sensor.',
    ],
    cost: 'Thermostat £15-80; garage fitted £100-300',
  },
  P2135: {
    title: 'Throttle/pedal position sensor A/B correlation',
    severity: 'caution',
    what: 'The throttle has two position sensors that should always agree. They don\'t, so the engine computer limits power (limp mode) to be safe. Common causes are a dirty or worn throttle body and corroded plugs.',
    fixes: [PLUG, 'Clean the throttle body of carbon (a garage may need to re-learn it afterwards).', 'Replace the throttle body if the fault returns.'],
    cost: 'Throttle body £80-250; garage fitted £150-400',
  },
  P2138: {
    title: 'Accelerator pedal position sensor D/E correlation',
    severity: 'caution',
    what: 'The accelerator pedal has two sensors that should always agree. They don\'t, so the engine computer limits power (limp mode). Usually a worn pedal sensor or a wiring fault.',
    fixes: [PLUG, 'Check the wiring to the pedal, especially where it bends.', 'Replace the pedal assembly (the sensors are built in).'],
    cost: 'Pedal assembly £40-150; garage fitted £80-250',
  },
  P2101: {
    title: 'Throttle motor circuit range/performance',
    severity: 'caution',
    what: 'The motor that opens the throttle isn\'t moving it as commanded. The engine will likely go into reduced-power (limp) mode.',
    fixes: [PLUG, 'Clean the throttle body; a sticky throttle can set this code.', 'Replace the throttle body if the fault returns.'],
    cost: 'Throttle body £80-250; garage fitted £150-400',
  },
  P2106: {
    title: 'Throttle system forced limited power',
    severity: 'caution',
    what: 'The engine computer has found a throttle or pedal fault and limited power to keep you safe. Look at the other codes stored with this one: they show the cause.',
    fixes: ['Fix the other throttle or pedal codes first.', 'Check the battery and its terminals; low voltage can set throttle faults.', 'Clean or replace the throttle body if no other cause is found.'],
  },
  P2119: {
    title: 'Throttle body range/performance',
    severity: 'caution',
    what: 'The throttle isn\'t where the engine computer expects. Usually carbon build-up making it sticky, or a failing throttle body. Expect limp mode or a poor idle.',
    fixes: ['Clean the throttle body of carbon (a garage may need to re-learn it afterwards).', PLUG, 'Replace the throttle body if the fault returns.'],
    cost: 'Throttle body £80-250; garage fitted £150-400',
  },

  // Fuel trim and fuel pressure
  P0170: {
    title: 'Fuel trim malfunction (bank 1)',
    severity: 'caution',
    what: `The engine computer has had to correct the fuel mixture more than it is allowed to. The cause could be air leaks, fuel delivery or sensor faults. ${BANKS}`,
    fixes: ['Look for air leaks: split hoses, a loose oil filler cap or dipstick.', 'Check the MAF sensor and air filter.', 'A garage can check fuel pressure and the oxygen sensors.'],
  },
  P0171: {
    title: 'Running lean (too much air / too little fuel) (bank 1)',
    severity: 'caution',
    what: `The engine is getting more air or less fuel than it should, and the engine computer has run out of room to correct it. Usually an air leak after the MAF sensor; on VW/Audi 2.0 TFSI engines the PCV valve is a known cause. Others: dirty MAF sensor, weak fuel pump or blocked fuel filter. ${BANKS}`,
    fixes: [
      'Listen for hissing at idle and check intake hoses, the oil filler cap and dipstick seal.',
      'Clean the MAF sensor with MAF cleaner spray.',
      'Have a garage smoke test for vacuum leaks and check the PCV valve and fuel pressure.',
    ],
    cost: 'Smoke test £50-100; hose or PCV valve £15-80',
  },
  P0172: {
    title: 'Running rich (bank 1)',
    severity: 'caution',
    what: `The engine is getting too much fuel or too little air. Causes include a dirty MAF sensor, a blocked air filter, a leaking injector, high fuel pressure or a faulty oxygen sensor. Running rich wastes fuel and can damage the catalytic converter. ${BANKS}`,
    fixes: ['Check the air filter.', 'Clean the MAF sensor with MAF cleaner spray.', 'Have a garage check fuel pressure, the injectors and the front oxygen sensor.'],
  },
  P0173: {
    title: 'Fuel trim malfunction (bank 2)',
    severity: 'caution',
    what: `The engine computer has had to correct the fuel mixture more than it is allowed to on bank 2. Check whether bank 1 has codes too: both banks together point to something shared. ${BANKS}`,
    fixes: ['Look for air leaks on that side of the engine.', 'Check the MAF sensor and air filter.', 'A garage can check fuel pressure and the oxygen sensors.'],
  },
  P0174: {
    title: 'Running lean (bank 2)',
    severity: 'caution',
    what: `Bank 2 is getting more air or less fuel than it should. If P0171 is also set, look for something shared: a vacuum leak, dirty MAF sensor or low fuel pressure. If only bank 2, look for a leak on that side. ${BANKS}`,
    fixes: ['Check intake hoses and the oil filler cap for leaks.', 'Clean the MAF sensor.', 'Have a garage smoke test for vacuum leaks and check fuel pressure.'],
    cost: 'Smoke test £50-100; hose or PCV valve £15-80',
  },
  P0175: {
    title: 'Running rich (bank 2)',
    severity: 'caution',
    what: `Bank 2 is getting too much fuel or too little air. If P0172 is also set, look for something shared such as a dirty MAF sensor or high fuel pressure. ${BANKS}`,
    fixes: ['Check the air filter.', 'Clean the MAF sensor.', 'Have a garage check fuel pressure, the injectors and the front oxygen sensor on bank 2.'],
  },
  P0087: {
    title: 'Fuel rail/system pressure too low',
    severity: 'caution',
    what: 'Fuel pressure is lower than the engine computer asked for. You may notice loss of power, hesitation, hard starting or limp mode. On diesels a blocked fuel filter or air in the fuel is common; on petrol direct injection the high-pressure pump or its cam follower can be at fault.',
    fixes: ['Replace the fuel filter if it is due (diesels especially).', 'Make sure you haven\'t run very low on fuel; that can let air in.', 'Have a garage check the low- and high-pressure pumps and the pressure sensor.'],
    cost: 'Fuel filter £15-40, fitted £50-120; pumps cost much more',
  },
  P0088: {
    title: 'Fuel rail/system pressure too high',
    severity: 'caution',
    what: 'Fuel pressure is higher than the engine computer asked for. Usually a faulty pressure regulator or control valve, or a faulty pressure sensor. The engine may run roughly or go into limp mode.',
    fixes: ['Check the fuel pressure sensor plug and wiring.', 'Have a garage compare the sensor with a gauge.', 'Replace the pressure regulator/control valve or sensor as found.'],
  },
  P0089: {
    title: 'Fuel pressure regulator performance',
    severity: 'caution',
    what: 'The fuel pressure regulator isn\'t controlling pressure as expected. You may notice stalling, rough idle or hesitation.',
    fixes: ['Check the regulator\'s plug and wiring.', 'On diesels, replace the fuel filter if due.', 'Have a garage test the regulator and pressure sensor before replacing parts.'],
  },
  P0093: {
    title: 'Fuel system large leak detected',
    severity: 'stop',
    what: 'The engine computer has seen fuel pressure fall in a way that suggests a large leak, most often on diesels. Leaking fuel near a hot engine is a fire risk.',
    fixes: ['Stop and check for the smell of fuel or wet patches under the car or around the engine. If you find any, don\'t drive.', 'Have a garage inspect the high-pressure pipes, injectors and pump.'],
  },
  P0230: {
    title: 'Fuel pump primary circuit',
    severity: 'caution',
    what: 'The engine computer sees a fault in the circuit that powers the fuel pump. The car may cut out or fail to start.',
    fixes: ['Check the fuel pump fuse and relay.', 'Check the plug on top of the fuel tank (often under the rear seat).', 'Have a garage test the pump and its wiring.'],
    cost: 'Relay £10-30; in-tank pump £60-250, garage fitted £200-500',
  },
  P0627: {
    title: 'Fuel pump control circuit/open',
    severity: 'caution',
    what: 'The engine computer can\'t control the fuel pump properly, often a wiring fault, relay or pump control module. The car may cut out or fail to start.',
    fixes: ['Check the fuel pump fuse and relay.', 'Check the plug on top of the fuel tank and any fuel pump control module.', 'Have a garage test the pump circuit.'],
    cost: 'Relay £10-30; in-tank pump £60-250, garage fitted £200-500',
  },
  P0628: {
    title: 'Fuel pump control circuit low',
    severity: 'caution',
    what: 'The fuel pump control circuit reads too low, often a short to earth in the wiring or a failed pump. The car may cut out or fail to start.',
    fixes: ['Check the fuel pump fuse and relay.', 'Check the plug on top of the fuel tank.', 'Have a garage test the pump circuit.'],
  },
  P0629: {
    title: 'Fuel pump control circuit high',
    severity: 'caution',
    what: 'The fuel pump control circuit reads too high, often an open circuit or wiring fault.',
    fixes: ['Check the fuel pump fuse and relay.', 'Check the plug on top of the fuel tank.', 'Have a garage test the pump circuit.'],
  },
  ...family([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`P020${n}`, n]), injector),

  // Lean/rich at idle and off idle, intake leaks
  P2187: {
    title: 'Lean at idle (bank 1)',
    severity: 'caution',
    what: 'The mixture is too lean at idle but fine at higher revs. That pattern almost always means an air leak, because a small leak matters most when little air is flowing. A failed PCV valve or split breather hose is a common cause.',
    fixes: [
      'Listen for hissing at idle; check intake hoses, the oil filler cap and dipstick seal.',
      'Check the PCV valve and crankcase breather hoses.',
      'Have a garage smoke test the intake.',
    ],
    cost: 'Smoke test £50-100; hose or PCV valve £15-80',
  },
  P2188: {
    title: 'Rich at idle (bank 1)',
    severity: 'caution',
    what: 'The mixture is too rich at idle. Causes include a leaking injector, a purge valve stuck open, high fuel pressure or a faulty sensor.',
    fixes: ['Check for other fuel codes.', 'Have the fuel vapour purge valve checked; one stuck open is a common cause.', 'Have a garage check the injectors and fuel pressure.'],
  },
  P2189: {
    title: 'Lean at idle (bank 2)',
    severity: 'caution',
    what: `The mixture on bank 2 is too lean at idle but fine at higher revs, which usually means an air leak. ${BANKS}`,
    fixes: ['Check intake hoses and breather hoses on that side.', 'Check the PCV valve.', 'Have a garage smoke test the intake.'],
    cost: 'Smoke test £50-100; hose or PCV valve £15-80',
  },
  P2190: {
    title: 'Rich at idle (bank 2)',
    severity: 'caution',
    what: 'The mixture on bank 2 is too rich at idle. Causes include a leaking injector, a purge valve stuck open or a faulty sensor.',
    fixes: ['Check for other fuel codes.', 'Have the purge valve checked.', 'Have a garage check the injectors and fuel pressure.'],
  },
  P2177: {
    title: 'Running lean off idle (bank 1)',
    severity: 'caution',
    what: 'The mixture is too lean when driving above idle. Common causes are a dirty MAF sensor, low fuel pressure or a blocked fuel filter, or an air leak.',
    fixes: ['Clean the MAF sensor and check the air ducting for splits.', 'Replace the fuel filter if due.', 'Have a garage check fuel pressure.'],
  },
  P2178: {
    title: 'Running rich off idle (bank 1)',
    severity: 'caution',
    what: 'The mixture is too rich when driving above idle. Common causes are a faulty MAF sensor, high fuel pressure or a leaking injector.',
    fixes: ['Check the air filter.', 'Clean the MAF sensor.', 'Have a garage check fuel pressure and the injectors.'],
  },
  P2179: {
    title: 'Running lean off idle (bank 2)',
    severity: 'caution',
    what: 'The mixture on bank 2 is too lean when driving above idle. Common causes are a dirty MAF sensor, low fuel pressure or an air leak.',
    fixes: ['Clean the MAF sensor and check the air ducting.', 'Replace the fuel filter if due.', 'Have a garage check fuel pressure.'],
  },
  P2180: {
    title: 'Running rich off idle (bank 2)',
    severity: 'caution',
    what: 'The mixture on bank 2 is too rich when driving above idle.',
    fixes: ['Check the air filter.', 'Clean the MAF sensor.', 'Have a garage check fuel pressure and the injectors.'],
  },
  P2279: {
    title: 'Intake air system leak',
    severity: 'caution',
    what: 'The engine computer thinks unmeasured air is getting into the engine. Typical culprits are split hoses, a loose intake pipe, a failed PCV valve or a leaking intake manifold gasket. You may notice a rough or hunting idle.',
    fixes: ['Listen for hissing with the engine idling.', 'Check intake hoses, clips, the oil filler cap and the PCV valve.', 'Have a garage smoke test the intake.'],
    cost: 'Smoke test £50-100; hose or PCV valve £15-80',
  },
  P2004: {
    title: 'Intake manifold runner flaps stuck open (bank 1)',
    severity: 'caution',
    what: 'Flaps in the intake manifold change how air enters the cylinders. They are stuck open, often from a broken linkage, a failed actuator or a split vacuum hose. You may notice slightly less low-speed power.',
    fixes: ['Check the flap actuator\'s vacuum hose or plug.', 'Check the linkage on the side of the intake manifold for broken clips.', 'Replace the actuator or manifold if needed.'],
  },
  P2015: {
    title: 'Intake manifold runner position sensor range/performance (bank 1)',
    severity: 'caution',
    what: 'The sensor that reports the intake manifold flap position reads something unexpected, so the flaps may be stuck or their linkage broken. On some engines the plastic linkage is a known weak point and repair kits exist.',
    fixes: ['Check the flap linkage on the side of the intake manifold for broken clips.', 'Check the actuator plug and any vacuum hose.', 'Replace the actuator or manifold if the linkage is fine.'],
  },

  // Oxygen sensors
  ...family([
    ['P0130', 1, 1, 'circuit'], ['P0131', 1, 1, 'low'], ['P0132', 1, 1, 'high'], ['P0133', 1, 1, 'slow'], ['P0134', 1, 1, 'none'], ['P0135', 1, 1, 'heater'],
    ['P0136', 1, 2, 'circuit'], ['P0137', 1, 2, 'low'], ['P0138', 1, 2, 'high'], ['P0139', 1, 2, 'slow'], ['P0140', 1, 2, 'none'], ['P0141', 1, 2, 'heater'],
    ['P0150', 2, 1, 'circuit'], ['P0151', 2, 1, 'low'], ['P0152', 2, 1, 'high'], ['P0153', 2, 1, 'slow'], ['P0154', 2, 1, 'none'], ['P0155', 2, 1, 'heater'],
    ['P0156', 2, 2, 'circuit'], ['P0157', 2, 2, 'low'], ['P0158', 2, 2, 'high'], ['P0159', 2, 2, 'slow'], ['P0160', 2, 2, 'none'], ['P0161', 2, 2, 'heater'],
    ['P0030', 1, 1, 'heater'], ['P0031', 1, 1, 'heaterLow'], ['P0032', 1, 1, 'heaterHigh'],
    ['P0036', 1, 2, 'heater'], ['P0037', 1, 2, 'heaterLow'], ['P0038', 1, 2, 'heaterHigh'],
    ['P0050', 2, 1, 'heater'], ['P0051', 2, 1, 'heaterLow'], ['P0052', 2, 1, 'heaterHigh'],
    ['P0056', 2, 2, 'heater'], ['P0057', 2, 2, 'heaterLow'], ['P0058', 2, 2, 'heaterHigh'],
    ['P0053', 1, 1, 'heaterRes'], ['P0054', 1, 2, 'heaterRes'], ['P0059', 2, 1, 'heaterRes'], ['P0060', 2, 2, 'heaterRes'],
    ['P2195', 1, 1, 'stuckLean'], ['P2196', 1, 1, 'stuckRich'], ['P2197', 2, 1, 'stuckLean'], ['P2198', 2, 1, 'stuckRich'],
    ['P2270', 1, 2, 'stuckLean'], ['P2271', 1, 2, 'stuckRich'], ['P2272', 2, 2, 'stuckLean'], ['P2273', 2, 2, 'stuckRich'],
  ], o2),
  P0130: {
    title: 'Oxygen sensor circuit (bank 1, sensor 1)',
    severity: 'caution',
    what: `The oxygen (lambda) sensor before the catalytic converter on bank 1 is giving a signal the engine computer doesn't trust, or no signal at all. The engine uses this sensor to set the fuel mixture, so economy can drop and the car may fail the MOT emissions test. ${BANKS} Wiring faults are common because the sensor and its wires sit next to the hot exhaust. A single pending code can come from one bad drive; it matters if it comes back.`,
    fixes: [
      'Check the sensor plug first: unclip it, look for corrosion, oil or a loose pin, and clip it back firmly.',
      'Follow the wire from the sensor and look for melted insulation, chafing on the exhaust or a broken clip.',
      'Check for exhaust leaks (blowing or ticking) before the sensor; they upset the reading.',
      'If plug and wiring are fine and the code returns, replace the front sensor for the correct bank.',
      'A pending code seen once: clear it and scan again after a few normal drives before buying parts.',
    ],
    cost: 'Sensor £30-120 (wideband types cost more); garage fitted £90-220. An old seized sensor can add labour.',
  },
  P0134: {
    title: 'Upstream oxygen sensor not responding',
    severity: 'caution',
    what: 'The oxygen sensor before the catalytic converter (bank 1, sensor 1) is not switching. Fuel economy can drop and the car may fail the MOT emissions test. A one-off pending code on a cold, short trip is common; it matters if it comes back.',
    fixes: [
      'Check the sensor plug and wiring near the exhaust manifold for heat damage or corrosion.',
      'Check the sensor heater fuse; a dead heater often sets this code too.',
      'If wiring is fine, replace the front oxygen sensor.',
    ],
    cost: 'Sensor £30-80; garage fitted £90-180',
  },
  ...family([['P2096', 1, 'lean'], ['P2097', 1, 'rich'], ['P2098', 2, 'lean'], ['P2099', 2, 'rich']], (bank, way) => ({
    title: `Post-catalyst fuel trim too ${way} (bank ${bank})`,
    severity: 'caution',
    what: `The oxygen sensor after the catalytic converter keeps reading ${way}, so the engine computer has run out of room to correct it. ${way === 'lean' ? 'Common causes are an exhaust leak near the sensors, an air leak, or a worn converter.' : 'Common causes are a rich-running engine, a leaking injector, or a worn converter.'} ${BANKS}`,
    fixes: [
      'Fix any misfire, fuel trim or front oxygen sensor codes first.',
      'Check for exhaust leaks between the engine and the rear sensor.',
      'Have the rear oxygen sensor and the catalytic converter checked.',
    ],
  })),

  // Variable valve timing, timing correlation
  ...family([
    ['P0010', 'A', 1, 'circuit'], ['P0011', 'A', 1, 'advanced'], ['P0012', 'A', 1, 'retarded'],
    ['P0013', 'B', 1, 'circuit'], ['P0014', 'B', 1, 'advanced'], ['P0015', 'B', 1, 'retarded'],
    ['P0020', 'A', 2, 'circuit'], ['P0021', 'A', 2, 'advanced'], ['P0022', 'A', 2, 'retarded'],
    ['P0023', 'B', 2, 'circuit'], ['P0024', 'B', 2, 'advanced'], ['P0025', 'B', 2, 'retarded'],
  ], camTiming),
  P0008: correlation('Engine position system performance (bank 1)', ' on bank 1'),
  P0009: correlation('Engine position system performance (bank 2)', ' on bank 2'),
  P0017: correlation('Crankshaft/camshaft position correlation (bank 1, exhaust cam)', ' for the bank 1 exhaust camshaft'),
  P0018: correlation('Crankshaft/camshaft position correlation (bank 2, intake cam)', ' for the bank 2 intake camshaft'),
  P0019: correlation('Crankshaft/camshaft position correlation (bank 2, exhaust cam)', ' for the bank 2 exhaust camshaft'),

  // Turbo and boost
  P0033: {
    title: 'Turbo bypass (diverter) valve control circuit',
    severity: 'caution',
    what: 'The engine computer sees an electrical fault in the turbo bypass (diverter) valve circuit. You may notice less boost or a whoosh when lifting off.',
    fixes: [PLUG, WIRES, 'Replace the valve if the wiring is fine.'],
    cost: 'Valve £30-120; garage fitted £80-200',
  },
  P0034: {
    title: 'Turbo bypass (diverter) valve control circuit low',
    severity: 'caution',
    what: 'The turbo bypass valve circuit reads too low, usually a shorted wire or failed valve.',
    fixes: [PLUG, WIRES, 'Replace the valve if the wiring is fine.'],
    cost: 'Valve £30-120; garage fitted £80-200',
  },
  P0035: {
    title: 'Turbo bypass (diverter) valve control circuit high',
    severity: 'caution',
    what: 'The turbo bypass valve circuit reads too high, usually an unplugged connector, broken wire or failed valve.',
    fixes: [PLUG, WIRES, 'Replace the valve if the wiring is fine.'],
    cost: 'Valve £30-120; garage fitted £80-200',
  },
  P0045: {
    title: 'Turbo boost control solenoid circuit/open',
    severity: 'caution',
    what: 'The engine computer sees an electrical fault in the solenoid that controls turbo boost. Expect limp mode with less power.',
    fixes: [PLUG, WIRES, 'Replace the boost control solenoid if the wiring is fine.'],
    cost: 'Solenoid £20-100; garage fitted £70-200',
  },
  P0046: {
    title: 'Turbo boost control solenoid range/performance',
    severity: 'caution',
    what: 'The turbo boost control isn\'t responding as expected. Causes include a split vacuum hose, a sticking solenoid, or a sticking wastegate or vanes in the turbo.',
    fixes: ['Check the small vacuum hoses to the turbo actuator for splits.', 'Check the solenoid and its plug.', 'Have a garage check the turbo actuator and vanes for sticking.'],
  },
  P0047: {
    title: 'Turbo boost control solenoid circuit low',
    severity: 'caution',
    what: 'The boost control solenoid circuit reads too low, usually a shorted wire or failed solenoid. Expect limp mode.',
    fixes: [PLUG, WIRES, 'Replace the solenoid if the wiring is fine.'],
    cost: 'Solenoid £20-100; garage fitted £70-200',
  },
  P0048: {
    title: 'Turbo boost control solenoid circuit high',
    severity: 'caution',
    what: 'The boost control solenoid circuit reads too high, usually an open circuit or failed solenoid. Expect limp mode.',
    fixes: [PLUG, WIRES, 'Replace the solenoid if the wiring is fine.'],
    cost: 'Solenoid £20-100; garage fitted £70-200',
  },
  P0049: {
    title: 'Turbo turbine overspeed',
    severity: 'stop',
    what: 'The turbo spun faster than its safe limit. Running like this can destroy the turbo, and turbo failure can damage the engine. Causes include a stuck wastegate or vanes, or a boost control fault.',
    fixes: ['Avoid hard acceleration and get it checked before driving far.', 'Have a garage check the boost control, wastegate or variable vanes and the turbo itself.'],
    cost: 'Actuator or solenoid £50-300; turbo replacement often £800-2,000 fitted',
  },
  P0234: {
    title: 'Turbo overboost',
    severity: 'caution',
    what: 'The turbo made more boost than asked for, so the engine computer will usually cut power to protect the engine. Common causes are a sticking wastegate or variable vanes, a split control hose, or a faulty boost sensor. Remapped cars can set this too.',
    fixes: ['Drive gently until checked.', 'Check the small vacuum hoses to the turbo actuator and the boost control solenoid.', 'Have a garage check the wastegate or vanes and the boost pressure sensor.'],
  },
  P2263: {
    title: 'Turbo boost system performance',
    severity: 'caution',
    what: 'Boost pressure isn\'t following what the engine computer asks for. Common on diesels: split intercooler hoses, sticking turbo vanes, or EGR and boost sensor faults. Expect limp mode.',
    fixes: ['Check intercooler hoses and clips for splits or oil.', 'Check the vacuum hoses to the turbo actuator.', 'Have a garage smoke test the intake and check the turbo vanes.'],
    cost: 'Hose £20-150; turbo work much more',
  },
  P2563: {
    title: 'Turbo boost control position sensor range/performance',
    severity: 'caution',
    what: 'On variable-vane turbos (common on diesels), the sensor that reports the vane position disagrees with what was commanded. The vanes are often sticking with soot, or the actuator has failed. Expect limp mode.',
    fixes: ['Check the actuator plug and any vacuum hose.', 'A few hard (legal) accelerations after a long warm drive can free lightly sticking vanes.', 'Have a garage check the actuator and turbo vanes.'],
    cost: 'Actuator £100-400; turbo replacement often £800-2,000 fitted',
  },

  // Ignition and misfire
  P0300: {
    title: 'Random/multiple cylinder misfire',
    severity: 'caution',
    what: 'The engine is misfiring on more than one cylinder, or the engine computer can\'t tell which. You feel it as a judder or hesitation. Misfires on several cylinders point to something shared: worn plugs, a vacuum leak, low fuel pressure or low battery voltage. If the engine light flashes, ease off: unburnt fuel can overheat the catalytic converter.',
    fixes: [
      'Check for other codes (lean, fuel pressure, coil circuits); they often show the cause.',
      'Replace spark plugs if they are due.',
      'Have a garage check for vacuum leaks and fuel pressure.',
    ],
    cost: 'Plug set £30-50; garage fitting £80-150; other causes vary',
  },
  ...family([5, 6, 7, 8, 9].map((n) => [`P030${n}`, n]), misfire),
  ...family([10, 11, 12].map((n) => [`P03${n}`, n]), misfire),
  ...family([['P0351', 'A', 1], ['P0352', 'B', 2], ['P0353', 'C', 3], ['P0354', 'D', 4], ['P0355', 'E', 5], ['P0356', 'F', 6], ['P0357', 'G', 7], ['P0358', 'H', 8]], coil),
  ...sensorFamily(KNOCK(1, 1), { circuit: 'P0325', range: 'P0326', low: 'P0327', high: 'P0328', intermittent: 'P0329' }),
  ...sensorFamily(KNOCK(2, 2), { circuit: 'P0330', range: 'P0331', low: 'P0332', high: 'P0333', intermittent: 'P0334' }),
  ...sensorFamily(CRANK, { circuit: 'P0335', range: 'P0336', low: 'P0337', high: 'P0338', intermittent: 'P0339' }),
  ...sensorFamily(CAM(1), { circuit: 'P0340', range: 'P0341', low: 'P0342', high: 'P0343', intermittent: 'P0344' }),
  ...sensorFamily(CAM(2), { circuit: 'P0345', range: 'P0346', low: 'P0347', high: 'P0348', intermittent: 'P0349' }),

  // Diesel glow plugs, particulate filter, exhaust pressure
  P0380: {
    title: 'Glow plug/heater circuit A',
    severity: 'caution',
    what: 'The glow plug system that helps a diesel start from cold has a fault: often a failed glow plug relay or control module, a blown fuse or a wiring fault. The car may be slow to start and smoke when cold.',
    fixes: ['Check the glow plug fuse.', 'Check the glow plug relay or control module and its plugs.', 'Have a garage test each glow plug.'],
    cost: 'Relay/module £30-120; glow plugs £10-30 each; garage £80-200',
  },
  P0381: {
    title: 'Glow plug warning light circuit',
    severity: 'info',
    what: 'The circuit for the glow plug warning light on the dashboard has a fault. The glow plugs themselves may be fine.',
    fixes: ['Check the bulb or display if your car has one.', 'Have a garage check the warning light wiring.'],
  },
  P0382: {
    title: 'Glow plug/heater circuit B',
    severity: 'caution',
    what: 'The second glow plug circuit on this diesel has a fault, often a failed glow plug, relay or wiring. The car may be slow to start when cold.',
    fixes: ['Check the glow plug fuse and relay.', 'Have a garage test each glow plug.'],
    cost: 'Relay/module £30-120; glow plugs £10-30 each; garage £80-200',
  },
  P0670: {
    title: 'Glow plug control module circuit',
    severity: 'caution',
    what: 'The circuit to the glow plug control module has a fault. A diesel may be slow to start and smoke when cold.',
    fixes: ['Check the glow plug fuse.', 'Check the control module\'s plugs for corrosion.', 'Have a garage test the module and wiring.'],
    cost: 'Module £30-120; garage fitted £80-200',
  },
  ...family([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`P067${n}`, n]), glowPlug),
  P0683: {
    title: 'Glow plug control module to engine computer communication circuit',
    severity: 'caution',
    what: 'The engine computer and the glow plug control module aren\'t talking properly. A diesel may be slow to start when cold.',
    fixes: ['Check the glow plug control module plugs and wiring.', 'Check the glow plug fuse.', 'Replace the module if the wiring is fine.'],
    cost: 'Module £30-120; garage fitted £80-200',
  },
  P0684: {
    title: 'Glow plug control module communication range/performance',
    severity: 'caution',
    what: 'The signal between the engine computer and the glow plug control module is unreliable. Often a failing module or corroded plug.',
    fixes: ['Check the module plugs for corrosion.', 'Have a garage test the glow plugs (a shorted plug can upset the module).', 'Replace the module if needed.'],
    cost: 'Module £30-120; garage fitted £80-200',
  },
  P2002: {
    title: 'Diesel particulate filter efficiency below threshold (bank 1)',
    severity: 'caution',
    what: 'The diesel particulate filter (DPF) doesn\'t seem to be trapping soot properly. That can mean a cracked or removed filter, or a faulty DPF pressure sensor or its pipes.',
    fixes: ['Check the DPF pressure sensor\'s rubber pipes for splits or being swapped.', 'Have a garage check the pressure sensor readings.', 'A garage can inspect the filter for cracks.'],
    cost: 'Sensor £20-80; DPF clean £150-350; new DPF £500-1,500+',
  },
  ...sensorFamily(DPF_SENSOR, { circuit: 'P2452', range: 'P2453', low: 'P2454', high: 'P2455' }),
  P2458: {
    title: 'Particulate filter regeneration duration',
    severity: 'caution',
    what: 'The particulate filter cleaning cycle (regeneration) took too long or didn\'t finish, usually because of short trips. The filter will keep filling with soot.',
    fixes: ['Take a steady 20-30 minute drive at 50-70 mph when you can, so the filter can clean itself.', 'Check for other codes (EGR, pressure sensor, injectors) that stop regeneration.', 'A garage can run a forced regeneration.'],
    cost: 'Forced regeneration £80-150',
  },
  P2459: {
    title: 'Particulate filter regeneration frequency',
    severity: 'caution',
    what: 'The particulate filter is having to clean itself (regenerate) too often. Causes include lots of short trips, excess soot from a faulty injector or EGR, or a faulty DPF pressure sensor.',
    fixes: ['Check the DPF pressure sensor and its pipes.', 'Check for EGR or injector codes.', 'Make sure the engine oil is the low-ash type your handbook asks for.'],
    cost: 'Sensor £20-80; DPF clean £150-350',
  },
  P2463: {
    title: 'Particulate filter soot accumulation',
    severity: 'caution',
    what: 'The diesel particulate filter is too full of soot. Short trips stop it cleaning itself. If ignored, the car goes into limp mode and a badly blocked filter can mean an expensive clean or replacement.',
    fixes: [
      'If the DPF light is on, take a steady 20-30 minute drive at 50-70 mph so it can clean itself.',
      'If that doesn\'t clear it, a garage can run a forced regeneration.',
      'Fix any EGR, injector or pressure sensor faults that cause extra soot.',
    ],
    cost: 'Forced regeneration £80-150; DPF clean £150-350; new DPF £500-1,500+',
  },
  ...sensorFamily(EXH_PRESSURE, { circuit: 'P0470', range: 'P0471', low: 'P0472', high: 'P0473' }),
  P20EE: {
    title: 'SCR NOx catalyst efficiency below threshold (bank 1)',
    severity: 'caution',
    what: 'On diesels that use AdBlue, the system that removes NOx from the exhaust isn\'t working well enough. Causes include poor-quality or old AdBlue, a faulty NOx sensor, a blocked AdBlue injector or a worn SCR catalyst. Many cars count down to a no-restart limit if this isn\'t fixed.',
    fixes: ['Make sure you use proper AdBlue (ISO 22241) and the tank isn\'t nearly empty.', 'Check for NOx sensor or AdBlue system codes.', 'Have a garage test the NOx sensors and AdBlue dosing.'],
  },

  // EGR
  P0400: {
    title: 'EGR flow malfunction',
    severity: 'caution',
    what: 'The exhaust gas recirculation (EGR) system feeds some exhaust back into the engine to cut emissions. Its flow isn\'t right. Carbon build-up in the valve or pipes is the usual cause.',
    fixes: ['Check the EGR valve plug and any vacuum hose.', 'Have the EGR valve and passages cleaned of carbon.', 'Replace the valve if cleaning doesn\'t help.'],
    cost: 'Clean £80-200; EGR valve £60-300, garage fitted £150-500',
  },
  P0401: {
    title: 'EGR flow insufficient',
    severity: 'caution',
    what: 'Less exhaust gas is being recirculated than expected, usually because the EGR valve or passages are clogged with carbon. Common on diesels and on cars used for short trips.',
    fixes: ['Check the EGR valve plug and any vacuum hose.', 'Have the EGR valve and passages cleaned of carbon.', 'Replace the valve if cleaning doesn\'t help.'],
    cost: 'Clean £80-200; EGR valve £60-300, garage fitted £150-500',
  },
  P0402: {
    title: 'EGR flow excessive',
    severity: 'caution',
    what: 'Too much exhaust gas is being recirculated, usually an EGR valve stuck open with carbon. You may notice rough idle, stalling, hesitation or black smoke on diesels.',
    fixes: ['Have the EGR valve checked for sticking open.', 'Clean the valve of carbon.', 'Replace the valve if it still sticks.'],
    cost: 'Clean £80-200; EGR valve £60-300, garage fitted £150-500',
  },
  P0403: {
    title: 'EGR control circuit',
    severity: 'caution',
    what: 'The engine computer sees an electrical fault in the EGR valve circuit.',
    fixes: [PLUG, WIRES, 'Replace the EGR valve if the wiring is fine.'],
    cost: 'EGR valve £60-300; garage fitted £150-500',
  },
  P0404: {
    title: 'EGR control circuit range/performance',
    severity: 'caution',
    what: 'The EGR valve isn\'t moving to where it was told to. Usually carbon making it stick, or a failing valve motor.',
    fixes: ['Have the EGR valve cleaned of carbon.', PLUG, 'Replace the valve if it still sticks.'],
    cost: 'Clean £80-200; EGR valve £60-300, garage fitted £150-500',
  },
  ...sensorFamily(EGR_SENSOR('A'), { low: 'P0405', high: 'P0406', circuit: 'P0409' }),
  ...sensorFamily(EGR_SENSOR('B'), { low: 'P0407', high: 'P0408' }),

  // Secondary air injection
  P0410: {
    title: 'Secondary air injection system',
    severity: 'info',
    what: 'Some petrol cars pump fresh air into the exhaust for a minute or so after a cold start, to heat the catalytic converter quickly. That system has a fault. It doesn\'t affect how the car drives, but the engine light will fail an MOT. Common causes are a failed air pump (often from water getting in), a stuck valve or a split hose.',
    fixes: ['Check the air pump fuse and relay.', 'Listen for the pump running for a minute after a cold start.', 'Have a garage check the pump, the check/combination valve and hoses.'],
    cost: 'Valve £30-100; pump £80-300; garage fitted £150-450',
  },
  P0411: {
    title: 'Secondary air injection incorrect flow',
    severity: 'info',
    what: 'The secondary air system (which pumps air into the exhaust after a cold start) isn\'t moving the expected amount of air. Common causes are a weak or failed pump, a stuck valve, a split hose, or carbon blocking the air passages in the head. It doesn\'t affect driving, but the engine light will fail an MOT.',
    fixes: ['Listen for the pump running for a minute after a cold start.', 'Check hoses and the check/combination valve.', 'Have a garage test the pump and check the air passages.'],
    cost: 'Valve £30-100; pump £80-300; garage fitted £150-450',
  },
  ...family([
    ['P0412', 'Secondary air switching valve A circuit', 'has an electrical fault'],
    ['P0413', 'Secondary air switching valve A circuit open', 'has an open circuit (broken wire, unplugged connector or failed valve)'],
    ['P0414', 'Secondary air switching valve A circuit shorted', 'has a short circuit'],
    ['P0415', 'Secondary air switching valve B circuit', 'has an electrical fault'],
    ['P0416', 'Secondary air switching valve B circuit open', 'has an open circuit (broken wire, unplugged connector or failed valve)'],
    ['P0417', 'Secondary air switching valve B circuit shorted', 'has a short circuit'],
    ['P0418', 'Secondary air pump relay/control circuit', 'has an electrical fault, often a failed relay or fuse'],
  ], (title, fault) => ({
    title,
    severity: 'info',
    what: `The secondary air system pumps air into the exhaust for a minute or so after a cold start. Part of its control circuit ${fault}. It doesn't affect how the car drives, but the engine light will fail an MOT.`,
    fixes: ['Check the secondary air fuse and relay.', PLUG, 'Have a garage test the valve or pump and its wiring.'],
  })),
  P2440: {
    title: 'Secondary air switching valve stuck open (bank 1)',
    severity: 'info',
    what: 'The valve that lets secondary air into the exhaust is stuck open. Exhaust gas can get back into the air pump and damage it.',
    fixes: ['Have the combination/check valve replaced.', 'Check the air pump for water or soot damage at the same time.'],
    cost: 'Valve £30-100; garage fitted £80-200',
  },
  P2444: {
    title: 'Secondary air pump stuck on (bank 1)',
    severity: 'caution',
    what: 'The secondary air pump keeps running when it should be off, often a stuck relay. It can overheat and fail, and drain the battery.',
    fixes: ['Check and replace the secondary air pump relay.', 'Have a garage check the wiring.'],
  },

  // Catalytic converters
  ...family([
    ['P0420', 1, 'main'], ['P0421', 1, 'warmup'], ['P0422', 1, 'mainCat'], ['P0423', 1, 'heated'], ['P0424', 1, 'heatedTemp'], ['P0429', 1, 'heaterCircuit'],
    ['P0430', 2, 'main'], ['P0431', 2, 'warmup'], ['P0432', 2, 'mainCat'], ['P0433', 2, 'heated'], ['P0434', 2, 'heatedTemp'], ['P0439', 2, 'heaterCircuit'],
  ], catalyst),
  ...sensorFamily(CAT_TEMP(1), { circuit: 'P0425', range: 'P0426', low: 'P0427', high: 'P0428' }),
  ...sensorFamily(CAT_TEMP(2), { circuit: 'P0435', range: 'P0436', low: 'P0437', high: 'P0438' }),

  // Fuel vapour (EVAP)
  P0440: {
    title: 'Fuel vapour (EVAP) system',
    severity: 'info',
    what: 'The system that stops petrol vapour escaping from the tank has a fault. The engine runs normally. The fuel cap is the most common cause.',
    fixes: ['Check the fuel cap is on tight (until it clicks) and its seal is not cracked.', 'Clear the code and see if it returns after a few drives.', 'A garage can smoke test the vapour system.'],
    cost: 'Fuel cap £10-25; smoke test £50-100',
  },
  P0441: {
    title: 'Fuel vapour (EVAP) incorrect purge flow',
    severity: 'caution',
    what: 'The purge valve, which lets fuel vapour from the charcoal canister into the engine, isn\'t flowing as expected. A purge valve stuck open can cause a rough idle and hard starting just after filling up.',
    fixes: ['Check the purge valve\'s plug and hoses.', 'Have the purge valve tested; it is a common failure.', 'Check the charcoal canister and its hoses.'],
    cost: 'Purge valve £20-60; garage fitted £60-150',
  },
  P0442: {
    title: 'Fuel vapour (EVAP) small leak',
    severity: 'info',
    what: 'A small leak was found in the fuel vapour system. The engine runs normally. The fuel cap seal is the most common cause; split hoses or a leaking purge valve are next.',
    fixes: ['Check the fuel cap seal and that it clicks tight.', 'Clear the code and see if it returns.', 'A garage can smoke test the vapour system.'],
    cost: 'Fuel cap £10-25; smoke test £50-100',
  },
  ...family([
    ['P0443', 'Fuel vapour purge valve circuit', 'has an electrical fault'],
    ['P0444', 'Fuel vapour purge valve circuit open', 'has an open circuit (broken wire, unplugged connector or failed valve)'],
    ['P0445', 'Fuel vapour purge valve circuit shorted', 'has a short circuit'],
  ], (title, fault) => ({
    title,
    severity: 'caution',
    what: `The purge valve lets fuel vapour from the charcoal canister into the engine. Its circuit ${fault}. A stuck valve can cause a rough idle or hard starting after filling up.`,
    fixes: [PLUG, WIRES, 'Replace the purge valve if the wiring is fine.'],
    cost: 'Purge valve £20-60; garage fitted £60-150',
  })),
  ...family([
    ['P0446', 'Fuel vapour vent control circuit', 'has a fault'],
    ['P0447', 'Fuel vapour vent control circuit open', 'has an open circuit'],
    ['P0448', 'Fuel vapour vent control circuit shorted', 'has a short circuit'],
    ['P0449', 'Fuel vapour vent valve/solenoid circuit', 'has an electrical fault'],
  ], (title, fault) => ({
    title,
    severity: 'info',
    what: `The vent valve lets the fuel tank breathe through the charcoal canister. Its circuit ${fault}. The engine runs normally, but filling up may be slow if the valve is stuck shut.`,
    fixes: [PLUG, 'Check the vent valve near the canister for dirt or damage.', 'Replace the vent valve if needed.'],
    cost: 'Vent valve £20-70; garage fitted £60-150',
  })),
  ...sensorFamily(EVAP_SENSOR, { circuit: 'P0450', range: 'P0451', low: 'P0452', high: 'P0453', intermittent: 'P0454' }),
  P0455: {
    title: 'Fuel vapour (EVAP) large leak',
    severity: 'info',
    what: 'A large leak was found in the fuel vapour system. The most common cause is a missing or loose fuel cap. The engine runs normally. If you can smell fuel, get it checked straight away.',
    fixes: ['Check the fuel cap is there and clicks tight.', 'Look for disconnected or split hoses near the tank and canister.', 'A garage can smoke test the vapour system.'],
    cost: 'Fuel cap £10-25; smoke test £50-100',
  },
  P0456: {
    title: 'Fuel vapour (EVAP) very small leak',
    severity: 'info',
    what: 'A very small leak was found in the fuel vapour system. The engine runs normally. The fuel cap seal is the first thing to check.',
    fixes: ['Check the fuel cap seal and fit a new cap if it is cracked.', 'Clear the code and see if it returns.', 'A garage can smoke test the vapour system.'],
    cost: 'Fuel cap £10-25; smoke test £50-100',
  },
  P0457: {
    title: 'Fuel vapour leak (fuel cap loose or off)',
    severity: 'info',
    what: 'The fuel vapour system found a leak that looks like a loose or missing fuel cap.',
    fixes: ['Tighten the fuel cap until it clicks. The code clears itself after some drives.', 'Fit a new cap if its seal is damaged.'],
    cost: 'Fuel cap £10-25',
  },
  ...sensorFamily(FUEL_LEVEL, { circuit: 'P0460', range: 'P0461', low: 'P0462', high: 'P0463' }),

  // Cooling, oil, overheating
  P0217: {
    title: 'Engine overheating',
    severity: 'stop',
    what: 'The engine got too hot. Driving on can warp the cylinder head or blow the head gasket.',
    fixes: [
      'Stop safely and switch off. Let it cool for at least 30 minutes before opening anything; never open a hot coolant cap.',
      'Check the coolant level and look for leaks.',
      'Have a garage check the cooling fans, thermostat, water pump and head gasket.',
    ],
  },
  P0480: {
    title: 'Cooling fan 1 control circuit',
    severity: 'caution',
    what: 'The engine computer sees a fault in the radiator cooling fan control. The fan may not run, so the engine can overheat in slow traffic. Watch the temperature gauge and pull over if it climbs.',
    fixes: ['Check the cooling fan fuse and relay.', 'With the engine hot or the A/C on, check whether the fan runs.', 'Have a garage check the fan, its control module or resistor, and the wiring.'],
    cost: 'Relay/resistor £15-50; fan assembly £80-250; garage fitted £150-400',
  },
  P0481: {
    title: 'Cooling fan 2 control circuit',
    severity: 'caution',
    what: 'The engine computer sees a fault in the second cooling fan or the fan\'s second speed. The engine can run hotter in slow traffic or with the A/C on. Watch the temperature gauge.',
    fixes: ['Check the cooling fan fuses and relays.', 'Check whether the fan runs at both speeds.', 'Have a garage check the fan, its resistor or module, and the wiring.'],
    cost: 'Relay/resistor £15-50; fan assembly £80-250; garage fitted £150-400',
  },
  ...sensorFamily(OIL, { circuit: 'P0520', range: 'P0521', low: 'P0522', high: 'P0523' }),
  P0524: {
    title: 'Engine oil pressure too low',
    severity: 'stop',
    what: 'The engine computer has seen oil pressure below the safe limit. Running without oil pressure destroys an engine within minutes.',
    fixes: [
      'Stop safely and switch off straight away.',
      'Check the oil level when the car is level and has stood a few minutes. Top up if low, but don\'t drive if the warning returns.',
      'Have a garage check real oil pressure with a gauge before driving further.',
    ],
  },
  P2181: {
    title: 'Cooling system performance',
    severity: 'caution',
    what: 'The engine isn\'t warming up or holding temperature as expected. A thermostat stuck open is the most common cause; low coolant or a faulty temperature sensor are next.',
    fixes: ['Check the coolant level when cold.', 'Watch the temperature gauge on a long drive.', 'Replace the thermostat; check the coolant temperature sensor if the fault returns.'],
    cost: 'Thermostat £15-80; garage fitted £100-300',
  },
  ...sensorFamily(AC_SENSOR, { circuit: 'P0530', low: 'P0532', high: 'P0533' }),

  // Speed, idle, brake switch, voltage
  ...sensorFamily(VSS, { circuit: 'P0500', range: 'P0501', low: 'P0502', intermittent: 'P0503' }),
  P0505: {
    title: 'Idle air control system',
    severity: 'caution',
    what: 'The engine computer can\'t control the idle speed properly. You may notice a hunting, high or low idle, or stalling. Usually a dirty throttle body or idle control valve.',
    fixes: ['Clean the throttle body (and the idle valve if your car has one).', 'Check for vacuum leaks.', 'Replace the idle valve or throttle body if cleaning doesn\'t help.'],
    cost: 'Cleaning £50-80 at a garage; idle valve £40-120',
  },
  P0506: {
    title: 'Idle speed lower than expected',
    severity: 'caution',
    what: 'The engine idles slower than it should and may stall. Common causes are a dirty throttle body, a blocked air filter or a heavy electrical load on a weak battery.',
    fixes: ['Clean the throttle body.', 'Check the air filter.', 'Check for other codes, such as misfires or MAF faults.'],
    cost: 'Cleaning £50-80 at a garage',
  },
  P0507: {
    title: 'Idle speed higher than expected',
    severity: 'caution',
    what: 'The engine idles faster than it should. Usually an air leak (split hose, PCV valve) or a dirty or sticking throttle body.',
    fixes: ['Listen for hissing and check intake hoses and the PCV valve.', 'Clean the throttle body.', 'Have a garage smoke test the intake.'],
    cost: 'Smoke test £50-100; hose or PCV valve £15-80',
  },
  P0504: {
    title: 'Brake switch A/B correlation',
    severity: 'caution',
    what: 'The brake pedal switch has two contacts that disagree. Your brake lights may not work properly, cruise control may stop working, and on some cars start/stop or gear selection is affected.',
    fixes: ['Ask someone to check your brake lights work when you press the pedal.', 'Check the switch at the top of the brake pedal is clipped in and adjusted.', 'Replace the switch (a cheap part).'],
    cost: 'Switch £10-25; garage fitted £30-70',
  },
  P0571: {
    title: 'Brake light switch',
    severity: 'caution',
    what: 'The engine computer sees a fault in the brake pedal switch. Common EPC cause on VW/Audi. Your brake lights may not work, which is dangerous and an MOT failure, and cruise control may stop working.',
    fixes: ['Check your brake lights work (ask someone to watch, or reverse up to a window at night).', 'Check the switch at the top of the brake pedal is clipped in.', 'Replace the switch.'],
    cost: 'Switch £10-25; garage fitted £30-70',
  },
  P0513: {
    title: 'Invalid immobiliser key',
    severity: 'caution',
    what: 'The engine computer didn\'t recognise the key, so the car may not start. A flat key battery, a damaged key or a second key nearby can cause it.',
    fixes: ['Try your spare key.', 'Keep other keys and cards with chips away from the key you use.', 'If no key works, an auto locksmith or dealer can test and program keys.'],
  },
  P0560: {
    title: 'System voltage',
    severity: 'caution',
    what: 'The engine computer saw the battery voltage outside its normal range. A weak battery, loose terminal or charging fault can cause random warning lights and faults.',
    fixes: ['Check the battery terminals are tight and clean.', 'Have the battery and alternator tested (many parts shops do it free).'],
    cost: 'Battery £80-200 fitted; alternator £200-450 fitted',
  },
  P0561: {
    title: 'System voltage unstable',
    severity: 'caution',
    what: 'The battery voltage is jumping about. Common causes are a loose terminal or earth strap, or a failing alternator.',
    fixes: ['Check the battery terminals and the earth straps to the engine and body.', 'Have the alternator and battery tested.'],
    cost: 'Battery £80-200 fitted; alternator £200-450 fitted',
  },
  P0562: {
    title: 'System voltage low',
    severity: 'caution',
    what: 'The engine computer saw low battery voltage. The battery may be weak, or the alternator may not be charging. Low voltage causes many other random fault codes.',
    fixes: ['Charge the battery and have it tested.', 'With the engine running, the voltage should be about 13.5-14.8 V; if not, have the alternator checked.', 'Check the battery terminals and earth straps.'],
    cost: 'Battery £80-200 fitted; alternator £200-450 fitted',
  },
  P0563: {
    title: 'System voltage high',
    severity: 'caution',
    what: 'The engine computer saw battery voltage that is too high, usually a faulty alternator regulator overcharging the battery. Overcharging can damage the battery and electronics.',
    fixes: ['With the engine running, check the voltage: above about 15 V means overcharging.', 'Have the alternator and regulator tested.', 'Don\'t use a jump pack or charger while the engine is running.'],
    cost: 'Alternator £200-450 fitted',
  },

  // Engine computer
  P0600: {
    title: 'Serial communication link',
    severity: 'caution',
    what: 'The engine computer has a problem talking to another module over its internal link. Often caused by low voltage or wiring.',
    fixes: [ONE_OFF, 'Check the battery and earth straps.', 'If it returns, a garage can check the wiring and the modules.'],
  },
  ...family([
    ['P0601', 'Engine computer memory checksum error', 'Its stored software failed a self-check.'],
    ['P0602', 'Engine computer programming error', 'It isn\'t programmed or its software update didn\'t finish.'],
    ['P0603', 'Engine computer keep-alive memory error', 'The memory that keeps learnt settings while the car is off was lost. This often follows a flat battery or the battery being disconnected, and is usually harmless as a one-off.'],
    ['P0604', 'Engine computer RAM error', 'Its working memory failed a self-check.'],
    ['P0605', 'Engine computer ROM error', 'Its stored software failed a self-check.'],
    ['P0606', 'Engine computer processor fault', 'Its processor failed a self-check.'],
    ['P0607', 'Engine computer performance', 'It failed one of its internal self-checks.'],
  ], (title, detail) => ({
    title,
    severity: 'caution',
    what: `The engine computer (ECU) has found a fault inside itself. ${detail} Low battery voltage and water getting into the computer are common causes. The engine may run normally, stall or go into limp mode.`,
    fixes: [
      ONE_OFF,
      'Check the battery, terminals and earth straps; low or unstable voltage can cause this.',
      'Check the computer and its plugs for water or corrosion.',
      'If it keeps coming back, a garage or specialist can check for a software update or repair the computer.',
    ],
    cost: 'Specialist ECU repair often £150-400; a replacement needs coding to the car',
  })),
  ...family([
    ['P0641', 'A', 'circuit/open'], ['P0642', 'A', 'low'], ['P0643', 'A', 'high'],
    ['P0651', 'B', 'circuit/open'], ['P0652', 'B', 'low'], ['P0653', 'B', 'high'],
  ], (letter, kind) => ({
    title: `Sensor reference voltage ${letter} ${kind}`,
    severity: 'caution',
    what: `The engine computer sends a steady 5 V supply (reference ${letter}) to several sensors. It is ${kind === 'low' ? 'too low, usually because one of those sensors or its wire is shorted to earth' : kind === 'high' ? 'too high, usually a wire shorted to a higher voltage' : 'faulty or open'}. Several sensors can fail at once, so you may see many other codes and limp mode.`,
    fixes: [
      'Look at the other codes stored: the sensors that share this supply point to the area to check.',
      'Unplug those sensors one at a time; if the fault clears, that sensor or its wiring is shorted.',
      'Have a garage check the wiring; the computer itself is rarely the cause.',
    ],
  })),

  // Transmission (automatic gearboxes)
  P0700: {
    title: 'Gearbox control system fault',
    severity: 'caution',
    what: 'The gearbox computer has stored its own fault and asked the engine computer to turn on the engine light. This code only says "look at the gearbox". The gearbox may be in limp mode (stuck in one gear).',
    fixes: ['Read the gearbox module for its own codes; those show the real fault.', 'Check the gearbox fluid level and condition.'],
  },
  P0705: {
    title: 'Gear selector position sensor circuit',
    severity: 'caution',
    what: 'The sensor that tells the computer which gear position (P, R, N, D) is selected has a fault. The car may not start in Park, the reversing lights may not work, or the gearbox may go into limp mode.',
    fixes: [PLUG, 'A garage can adjust or replace the selector position sensor.'],
  },
  P0706: {
    title: 'Gear selector position sensor range/performance',
    severity: 'caution',
    what: 'The gear position sensor reading doesn\'t make sense, often because the sensor or selector cable needs adjusting.',
    fixes: ['Have the selector cable and position sensor adjustment checked.', PLUG],
  },
  ...sensorFamily(TFT, { circuit: 'P0710', range: 'P0711' }),
  P0715: {
    title: 'Gearbox input/turbine speed sensor A circuit',
    severity: 'caution',
    what: 'The gearbox computer has lost the signal from the input speed sensor. It needs this to shift smoothly, so expect harsh shifts or limp mode.',
    fixes: [PLUG, WIRES, 'A gearbox specialist can test and replace the sensor.'],
  },
  P0720: {
    title: 'Gearbox output speed sensor circuit',
    severity: 'caution',
    what: 'The gearbox computer has lost the signal from the output speed sensor. Expect harsh shifts, limp mode, and the speedometer may stop working on some cars.',
    fixes: [PLUG, WIRES, 'A gearbox specialist can test and replace the sensor.'],
  },
  P0730: gearRatio('A gear'),
  P0731: gearRatio('Gear 1'),
  P0732: gearRatio('Gear 2'),
  P0733: gearRatio('Gear 3'),
  P0734: gearRatio('Gear 4'),
  P0735: gearRatio('Gear 5'),
  P0736: gearRatio('Reverse'),
  P0740: tcc('circuit'),
  P0741: tcc('performance'),
  P0742: tcc('stuckOn'),
  P0743: tcc('electrical'),
  P0744: tcc('intermittent'),
  ...family([
    ['P0750', 'A', 'circuit'], ['P0751', 'A', 'performance'], ['P0752', 'A', 'stuckOn'], ['P0753', 'A', 'electrical'], ['P0754', 'A', 'intermittent'],
    ['P0755', 'B', 'circuit'], ['P0756', 'B', 'performance'], ['P0757', 'B', 'stuckOn'], ['P0758', 'B', 'electrical'], ['P0759', 'B', 'intermittent'],
    ['P0760', 'C', 'circuit'], ['P0761', 'C', 'performance'], ['P0762', 'C', 'stuckOn'], ['P0763', 'C', 'electrical'], ['P0764', 'C', 'intermittent'],
    ['P0765', 'D', 'circuit'], ['P0766', 'D', 'performance'], ['P0767', 'D', 'stuckOn'], ['P0768', 'D', 'electrical'], ['P0769', 'D', 'intermittent'],
    ['P0770', 'E', 'circuit'],
  ], shiftSolenoid),
  P0780: {
    title: 'Gear shift malfunction',
    severity: 'caution',
    what: 'A gear change didn\'t happen as expected. Causes include low or old fluid, a solenoid or valve fault, or internal wear.',
    fixes: ['Check the gearbox fluid level and condition.', 'Read the gearbox module for other codes.', 'A gearbox specialist can diagnose it.'],
    cost: 'Fluid and filter service £150-400; internal repair much more',
  },
  P0868: {
    title: 'Gearbox fluid pressure low',
    severity: 'caution',
    what: 'The gearbox fluid pressure is lower than it should be. Low fluid, a blocked filter or a worn pump can cause it, and it leads to slipping. If the gearbox slips or won\'t drive, stop: driving on causes more damage.',
    fixes: ['Check the gearbox fluid level and look for leaks.', 'Have the fluid and filter changed if old.', 'A gearbox specialist can test the pressure.'],
    cost: 'Fluid and filter service £150-400',
  },
  P0218: {
    title: 'Gearbox fluid overheating',
    severity: 'stop',
    what: 'The gearbox fluid got too hot. Overheated fluid breaks down and can damage the gearbox. Towing, heavy traffic, low fluid or a blocked gearbox cooler can cause it.',
    fixes: ['Stop safely and let it cool with the engine idling in Park, or switched off.', 'Check the gearbox fluid level.', 'Have a garage check the fluid, cooler and torque converter.'],
  },

  // Network (modules talking to each other)
  U0001: {
    title: 'High speed CAN communication bus',
    severity: 'caution',
    what: 'The main high-speed network the car\'s modules use to talk has a fault. Several systems may show warnings at once. Low battery voltage, a failed module or damaged wiring are common causes.',
    fixes: [ONE_OFF, 'Check the battery and terminals.', 'Have a garage check the network wiring; water ingress and aftermarket accessories are common culprits.'],
  },
  U0073: {
    title: 'Control module communication bus A off',
    severity: 'caution',
    what: 'A module has shut down its connection to the network after seeing too many errors. Several warning lights may come on together.',
    fixes: [ONE_OFF, 'Check the battery and terminals.', 'Have a garage check the network wiring and modules.'],
  },
  U0100: lostComm('engine computer (ECM/PCM)', 'The car may not start, or other systems (gearbox, dashboard) may lose engine information and show warnings.'),
  U0101: lostComm('gearbox computer (TCM)', 'The gearbox may go into limp mode (stuck in one gear).'),
  U0121: lostComm('ABS module', 'ABS and stability control may be off. Your brakes still work normally, but the wheels can lock under hard braking.'),
  U0126: lostComm('steering angle sensor module', 'Stability control may be switched off.'),
  U0131: lostComm('power steering module', 'Steering may become heavy, especially at low speed. Take extra care.'),
  U0140: lostComm('body control module (BCM)', 'Lights, locks, wipers and other body functions may misbehave.'),
  U0151: lostComm('airbag module', 'The airbags may not work in a crash. Get it checked before relying on the car; an airbag warning light that stays on is an MOT failure.', 'stop'),
  U0155: lostComm('instrument cluster', 'Gauges or warning lights on the dashboard may not work properly.'),
  U0164: lostComm('climate control module', 'Heating and air conditioning controls may not work.'),

  // Chassis: ABS wheel speed sensors and ABS pump
  C0035: wheelSensor('Left front', 'circuit'),
  C0036: wheelSensor('Left front', 'range'),
  C0040: wheelSensor('Right front', 'circuit'),
  C0041: wheelSensor('Right front', 'range'),
  C0045: wheelSensor('Left rear', 'circuit'),
  C0046: wheelSensor('Left rear', 'range'),
  C0050: wheelSensor('Right rear', 'circuit'),
  C0051: wheelSensor('Right rear', 'range'),
  C0121: {
    title: 'ABS valve relay circuit',
    severity: 'caution',
    what: `The ABS module sees a fault in the relay that powers its valves (the exact meaning varies by make). ${WHEEL_ABS}`,
    fixes: ['Check the battery and the ABS fuses.', 'Check the ABS module plug for corrosion.', 'Have a brake specialist test the ABS module; repair services exist for many units.'],
  },

  // Existing references (kept last so they win over factory entries)
  P0016: VAG['16400'],
  P0119: VAG['16503'],
  P0299: VAG['16683'],
  P0301: VAG['15125'],
  P0302: VAG['15126'],
  P0303: VAG['15127'],
  P0304: VAG['15128'],
  P130A: VAG['15074'],
};

function lookup(id) {
  if (id.number && VAG[id.number]) return VAG[id.number];
  const sae = id.sae && id.sae.split(' ')[0];
  if (sae && SAE[sae]) return SAE[sae];
  return null;
}

const describe = (id) => {
  const k = lookup(id);
  if (!k) return null;
  return k.sae ? `${k.title} (${k.sae})` : k.title;
};

// SAE J2012 / ISO 15031-6 code structure, for codes not in the table.
const SYSTEMS = {
  P: 'Engine/powertrain',
  C: 'Chassis (brakes, steering, suspension)',
  B: 'Body (airbags, locks, climate, lights)',
  U: 'Network (modules talking to each other)',
};
const P_GROUPS = {
  0: 'Fuel and air metering',
  1: 'Fuel and air metering',
  2: 'Fuel and air metering (injector circuits)',
  3: 'Ignition and misfire',
  4: 'Emissions controls',
  5: 'Speed, idle and inputs',
  6: 'Engine computer and outputs',
  7: 'Transmission',
  8: 'Transmission',
  9: 'Transmission',
  A: 'Hybrid/electric drive',
  B: 'Hybrid/electric drive',
  C: 'Hybrid/electric drive',
};

// codeFamily('P0420 71') -> { system, generic, group }; null if malformed.
// generic: P0/P2 and P34-P39 are SAE-defined; P1 and P30-P33 manufacturer.
// For B/C/U, 0 (and SAE-reserved 3) are SAE-defined; 1 and 2 manufacturer.
// group: P codes only (null for P0D-P0F style third characters and other systems).
function codeFamily(code) {
  if (typeof code !== 'string') return null;
  const m = /^([PCBU])([0-3])([0-9A-F])[0-9A-F]{2}(?: [0-9A-F]{2})?$/i.exec(code.trim());
  if (!m) return null;
  const sys = m[1].toUpperCase();
  const second = m[2];
  const third = m[3].toUpperCase();
  let generic;
  if (sys === 'P') {
    generic = second === '0' || second === '2' || (second === '3' && third >= '4' && third <= '9');
  } else {
    generic = second === '0' || second === '3';
  }
  return {
    system: SYSTEMS[sys],
    generic,
    group: sys === 'P' ? P_GROUPS[third] || null : null,
  };
}

module.exports = { VAG, SAE, lookup, describe, codeFamily };
