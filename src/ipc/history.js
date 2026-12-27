// Saved scans, car names, repairs and the fault code lookup.
const { buildAdvice } = require('../advice');
const { carOf } = require('../history');
const { lookup, codeFamily } = require('../codes');

function register(handle, ctx) {
  const { history, settings, withCarName } = ctx;

  // The user fixed something (e.g. new coils and plugs): note it for this car,
  // then redo the advice for the shown scan so it takes the repair into account.
  handle('repair:mark', (_e, id, note) => {
    const saved = history.load(String(id));
    const car = carOf(saved);
    if (!car) throw new Error('This scan can\'t be linked to a car, so the repair can\'t be saved.');
    history.addRepair(car, typeof note === 'string' ? note.slice(0, 200) : '');
    // adviceContext only counts repairs made before the scan; this one is newer.
    saved.advice = buildAdvice(saved, { ...history.adviceContext(saved), repairs: history.repairs(car), units: settings.get('units') });
    history.save(saved);
    return withCarName(saved);
  });

  // Give a car a name ("Dad's Boxster"); an empty name goes back to the default.
  handle('car:name', (_e, car, name) => {
    if (typeof name !== 'string' || name.length > 200) throw new Error('Invalid name.');
    history.nameCar(car, name);
    return history.carNames();
  });

  handle('history:timeline', (_e, car) => {
    if (typeof car !== 'string' || !/^[\w-]{3,40}$/.test(car)) throw new Error('Bad car id');
    return history.timeline(car);
  });
  handle('history:list', () => history.list());
  handle('history:load', (_e, id) => withCarName(history.load(id)));

  // Fault code lookup from the title bar: 'P0130', 'p0130', or a VAG number like '16684'.
  handle('codes:lookup', (_e, query) => {
    const q = String(query || '').trim().toUpperCase();
    const sae = /^[PCBU][0-3][0-9A-F]{3}$/.test(q) ? q : null;
    const number = /^\d{4,6}$/.test(q) ? q : null;
    if (!sae && !number) return { query: q, valid: false };
    const k = lookup({ sae, number });
    const fam = sae ? codeFamily(sae) : null;
    return {
      query: q,
      valid: true,
      found: Boolean(k),
      title: k ? k.title : null,
      severity: k ? k.severity || 'info' : null,
      what: k ? k.what || null : null,
      fixes: k ? k.fixes || [] : [],
      cost: k ? k.cost || null : null,
      sae: k && k.sae ? k.sae : sae,
      family: fam ? { system: fam.system, group: fam.group, generic: fam.generic } : null,
    };
  });
  handle('history:remove', (_e, id) => history.remove(id));
}

module.exports = { register };
