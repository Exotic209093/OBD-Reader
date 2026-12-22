// Two readings of a finished scan for particular moments:
//   buyingCheck()  looking at a used car: what to walk away from, what to ask
//   motOutlook()   before a UK MOT: what the car's computers say about it
// Pure functions over a scan report. They only use what the scan read, and say
// so when something wasn't read.
const { lookup } = require('./codes');
const { distance } = require('./units');

const day = (time) => time.slice(0, 10).split('-').reverse().join('/');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const ABS_RE = /ABS|ESP|ESC|EBCM|brake/i;
const AIRBAG_RE = /airbag|SRS|SDM|RCM/i;
const STEERING_RE = /power steering|EPS|steering assist/i;

// Every fault record in the scan, engine first.
function allRecords(r) {
  const e = r.engine;
  return [...e.memory.faults.map((f) => ({ ...f, module: e.memory.name })), ...(r.modules || []).flatMap((m) => m.faults.map((f) => ({ ...f, module: m.name })))];
}

// The standard code of a fault record. VW Group numbers often have a standard
// equivalent only in the code table (15125 is P0301).
const saeOf = (f) => (f.sae ? f.sae.split(' ')[0] : (lookup(f) || {}).sae || null);

const engineCodes = (e) => [...new Set([...(e.stored || []), ...(e.permanent || [])].map((g) => g.code))];

// Modules of one safety system: { state: 'faults' | 'clean' | 'unread', faults }.
function system(r, re) {
  const read = (r.modules || []).filter((m) => re.test(m.name) && m.responded && !m.error);
  const faults = read.reduce((n, m) => n + m.faults.length, 0);
  return { state: !read.length ? 'unread' : faults ? 'faults' : 'clean', faults };
}

// ---- mileage ----

// Small differences come from faults logged minutes apart and rounding.
const MILEAGE_SLACK_KM = 50;

// Fault records that carry the mileage and time they were logged at (VW Group
// engines). The odometer can't honestly be below the highest one, and later
// records can't have a lower mileage than earlier ones.
function mileageEvidence(r) {
  const records = allRecords(r)
    .filter((f) => f.mileageKm > 0)
    .map((f) => ({ km: f.mileageKm, time: f.time || null, module: f.module, code: f.number || f.sae }));
  if (!records.length) return null;
  const highest = records.reduce((a, b) => (b.km > a.km ? b : a));
  const dated = records.filter((x) => x.time).sort((a, b) => (a.time < b.time ? -1 : 1));
  let conflict = null;
  let peak = null;
  for (const x of dated) {
    if (peak && x.km < peak.km - MILEAGE_SLACK_KM && (!conflict || peak.km - x.km > conflict.before.km - conflict.after.km)) conflict = { before: peak, after: x };
    if (!peak || x.km > peak.km) peak = x;
  }
  return { highest, conflict, records: records.length };
}

// ---- buying check ----

const STATUS_RANK = { bad: 0, ask: 1, unknown: 2, ok: 3 };
const RECENT_WARMUPS = 20;
const RECENT_KM = 200;

