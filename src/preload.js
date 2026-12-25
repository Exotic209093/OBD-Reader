const { contextBridge, ipcRenderer } = require('electron');

const subscribe = (channel) => (fn) => {
  const handler = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('obd', {
  listPorts: () => ipcRenderer.invoke('ports:list'),
  scan: (portPath, options) => ipcRenderer.invoke('scan:run', portPath, options),
  clear: (portPath, targets, options) => ipcRenderer.invoke('clear:run', portPath, targets, options),
  onProgress: subscribe('scan:progress'),
  onLog: subscribe('scan:log'),
  onAppError: subscribe('app:error'),

  // options.check: run a guided check (its id) instead of a plain live session.
  liveStart: (portPath, options) => ipcRenderer.invoke('live:start', portPath, options),
  liveStop: () => ipcRenderer.invoke('live:stop'),
  onLiveData: subscribe('live:data'),
  onLiveError: subscribe('live:error'),
  onLiveStopped: subscribe('live:stopped'),
  onLiveInfo: subscribe('live:info'),
  onLiveAlert: subscribe('live:alert'),

  // Guided checks: a live session that steps through a test.
  checks: () => ipcRenderer.invoke('checks:list'),
  checkSkip: () => ipcRenderer.invoke('check:skip'),
  onCheckState: subscribe('check:state'),

  // Recorded live sessions and checks ("Drives").
  recordings: () => ipcRenderer.invoke('recordings:list'),
  recording: (id) => ipcRenderer.invoke('recordings:load', id),
  removeRecording: (id) => ipcRenderer.invoke('recordings:remove', id),
  // The route of a drive, from a phone's GPS file. addGps opens the file picker.
  addGps: (id) => ipcRenderer.invoke('recordings:addGps', id),
  removeGps: (id) => ipcRenderer.invoke('recordings:removeGps', id),
  mapTile: (z, x, y) => ipcRenderer.invoke('map:tile', z, x, y),
  saveRecordingCsv: (id) => ipcRenderer.invoke('recordings:saveCsv', id),

  settings: () => ipcRenderer.invoke('settings:get'),
  setSetting: (key, value) => ipcRenderer.invoke('settings:set', key, value),

  // Coding (writes to the car). Progress arrives on the same channel as scans (onProgress).
  codingPlatforms: () => ipcRenderer.invoke('coding:platforms'),
  codingRead: (portPath) => ipcRenderer.invoke('coding:read', portPath),
  codingWrite: (portPath, changes) => ipcRenderer.invoke('coding:write', portPath, changes),
  codingBackups: (vin) => ipcRenderer.invoke('coding:backups', vin),
  codingRestore: (portPath, backupId) => ipcRenderer.invoke('coding:restore', portPath, backupId),

  // Developer tools (read-only). Progress arrives on onProgress.
  devEnabled: () => ipcRenderer.invoke('dev:enabled'),
  devAdapter: (portPath) => ipcRenderer.invoke('dev:adapter', portPath),
  devCheck: (portPath) => ipcRenderer.invoke('dev:check', portPath),
  devIdentify: (portPath, extraModules) => ipcRenderer.invoke('dev:identify', portPath, extraModules),
  devSweep: (portPath, range) => ipcRenderer.invoke('dev:sweep', portPath, range),
  devSnapshot: (portPath, options) => ipcRenderer.invoke('dev:snapshot', portPath, options),
  devDiff: (idA, idB) => ipcRenderer.invoke('dev:diff', idA, idB),
  devTemplate: (idA, idB, index, options) => ipcRenderer.invoke('dev:template', idA, idB, index, options),
  devList: () => ipcRenderer.invoke('dev:list'),
  devLoad: (id) => ipcRenderer.invoke('dev:load', id),
  devCancel: () => ipcRenderer.invoke('dev:cancel'),
  devCopy: (text) => ipcRenderer.invoke('dev:copy', text),

  faultTimeline: (car) => ipcRenderer.invoke('history:timeline', car),
  historyList: () => ipcRenderer.invoke('history:list'),
  historyLoad: (id) => ipcRenderer.invoke('history:load', id),
  lookupCode: (query) => ipcRenderer.invoke('codes:lookup', query),
  historyRemove: (id) => ipcRenderer.invoke('history:remove', id),
  nameCar: (car, name) => ipcRenderer.invoke('car:name', car, name),
  markRepaired: (id, note) => ipcRenderer.invoke('repair:mark', id, note),
  saveLiveCsv: (samples) => ipcRenderer.invoke('live:saveCsv', samples),

  copyReport: (report) => ipcRenderer.invoke('report:copy', report),
  saveReport: (report, format) => ipcRenderer.invoke('report:save', report, format),
});
