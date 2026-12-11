// Saved scans on disk plus comparison between two scans.
//
// Scans are grouped per car by `carKey`: the VIN, or for cars that don't
// report one over OBD (common before about 2005) a fingerprint made by
// scan.js. Scans saved before carKey existed use their VIN.
const fs = require('node:fs');
const path = require('node:path');
const { describe } = require('./codes');

const faultKey = (moduleName, f) => `${moduleName}|${f.hex}`;

// Saved scan files are named from their finish time (2026-10-30T17-52-42-446Z.json).
const SCAN_FILE = /^\d{4}-[\w-]+\.json$/;
const REPAIRS_FILE = 'repairs.json';
const CARS_FILE = 'cars.json';

// A listed module that hasn't answered in this many scans in a row is skipped
// until the next "search every address".
const SILENT_AFTER = 3;

const carOf = (report) => (report && (report.carKey || report.vin)) || null;

function allFaults(report) {
  const out = new Map();
  if (!report || !report.engine) return out;
  const e = report.engine;
  const engine = e.memory;
  for (const f of engine.faults) out.set(faultKey(engine.name, f), { module: engine.name, ...f });
  // Standard OBD codes count too (they are all a K-line car has), unless the
  // engine's own fault memory already lists the same code.
  const inMemory = (code) => engine.faults.some((f) => f.sae && f.sae.startsWith(code));
  for (const [list, pending] of [[e.stored || [], false], [e.permanent || [], false], [e.pending || [], true]]) {
    for (const g of list) {
      if (inMemory(g.code)) continue;
      const key = `OBD|${g.code}`;
      if (!out.has(key)) out.set(key, { module: engine.name, sae: g.code, number: null, pending, description: describe({ sae: g.code, number: null }) });
    }
  }
  for (const m of report.modules || []) {
    for (const f of m.faults) out.set(faultKey(m.name, f), { module: m.name, ...f });
  }
  return out;
}

function compareReports(prev, cur) {
  const a = allFaults(prev);
  const b = allFaults(cur);
  const label = (f) => `${f.number || f.sae}${f.pending ? ' (pending)' : ''} ${f.description || ''}`.trim();
  const added = [...b].filter(([k]) => !a.has(k)).map(([, f]) => ({ module: f.module, label: label(f) }));
  const gone = [...a].filter(([k]) => !b.has(k)).map(([, f]) => ({ module: f.module, label: label(f) }));
  const still = [...b].filter(([k]) => a.has(k)).map(([, f]) => ({ module: f.module, label: label(f) }));
  const misfires = (cur.engine.misfires || []).map((m) => {
    const before = ((prev.engine && prev.engine.misfires) || []).find((p) => p.cylinder === m.cylinder);
    return { cylinder: m.cylinder, before: before ? before.recent : null, now: m.recent };
  });
  return { previousAt: prev.finishedAt, added, gone, still, misfires };
}

// A short default name for a car: make and the end of its VIN, or the
// protocol for cars without a VIN.
function defaultCarName(r) {
  const make = r.make && r.make.name;
  if (r.vin && /^[A-Z0-9]{17}$/i.test(r.vin)) return `${make || 'Car'} …${r.vin.slice(-6)}`;
  const proto = r.protocol && r.protocol.name ? r.protocol.name.replace(/\s*\(.*\)$/, '') : null;
  return proto ? `Car without VIN (${proto})` : 'Unknown car';
}

class History {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  file(id) {
    if (!/^[\w-]+$/.test(id)) throw new Error('Bad history id');
    return path.join(this.dir, `${id}.json`);
  }

  ids() {
    return fs
      .readdirSync(this.dir)
      .filter((f) => SCAN_FILE.test(f))
      .sort()
      .reverse()
      .map((f) => f.slice(0, -5));
  }

