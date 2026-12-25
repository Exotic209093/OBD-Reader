# Interface design

The design rules for the app window (`renderer/`). Follow them for every UI
change so the app keeps one look. Tokens live at the top of
`renderer/styles.css`; change them there, not per component.

The layout follows the owner's sketch (December 2026): a dark Windows
diagnostics dashboard with a sidebar, a status strip, readout tiles, dial
gauges, a live graph and a self-test checklist. Keep to that structure; extend
it rather than replacing it.

## Who it is for

A car owner with a laptop on the passenger seat or in the garage, not a
mechanic. The window answers, in this order: is the car OK, what is wrong,
how urgent, what to do next, and what it might cost. Everything else
(engine data, raw log) is evidence underneath.

## Window structure

```
┌ title bar: mark, OBD Reader │ Look up a fault code… │ Read-only │ Cable [port] ↻ ┐
├ status strip: ● Scanned 14:02 │ car name, Rename   │ Search every address [Scan car] │
│   adapter on COM3             │ VIN │ Protocol │ coverage                            │
│                               │ Engine light │ Stored │ Pending │ Self-tests         │
├ sidebar ──────┬ main (scrolls) ───────────────────────────────────────────────────┤
│ Dashboard     │ status line                                                        │
│ Live data     │ [Battery] [Coolant ▬▼▬] [Intake air] [Fuel system]   ← tiles        │
│ Fault codes 5 │   (rpm dial)     (speed dial)     (load dial)        ← dials        │
│ Self-tests    │ [ warning lamps ×7 + verdict, See what to do ]                      │
│ Car details   │ [ Live graph            ] [ Emissions self-tests ✓ + actions ]      │
│ History       │                                                                    │
│ Features      │ Other views: one view-head (title + actions), then panels.         │
│ Console       │                                                                    │
│ Adapter/Proto │                                                                    │
```

- **Title bar:** the code lookup (any P/C/B/U code or a VAG number; IPC
  `codes:lookup`), the mode tag (Read-only, or "Can write to car" on
  Features), the cable picker.
- **Status strip:** always visible. Connection pill (Not connected,
  Scanning…, Scanned hh:mm, Saved scan, Live, Not connected after an error),
  adapter, car name with Rename, the car facts and the code counts. **Scan car**
  is the one primary button and lives here.
- **Sidebar:** icon + label; below 980 px icons only. The Fault codes item
  carries the fault count (amber; red when the verdict is stop).
- **Dashboard:** tiles, then three dials, then the warning lamps, then the
  live graph and the self-test checklist with Clear codes, Freeze frame and
  Save PDF report. Tiles and dials show the scan's snapshot and switch to live
  values while live data runs.
- **Report views:** Fault codes (what to do, since last scan, codes, other
  systems), Self-tests (readiness, misfires), Car details (engine data, about
  this scan). Console is the raw adapter log.

- **Guided checks:** a grid of check cards. While one runs it replaces the grid: steps across the top,
  one large instruction, a progress bar for the step, a hint, then the live values that matter. The
  result leads with a sentence, not a number.
- **Drives:** a table; an opened drive shows summary cards, alerts and acceleration, then the replay.
- **Buying check:** verdict, then findings worst first, each with a word (Red flag, Ask, Not read,
  Good), the seller questions, and the MOT outlook in the same form.

New views live in their own files (`renderer/drives.js`, `checks.js`, `buying.js`) and hook in through
`onView`, `onReport` and `onUnits` in `renderer.js`.

## Graphs

- One scale per graph. Values with different units go in stacked strips on one shared time axis (the
  drive replay), never two scales in one graph. The dashboard's live graph is the older exception.
- A strip has one line, so it is always cyan and needs no legend; its name and value sit beside it.
- Gaps in the data are gaps in the line.
- The route of a drive is coloured by one reading at a time on one hue, dim to bright (`--heat-0` to
  `--heat-2`), with its scale and the highest value in words below. Not red to green: those mean faults.
- The fault timeline uses a filled dot (stored), an empty one (not there) and a dash (not read).
  "Not read" must never look like "fixed".

