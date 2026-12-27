# OBD Reader

Electron app (plain HTML/JS, no build step) that does a read-only fault scan,
opt-in code clearing, opt-in coding (Features tab), live data and scan history over an ELM327/OBDLink cable. Built for a 2016 Audi
S1 (VAG UDS over 11-bit CAN); adapter is a USB OBDLink EX on COM7 (FTDI 0403:6015; STN2230-family chip,
so STPX is expected; HS-CAN, K-line, J1850 and Ford 125k MS-CAN on pins 3/11, **no** GM single-wire CAN).
Also used on a 2013 Vauxhall Zafira B: its engine refuses
UDS 19 (NRC 11); the GMLAN A9 path in `src/scan.js` is not yet confirmed on the car.
GM-era Vauxhalls (`W0L`/`W0V` -> `gm` profile, e.g. Corsa E) are not `psa-cmp` and have no coding platform; their
BCM and cluster are most likely on single-wire CAN (pin 1), which the OBDLink EX can't reach
(`docs/coding-research.md` section 2b). Corsa coding is shelved; the S1 is the only active coding target.
Also used on a 2001 Porsche Boxster S (ISO 9141-2 K-line, no VIN, engine only) with an
OBDLink EX that enumerates as COM3 on this machine. ATI on OBDLink cables says "ELM327 v1.4b";
STDI gives the real model (OBDLink EX r2.7.1). Every OBD-II protocol scans the engine; module
scans and coding need 11-bit 500k CAN (`report.coverage`: `full` or `engine`).

## Commands

- `npm start` – run the app (`npm run demo` replays a scan, no car needed; cable `DEMO` = S1 CAN,
  `DEMO-KLINE` = Boxster K-line)
- `npm test` – node:test suite; S1 fixtures are real replies, GM/Ford/KWP/search/clear ones are synthetic;
  `test/protocols.test.js` covers K-line, KWP, J1850-style and 29-bit CAN (Boxster replies shaped on a real read)
- `npm run lint` – ESLint: misspelt names, leftovers, accidental globals (no style rules)
- `npm run screens -- <dir> [part ...]` – every snapshot part at once (about 45 s); fails if the page logs an error
- `npm run scan -- COM7 [--json] [--search]` – CLI scan (`--search` = probe every address)
- `electron scripts/snapshot.js <dir> [scan|live|checks|more-checks|coding]` – demo screenshots + PDF for visual
  checks; own temporary app data per run, so run the parts at the same time (under a minute in total)
- `npm run coding -- <COM7|DEMO> <cmd>` – read-only coding dev CLI: `adapter`, `check` (run this first on a
  new car/cable), `ident`, `dids <tx> <rx> <from>-<to>`, `read <tx> <rx> <did>`, `snap <name>`, `diff <a> <b>`, `list`
- `npm start -- --dev` – shows the hidden Dev tab (also Ctrl+Shift+D): same read-only tools in the app

- `npm run dist` – Windows installer in `dist/` (electron-builder, NSIS one-click per-user; desktop and
  Start menu shortcuts). Installs to `%LOCALAPPDATA%/Programs/obd-reader`. `npmRebuild` is off:
  serialport's prebuilt N-API binary works in Electron as is. Unsigned, so a downloaded copy gets a
  SmartScreen warning
- `electron scripts/make-icon.js` – renders `assets/icon.svg` to `assets/icon.png` (app and installer icon)

npm 11 here blocks install scripts, so a fresh `npm install` leaves Electron without its binary: run
`node node_modules/electron/install.js` once afterwards.

T3 Code sets `ELECTRON_RUN_AS_NODE=1`; `npm start`/`npm run demo` go through
`scripts/launch.js`, which clears it. Unset it yourself when calling `electron` directly.

## Map

Full picture: `ARCHITECTURE.md`. Security policy: `SECURITY.md`. CI: `.github/workflows/test.yml` (lint + npm test on
Ubuntu + Windows, and the real app opened in demo mode on Windows). Adding a feature: the recipe at the end of `ARCHITECTURE.md`.

