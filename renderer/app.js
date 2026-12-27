// Starts the page. Loaded last: tabs, cable list, dashboard buttons, first drawing.

// ---------- wiring ----------

const STATUS_ID = { features: 'coding-status', dev: 'dev-status', live: 'live-status', checks: 'check-status', drives: 'drives-status' };
window.obd.onProgress((label) => setStatus(currentView === 'features' ? 'coding-status' : currentView === 'dev' ? 'dev-status' : 'status', `${label}…`));
window.obd.onLog(addLog);
for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => showView(t.dataset.view));
$('refresh').addEventListener('click', () => {
  portKey = '';
  loadPorts();
});
$('port').addEventListener('change', checkPortChoice);
window.obd.onAppError((msg) => setStatus(STATUS_ID[currentView] || 'status', msg, true));
// Notice the cable being plugged in or out.
setInterval(loadPorts, 3000);
$('dash-live').addEventListener('click', toggleLive);
$('dash-faults').addEventListener('click', () => showView('faults'));
$('dash-clear').addEventListener('click', () => {
  showView('faults');
  openClearPanel();
});
$('dash-freeze').addEventListener('click', () => {
  showView('faults');
  const ff = document.querySelector('.freeze');
  if (ff) ff.scrollIntoView({ block: 'start', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
});
$('dash-pdf').addEventListener('click', () => exportReport('pdf'));
buildLamps();
for (const l of LAMPS) setLamp(l.key, { state: 'unread', said: '' });
buildDials();
setDials('dash', {});
setDials('live', {});
renderTiles();
loadPorts();
window.obd.settings().then((s) => applyUnits(s.units));
