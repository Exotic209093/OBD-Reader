// Dev helper: electron scripts/snapshot.js <outDir> [part ...]  (npm run screens runs every part at once)
// Runs the app in demo mode and saves screenshots of every view, to look at after a UI change.
// Parts (all of them, one after the other, when none is named). Each run has its own temporary
// app data, so parts can run at the same time in separate processes:
//   scan    dash*.png, faults*.png, tests.png, info.png, console.png, lookup.png, clear.png,
//           buying*.png, history.png, timeline.png, print.png and report.pdf
//   live    live*.png, dash-live.png, drives*.png
//   checks, more-checks  checks*.png
//   map     route*.png (a drive with a made-up GPS track)
//   streets route-streets.png: only when named, because it loads the street map from the internet
//   coding  features*.png, dev-panel*.png
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { app, dialog } = require('electron');
const { demoGpx } = require('./demoGpx');

// Software rendering: capturePage can fail with UnknownVizError when the GPU process is unavailable.
app.disableHardwareAcceleration();

// There is nobody to click the native confirms (clear codes, write to car): answer yes (button 1).
dialog.showMessageBox = async () => ({ response: 1 });

const PARTS = ['scan', 'live', 'checks', 'more-checks', 'map', 'coding'];
const args = process.argv.slice(process.argv.findIndex((a) => /snapshot\.js$/.test(a)) + 1).filter((a) => !a.startsWith('--'));
const outDir = path.resolve(args[0]);
const chosen = args.slice(1).length ? args.slice(1) : PARTS;
fs.mkdirSync(outDir, { recursive: true });
process.argv.push('--demo', '--dev');

