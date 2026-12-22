// Guided checks: pick a test, follow the steps, read the result. The logic is
// in src/checks.js; this only shows the state the main process sends. Loaded
// after renderer.js and drives.js (resultBlock).

const checksUi = { list: [], running: null, last: null };

const STEP_WORDS = { todo: 'to do', now: 'now', done: 'done', skipped: 'skipped', late: 'took too long' };

async function renderCheckList() {
  if (!checksUi.list.length) checksUi.list = await window.obd.checks();
  // Results of the car at hand. Before any car is known, the latest of any car, named.
  const done = (await window.obd.recordings()).filter((r) => r.kind === 'check' && r.result && (!knownCar || r.car === knownCar));
  fill($('check-list'),
    ...checksUi.list.map((c) => {
      const last = done.find((r) => r.check === c.id);
      const start = el('button', { class: 'small check-start', 'aria-label': `Start: ${c.title}` }, 'Start');
      start.disabled = liveState.running;
      start.addEventListener('click', () => startCheck(c));
      const seen = last ? el('button', { class: 'link' }, `Last time: ${last.result.title}`) : null;
      if (seen) seen.addEventListener('click', () => openDrive(last.id));
      return el(
        'section',
        { class: 'panel check-card' },
        el('h3', {}, c.title),
        el('p', {}, c.finds),
        el('p', { class: 'sub' }, `${c.where}. About ${plural(c.minutes, 'minute')}.`),
        seen ? el('p', { class: 'sub' }, seen, `, ${new Date(last.startedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}${knownCar ? '' : `, ${last.carName}`}`) : null,
        el('div', { class: 'actions' }, start),
      );
    }),
  );
}

async function startCheck(c) {
  $('check-result').hidden = true;
  checksUi.last = null;
  checksUi.running = c;
  setStatus('check-status', 'Connecting…');
  for (const b of document.querySelectorAll('.check-start')) b.disabled = true;
  if (await startLive(c.id)) {
    const demo = $('port').value.startsWith('DEMO');
    setStatus('check-status', demo ? 'Demo car: it follows the steps by itself, faster than real life.' : 'Connected. Follow the step below.');
  } else {
    checksUi.running = null;
    renderCheckList();
  }
}

function onCheckState(s) {
  checksUi.last = s;
  if (s.done) return; // shown when the session has closed
  $('check-run').hidden = false;
  $('check-list').hidden = true;
  $('check-title').textContent = s.title;
  $('check-skip').hidden = !s.canSkip;
  fill($('check-steps'), ...s.steps.map((x) => el('li', { class: x.status, ...(x.status === 'now' ? { 'aria-current': 'step' } : {}) }, x.title, el('span', { class: 'state' }, STEP_WORDS[x.status]))));
  // Only touch the text when it changes, so screen readers aren't flooded.
  if ($('check-how').textContent !== s.how) $('check-how').textContent = s.how;
  $('check-hint').textContent = s.hint;
  const pct = Math.round(s.progress * 100);
  $('check-bar').firstElementChild.style.width = `${pct}%`;
  $('check-bar').setAttribute('aria-valuenow', String(pct));
  fill($('check-readings'), ...s.readings.map((r) => el('div', {}, el('dt', {}, r.label), el('dd', {}, r.text))));
}

function onCheckStopped({ recording, check }) {
  if (!check) return;
  $('check-run').hidden = true;
  $('check-list').hidden = false;
  const s = checksUi.last;
  if (s && s.done && s.result) {
    const again = el('button', { class: 'small' }, 'Run it again');
    const c = checksUi.list.find((x) => x.id === check);
    again.addEventListener('click', () => startCheck(c));
    const open = recording ? el('button', { class: 'small' }, 'See the recording') : null;
    if (open) open.addEventListener('click', () => openDrive(recording.id));
    fill($('check-result'), el('header', { class: 'panel-head' }, el('h2', {}, s.title), el('div', { class: 'actions' }, open, again)), resultBlock(s.result));
    $('check-result').hidden = false;
    setStatus('check-status', recording ? 'Finished and saved to Drives.' : 'Finished.');
    document.querySelector('main').scrollTop = 0;
  } else if (!$('check-status').classList.contains('error')) setStatus('check-status', 'Stopped before the end, so there is no result.');
  checksUi.running = null;
  renderCheckList();
}

window.obd.onCheckState(onCheckState);
window.obd.onLiveStopped(onCheckStopped);
$('check-skip').addEventListener('click', () => window.obd.checkSkip());
$('check-stop').addEventListener('click', () => window.obd.liveStop());
onView.checks = renderCheckList;
