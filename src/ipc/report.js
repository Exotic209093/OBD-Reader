// Copying and saving a report, and the app's settings.
const fs = require('node:fs');
const path = require('node:path');
const { reportText } = require('../reportText');

function register(handle, ctx) {
  const { settings, dialog, clipboard } = ctx;

  handle('settings:get', () => settings.all());
  handle('settings:set', (_e, key, value) => settings.set(key, value));

  handle('report:copy', (_e, report) => {
    clipboard.writeText(reportText(report, settings.get('units')));
  });

  handle('report:save', async (_e, report, format) => {
    const stamp = (report.finishedAt || new Date().toISOString()).slice(0, 16).replace(/[:T]/g, '-');
    const { canceled, filePath } = await dialog.showSaveDialog(ctx.win, {
      defaultPath: path.join(ctx.documents(), `car-scan-${stamp}.${format}`),
      filters: format === 'pdf' ? [{ name: 'PDF', extensions: ['pdf'] }] : [{ name: 'Text', extensions: ['txt'] }],
    });
    if (canceled || !filePath) return null;
    if (format === 'pdf') {
      const toggle = (on) => ctx.win.webContents.executeJavaScript(`document.body.classList.toggle('printing', ${on})`);
      await toggle(true);
      try {
        const pdf = await ctx.win.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { marginType: 'default' } });
        fs.writeFileSync(filePath, pdf);
      } finally {
        await toggle(false);
      }
    } else {
      fs.writeFileSync(filePath, reportText(report, settings.get('units')));
    }
    return filePath;
  });
}

module.exports = { register };
