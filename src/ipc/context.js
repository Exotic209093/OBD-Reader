// What every handler in this folder shares: the stores, the one-job-at-a-time lock,
// the adapter and messages to the page. Electron itself is passed in, so tests can
// run the real handlers without it.
const { Elm } = require('../elm');
const { ReplayElm } = require('../replay');
const { defaultCarName, carOf } = require('../history');
const { buyingCheck, motOutlook } = require('../carCheck');
const { dataRows, obdCodes } = require('../engineData');

// deps: demo, dev, sendToUi, documents(), dialog, clipboard, powerSaveBlocker and the stores.
function createContext(deps) {
  const { history, settings } = deps;
  let busy = null; // 'scan' | 'live' | 'clear' | 'coding' | 'dev'

  // demo: ReplayElm options for a live session (a simulated engine and its clock).
  function adapterFor(portPath, log, delayMs = 0, demo = {}) {
    if (deps.demo && portPath === 'DEMO') return new ReplayElm(log, delayMs, undefined, demo);
    if (deps.demo && portPath === 'DEMO-KLINE') return ReplayElm.boxster(log, delayMs, demo);
    return new Elm(log);
  }

  function claim(kind) {
    if (busy) {
      throw new Error(
        busy === 'live'
          ? 'Stop the live session or guided check first.'
          : busy === 'coding'
            ? 'Car coding is already in progress. Wait for it to finish.'
            : busy === 'dev'
              ? 'A developer read is already running. Cancel it or wait for it to finish.'
              : 'A scan is already running.',
      );
    }
    busy = kind;
  }

  const release = () => {
    busy = null;
  };

  // What the page shows besides the saved report: the car's name (looked up
  // fresh, so a rename shows on old scans too) and the engine data rows.
  const withCarName = (report) => ({
    ...report,
    carName: history.carName(report),
    carNamed: Boolean(history.carNames()[carOf(report)]),
    view: {
      dataRows: dataRows(report.engine, settings.get('units')),
      obdCodes: obdCodes(report),
      buying: buyingCheck(report, { units: settings.get('units') }),
      mot: motOutlook(report),
    },
  });

  // A recording's car name, looked up fresh so a rename shows on old drives too.
  const withDriveName = (rec) => ({
    ...rec,
    carName: history.carNames()[rec.car] || defaultCarName({ vin: rec.vin, make: { name: rec.make }, protocol: { name: rec.protocol } }),
  });

  return {
    ...deps,
    win: null, // the window native dialogs belong to; main.js sets it
    get busy() {
      return busy;
    },
    adapterFor,
    claim,
    release,
    withCarName,
    withDriveName,
    stopLive: () => {}, // set by live.js
  };
}

module.exports = { createContext };
