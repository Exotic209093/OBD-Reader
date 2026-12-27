// Scanning and clearing fault codes. Clearing always asks in a native dialog first
// and is always followed by a rescan.
const { Elm } = require('../elm');
const { scan } = require('../scan');
const { clearFaults } = require('../clear');
const { buildAdvice } = require('../advice');
const { compareReports, carOf } = require('../history');

const DEMO_PORTS = [
  { path: 'DEMO', label: 'Demo: 2016 Audi S1 (CAN)', likelyAdapter: true },
  { path: 'DEMO-KLINE', label: 'Demo: 2001 Porsche Boxster S (K-line)', likelyAdapter: true },
];

function register(handle, ctx) {
  const { history, settings, dialog, sendToUi, adapterFor, claim, release, withCarName } = ctx;

  handle('ports:list', async () => (ctx.demo ? DEMO_PORTS : Elm.listPorts()));

  async function scanAndSave(elm, options, extra = {}) {
    const memory = (car) => history.carMemory(car);
    const report = await scan(elm, (label) => sendToUi('scan:progress', label), { ...options, memory, hint: history.lastProtocol() });
    if (report.error) return report;
    Object.assign(report, extra);
    report.advice = buildAdvice(report, { ...history.adviceContext(report), units: settings.get('units') });
    const prev = history.latest(carOf(report));
    if (prev) report.comparison = compareReports(prev, report);
    history.save(report);
    return withCarName(report);
  }

  handle('scan:run', async (_e, portPath, options = {}) => {
    claim('scan');
    const elm = adapterFor(portPath, (line) => sendToUi('scan:log', line));
    try {
      await elm.open(portPath);
      return await scanAndSave(elm, { search: options.search === true });
    } finally {
      await elm.close();
      release();
    }
  });

  // Clear the chosen codes, after a native confirmation the page can't skip,
  // then rescan so the report shows what actually went.
  handle('clear:run', async (_e, portPath, targets, options = {}) => {
    const names = [...(targets.engine ? ['Engine (codes, misfire counters, freeze frame)'] : []), ...(targets.modules || []).map((m) => m.name)];
    if (!names.length) return null;
    const { response } = await dialog.showMessageBox(ctx.win, {
      type: 'warning',
      title: 'Clear all fault codes',
      message: `Clear all fault codes (${names.length} module${names.length > 1 ? 's' : ''})?`,
      detail: `${names.join('\n')}\n\nClearing doesn't fix anything: a real fault comes straight back. It also resets the engine's emissions self-tests, which take some days of driving to finish again. Engine off, ignition on.`,
      buttons: ['Cancel', 'Clear codes'],
      defaultId: 0,
      cancelId: 0,
    });
    if (response !== 1) return null;
    claim('clear');
    const elm = adapterFor(portPath, (line) => sendToUi('scan:log', line));
    try {
      await elm.open(portPath);
      const cleared = await clearFaults(elm, targets, (label) => sendToUi('scan:progress', label), { hint: history.lastProtocol() });
      return await scanAndSave(elm, { search: options.search === true }, { cleared });
    } finally {
      await elm.close();
      release();
    }
  });
}

module.exports = { register };
