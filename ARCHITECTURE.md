# Architecture

OBD Reader is a plain Electron app: no build step, no framework. The main process owns the
serial port and does all car communication; the renderer is a sandboxed page that only talks
to the main process through a small preload bridge.

```
 renderer/ (sandboxed page)                 src/main.js + src/ipc/
 ┌────────────────────────────┐   IPC     ┌──────────────────────────────────────────┐
 │ one script per view:       │ ────────► │ scan:run  clear:run  live:*  history:*   │
 │ dash, report, live, ...    │ ◄──────── │ repair:mark report:* car:name codes:lookup│
 └────────────────────────────┘ preload.js└───────┬──────────────┬─────────────┬─────┘
                                                  │              │             │
                                  scan.js / clear.js / live.js   │      history.js
                                  (what to ask the car)          │   (%APPDATA%/obd-reader)
                                                  │         advice.js, codes.js,
                                       recorder() allowlist   reportText.js
                                                  │
                                             elm.js (serial) ──► ELM327 / OBDLink ──► car (CAN, K-line, J1850)
                                             replay.js (demo + tests)
```

## Layers

| Layer | Files | Job |
|---|---|---|
| Transport | `src/elm.js` | Opens the serial port (tries several baud rates), sends one command at a time, waits for the `>` prompt. `monitor()` listens to bus traffic. |
| Fake transport | `src/replay.js`, `src/demoEngine.js` | Same interface, answers from recorded replies. Powers `npm run demo` and every test. `ReplayElm.fromTranscript()` replays any saved scan. |
| Safety wrapper | `recorder()` in `src/scan.js` | Wraps the transport. Every car-bound request is checked against an allowlist of service IDs and logged to the scan's transcript with its timing. `ensure()` skips adapter settings already in effect. |
| Decoding | `src/decode.js` | Pure functions, no I/O: message framing per protocol (`framingFor`: can11, can29, iso, kwp), ISO-TP reassembly, DTCs (SAE, VAG, GMLAN, KWP), readiness, freeze frame, misfire counters, PIDs and supported-PID bitmaps, mode 09 info, VAG extended data. |
| View data | `src/engineData.js` | Labels, units and groups for engine data (`dataRows`) and the merged OBD code list (`obdCodes`), shared by the app and the text report. |
| Car knowledge | `src/makes.js`, `src/codes.js` | Per-make profiles picked from the VIN (module addresses, protocols to try, suggested dealer tool) and the fault-code knowledge base. |
| Sequences | `src/scan.js`, `src/clear.js`, `src/live.js` | What to ask, in what order: full scan, clear all codes, live polling. |
| Coding | `src/coding.js`, `src/codingCatalog.js`, `src/codingFeatures.js`, `src/codingStore.js`, `src/isotp.js`, `src/seedkey.js` | Read module settings, plan and write changes (Features tab), backups and restore; PSA security access. |
| Coding dev tools | `src/explore.js`, `src/exploreStore.js`, `src/codingCli.js` | Read-only: adapter check, first-car check, module identification, DID sweeps, snapshots and diffs that produce new catalogue entries. Hidden Dev tab (`--dev` / Ctrl+Shift+D) and `npm run coding`. |
| Full logging | `src/fullLog.js`, `src/measures.js` | Plain live sessions on CAN cars: every live value the car offers, plus Simos 18 engine values (service 22). |
| Route | `src/gps.js`, `src/mapTiles.js`, `renderer/driveMap.js` | A phone's GPX file matched to a drive, and the map it is drawn on. |
| Drives | `src/recordings.js`, `src/drive.js` | Live sessions on disk, and what they say: trip summary, acceleration runs, alerts (`Watcher`). |
| Guided checks | `src/checks.js` | Each check is a list of steps (what to do, when it counts, how long to hold it), a polling `plan` for `LiveSession` and a `judge` that turns the samples into a result. `CheckRun` steps through one. |
| Buying and MOT | `src/carCheck.js` | Reads a finished scan for a used-car buyer, and for a UK MOT (rules from the DVSA manual). |
| Units and settings | `src/units.js`, `src/settings.js` | Everything is stored in km and km/h; text is converted when shown. |
| Interpretation | `src/advice.js`, `src/history.js`, `src/reportText.js` | Verdict and advice, scan history and comparison, per-car memory (found modules, repairs), text export. |
| App shell | `src/main.js`, `src/preload.js` | Window, stores and start-up; the bridge to the page. |
| Handlers | `src/ipc/` | What the page can ask for, one file per area: argument checks, native confirm dialogs, one job at a time. Electron is passed in, so the tests run them without it. |
| Page | `renderer/` | One plain script per view, sharing one scope. `shared.js` loads first, `app.js` last. |

## A scan, step by step

1. Reset the adapter, read its voltage and name (STDI on OBDLink), connect: the protocol of the last
   scan first, then 11-bit 500k CAN, then the adapter's automatic search (`link()`). `report.protocol`
   holds the number, name and framing; `report.coverage` is `full` (11-bit CAN) or `engine`.
2. Engine over generic OBD: supported PIDs, readiness and check engine light (01 01), VIN (09 02),
   stored, pending and permanent codes (03, 07, 0A), freeze frame (02), the engine data snapshot,
   mode 09 info, misfire counters (06, CAN only). K-line and J1850 ask one PID per request.