## The warning lamps

The lamp strip on the dashboard holds the lamps every driver knows (engine,
battery, coolant, gearbox, ABS, airbag) plus a self-tests lamp. They behave
like a real dashboard:

- **Bulb check.** Pressing Scan lights every lamp, the way they light when the
  key is turned. When the report arrives they settle left to right. This is
  the app's only automatic animation besides dial needles moving to a value
  and the pulsing dot on "Scanning…"; don't add others.
- **Lit** = a fault in that system (red for battery, airbag, overheating;
  amber for the rest). **Dim** = checked and fine. **Half-lit** = pending code.
  **Outlined and hatched** = "not read": this car's protocol or the make
  profile can't reach it. Never show a system as fine when it wasn't read.
- Each lamp has a caption saying what it found ("OK", "2 faults", "pending",
  "not read").

## Tokens

| Token | Value | Use |
| --- | --- | --- |
| `--bg` | `#161C23` | Main area |
| `--chrome` | `#12171D` | Title bar, status strip, sidebar, console |
| `--panel` / `--panel-2` | `#1D252E` / `#252F3A` | Panels and tiles / inputs, hover, tracks |
| `--rule` / `--rule-soft` | `#2E3944` / `#253039` | Borders / row rules |
| `--ink` / `--ink-2` / `--ink-3` | `#E6EBF0` / `#9AA6B2` / `#6D7986` | Text / secondary / labels and ticks |
| `--cyan` | `#38C6EC` | Data and the primary action: dial arcs, first graph line, Scan car, focus ring |
| `--green` / `--amber` / `--red` | `#46CF73` / `#F2B33D` / `#F05A50` | Done / fix soon / stop. Same meaning everywhere; never decoration |
| `--violet` | `#A77BF3` | Third graph series only |
| `*-ink`, `*-wash` | lighter text / dark tint | State colours as text and as backgrounds |

Graph series use `SERIES` in `renderer.js` (cyan, green, violet, amber, pink,
grey), in that order. The screen is dark only; the PDF export (`body.printing`)
switches every token to a light theme and shows the report views, not the
dashboard.

## Type

- **Segoe UI Variable / Segoe UI** for interface text (native on Windows);
  bundled **Atkinson Hyperlegible** as the fallback.
- **Bahnschrift** (DIN, ships with Windows) for every number that is a
  reading: tile values, dial values and scales, gauges, fault codes, data
  tables. Use `font-variant-numeric: tabular-nums` for anything that updates.
- Monospace (Cascadia Mono) only where raw bytes are the content: the console
  and raw coding bytes.
- Sizes: 12.5 (labels) / 13.5 / 14.5 (body) / 16 (panel titles) / 20 (view
  titles) / 30 (tile values) / 40 (dial values).
- Sentence case everywhere. No all-caps labels, no eyebrows above headings, no
  single highlighted word in a heading.

## Layout rules

- Panels: 1 px `--rule` border, 8 px radius, no shadows (the lookup popover is
  the one exception, because it floats over content).
- Facts in the status strip are separated by thin vertical rules (CSS
  borders), never by middle dots in a string.
- Numbers only where order matters: the "What to do" list is in priority
  order, so it is numbered; nothing else is.
- Data tables and definition lists for detail (engine data, about this scan);
  tiles only for the four dashboard readings.

## Words

- Plain English from the owner's side: "Battery", "Self-tests", "Not read",
  not "PID 42" or "Mode 06". Technical names appear as supporting detail.
- Buttons say what happens: "Scan car", "Clear all codes", "Save PDF report",
  "Start live data". The result uses the same verb ("Codes cleared").
- Errors say what went wrong and what to do, without apologising.
- Honest coverage: say what wasn't read and which tool reads it.

## Quality floor

Works from 780 px wide (the window minimum) up, and down to phone width;
visible keyboard focus on every control; motion respects
`prefers-reduced-motion`; colour is never the only signal (lamps, tiles and
checklist items have words). Check changes with
`electron scripts/snapshot.js <dir>` and look at the screenshots.
