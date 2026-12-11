// Dev helper: electron scripts/snapshot.js <outDir>
// Runs the app in demo mode and saves dash.png (S1), dash-boxster.png (K-line car), dash-narrow.png,
// faults*.png, tests.png, info.png, clear.png, lookup.png, live*.png, history.png, console.png,
// features*.png and report.pdf.
const fs = require('node:fs');
const path = require('node:path');
const { app, dialog } = require('electron');

// Software rendering: capturePage can fail with UnknownVizError when the GPU process is unavailable.
app.disableHardwareAcceleration();

// There is nobody to click the native "Write to car" confirm: answer yes (button 1).
dialog.showMessageBox = async () => ({ response: 1 });

const outDir = process.argv[process.argv.length - 1];
process.argv.push('--demo');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('browser-window-created', (_e, win) => {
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
    const shot = async (name) => {
      // The main area scrolls inside the window: size the window to its content.
      const height = await js("(() => { const m = document.querySelector('main'); return m.getBoundingClientRect().top + m.scrollHeight; })()");
      win.setContentSize(1280, Math.round(Math.max(860, Math.min(height + 10, 2400))));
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
    } catch (err) {
      console.error(err && err.stack || err);
    }
    app.quit();
  });
});

require('../src/main.js');
