// Dev helper: electron scripts/snapshot.js <outDir>
// Runs the app in demo mode and saves dash.png (S1), dash-boxster.png (K-line car), dash-narrow.png,
// faults*.png, tests.png, info.png, clear.png, lookup.png, live*.png, history.png, console.png,
// features*.png, dev-panel*.png (when src/explore.js exists) and report.pdf.
const fs = require('node:fs');
const path = require('node:path');
const { app, dialog } = require('electron');

// Software rendering: capturePage can fail with UnknownVizError when the GPU process is unavailable.
app.disableHardwareAcceleration();

// There is nobody to click the native "Write to car" confirm: answer yes (button 1).
dialog.showMessageBox = async () => ({ response: 1 });

const outDir = process.argv[process.argv.length - 1];
process.argv.push('--demo', '--dev');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('browser-window-created', (_e, win) => {
  // Report renderer errors (a missing helper, a bad id) instead of failing silently.
  win.webContents.on('console-message', (e, ...old) => {
    const level = e.level ?? old[0];
    const message = e.message ?? old[1];
    if (level === 'error' || level === 3) console.error(`renderer error: ${message}`);
  });
  win.webContents.once('did-finish-load', async () => {
    win.show();
    const js = (code) => win.webContents.executeJavaScript(code);
    // Waits until a scan has finished (the Scan button re-enables).
    const settle = async () => {
      for (let i = 0; i < 120 && (await js("document.getElementById('scan').disabled")); i++) await wait(250);
      await wait(900); // lamps settle left to right
    };
    const view = async (name) => {
      await js(`document.querySelector('[data-view=${name}]').click(); document.querySelector('main').scrollTop = 0`);
      await wait(300);
    };
    const pick = (port) => js(`document.getElementById('port').value = '${port}'`);
    const shot = async (name, maxHeight = 2400) => {
      // The main area scrolls inside the window: size the window to its content.
      const height = await js("(() => { const m = document.querySelector('main'); return m.getBoundingClientRect().top + m.scrollHeight; })()");
      win.setContentSize(1280, Math.round(Math.max(860, Math.min(height + 10, maxHeight))));
      await wait(400);
      fs.writeFileSync(path.join(outDir, name), (await win.webContents.capturePage()).toPNG());
    };
    try {
      await wait(500);
      // The K-line car first, so the S1 report stays on screen for the rest.
      await pick('DEMO-KLINE');
      await js("document.getElementById('scan').click()");
      await settle();
      await shot('dash-boxster.png');
      await view('faults');
      await shot('faults-boxster.png');
      await view('dash');
      win.setContentSize(800, 1500);
      await wait(400);
      fs.writeFileSync(path.join(outDir, 'dash-narrow.png'), (await win.webContents.capturePage()).toPNG());

      await pick('DEMO');
      await js("document.getElementById('scan').click()");
      await settle();
      await shot('dash.png');
      await view('faults');
      await shot('faults.png');
      await view('tests');
      await shot('tests.png');
      await view('info');
      await shot('info.png');
      await view('console');
      await shot('console.png');
      await view('dash');
      await js("document.getElementById('lookup').value = 'P0420'; document.getElementById('lookup-form').requestSubmit()");
      await wait(400);
      win.setContentSize(1280, 860);
      await wait(300);
      fs.writeFileSync(path.join(outDir, 'lookup.png'), (await win.webContents.capturePage()).toPNG());
      await js("document.getElementById('lookup-result').hidden = true");
      await view('faults');
      await js("document.getElementById('clear-open').click()");
      await wait(200);
      fs.writeFileSync(path.join(outDir, 'clear.png'), (await win.webContents.capturePage()).toPNG());
      await js("document.getElementById('clear-cancel').click()");

      await js("document.body.classList.add('printing')");
      fs.writeFileSync(path.join(outDir, 'report.pdf'), await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4' }));
      await shot('print.png');
      await js("document.body.classList.remove('printing')");

      await view('live');
      await js("document.getElementById('live-toggle').click()");
      await wait(6000);
      await shot('live.png');
      await view('dash');
      await wait(1500);
      await shot('dash-live.png');
      await js("document.getElementById('dash-live').click()");
      await wait(500);

      await pick('DEMO-KLINE');
      await view('live');
      await js("document.getElementById('live-toggle').click()");
      await wait(8000);
      await shot('live-boxster.png');
      await js("document.getElementById('live-toggle').click()");
      await wait(800);
      await pick('DEMO');

      await js("document.querySelector('[data-view=history]').click()");
      await wait(500);
      await shot('history.png');

      // Features tab: before reading, after a demo read, then one pending change under Review.
      await js("document.querySelector('[data-view=features]').click()");
      await wait(300);
      await shot('features-intro.png');
      await js("document.getElementById('coding-read').click()");
      await wait(3000);
      await shot('features.png');
      const toggled = await js("(() => { const c = document.querySelector('#coding-list input[type=checkbox]:not(:disabled)'); if (!c) return false; c.click(); return true; })()");
      if (toggled) {
        await js("document.getElementById('coding-review-btn').click()");
        await wait(300);
        await shot('features-review.png');
        // Write it (demo car): the native confirm is answered "yes" here, then show results and backups.
        await js("document.getElementById('coding-write').click()");
        await wait(3000);
        await shot('features-written.png');
        await js("document.getElementById('coding-backups-btn').click()");
        await wait(500);
        await shot('features-backups.png');
        win.setContentSize(780, 1400);
        await wait(400);
        fs.writeFileSync(path.join(outDir, 'features-narrow.png'), (await win.webContents.capturePage()).toPNG());
        win.setContentSize(1140, 860);
      } else {
        console.error('Features: no enabled switch found, skipped features-review.png');
      }

      // Developer panel (needs src/explore.js): adapter, first-car check, a sweep, then a find-a-setting diff.
      let hasExplore = true;
      try {
        require.resolve('../src/explore');
      } catch {
        hasExplore = false;
        console.error('Developer panel: src/explore.js missing, skipped dev-panel.png');
      }
      if (hasExplore) {
        const until = async (expr, timeout = 20000) => {
          const end = Date.now() + timeout;
          while (Date.now() < end) {
            if (await js(expr)) return true;
            await wait(150);
          }
          throw new Error(`timed out waiting for: ${expr}`);
        };
        const click = (id) => js(`document.getElementById('${id}').click()`);
        const idle = "!document.getElementById('dev-adapter-btn').disabled";
        win.setContentSize(1140, 860);
        await js("document.querySelector('[data-view=dev]').click()");
        await wait(300);
        await click('dev-adapter-btn');
        await until(`${idle} && document.querySelector('#dev-adapter-out .card')`);
        await click('dev-check-btn');
        await until(`${idle} && document.querySelector('#dev-check-out .dev-checks')`);
        await js("(() => { const set = (id, v) => { document.getElementById(id).value = v; }; set('dev-sweep-tx', '70E'); set('dev-sweep-rx', '778'); set('dev-sweep-from', '0000'); set('dev-sweep-to', '00FF'); })()");
        await click('dev-sweep-btn');
        await until(`${idle} && document.querySelector('#dev-sweep-out .dev-table, #dev-sweep-out .note')`, 60000);

        // Find a setting: snapshot A, change a setting through the Features tab, snapshot B, compare.
        await click('dev-snap-a');
        await until(`${idle} && document.getElementById('dev-snap-a-info').textContent`);
        await js("document.querySelector('[data-view=features]').click()");
        await js("document.getElementById('coding-read').click()");
        await wait(3000);
        const changed = await js("(() => { const c = document.querySelector('#coding-list input[type=checkbox]:not(:disabled)'); if (!c) return false; c.click(); document.getElementById('coding-write').click(); return true; })()");
        await wait(3000);
        if (!changed) console.error('Developer panel: no enabled coding switch, the diff will be empty');
        await js("document.querySelector('[data-view=dev]').click()");
        await click('dev-snap-b');
        await until(`${idle} && document.getElementById('dev-snap-b-info').textContent`);
        await click('dev-compare');
        await until("document.querySelector('#dev-diff-out .dev-table, #dev-diff-out .none')");
        await js("(() => { const b = [...document.querySelectorAll('#dev-diff-out button')][0]; if (b) b.click(); })()");
        await wait(200);
        await js("(() => { const i = document.querySelector('.dev-in-name'); if (i) { i.value = 'Coming home'; document.querySelector('.dev-detail .primary').click(); } })()");
        await wait(600);
        await click('dev-saved-refresh');
        await wait(400);
        await shot('dev-panel.png', 5000); // tall, so the saved-results section is in the shot
        win.setContentSize(780, 1400);
        await wait(400);
        fs.writeFileSync(path.join(outDir, 'dev-panel-narrow.png'), (await win.webContents.capturePage()).toPNG());
        await js("document.getElementById('dev-saved-out').scrollIntoView()");
        await wait(300);
        fs.writeFileSync(path.join(outDir, 'dev-panel-narrow-saved.png'), (await win.webContents.capturePage()).toPNG());
        win.setContentSize(1140, 860);
      }
    } catch (err) {
      console.error(err && err.stack || err);
    }
    app.quit();
  });
});

require('../src/main.js');
