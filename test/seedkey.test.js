// PSA seed/key algorithm. The vectors were produced by running the reference
// implementations from https://github.com/ludwig-v/psa-seedkey-algorithm
// (algorithm.py, and algorithm.js where it agrees) on these inputs; the repo
// publishes only one example call, getKey("11111111", "D91C"), with no
// expected output. There are no ECU-captured seed/key pairs here.
const test = require('node:test');
const assert = require('node:assert');
const { psaKey, isAppKey, transform } = require('../src/seedkey');

// [seed, application key, key from the reference code]
const VECTORS = [
  ['11111111', 'D91C', '55E33B97'], // the repo's own example call (D91C is the NAC key in ECU_KEYS.md)
  ['00000000', '0000', '00000000'],
  ['DEADBEEF', '1234', '1FDF6FFF'],
  ['01020304', 'B201', '37FF7D5D'],
  ['A5A5A5A5', 'C6E2', '26EE27FA'],
  ['12345678', '0310', '7FF60F7F'],
  // The reference JS prints a negative number here (its `(a << 16) | b` is signed);
  // the C/Python semantics, which the ARM listing in the README also follows, give this.
  ['FFFFFFFF', 'FFFF', '75DB75CF'],
];

test('psaKey matches the reference implementation on its vectors', () => {
  for (const [seed, appKey, key] of VECTORS) assert.strictEqual(psaKey(seed, appKey), key, `${seed} ${appKey}`);
});

test('psaKey is case-insensitive in, uppercase 8 hex characters out', () => {
  assert.strictEqual(psaKey('deadbeef', 'd91c'), psaKey('DEADBEEF', 'D91C'));
  for (let i = 0; i < 200; i++) {
    const seed = ((i * 2654435761) >>> 0).toString(16).padStart(8, '0');
    assert.match(psaKey(seed, 'B201'), /^[0-9A-F]{8}$/);
  }
});

test('psaKey validates its inputs', () => {
  for (const bad of ['', '1111111', '111111111', '1111 111', 'GGGGGGGG', '0x111111', null, undefined, 0x11111111]) {
    assert.throws(() => psaKey(bad, 'D91C'), /seed must be 8 hex/, String(bad));
  }
  for (const bad of ['', 'D91', 'D91C0', 'ZZZZ', '0xD9', null, undefined, 0xd91c]) {
    assert.throws(() => psaKey('11111111', bad), /application key must be 4 hex/, String(bad));
  }
  assert.strictEqual(isAppKey('d91c'), true);
  for (const bad of ['D91', 'D91C0', 'ZZZZ', '', null, 0xd91c]) assert.strictEqual(isAppKey(bad), false);
});

// Independent model of the ARM routine in the repo's README (the sec[] = B1 02 AB
// case): truncating divide, remainder, 16-bit multiply, SXTH, then +0x763D if negative.
const sxth = (v) => ((v & 0xffff) ^ 0x8000) - 0x8000;
function armTransform(x) {
  const r0 = sxth(x);
  const q = Math.trunc(r0 / 0xb1);
  let v = sxth((r0 - q * 0xb1) * 0xab - q * 2);
  if (v < 0) v = sxth(v + 0x763d);
  return v & 0xffff;
}

test('transform agrees with the ARM listing for every 16-bit input', () => {
  assert.strictEqual(0xb1 * 0xab + 2, 0x763d);
  for (let x = 0; x <= 0xffff; x++) assert.strictEqual(transform(x, [0xb1, 0x02, 0xab]), armTransform(x), `x=${x}`);
});
