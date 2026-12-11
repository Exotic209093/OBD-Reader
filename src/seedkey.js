// PSA (Peugeot / Citroen / Stellantis) UDS security access: seed -> key.
//
// Port of the public seed/key algorithm in
//   https://github.com/ludwig-v/psa-seedkey-algorithm  (algorithm.js / algorithm.py / algorithm.c)
// Copyright 2020-2021, Ludwig V. <https://github.com/ludwig-v>
// Original algorithm by Wouter Bokslag & Jason F. <https://github.com/prototux>
// Licence of that repository: GPL-3.0 ("GNU GPL v3 or (at your option) any later
// version" in the file headers). That is compatible with this project's
// GPL-3.0-only, so the port is distributed here under GPL-3.0-only.
//
// Each ECU variant has its own 2-byte application key (the repo's ECU_KEYS.md
// lists them by supplier/variant); the two hardcoded secrets below are shared.
// A wrong key costs an attempt and the ECU locks out after a few (NRC 0x36), so
// nothing here guesses or retries: see writeModule() in coding.js.
//
// Differences from the reference code, none of which change a result:
//  - Arithmetic follows the C / Python versions and the ARM listing in the
//    repo's README (signed 16-bit input, truncating division). Checked over all
//    65536 inputs for both constant triples: this matches the repo's Python and
//    differs from its JS in 722 cases, all negative inputs whose quotient or
//    remainder is zero (the JS masks a negative zero term to 2^28). The repo's
//    JS also prints a negative number when the top bit of res_msb is set, so the
//    result is made unsigned here (`>>> 0`) as in Python.
//  - Input lengths are validated instead of silently producing garbage.

const SEED_HEX_LEN = 8; // 4-byte seed
const APP_KEY_HEX_LEN = 4; // 2-byte per-ECU application key
const KEY_HEX_LEN = 8; // 4-byte key sent back with 27 04

// The two "not-so-secret" constant triples of the algorithm.
const SEC_1 = [0xb2, 0x3f, 0xaa];
const SEC_2 = [0xb1, 0x02, 0xab];

// 16-bit value -> signed, as the reference treats `data` as int16.
const int16 = (v) => ((v & 0xffff) ^ 0x8000) - 0x8000;

function transform(data, sec) {
  const x = int16(data);
  const q = Math.trunc(x / sec[0]);
  const r = x - q * sec[0]; // C-style remainder: takes the sign of x
  let result = r * sec[2] - q * sec[1];
  if (result < 0) result += sec[0] * sec[2] + sec[1];
  return result & 0xffff;
}

const word = (hex, a, b) => parseInt(hex.slice(a, a + 2) + hex.slice(b, b + 2), 16);

// seedHex: 8 hex chars (the 4 bytes after `67 03`). appKeyHex: 4 hex chars.
// Returns the 8 hex-char key (uppercase) for `27 04 <key>`.
function psaKey(seedHex, appKeyHex) {
  if (typeof seedHex !== 'string' || !/^[0-9A-F]{8}$/i.test(seedHex)) {
    throw new Error(`PSA seed must be ${SEED_HEX_LEN} hex characters (4 bytes).`);
  }
  if (typeof appKeyHex !== 'string' || !/^[0-9A-F]{4}$/i.test(appKeyHex)) {
    throw new Error(`PSA application key must be ${APP_KEY_HEX_LEN} hex characters (2 bytes).`);
  }
  const resMsb = transform(parseInt(appKeyHex, 16), SEC_1) | transform(word(seedHex, 0, 6), SEC_2);
  const resLsb = transform(word(seedHex, 2, 4), SEC_1) | transform(resMsb, SEC_2);
  return (((resMsb << 16) | resLsb) >>> 0).toString(16).padStart(KEY_HEX_LEN, '0').toUpperCase();
}

const isAppKey = (v) => typeof v === 'string' && /^[0-9A-F]{4}$/i.test(v);

module.exports = { psaKey, isAppKey, transform, SEED_HEX_LEN, APP_KEY_HEX_LEN, KEY_HEX_LEN };