- `src/elm.js` serial transport; `src/decode.js` pure parsers (framing per protocol via `framingFor`:
  can11/can29/iso/kwp; ISO-TP, DTCs, PIDs and bitmaps, mode 09, VAG extended data). Every decoder
  takes a trailing `framing` argument (default can11)
- `src/engineData.js` labels/groups for engine data (`dataRows`) and the merged OBD code list
  (`obdCodes`); `src/ipc/context.js` `withCarName` attaches them as `report.view` for the renderer
- `src/makes.js` per-make profiles + `MAKES` table (VIN WMI -> profile, tool); add new brands here.
  Only `vag` is `verified`; gm/ford/hyundaiKia addresses are from public docs, not yet tried on a car
- `src/scan.js` scan sequence, UDS/KWP/GMLAN fault readers, module search (0x600-0x7F7 after an
  ATMA listen; skips ids seen on the bus), `READ_SIDS` allowlist; `src/live.js` live PID polling
- `src/live.js` `LiveSession` goes through `recorder()` (read-only allowlist); `plan` = what a guided check polls;
  `info.carKey` matches a scan's. `src/recordings.js` saves each session ("Drives", `<userData>/recordings/`,
  jsonl + summary json); `src/drive.js` trip summary, acceleration runs, alerts (`Watcher`)
- `src/fullLog.js` full logging: plain live sessions on CAN cars (not checks, not K-line). Each round = fast PIDs +
  fast engine values + one job in turn. `prepare()` finds what the car answers and times ways of asking
  (STPX, frame counts, three at a time, one at a time), then keeps the quickest that returns everything.
  `src/measures.js` = the engine values (service 22, Simos 18 by F191 hardware number); used only if its manifold
  pressure agrees with PID 0B. PID 0B stops at 255 kPa (about 1.55 bar boost). Units: rail bar, map kPa, torque Nm,
  knock degrees (below 0 = pulled). Slow values are held between readings, so a row can repeat them
- Route of a drive: `src/gps.js` parses a phone's GPX file and lines it up with the car log by comparing the two
  speeds (clock only when the car stood still); `recordings.js` keeps the matched part as `<id>.gps.json`;
  `renderer/driveMap.js` draws it (`ROUTE_COLOURS` = what it can be coloured by). `src/mapTiles.js` is the only
  code that uses the internet: OpenStreetMap tiles, after "Show streets", reset for every drive opened.
  `scripts/demoGpx.js` makes a track for tests and the snapshot parts `map` and `streets` (the last one goes online)
- `src/checks.js` guided checks: add one to `CHECKS` with `plan`, `steps` (`ready` returns true, a hint, or null
  for "value missing"), `judge`; add a scenario of the same id to `src/demoEngine.js` (demo and tests use it)
- `src/carCheck.js` buying check + MOT outlook (`report.view.buying` / `.mot`); MOT rules cite the DVSA manual:
  the test looks at warning lamps and the exhaust, not at fault codes or readiness
- Units: store km and km/h, convert only when showing (`src/units.js`; `speedText`/`distText` in `renderer/shared.js`)
- `src/clear.js` code clearing (mode 04, UDS/KWP 14, GMLAN 04) with its own `CLEAR_SIDS` allowlist
- `src/codes.js` code knowledge base (advice text, rough UK costs); `src/advice.js` verdict logic
- `src/history.js` saved scans (`%APPDATA%/obd-reader/history`) + comparison; `carMemory(vin)` (modules
  the last search found, profile modules silent 3 scans running) feeds `scan({ memory })` so only a
  car's first scan sweeps every address; `repairs.json` (user-marked repairs) feeds `buildAdvice(report, ctx)`
- `src/reportText.js` text export; `src/replay.js` recorded/simulated adapter for demo + tests
  (`ReplayElm.fromTranscript(report.transcript)` replays any saved scan; scans save their raw transcript
  with per-request ms as a 4th column, plus `report.timings` per step)
