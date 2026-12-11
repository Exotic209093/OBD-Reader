// Code knowledge base: table shape, lookups and the codeFamily() classifier.
const test = require('node:test');
const assert = require('node:assert');
const { VAG, SAE, lookup, describe, codeFamily } = require('../src/codes');

test('existing VAG lookups and SAE references still resolve', () => {
  assert.strictEqual(lookup({ number: '16400', sae: null }), VAG['16400']);
  assert.strictEqual(lookup({ number: null, sae: 'P0016' }), VAG['16400']);
  assert.strictEqual(SAE.P0119, VAG['16503']);
  assert.strictEqual(SAE.P0299, VAG['16683']);
  assert.strictEqual(SAE.P0301, VAG['15125']);
  assert.strictEqual(SAE.P130A, VAG['15074']);
  assert.strictEqual(describe({ number: '15074', sae: 'P130A' }), 'Cylinder disabled (P130A)');
  assert.strictEqual(describe({ number: null, sae: 'P0420' }), SAE.P0420.title);
  assert.strictEqual(lookup({ number: '99999', sae: 'P1999' }), null);
});

test('P0130 has useful advice and lookup ignores a failure-type suffix', () => {
  const k = lookup({ number: null, sae: 'P0130' });
  assert.match(k.title, /oxygen sensor/i);
  assert.ok(k.what.length > 100);
  assert.match(k.what, /bank 1/i);
  assert.ok(k.fixes.length >= 3);
  assert.match(k.fixes[0], /plug/i);
  assert.ok(k.cost);
  assert.strictEqual(lookup({ number: null, sae: 'P0420 71' }), SAE.P0420);
  assert.strictEqual(lookup({ number: null, sae: 'P0130 00' }), k);
});

test('sample of expanded entries', () => {
  for (const code of ['P0101', 'P0128', 'P0171', 'P0300', 'P0335', 'P0401', 'P0455', 'P0562', 'P2463', 'U0100', 'C0035']) {
    const k = SAE[code];
    assert.ok(k, code);
    assert.ok(k.what && k.fixes && k.fixes.length, `${code} has what/fixes`);
  }
  assert.strictEqual(SAE.P0524.severity, 'stop');
  assert.strictEqual(SAE.P0217.severity, 'stop');
  assert.match(SAE.P0156.title, /bank 2, sensor 2/);
  assert.match(SAE.P0355.title, /coil E/);
  assert.match(SAE.P0050.title, /heater/i);
  assert.match(SAE.P0033.title, /bypass/i); // P0033-P0035 are turbo, not O2 heater
  assert.ok(Object.keys(SAE).length >= 150);
});

test('every SAE entry is well formed', () => {
  const severities = new Set(['stop', 'caution', 'info']);
  for (const [code, k] of Object.entries(SAE)) {
    assert.match(code, /^[PCBU][0-9A-F]{4}$/, code);
    assert.ok(k && typeof k.title === 'string' && k.title.trim(), `${code} title`);
    assert.ok(severities.has(k.severity), `${code} severity ${k.severity}`);
    if (k.what !== undefined) assert.ok(typeof k.what === 'string' && k.what.trim(), `${code} what`);
    if (k.fixes !== undefined) assert.ok(Array.isArray(k.fixes) && k.fixes.every((f) => typeof f === 'string' && f.trim()), `${code} fixes`);
    if (k.cost !== undefined) assert.ok(typeof k.cost === 'string' && k.cost.trim(), `${code} cost`);
    assert.doesNotMatch(JSON.stringify(k), /undefined|!/, `${code} text`);
  }
});

test('codeFamily classifies any well-formed code', () => {
  assert.deepStrictEqual(codeFamily('P0130'), { system: 'Engine/powertrain', generic: true, group: 'Fuel and air metering' });
  assert.deepStrictEqual(codeFamily('P0420 71'), { system: 'Engine/powertrain', generic: true, group: 'Emissions controls' });
  assert.deepStrictEqual(codeFamily('P1128'), { system: 'Engine/powertrain', generic: false, group: 'Fuel and air metering' });
  assert.strictEqual(codeFamily('P0201').group, 'Fuel and air metering (injector circuits)');
  assert.strictEqual(codeFamily('P0301').group, 'Ignition and misfire');
  assert.strictEqual(codeFamily('P0700').group, 'Transmission');
  assert.strictEqual(codeFamily('P0A80').group, 'Hybrid/electric drive');
  assert.strictEqual(codeFamily('P2187').generic, true);
  assert.strictEqual(codeFamily('P3000').generic, false);
  assert.strictEqual(codeFamily('P3400').generic, true);
  assert.deepStrictEqual(codeFamily('U0100'), { system: 'Network (modules talking to each other)', generic: true, group: null });
  assert.deepStrictEqual(codeFamily('C0035'), { system: 'Chassis (brakes, steering, suspension)', generic: true, group: null });
  assert.deepStrictEqual(codeFamily('B0001'), { system: 'Body (airbags, locks, climate, lights)', generic: true, group: null });
  assert.strictEqual(codeFamily('C1234').generic, false);
  assert.strictEqual(codeFamily('U3000').generic, true);
  for (const bad of ['', 'P01', 'P01300', 'X0130', 'P4130', 'P0G30', 'P0130 7', null, undefined, 420]) {
    assert.strictEqual(codeFamily(bad), null, String(bad));
  }
});
