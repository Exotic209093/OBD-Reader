// Electron main process: the window, the stores and start-up. What the page can ask for is in src/ipc/.
const path = require('node:path');
const { app, BrowserWindow, ipcMain, dialog, clipboard, powerSaveBlocker } = require('electron');
const { History } = require('./history');
const { Recordings } = require('./recordings');
const { MapTiles } = require('./mapTiles');
const { Settings } = require('./settings');
const { CodingStore } = require('./codingStore');
const { ExploreStore } = require('./exploreStore');
const { createContext } = require('./ipc/context');
const { registerAll } = require('./ipc');

// --demo replays recorded scans instead of using a real cable: the 2016 Audi
// S1 (CAN, every module) and a 2001 Porsche Boxster S (K-line, engine only).
const DEMO = process.argv.includes('--demo');
// --dev shows the Developer tab straight away (Ctrl+Shift+D toggles it either way).
const DEV = process.argv.includes('--dev');

let win;
let ctx; // shared by the handlers in src/ipc/, made once the app is ready

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 900,
    minWidth: 780,
    backgroundColor: '#161c23',
    title: 'OBD Reader',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  ctx.win = win;
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

const sendToUi = (channel, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

// Last-resort guard: show serial/IO errors in the app instead of a crash dialog.
process.on('uncaughtException', (err) => {
  console.error(err);
  sendToUi('app:error', err.message);
});

app.whenReady().then(() => {
  const data = (...parts) => path.join(app.getPath('userData'), ...parts);
  // Miles for the countries that drive in them; changed on the Live data view.
  const miles = /-(GB|US|LR|MM)$/i.test(app.getLocale()) || /^(GB|US)$/i.test(app.getLocaleCountryCode());
  ctx = createContext({
    demo: DEMO,
    dev: DEV,
    sendToUi,
    documents: () => app.getPath('documents'),
    dialog,
    clipboard,
    powerSaveBlocker,
    history: new History(data(DEMO ? 'history-demo' : 'history')),
    recordings: new Recordings(data(DEMO ? 'recordings-demo' : 'recordings')),
    mapTiles: new MapTiles(data('map-tiles')),
    settings: new Settings(data('settings.json'), { units: miles ? 'mph' : 'km' }),
    codingStore: new CodingStore(data(DEMO ? 'coding-demo' : 'coding')),
    exploreStore: new ExploreStore(data(DEMO ? 'coding-demo' : 'coding', 'dev')),
  });
  registerAll((channel, fn) => ipcMain.handle(channel, fn), ctx);
  createWindow();
});
app.on('window-all-closed', () => {
  if (ctx) ctx.stopLive();
  app.quit();
});
// Closing the window mid-drive still keeps the drive.
app.on('before-quit', () => {
  if (ctx && ctx.recordings.current) ctx.recordings.current.flush();
});