- `recorder().ensure()` skips AT settings already in effect; `target()` uses it, so per-module setup is cheap
- `src/main.js` window, stores and start-up only; `src/ipc/` what the page can ask for, one file per area with
  `register(handle, ctx)` (`context.js`: stores, the one-job lock `claim`/`release`, `adapterFor`; Electron is passed in,
  so `test/ipc.test.js` runs the real handlers without it); `src/preload.js` bridge
- `renderer/` UI: plain scripts sharing one global scope, one per view (`dash`, `report` = Faults/Tests/Info/Console,
  `history`, `live`, `features`, `dev`, `drives` + `driveMap`, `checks`, `buying`), `cluster.js` lamps and status strip,
  `shared.js` first (helpers, hooks), `app.js` last (start-up). Top-level names must be unique (`test/page.test.js`).
  Design rules in `docs/design.md`, tokens at the top of `renderer/styles.css`
- Car identity: `report.carKey` (VIN, or `car-<hash>` fingerprint without one); `history.js` groups,
  compares, names (`cars.json`) and stores repairs by it; `lastProtocol()` is the connect hint
- Coding (design + safety rules: `docs/coding.md`; per-car findings + sources: `docs/coding-research.md`):
  `src/coding.js` read/plan/write with its own per-request allowlist (`codingAllowed`);
  `src/codingCatalog.js` platforms (VIN match, modules, `writable`, never-codeable addresses);
  `src/codingFeatures.js` feature data (byte/mask/options, `verified`); `src/codingStore.js`
  backups (`<userData>/coding/<VIN>/`, originals never overwritten); `src/isotp.js` multi-frame
  transmit (`recorder().sendPayload`: STPX on STN, manual frames otherwise; neither tried on hardware yet)
- Coding dev tools (read-only, `READ_SIDS` only): `src/explore.js` (adapterInfo, identify, sweepDids, snapshot,
  diffSnapshots -> featureTemplate/featureJs for new catalogue entries, firstCarCheck); `src/exploreStore.js`
  saved results with transcripts (`<userData>/coding/dev/`; replay with `ReplayElm.fromTranscript`);
  `src/codingCli.js` the CLI. `src/seedkey.js` PSA seed/key (port of ludwig-v/psa-seedkey-algorithm, GPL-3.0)

## Rules

- Scanning must stay read-only: `scan()` never sends 04/14; `READ_SIDS` enforces it and
  `test/scan.test.js` asserts it. Clearing only via `clearFaults()`, triggered from the UI after the
  native confirm in `src/ipc/scan.js` (`clear:run`), and always followed by a rescan.
- Scans and clearing never use session (10), security (27), writes (2E), routines (31) or resets (11).
- Coding is the only path that writes settings, via `writeCoding()` after the native confirm in `src/ipc/coding.js`:
  only `10 01`/`10 03`, `3E 00` and `2E` on catalogue DIDs of codeable modules; backup saved first,
  battery >= 12.4 V, read back after. Never 11, 28, 31, 34-37 or 85 (no flashing, ever). Engine,
  gearbox, ABS, airbags and power steering are never codeable (enforced in `codingCatalog.js`).
  PSA only: `27 03`/`27 04` (never `27 01`/`27 02`, the download level) and the `2E 2901` trailer, for
  modules with a `securityKey`; one key attempt, no retries. `psa-cmp` stays `writable: false` until
  the car has been probed read-only (reach over pins 6/14, gateway, BSI variant and key).
  New features stay `verified: false` until written and read back on a real car.
- VAG timestamp in 19 06 extended data is bit-packed from byte 9 bit 0 (see `parseVagExtData`).
- UI changes follow `docs/design.md` (layout from the owner's sketch, tokens, words). Keep the
  Features (coding) markup and code separate from the scan UI. Check with `npm run screens`.
- New features should cover every protocol, not just CAN: test against `ReplayElm.boxster()` too.