// Never the user's own (or demo) history: a throwaway folder per run.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'obd-snapshot-'));
app.setPath('userData', dataDir);
// Chromium keeps its cache files open until the very end, so a small process of its own
// deletes the folder once this one has gone. It tries again after any error, for 30 s:
// rmSync's own maxRetries only covers some of them.
app.on('quit', () => {
  const remove = `const fs = require('node:fs'); let n = 0;
    const go = () => { try { fs.rmSync(process.argv[1], { recursive: true, force: true }); } catch { if (++n < 120) setTimeout(go, 250); } };
    go();`;
  spawn(process.execPath, ['-e', remove, dataDir], {
    detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  }).unref();
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('browser-window-created', (_e, win) => {
  // Report renderer errors (a missing helper, a bad id) and fail the run.
  win.webContents.on('console-message', (e, ...old) => {
    const level = e.level ?? old[0];
    const message = e.message ?? old[1];
    if (level === 'error' || level === 3) {
      console.error(`renderer error: ${message}`);
      process.exitCode = 1;
    }
  });

  const js = (code) => win.webContents.executeJavaScript(code);
  const click = (selector) => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const until = async (expr, timeout = 30000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await js(expr)) return;
      await wait(100);
    }
    throw new Error(`timed out waiting for: ${expr}`);
  };
  const view = async (name) => {
    await js(`document.querySelector('[data-view=${name}]').click(); document.querySelector('main').scrollTop = 0`);
    await wait(300);
  };
  const pick = (port) => js(`document.getElementById('port').value = '${port}'`);
  const save = async (name) => fs.writeFileSync(path.join(outDir, name), (await win.webContents.capturePage()).toPNG());
  const shot = async (name, maxHeight = 2400) => {
    // The main area scrolls inside the window: size the window to its content.
    const height = await js("(() => { const m = document.querySelector('main'); return m.getBoundingClientRect().top + m.scrollHeight; })()");
    win.setContentSize(1280, Math.round(Math.max(860, Math.min(height + 10, maxHeight))));
    await wait(400);
    await save(name);
  };
  const sized = async (name, width, height) => {
    win.setContentSize(width, height);
    await wait(400);
    await save(name);
  };
  const scanCar = async (port) => {
    await pick(port);
    await click('#scan');
    await until("!document.getElementById('scan').disabled", 60000);
    await wait(900); // lamps settle left to right
  };
  const stopLive = async () => {
    await js('window.obd.liveStop()');
    await until("!document.getElementById('scan').disabled");
    await wait(200);
  };

  // Runs one guided check from its card to its result.
  const check = async (name, card, port, midway) => {
    await pick(port);
    await click(`#check-list .check-card:nth-child(${card}) .check-start`);
    await until("!document.getElementById('check-run').hidden");
    if (midway) {
      await wait(midway);
      await shot(`checks-${name}-running.png`);
    }
    await until("document.getElementById('check-run').hidden && !document.getElementById('check-result').hidden", 60000);
    await wait(300);
    await shot(`checks-${name}.png`);
  };

  // Records a demo drive, opens it and adds a made-up GPS track to it.
  const driveWithRoute = async () => {
    await pick('DEMO');
    await view('live');
    await click('#live-toggle');
    await wait(38000); // the hard pull, then some of the cruise
    await stopLive();
    const dir = path.join(dataDir, 'recordings-demo');
    const [file] = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort().reverse();
    const samples = fs.readFileSync(path.join(dir, file), 'utf8').trim().split('\n').slice(1).map((l) => JSON.parse(l));
    const gpx = path.join(dataDir, 'demo.gpx');
    fs.writeFileSync(gpx, demoGpx(samples, { ahead: 3000 }));
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [gpx] });
    await view('drives');
    await until("document.querySelector('#drive-list tbody tr button')");
    await click('#drive-list tbody tr button');
    await until("document.getElementById('drive-route')");
    await shot('route-none.png');
    await click('#drive-route button');
    await until("document.getElementById('route-top')");
  };

  const run = {
    async map() {
      await driveWithRoute();
      await wait(300);
      await shot('route-speed.png');
      await js("(() => { const s = document.getElementById('route-colour'); s.value = 'boost'; s.dispatchEvent(new Event('change')); })()");
      await click('#route-top');
      await wait(300);
      await shot('route-boost.png');
      await sized('route-narrow.png', 780, 1500);
    },

    async streets() {
      await driveWithRoute();
      await click('#route-streets');
      await wait(6000);
      await shot('route-streets.png');
    },

    async scan() {
      // The K-line car first, so the S1 report stays on screen for the rest.
      await scanCar('DEMO-KLINE');
      await shot('dash-boxster.png');
      await view('faults');
      await shot('faults-boxster.png');
      await view('buying');
      await shot('buying-boxster.png');
      await view('dash');
      await sized('dash-narrow.png', 780, 1500);

      await scanCar('DEMO');
      await shot('dash.png');
      for (const name of ['faults', 'tests', 'info', 'buying', 'console']) {
        await view(name);
        await shot(`${name}.png`);
      }
      await view('buying');
      await sized('buying-narrow.png', 780, 1200);
      await view('dash');
      await js("document.getElementById('lookup').value = 'P0420'; document.getElementById('lookup-form').requestSubmit()");
      await sized('lookup.png', 1280, 860);
      await js("document.getElementById('lookup-result').hidden = true");
      await view('faults');
      await click('#clear-open');
      await wait(200);
      await save('clear.png');

      await js("document.body.classList.add('printing')");
      fs.writeFileSync(path.join(outDir, 'report.pdf'), await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4' }));
      await shot('print.png');
      await js("document.body.classList.remove('printing')");

      // Clear (the demo car's faults come straight back), so the timeline has a cleared scan.
      await click('#clear-run');
      await until("!document.getElementById('scan').disabled", 60000);
      await wait(1100); // demo scans are instant: give each its own second in the timeline
      await scanCar('DEMO');
      await view('history');
      await until("document.querySelector('.timeline-box')");
      await shot('history.png');
      await js("(() => { const d = document.querySelector('.timeline-box'); d.open = true; })()");
      await until("document.querySelector('.timeline')");
      await shot('timeline.png');
    },

    async live() {
      await pick('DEMO-KLINE');
      await view('live');
      await click('#live-toggle');
      await wait(7000);
      await shot('live-boxster.png');
      await stopLive();

      await pick('DEMO');
      await click('#live-toggle');
      await wait(17000); // long enough for the demo drive's hard pull
      await shot('live.png');
      await view('dash');
      await wait(5000);
      await shot('dash-live.png');
      await stopLive();

      await view('drives');
      await until("document.querySelectorAll('#drive-list tbody tr').length === 2");
      await shot('drives.png');
      await click('#drive-list tbody tr button');
      await until("document.getElementById('drive-time')");
      await js("(() => { const s = document.getElementById('drive-time'); s.value = Math.round(s.max * 0.7); s.dispatchEvent(new Event('input')); })()");
      await wait(200);
      await shot('drives-open.png');
      await sized('drives-narrow.png', 780, 1200);
    },

    async checks() {
      await pick('DEMO');
      await view('checks');
      await until("document.querySelector('.check-card')");
      await shot('checks.png');
      await check('battery', 1, 'DEMO', 5500);
      await sized('checks-narrow.png', 780, 1200);
    },

    async 'more-checks'() {
      await view('checks');
      await until("document.querySelector('.check-card')");
      await check('mixture', 3, 'DEMO-KLINE');
      await check('acceleration', 6, 'DEMO');
    },

    async coding() {
      // Features tab: before reading, after a demo read, then one pending change under Review.
      await pick('DEMO');
      await view('features');
      await shot('features-intro.png');
      await click('#coding-read');
      await until("document.querySelector('#coding-list input[type=checkbox]') && !document.getElementById('coding-read').disabled");
      await shot('features.png');
      const toggle = "(() => { const c = document.querySelector('#coding-list input[type=checkbox]:not(:disabled)'); if (!c) return false; c.click(); return true; })()";
      if (!(await js(toggle))) throw new Error('Features: no enabled switch found');
      await click('#coding-review-btn');
      await wait(300);
      await shot('features-review.png');
      const written = "!document.getElementById('coding-results').hidden && !document.getElementById('coding-read').disabled";
      await click('#coding-write');
      await until(written);
      await wait(300);
      await shot('features-written.png');
      await click('#coding-backups-btn');
      await wait(500);
      await shot('features-backups.png');
      await sized('features-narrow.png', 780, 1400);

      // Developer panel: adapter, first-car check, a sweep, then a find-a-setting diff.
      const idle = "!document.getElementById('dev-adapter-btn').disabled";
      win.setContentSize(1140, 860);
      await view('dev');
      await click('#dev-adapter-btn');
      await until(`${idle} && document.querySelector('#dev-adapter-out .card')`);
      await click('#dev-check-btn');
      await until(`${idle} && document.querySelector('#dev-check-out .dev-checks')`);
      await js("(() => { const set = (id, v) => { document.getElementById(id).value = v; }; set('dev-sweep-tx', '70E'); set('dev-sweep-rx', '778'); set('dev-sweep-from', '0000'); set('dev-sweep-to', '00FF'); })()");
      await click('#dev-sweep-btn');
      await until(`${idle} && document.querySelector('#dev-sweep-out .dev-table, #dev-sweep-out .note')`, 60000);

      // Find a setting: snapshot A, change a setting through the Features tab, snapshot B, compare.
      await click('#dev-snap-a');
      await until(`${idle} && document.getElementById('dev-snap-a-info').textContent`);
      await view('features');
      await click('#coding-read');
      await wait(300);
      await until("!document.getElementById('coding-read').disabled");
      if (!(await js(toggle))) console.error('Developer panel: no enabled coding switch, the diff will be empty');
      await click('#coding-write');
      await wait(300);
      await until("!document.getElementById('coding-read').disabled");
      await view('dev');
      await click('#dev-snap-b');
      await until(`${idle} && document.getElementById('dev-snap-b-info').textContent`);
      await click('#dev-compare');
      await until("document.querySelector('#dev-diff-out .dev-table, #dev-diff-out .none')");
      await js("(() => { const b = [...document.querySelectorAll('#dev-diff-out button')][0]; if (b) b.click(); })()");
      await wait(200);
      await js("(() => { const i = document.querySelector('.dev-in-name'); if (i) { i.value = 'Coming home'; document.querySelector('.dev-detail .primary').click(); } })()");
      await wait(600);
      await click('#dev-saved-refresh');
      await wait(400);
      await shot('dev-panel.png', 5000); // tall, so the saved-results section is in the shot
      await sized('dev-panel-narrow.png', 780, 1400);
      await js("document.getElementById('dev-saved-out').scrollIntoView()");
      await wait(300);
      await save('dev-panel-narrow-saved.png');
    },
  };

  win.webContents.once('did-finish-load', async () => {
    win.show();
    await wait(500);
    for (const part of chosen) {
      try {
        if (!run[part]) throw new Error(`unknown part (use ${PARTS.join(', ')})`);
        await run[part]();
      } catch (err) {
        process.exitCode = 1;
        console.error(`${part}: ${(err && err.stack) || err}`);
      }
    }
    app.quit();
  });
});

require('../src/main.js');
