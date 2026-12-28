// Sending a report now, or as a test to one address, and following that run in the history until it ends.
import { h, sleep } from './dom.js';
import { api } from './api.js';
import { state, isPro, freeTestValues } from './state.js';
import { openDialog, button, field, input, confirmDialog } from './ui.js';
import { addresses, looksLikeEmail, plural, list, mailError } from './format.js';

const TEST_KEY = 'reportshift.testTo';

function splitLabel(schedule) {
  return schedule.split?.variable || 'value';
}

const splitEntries = sc => sc.split.entries.filter(e => e.enabled !== false);

// The values of a split report that somebody gets.
function reachedValues(sc) {
  const main = addresses(sc.to);
  return splitEntries(sc).filter(e => addresses(e.to).length || (sc.split.fallback === 'main' && main.length));
}

// Who a real send reaches, in a few words, for the confirmation.
export function recipientsSummary(sc) {
  if (sc.split?.variable) return `one e-mail for each ${splitLabel(sc)} with recipients: ${reachedValues(sc).length} of ${plural(splitEntries(sc).length, 'value')}`;
  const to = [...addresses(sc.to), ...addresses(sc.cc)];
  return to.length > 3 ? `${to.slice(0, 2).join(', ')} and ${to.length - 2} more` : list(to);
}

export function confirmSendNow(sc) {
  return confirmDialog({
    title: `Send “${sc.name}” now?`,
    text: [`It goes out as on a scheduled run, to ${recipientsSummary(sc)}.`, 'The schedule itself does not change.'],
    confirm: 'Send now',
  });
}

// The address tests go to, remembered in this browser; the mail settings' test uses it too.
export function rememberedTestAddress() {
  return localStorage.getItem(TEST_KEY) || addresses(state.overview?.settings.defaults.alertsTo)[0] || '';
}

export function rememberTestAddress(address) {
  localStorage.setItem(TEST_KEY, address);
}

// Asks where a test goes. Resolves with the address, or null.
export function askTestAddress(sc) {
  const email = input({ type: 'email', value: rememberedTestAddress(), autocomplete: 'email', spellcheck: 'false', autofocus: true });
  const f = field({ label: 'Send the test to', control: email, help: 'Remembered in this browser for the next test.' });
  const formId = `test-form-${Date.now()}`;
  const cut = !isPro() && sc.split?.variable && reachedValues(sc).length > freeTestValues();
  const perValue = sc.split?.variable
    ? cut
      ? `On the free plan you get the e-mails of the first ${freeTestValues()} values of ${splitLabel(sc)} that have recipients, instead of them.`
      : `You get one e-mail for each ${splitLabel(sc)} that has recipients, instead of them.`
    : 'The report’s recipients get nothing.';
  const form = h('form', { id: formId, class: 'stack', novalidate: true },
    h('p', {}, `The test is the full report, sent only to this address with “[Test]” in the subject. ${perValue}`), f.el);
  const send = button('Send test', { kind: 'primary', type: 'submit', form: formId });
  const cancel = button('Cancel');
  const d = openDialog({ title: `Send a test of “${sc.name || 'this report'}”`, body: form, actions: [cancel, send], size: 'small' });
  cancel.addEventListener('click', () => d.close(null));
  form.addEventListener('submit', e => {
    e.preventDefault();
    const value = email.value.trim();
    if (!looksLikeEmail(value)) { f.setError('Enter one e-mail address, for example you@company.com.'); return f.focus(); }
    rememberTestAddress(value);
    d.close(value);
  });
  return d.closed.then(v => v || null);
}

// Shown under a send that is still going after a minute: retries are the usual reason, and they take minutes.
export const SLOW_SEND = [60, 'Taking longer than usual. When Grafana or the mail server does not answer, ReportShift waits and tries again before it gives up.'];

// Starts a run and polls the history until the run it started has ended. onProgress gets 'queued' while another
// job holds the queue, then 'running'.
export async function sendAndFollow(id, { testTo = null, signal, onProgress } = {}) {
  const path = `history?schedule=${encodeURIComponent(id)}`;
  const before = new Set((await api('GET', path, undefined, { signal })).map(e => e.id));
  await api('POST', `schedules/${encodeURIComponent(id)}/send`, testTo ? { testTo } : {}, { signal });
  const trigger = testTo ? 'test' : 'manual';
  for (;;) {
    await sleep(1500, signal);
    const run = (await api('GET', path, undefined, { signal })).find(e => !before.has(e.id) && e.trigger === trigger);
    if (run && run.status !== 'running') return run;
    onProgress?.(run ? 'running' : 'queued', run);
  }
}

// One sentence about how a run ended.
export function runOutcome(run) {
  const sent = run.deliveries.filter(d => d.status === 'sent');
  const mails = plural(sent.length, 'e-mail');
  if (run.status === 'ok') return run.trigger === 'test' ? `Test sent to ${sent[0]?.to?.[0] || 'you'}: ${mails}.` : `Sent: ${mails}.`;
  const reason = run.error ? mailError(run.error).text : '';
  if (run.status === 'partial') return `Partly sent: ${sent.length} of ${run.deliveries.length}. ${reason}`.trim();
  return `Not sent. ${reason || 'The run failed.'}`;
}
