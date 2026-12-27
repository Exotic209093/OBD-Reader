// Live data and guided checks. Every live session is recorded (see recordings.js).
const fs = require('node:fs');
const path = require('node:path');
const { LiveSession, samplesToCsv } = require('../live');
const { Watcher } = require('../drive');
const { CheckRun, checkById, checkList } = require('../checks');
const { SCENARIOS, speedUp, fastClock } = require('../demoEngine');
const { checkPort } = require('./validate');

const CHECK_GIVE_UP_MS = 60000;

function register(handle, ctx) {
  const { history, recordings, settings, dialog, powerSaveBlocker, sendToUi, adapterFor, claim, release, withDriveName } = ctx;

  let live = null;
  let check = null; // the CheckRun of the running live session, if it is one

  handle('checks:list', () => checkList());

  // Every live session is recorded (see recordings.js). With options.check it
  // runs that guided check: the check picks what is polled and ends the session.
  handle('live:start', async (_e, portPath, options = {}) => {
    checkPort(portPath);
    const def = options && options.check !== undefined ? checkById(options.check) : null;
    if (options && options.check !== undefined && !def) throw new Error('Unknown check.');
    claim('live');
    const clock = ctx.demo ? fastClock(speedUp(def ? def.id : 'drive')) : Date.now;
    const elm = adapterFor(portPath, () => {}, 40, { live: true, engine: SCENARIOS[def ? def.id : 'drive'], clock });
    try {
      await elm.open(portPath);
    } catch (err) {
      release();
      throw err;
    }
    const units = settings.get('units');
    const watcher = new Watcher();
    let recording = null;
    // A full disk must not end the session: say so once and carry on without.
    const record = (sample) => {
      if (!recording) return;
      try {
        recording.push(sample);
      } catch (err) {
        recording = null;
        sendToUi('live:alert', { key: 'recording', t: sample.t, severity: 'caution', title: 'Recording stopped', what: `This drive can't be saved any further: ${err.message}` });
      }
    };
    // The screen going dark mid-drive helps nobody.
    const awake = powerSaveBlocker.start('prevent-display-sleep');
    const showCheck = () => {
      if (!check) return;
      sendToUi('check:state', check.state());
      if (check.done && live) live.stop();
    };

    live = new LiveSession(
      elm,
      (sample) => {
        record(sample);
        sendToUi('live:data', sample);
        for (const event of watcher.push(sample)) sendToUi('live:alert', event);
        if (check && !check.done) {
          check.push(sample);
          showCheck();
        }
      },
      // Checks ask for the ignition to be switched off and on, so they wait longer.
      { hint: history.lastProtocol(), clock, ...(def ? { plan: def.plan, giveUpMs: CHECK_GIVE_UP_MS } : {}) },
    );
    live.onInfo = (info) => {
      recording = recordings.start({
        kind: def ? 'check' : 'drive',
        ...(def ? { check: def.id, title: def.title } : {}),
        car: info.carKey,
        vin: info.vin,
        make: info.make,
        protocol: info.name,
        ignition: info.ignition,
        o2Layout: info.o2Layout,
        ...(info.logging ? { logging: info.logging } : {}),
      });
      if (def) check = new CheckRun(def.id, info, { units });
      sendToUi('live:info', { ...info, adapter: portPath, carName: withDriveName({ car: info.carKey, vin: info.vin, make: info.make, protocol: info.name }).carName });
      showCheck();
    };
    live
      .start()
      .catch((err) => sendToUi('live:error', err.message))
      .finally(async () => {
        await elm.close();
        powerSaveBlocker.stop(awake);
        const result = check && check.result && !check.result.blocked ? check.result : null;
        let saved = null;
        try {
          // A check that was stopped half way has nothing to say, so isn't kept.
          if (recording) saved = recording.finish(result ? { result } : {}, { discard: Boolean(def) && !result });
        } catch (err) {
          sendToUi('live:error', `The recording couldn't be saved: ${err.message}`);
        }
        live = null;
        check = null;
        release();
        sendToUi('live:stopped', { recording: saved ? withDriveName(saved) : null, check: def ? def.id : null });
      });
  });

  handle('check:skip', () => {
    if (!check || check.done) return;
    check.skip();
    sendToUi('check:state', check.state());
    if (check.done && live) live.stop();
  });

  handle('live:stop', () => {
    if (live) live.stop();
  });

  handle('live:saveCsv', async (_e, samples) => {
    if (!Array.isArray(samples) || !samples.length) return null;
    const stamp = new Date(samples[0].t).toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const { canceled, filePath } = await dialog.showSaveDialog(ctx.win, {
      defaultPath: path.join(ctx.documents(), `live-data-${stamp}.csv`),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, samplesToCsv(samples));
    return filePath;
  });

  // For closing the window mid-session.
  ctx.stopLive = () => {
    if (live) live.stop();
  };
}

module.exports = { register };