  list() {
    const names = this.carNames();
    return this.ids()
      .map((id) => {
        try {
          const r = this.load(id);
          const car = carOf(r);
          return {
            id,
            at: r.finishedAt,
            vin: r.vin,
            car,
            carName: (car && names[car]) || defaultCarName(r),
            named: Boolean(car && names[car]),
            make: r.make ? r.make.name : null,
            protocol: r.protocol ? r.protocol.name : null,
            coverage: r.coverage || 'full',
            overall: r.advice ? r.advice.overall : null,
            faults: allFaults(r).size,
            voltage: r.voltage ?? null,
            engineRunning: Boolean(r.engine && r.engine.rpm > 0),
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  load(id) {
    return JSON.parse(fs.readFileSync(this.file(id), 'utf8'));
  }

  // Newest saved scan of this car. No car key, no match: a car that can't be
  // identified is never compared against some other car's scan.
  latest(car) {
    if (!car) return null;
    const entry = this.list().find((e) => e.car === car);
    return entry ? this.load(entry.id) : null;
  }

  // Protocol of the newest scan (any car): tried first on the next connect.
  lastProtocol() {
    for (const id of this.ids()) {
      try {
        const r = this.load(id);
        if (r.protocol && r.protocol.number) return r.protocol.number;
      } catch {
        // Skip unreadable files.
      }
    }
    return null;
  }

  // Full saved scans of one car, newest first, optionally only those before a time.
  reportsFor(car, before = null) {
    const out = [];
    if (!car) return out;
    for (const id of this.ids()) {
      try {
        const r = this.load(id);
        if (carOf(r) === car && (!before || r.finishedAt < before)) out.push(r);
      } catch {
        // Skip unreadable files.
      }
    }
    return out;
  }

  // What earlier scans learned about this car's modules (used by scan()).
  carMemory(car) {
    const reports = car ? this.reportsFor(car).filter((r) => (r.coverage || 'full') === 'full') : [];
    const searched = reports.find((r) => r.search);
    const found = searched
      ? searched.modules.filter((m) => m.found).map(({ name, tx, rx, uudt }) => ({ name, tx, rx, ...(uudt ? { uudt } : {}) }))
      : null;
    const recent = reports.slice(0, SILENT_AFTER);
    const silent = recent.length < SILENT_AFTER
      ? []
      : recent[0].modules
          .filter((m) => !m.found && recent.every((r) => r.modules.some((x) => x.tx === m.tx && !x.found && !x.responded)))
          .map((m) => m.tx);
    return { found, silent };
  }

  // ---- car names ("Dad's Boxster") ----

  carNames() {
    try {
      const all = JSON.parse(fs.readFileSync(path.join(this.dir, CARS_FILE), 'utf8'));
      return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
    } catch {
      return {};
    }
  }

  // Empty name removes it (back to the default name).
  nameCar(car, name) {
    if (typeof car !== 'string' || !/^[\w-]{3,40}$/.test(car)) throw new Error('Bad car id');
    const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const all = this.carNames();
    if (clean) all[car] = clean;
    else delete all[car];
    fs.writeFileSync(path.join(this.dir, CARS_FILE), JSON.stringify(all, null, 2));
    return all;
  }

  carName(report) {
    const car = carOf(report);
    return (car && this.carNames()[car]) || defaultCarName(report);
  }

  // ---- repairs ----

  // Repairs the user has marked ("new coils and plugs"), for the advice.
  readRepairs() {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, REPAIRS_FILE), 'utf8'));
    } catch {
      return [];
    }
  }

  // Repairs saved before car keys existed only have `vin`.
  repairs(car) {
    return this.readRepairs().filter((r) => (r.car || r.vin) === car);
  }

  addRepair(car, note, at = new Date().toISOString()) {
    const all = [...this.readRepairs(), { car, at, note }];
    fs.writeFileSync(path.join(this.dir, REPAIRS_FILE), JSON.stringify(all, null, 2));
    return all.filter((r) => (r.car || r.vin) === car);
  }

  // Context buildAdvice() uses: repairs and earlier misfire counts for this car.
  adviceContext(report) {
    const car = carOf(report);
    if (!car) return {};
    const at = report.finishedAt;
    return {
      repairs: this.repairs(car).filter((r) => !at || r.at <= at),
      previous: this.reportsFor(car, at).map((r) => ({ at: r.finishedAt, misfires: (r.engine && r.engine.misfires) || [] })),
    };
  }

  save(report) {
    const id = report.finishedAt.replace(/[:.]/g, '-');
    report.id = id;
    fs.writeFileSync(this.file(id), JSON.stringify(report, null, 2));
    return id;
  }

  remove(id) {
    fs.rmSync(this.file(id), { force: true });
  }
}

module.exports = { History, compareReports, allFaults, carOf, defaultCarName };
