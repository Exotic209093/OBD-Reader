// Buying check and MOT outlook: two readings of the shown scan, worked out in
// src/carCheck.js (report.view.buying and .mot). Loaded after renderer.js.

const BUYING_WORDS = { bad: 'Red flag', ask: 'Ask', unknown: 'Not read', ok: 'Good' };
const MOT_WORDS = { bad: 'Fail', ask: 'Check', unknown: 'Not read', ok: 'Good' };
const VERDICT_TONE = { bad: 'stop', ask: 'caution', ok: 'ok' };

const judgedList = (items, words) =>
  el('ul', { class: 'judged' }, items.map((i) => el('li', { class: i.status }, el('span', { class: 'mark' }, words[i.status]), el('div', {}, el('strong', {}, i.title), el('div', { class: 'sub' }, i.what)))));

function renderBuying(report) {
  const { buying, mot } = report.view || {};
  $('buying-part').hidden = !buying;
  $('no-report-buying').hidden = Boolean(buying);
  $('buying-copy').hidden = !buying || !buying.questions.length;
  if (!buying) return;
  // Misfire counters are only readable on CAN cars.
  $('buying-misfires').hidden = !(report.protocol && /CAN/.test(report.protocol.name));
  $('buying-verdict').textContent = buying.verdict;
  $('buying-verdict').className = `verdict ${VERDICT_TONE[buying.overall]}`;
  fill($('buying-items'), judgedList(buying.items, BUYING_WORDS));
  $('buying-ask').hidden = !buying.questions.length;
  fill($('buying-questions'), ...buying.questions.map((q) => el('li', {}, q)));
  $('mot-verdict').textContent = mot.verdict;
  $('mot-verdict').className = `verdict ${VERDICT_TONE[mot.overall]}`;
  fill($('mot-items'), judgedList(mot.items, MOT_WORDS));
}

$('buying-copy').addEventListener('click', async () => {
  const { questions } = currentReport.view.buying;
  await navigator.clipboard.writeText(questions.map((q) => `- ${q}`).join('\n'));
  setStatus('status', 'Questions copied. Paste them into a message to the seller.');
});
onReport.push(renderBuying);