function buyingCheck(r, { units = 'km' } = {}) {
  if (!r || !r.engine) return null;
  const e = r.engine;
  const data = e.data || {};
  const items = [];
  const questions = [];
  const add = (status, title, what, question) => {
    items.push({ status, title, what });
    if (question) questions.push(question);
  };

  if (e.monitor && e.monitor.mil) {
    add('bad', 'Engine light is on', 'The engine has a confirmed fault. If the light on the dashboard is not lit with the engine running, someone may have disabled it.', 'Why is the engine light on, and what has a garage said about it?');
  } else if (e.monitor) add('ok', 'Engine light is off', 'Check that it comes on when you turn the ignition on and goes out when the engine starts. A light that never comes on may have been disabled.');
  else add('unknown', 'Engine light not reported', 'Check that it comes on with the ignition and goes out when the engine starts.');

  // Cleared codes: the most common way to hide a fault from a buyer.
  const waiting = ((e.monitor && e.monitor.readiness) || []).filter((m) => !m.complete);
  const warmups = data.warmupsSinceClear;
  const km = data.distanceSinceClear;
  const counted = typeof warmups === 'number' || typeof km === 'number';
  const recent = (typeof warmups === 'number' && warmups < RECENT_WARMUPS) || (typeof km === 'number' && km < RECENT_KM);
  if (recent) {
    const since = [typeof km === 'number' ? distance(km, units) : null, typeof warmups === 'number' ? plural(warmups, 'warm-up') : null].filter(Boolean).join(' and ');
    add('bad', 'Fault codes were cleared recently', `The engine says its codes were cleared (or the battery was disconnected) only ${since} ago. Faults may not have had time to come back.`, 'Why were the fault codes cleared, and is there a receipt for the repair?');
  } else if (counted) {
    add('ok', 'Codes not cleared recently', `Last cleared ${[typeof km === 'number' ? distance(km, units) : null, typeof warmups === 'number' ? `${warmups === 255 ? '255 or more' : warmups} warm-ups` : null].filter(Boolean).join(' and ')} ago.`);
  } else if (waiting.length >= 2) {
    add('ask', 'Self-tests not finished', `${waiting.map((m) => m.name).join(', ')}. This car doesn't say when its codes were last cleared, but unfinished self-tests often mean it was recent, or that the battery was disconnected.`, 'Has the battery been disconnected or the codes cleared lately?');
  } else add('unknown', 'Clearing history not reported', 'This car doesn\'t say when its codes were last cleared.');

  const permanent = (e.permanent || []).map((g) => g.code);
  const hidden = permanent.filter((c) => !(e.stored || []).some((g) => g.code === c));
  if (hidden.length) add('bad', 'Permanent codes left behind', `${hidden.join(', ')} stayed in the permanent memory after the normal codes were cleared. A scan tool can't remove these: the fault itself has to be fixed first.`, `What was done about ${hidden.join(', ')}?`);

  // Fault codes, worst first.
  const records = allRecords(r);
  const known = [...records.map((f) => ({ f, k: lookup(f) })), ...engineCodes(e).filter((c) => !records.some((f) => saeOf(f) === c)).map((c) => ({ f: { sae: c }, k: lookup({ sae: c, number: null }) }))];
  const serious = known.filter((x) => x.k && x.k.severity === 'stop');
  const total = known.length;
  const names = (list) => {
    const all = [...new Set(list.map((x) => (x.k ? x.k.title : `unknown code ${x.f.number || x.f.sae}`)))];
    return `${all.slice(0, 4).join('; ')}${all.length > 4 ? `; and ${all.length - 4} more` : ''}`;
  };
  if (serious.length) add('bad', plural(serious.length, 'serious fault'), names(serious), 'Can these be fixed before I buy it, or can the price cover it?');
  if (total > serious.length) add('ask', `${plural(total - serious.length, serious.length ? 'other stored fault' : 'stored fault')} across all systems`, `${names(known.filter((x) => !serious.includes(x)))}. See Fault codes for what each one means and costs.`, 'Do you know about the stored faults, and has anyone looked at them?');
  if (!total) add('ok', 'No stored faults', 'Nothing stored in anything this scan could read.');

  // Seen once, not confirmed: easy to miss, as the engine light stays off.
  const pending = [...new Set((e.pending || []).map((g) => g.code))].filter((c) => !engineCodes(e).includes(c) && !records.some((f) => saeOf(f) === c));
  if (pending.length) {
    const list = names(pending.map((c) => ({ f: { sae: c }, k: lookup({ sae: c, number: null }) })));
    add('ask', plural(pending.length, 'fault') + ' waiting to be confirmed', `${list} (${pending.join(', ')}). The engine has noticed it once and lights the engine light if it happens again.`, `Has the engine light come on lately, or has anyone looked into ${pending.join(', ')}?`);
  }

  const misfires = (e.misfires || []).filter((m) => m.recent >= 10);
  if (misfires.length) add('ask', `Misfires on cylinder ${misfires.map((m) => m.cylinder).join(', ')}`, 'The engine has counted misfires over its last 10 drives, even though the light may be off. Often just a coil or spark plug, but it can mean low compression.', 'When were the spark plugs and coils last changed?');

  // Mileage.
  const mileage = mileageEvidence(r);
  if (mileage && mileage.conflict) {
    const { before, after } = mileage.conflict;
    add('bad', 'Mileage records don\'t add up', `A fault on ${day(before.time)} was logged at ${distance(before.km, units)}, but a later one on ${day(after.time)} at only ${distance(after.km, units)}. The instruments or engine computer may have been swapped, or the mileage changed.`, 'Has the mileage ever been corrected, or the instrument cluster or engine computer replaced?');
  } else if (mileage) {
    add('ok', `Odometer should show more than ${distance(mileage.highest.km, units)}`, `A fault was logged at that mileage${mileage.highest.time ? ` on ${day(mileage.highest.time)}` : ''}. If the dashboard shows less, walk away. Compare it with the MOT history too.`);
  } else add('unknown', 'No mileage in the fault records', 'Compare the odometer with the free MOT history on gov.uk instead.');

  if (r.vin) add('ok', `VIN ${r.vin}`, 'Read from the engine computer. It must match the V5C logbook, the plate at the bottom of the windscreen and the one on the car\'s body.');
  else add('unknown', 'VIN not reported', 'Common before about 2005. Check that the VIN on the body and windscreen matches the V5C logbook.');

  // Safety systems.
  for (const [name, re, lamp] of [['ABS and stability control', ABS_RE, 'ABS light'], ['Airbags', AIRBAG_RE, 'airbag light']]) {
    const s = system(r, re);
    if (s.state === 'clean') add('ok', `${name}: no faults`, `Check that the ${lamp} comes on with the ignition, then goes out.`);
    else if (s.state === 'faults') add(name === 'Airbags' ? 'bad' : 'ask', `${name}: ${plural(s.faults, 'fault')}`, name === 'Airbags' ? 'Airbag faults can be left over from a crash repair, and are expensive to put right.' : 'Often a wheel speed sensor, but it can be the pump, which costs far more.', name === 'Airbags' ? 'Has the car been in an accident, or have the airbags or seats been out?' : 'What is wrong with the ABS, and has anyone quoted for it?');
    else add('unknown', `${name} not read`, `This scan couldn't reach it. Check that the ${lamp} comes on with the ignition, then goes out. If it never comes on, be suspicious.`);
  }

  const v = r.voltage;
  if (typeof v === 'number' && !(e.rpm > 0) && v < 12.2) add('ask', `Battery low (${v.toFixed(1)} V)`, 'It may just have stood unused. It can also hide a drain or a battery at the end of its life.', 'How long has the car been standing, and how old is the battery?');

  items.sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status]);
  const count = (s) => items.filter((i) => i.status === s).length;
  const overall = count('bad') ? 'bad' : count('ask') ? 'ask' : 'ok';
  const verdict = {
    bad: `Don't buy it until ${count('bad') === 1 ? 'the red item is' : `the ${count('bad')} red items are`} explained.`,
    ask: `Worth a closer look. ${plural(count('ask'), 'thing')} to ask about first.`,
    ok: 'Nothing in this scan puts the car off.',
  }[overall];
  return { overall, verdict, items, questions };
}

