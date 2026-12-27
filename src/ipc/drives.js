// Recorded drives: list, open, delete, CSV, and the route from a phone's GPX file.
const fs = require('node:fs');
const path = require('node:path');

const MAX_GPX_BYTES = 60 * 1024 * 1024;

function register(handle, ctx) {
  const { recordings, mapTiles, dialog, withDriveName } = ctx;

  handle('recordings:list', () => recordings.list().map(withDriveName));
  handle('recordings:load', (_e, id) => withDriveName(recordings.load(id)));
  handle('recordings:addGps', async (_e, id) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(ctx.win, {
      title: 'Choose the GPX file from your phone',
      properties: ['openFile'],
      filters: [{ name: 'GPS track (GPX)', extensions: ['gpx'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (canceled || !filePaths.length) return null;
    if (fs.statSync(filePaths[0]).size > MAX_GPX_BYTES) throw new Error('That file is too big to be one drive.');
    recordings.addGps(id, fs.readFileSync(filePaths[0], 'utf8'));
    return withDriveName(recordings.load(id));
  });
  handle('recordings:removeGps', (_e, id) => {
    recordings.removeGps(id);
    return withDriveName(recordings.load(id));
  });
  // Street map pictures, only after the user presses "Show streets" (see mapTiles.js).
  handle('map:tile', (_e, z, x, y) => mapTiles.get(z, x, y));
  handle('recordings:remove', (_e, id) => recordings.remove(id));
  handle('recordings:saveCsv', async (_e, id) => {
    const csv = recordings.csv(id);
    const { canceled, filePath } = await dialog.showSaveDialog(ctx.win, {
      defaultPath: path.join(ctx.documents(), `drive-${id.slice(0, 16)}.csv`),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, csv);
    return filePath;
  });
}

module.exports = { register };
