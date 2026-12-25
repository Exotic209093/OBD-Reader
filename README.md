# OBD Reader

Read-only fault scanner for ELM327-compatible cables (tested with the USB
OBDLink/FTDI cable on a 2016 Audi S1 and an OBDLink EX on a 2001 Porsche Boxster S). Scans never change anything; codes are
only cleared when you press **Clear codes…** → **Clear all codes** and confirm. It
never changes diagnostic sessions or requests security access.

> **Use at your own risk.** This is a hobby tool, not a dealer diagnostic system. Scans are
> read-only, but clearing codes hides faults and resets emissions readiness. Get airbag, ABS and
> brake faults checked by a professional. Full module scans have only been tested on a 2016 Audi S1.

## Requirements

- Windows, macOS or Linux with Node.js 20+
- An ELM327-compatible USB cable (an OBDLink/FTDI cable works best; cheap Bluetooth clones often don't)
- Any OBD-II/EOBD car (petrol from about 2001 in Europe, 1996 in the US): CAN, K-line (ISO 9141-2,
  KWP2000) and J1850. Module scans (ABS, airbags and so on) need 11-bit 500k CAN (most 2008+)

## Install

```
git clone https://github.com/Exotic209093/OBD-Reader.git
cd OBD-Reader
npm install
npm start
```

## Install as an app (Windows)

```
npm run dist
```

builds `dist/OBD-Reader-Setup-<version>.exe`. Run it: it installs for your user (no admin) and puts
**OBD Reader** on the desktop and in the Start menu. The installer isn't code-signed, so Windows may
show "Windows protected your PC" for a downloaded copy: **More info**, then **Run anyway**.

## Use

1. Close OBDwiz (only one program can use the cable).
2. Plug in the cable and turn the ignition on.
3. `npm start`, pick the port (auto-selected), press **Scan car**.

The CLI takes the port name your system uses, e.g. `COM7` on Windows or `/dev/ttyUSB0` on Linux.

`npm run demo` replays a scan without the car: pick the 2016 Audi S1 (CAN) or the 2001 Porsche
Boxster S (K-line) as the cable.
`npm run scan -- COM7` prints the same report as JSON in the terminal.
`npm test` runs decoder and full-scan tests against recorded replies.

## The window

A dark dashboard (design rules: [docs/design.md](docs/design.md)). The title bar looks up any
fault code (P/C/B/U or a VAG number); the status strip shows the cable, the car, its protocol,
the engine light and code counts, and holds **Scan car**. The sidebar has:

- **Dashboard** – battery, coolant, intake air and fuel system tiles, dials for engine speed,
  road speed and load, the warning lamps (with a bulb check while scanning; "not read" when the
  car's protocol can't reach a system), the verdict, a live graph and the emissions self-tests.
- **Live data** – engine running: the dials plus rpm, speed, boost, throttle, load, temperatures,
  battery, timing, fuel trims for both banks, air flow, the oxygen sensors (a 20 s volts chart:
  the main health check on older cars), 60 s charts and per-cylinder misfire counters on CAN cars.
  **Save CSV** after stopping exports every reading. K-line cars update about once a second. Choose mph
  or km/h here; it applies to the whole app.
- **Guided checks** – step-by-step tests that tell you what to do, watch the engine and explain the
  result: battery and charging, warm-up and thermostat, fuel mixture (air leaks, fuel supply), oxygen
  sensors and catalytic converter, misfires, and an acceleration timer. Read-only.
- **Full logging** – on CAN cars a live session logs every live value the car offers, including fuel rail
  pressure, lambda and what the engine asked for. On VW Group engines with a Simos 18 computer it also reads
  boost above the standard 255 kPa limit, requested boost, timing pulled per cylinder, torque and wastegate
  (read-only; from public logging lists, not yet confirmed on a car).
- **Drives** – every live session is recorded by itself: trip summary (distance, speeds, idling, rough
  fuel economy), alerts (overheating, not charging, misfires, mixture), acceleration times, and a replay
  you can move through. Add a GPX file from your phone's GPS app to see the route, coloured by speed, boost,
  timing pulled and more; pick any point to read the engine there. **Show streets** loads the map behind it from
  OpenStreetMap (off until you press it). **Save CSV** exports every reading. Saved in `%APPDATA%/obd-reader/recordings`.
- **Fault codes** – verdict, plain-English advice per fault (what it means, what to check, rough
  UK cost; over 400 codes known, unknown ones named by system), "since last scan", engine codes
  (stored, pending, permanent), freeze frame, other modules. **Mark as repaired** on a misfire tells
  the advice to read the slowly falling 10-drive average in that light. Copy text, Save .txt, Save
  PDF, **Clear codes…**.
- **Self-tests** – emissions readiness and misfire counters.
- **Car details** – every engine value the car reports (grouped), calibration IDs and check
  numbers, ECU names, adapter, protocol.
- **Buying check** – reads the scan for someone looking at a used car: recently cleared or left-over
  codes, mileage logged in fault records (VW Group) against the odometer, safety systems, and questions
  for the seller. Below it, an **MOT outlook** based on the DVSA inspection manual.
- **History** – every scan, grouped by car (cars without a VIN get a stable fingerprint; name
  them with Rename), a fault timeline showing what went, came back or wasn't read, and battery voltage
  trend per car. Saved in `%APPDATA%/obd-reader/history`.
- **Features** – optional coding (writes settings; see `docs/coding.md`).
- **Console** – the raw adapter log, with Copy log.

Advice text and costs live in `src/codes.js`; the logic is in `src/advice.js`.
`electron scripts/snapshot.js <dir> [part ...]` saves demo screenshots and a PDF.

## What it reads

- Check engine light, generic stored/pending/permanent codes, VIN, battery voltage, coolant, rpm
- Engine fault memory via UDS (VAG numbers, mileage and time of each fault)
- Mode 06 misfire counters per cylinder
- Fault memory of other VAG UDS modules (ABS, airbags, instruments, steering, comfort, …)
- Make is picked from the VIN (`src/makes.js`):
  - VW Group (Audi, VW, SEAT/Cupra, Skoda): all modules above, checked on a real car
  - Vauxhall/Opel (GM era, pre-2019): UDS or GMLAN; engine, gearbox, ABS, body, airbags, instruments
  - Ford, Hyundai/Kia: UDS; engine, gearbox, ABS, airbags, body, instruments, power steering
  - BMW, Mini, Mercedes, Toyota, Lexus, Honda, Nissan, Mazda, Peugeot, Citroen/DS, Renault,
    Dacia, Fiat, Alfa, Volvo, Land Rover, Jaguar and others: generic OBD plus engine and
    gearbox fault memory, with the right dealer tool suggested for everything else
  - Non-Audi module lists are not yet checked on real cars; the app says so in the report
- Every OBD-II protocol: CAN 11/29-bit at 500k/250k, ISO 9141-2 and KWP2000 (K-line), J1850
  PWM/VPW. The last protocol that worked is tried first. Non-CAN and 29-bit cars get the engine and
  emissions only (the report says so); trucks on J1939 get a clear message
- Engine data snapshot: fuel system, trims, oxygen sensors, temperatures, pressures, distance and
  time with the engine light on and since codes were cleared, fuel type and level, OBD standard
- Mode 09: calibration IDs, calibration check numbers, ECU names
- Adapter identification (OBDLink models answer STDI; others show their ELM327 version)
- **Module search**: on a car's first scan, after listening to the bus, asks every diagnostic
  id 600-7F7 that the car isn't already using and reads any module that answers, named from
  its own ID where it gives one. Later scans reuse the modules it found and skip listed modules
  that didn't answer in the last 3 scans. Tick **Search every address again** to redo it.
  Older KWP2000 modules are read too
- **Clear codes…**: clears the engine (codes, misfire counters, freeze frame) and every module
  with faults in one go, with the protocol each was read with, then
  rescans so you can see what really went. Modules that need a dealer session say so
- Each saved scan keeps its raw adapter transcript so it can be replayed in tests

Modules that use the older KWP/TP2.0 protocol (often 09 and 19 on PQ25 cars)
won't answer; use VCDS or OBDeleven for those.

## Layout

See [ARCHITECTURE.md](ARCHITECTURE.md) for how the pieces fit together and the safety rules.

- `src/elm.js` – serial transport for the adapter
- `src/decode.js` – pure parsers (ISO-TP reassembly, DTCs, extended data)
- `src/scan.js` – scan sequence and module list
- `src/codes.js` – known code descriptions (add more here)
- `src/checks.js` – guided checks; `src/drive.js` – trip summary, acceleration and alerts
- `src/carCheck.js` – buying check and MOT outlook
- `src/replay.js` – recorded replies for demo mode and tests
- `renderer/` – UI

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Pull requests need passing tests and the maintainer's
review before they're merged. Report security problems privately: see [SECURITY.md](SECURITY.md).

## Licence

GPL-3.0-only. See [LICENSE](LICENSE).