3. `report.carKey`: the VIN, or a fingerprint of protocol, ECUs, PIDs and calibration IDs for cars
   without one. Engine-only coverage stops here.
4. Full coverage: pick the make profile from the VIN. Read the engine's own fault memory, then each
   listed module, trying the profile's protocols in order (UDS 19, GMLAN A9, KWP 18).
5. Extra modules: on a car's first scan, listen to the bus, then ask every free ID from 0x600 to 0x7F7.
   Later scans reuse what was found (`History.carMemory`).
6. Main process adds advice and the comparison with the last scan of the same car, saves it with its
   transcript, and adds view data (`withCarName`: car name, `dataRows`, `obdCodes`).

## A live session, a drive and a check

1. `live:start` opens the adapter and starts a `LiveSession`: connect, VIN (or fingerprint), engine
   status, supported PIDs. `info.carKey` is the same key a scan gives the car.
2. It polls a fast list every round and a slow list every fourth. A guided check passes its `plan`
   instead, so the few values it needs arrive as often as the car allows. Cars that don't report their
   voltage get it from the adapter (ATRV).
3. A silent engine is ridden out (starting the engine can silence it) for 15 s, or 60 s in a check.
4. Main gives every sample to the `Recording` (written to disk every 2 s), the `Watcher` (alerts), the
   page and, in a check, `CheckRun.push()`, whose state goes to the page. A finished check ends the session.

Checks time their steps by the samples' own clock, so the demo and the tests run them faster.

## Safety rules

- **Scans are read-only.** `READ_SIDS` allows only OBD modes 01-0A except 04, plus 18, 19, 22 and A9.
  Anything else throws before it reaches the cable. `test/scan.test.js` checks every command a scan sends.
- **Live data and checks are read-only too:** `LiveSession` sends everything through `recorder()`, so the
  same allowlist applies. `test/drives.test.js` checks every service each guided check sends.
- **Clearing is separate.** `clearFaults()` uses its own `CLEAR_SIDS` allowlist (adds 04 and 14), only runs
  after the native dialog in `src/ipc/scan.js`, checks the targets it gets from the renderer, and is always
  followed by a rescan.
- **Scans and clearing never** change session (10), request security access (27), write (2E),
  run routines (31) or reset (11).
- **Coding is separate again.** `src/coding.js` checks every request (header and full payload) with
  `codingAllowed`: read services, `10 01`/`10 03`, `3E 00`, and `2E` only for a catalogue DID on a
  codeable module of a writable platform. Before each write it checks the VIN, the battery
  (>= 12.4 V) and that the data hasn't changed since it was read, and saves a backup; after, it reads
  back. Flashing services (34-37), routines (31), resets (11) and comms control (28) are never allowed.
  Details: `docs/coding.md`.
- **Renderer is untrusted:** `contextIsolation`, `sandbox`, no Node in the page, a strict CSP, and every
  IPC argument is checked in the main process.

## Data on disk

`%APPDATA%/obd-reader/history/` (or the platform's app-data folder):

- `<finish time>.json`: one saved scan, including its raw transcript and step timings.
- `repairs.json`: repairs the user marked, per car key.
- `cars.json`: names the user gave cars (by car key).

`%APPDATA%/obd-reader/recordings/`: per live session, `<start time>.jsonl` (a header line, then one line
per sample), `<start time>.json` (the summary, rebuilt from the samples if missing) and, if the user added a
route, `<start time>.gps.json` (positions, only for the time of the drive).

`%APPDATA%/obd-reader/map-tiles/`: street map pictures the user asked for, kept for 30 days.

`%APPDATA%/obd-reader/settings.json`: the units setting.

Demo mode uses `history-demo/` and `recordings-demo/` so it never mixes with real cars.

## Adding a feature

1. **Logic** in its own `src/<name>.js`, with no Electron in it. If it asks the car something, send it through
   `recorder()` and make sure it works on K-line as well as CAN. Test it with `ReplayElm`, including `ReplayElm.boxster()`.
2. **Handler** in `src/ipc/`: the area's file, or a new one with `register(handle, ctx)` listed in `src/ipc/index.js`.
   Check every argument. Anything that uses the cable calls `claim()` first and `release()` in a `finally`.
   A new store is made in `src/main.js` and passed to `createContext`.
3. **Bridge**: one line in `src/preload.js`. `test/ipc.test.js` fails if the two ends don't match.
4. **View**: a tab and `<section id="view-<name>">` in `renderer/index.html`, and `renderer/<name>.js` loaded before
   `app.js`. Hook in with `onView.<name>` (it opened), `onReport` (a report is shown) and `onUnits` (mph or km/h
   changed), and add its status line to `STATUS_ID` in `app.js`. `test/page.test.js` checks ids, views and names.
5. **Screenshot**: add it to a part in `scripts/snapshot.js`, then `npm run screens -- <dir>`.

## Adding a make

Add a profile to `PROFILES` and its VIN prefixes to `MAKES` in `src/makes.js`, then a test with
recorded replies in `test/scan.test.js`. Keep `verified: false` until it has been checked on a real car.