// ---- MOT outlook ----
// DVSA MOT inspection manual, cars: 1.6 ABS, 2.6 electronic power steering,
// 7.1.6 airbags, 7.12 stability control and 8.2 engine light. Each is a major
// defect when the warning lamp shows a fault. The tester looks at the lamps and
// tests the exhaust; the manual describes no fault-code or self-test check.

// Codes that can raise emissions: catalyst, oxygen sensors, mixture, misfires
// (P130A: a cylinder switched off because of them), EGR and secondary air.
const EMISSIONS_RE = /^P(04[23]\d|01[3-7]\d|03(0\d|1[0-2])|04[01]\d|130A)/;
const MISFIRING = 10; // average per drive, as in the scan advice

function motOutlook(r) {
  if (!r || !r.engine) return null;
  const e = r.engine;
  const items = [];
  const add = (status, title, what) => items.push({ status, title, what });

  if (!e.monitor) add('unknown', 'Engine light not reported', 'Look at the dashboard: it must come on with the ignition and go out when the engine starts.');
  else if (e.monitor.mil) add('bad', 'Engine light is on', 'A major defect, so a fail, on petrol cars first used from 1 July 2003 and diesels from 1 July 2008.');
  else add('ok', 'Engine light is off', 'It must also come on when you turn the ignition on.');

  for (const [name, re] of [['ABS and stability control', ABS_RE], ['Airbags', AIRBAG_RE], ['Power steering', STEERING_RE]]) {
    const s = system(r, re);
    if (s.state === 'faults') add('ask', `${name}: ${plural(s.faults, 'stored fault')}`, 'It only fails if the warning light is on. Look at the dashboard with the engine running.');
    else if (s.state === 'clean') add('ok', `${name}: no faults`, 'The warning light should come on with the ignition, then go out.');
    else add('unknown', `${name} not read`, 'Look at the dashboard: if its warning light stays on, that is a fail.');
  }

  const codes = [...new Set([...engineCodes(e), ...(e.pending || []).map((g) => g.code), ...e.memory.faults.map(saeOf)])].filter((c) => EMISSIONS_RE.test(c || ''));
  const misfiring = (e.misfires || []).filter((m) => m.recent >= MISFIRING).map((m) => m.cylinder);
  const trims = e.rpm > 0 && e.data && typeof e.data.stft === 'number' && typeof e.data.ltft === 'number' ? e.data.stft + e.data.ltft : null;
  if (codes.length || misfiring.length) {
    const why = [codes.length ? codes.join(', ') : null, misfiring.length ? `misfires on cylinder ${misfiring.join(', ')}` : null].filter(Boolean).join(' and ');
    add('ask', 'Exhaust emissions could be high', `${why[0].toUpperCase()}${why.slice(1)} can raise emissions even with the engine light off. Get it fixed before the test.`);
  }
  else if (trims !== null && Math.abs(trims) > 15) add('ask', 'Exhaust emissions could be high', `The engine is correcting its fuel mixture by ${Math.round(trims)} %. Run the fuel mixture check.`);
  else add('ok', 'Nothing points to an emissions fail', 'Take it to the test fully warm: a cold catalytic converter can fail a healthy car.');

  items.sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status]);
  const overall = items.some((i) => i.status === 'bad') ? 'bad' : items.some((i) => i.status === 'ask') ? 'ask' : 'ok';
  return {
    overall,
    verdict: { bad: 'Would fail as it is.', ask: 'Look at the amber items before you book.', ok: 'Nothing here should fail it.' }[overall],
    items,
  };
}

module.exports = { buyingCheck, motOutlook, mileageEvidence };
