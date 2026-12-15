// The History page: every run newest first, filtered by report, result and how it started. A run opens to show
// each e-mail it sent: the value, the recipients, the files and what went wrong.
import { h, icon, sleep, isAbort, put } from './dom.js';
import { api } from './api.js';
import { state, loadOverview, proOffer } from './state.js';
import { dateTime, zoneCity, duration, size, mailError, RUN_STATUS, DELIVERY_STATUS, TRIGGERS } from './format.js';
import { select, button, once, statusText, notice, announce, progress, pageHeader } from './ui.js';
import { askTestAddress, confirmSendNow, sendAndFollow, runOutcome, SLOW_SEND } from './sending.js';

const RESULTS = [['', 'All results'], ['ok', 'Sent'], ['partial', 'Partly sent'], ['failed', 'Failed'], ['blocked', 'Not sent (plan)'], ['missed', 'Missed'], ['running', 'Running']];
const RUNS = [['', 'All runs'], ['schedule', 'On schedule'], ['manual', 'Sent now'], ['test', 'Tests']];

export async function renderHistory(main, ctx, query) {
  const ov = await loadOverview({ signal: ctx.signal });
  const tz = ov.settings.defaults.tz;
  const filter = { report: query.get('report') || '', result: query.get('result') || '', run: query.get('run') || '' };
  const open = new Set();
  let runs = [];
  const listBox = h('div', { 'aria-live': 'polite', 'aria-busy': 'true' });

  const reportSelect = select([['', 'All reports'], ...ov.schedules.map(s => [s.id, s.name])], filter.report, { id: 'filter-report' });
  if (filter.report && !ov.schedules.some(s => s.id === filter.report)) reportSelect.append(h('option', { value: filter.report }, 'A deleted report'));
  reportSelect.value = filter.report;
  const resultSelect = select(RESULTS, filter.result, { id: 'filter-result' });
  const runSelect = select(RUNS, filter.run, { id: 'filter-run' });
  const filters = h('div', { class: 'filters-bar', role: 'search', 'aria-label': 'Filter runs' },
    h('div', { class: 'field' }, h('label', { class: 'label', for: 'filter-report' }, 'Report'), reportSelect),
    h('div', { class: 'field' }, h('label', { class: 'label', for: 'filter-result' }, 'Result'), resultSelect),
    h('div', { class: 'field' }, h('label', { class: 'label', for: 'filter-run' }, 'Run'), runSelect));

  // Filters live in the address, so a link such as "History" on a report row opens the right view.
  function onFilter() {
    const reportChanged = filter.report !== reportSelect.value;
    Object.assign(filter, { report: reportSelect.value, result: resultSelect.value, run: runSelect.value });
    const qs = new URLSearchParams(Object.entries(filter).filter(([, v]) => v)).toString();
    history.replaceState(null, '', `#/history${qs ? `?${qs}` : ''}`);
    if (reportChanged) load(); else paint();
  }
  for (const s of [reportSelect, resultSelect, runSelect]) s.addEventListener('change', onFilter);

  async function load() {
    listBox.setAttribute('aria-busy', 'true');
    try {
      runs = await api('GET', `history${filter.report ? `?schedule=${encodeURIComponent(filter.report)}` : ''}`, undefined, { signal: ctx.signal });
    } catch (e) {
      if (isAbort(e)) return;
      put(listBox, notice('error', h('p', {}, e.message)));
      return;
    } finally {
      listBox.setAttribute('aria-busy', 'false');
    }
    paint();
  }

  function paint() {
    const shown = runs.filter(r => (!filter.result || r.status === filter.result) && (!filter.run || r.trigger === filter.run));
    if (!shown.length) {
      put(listBox, h('div', { class: 'panel empty' }, h('p', {}, runs.length
        ? 'No runs match these filters.'
        : 'No runs yet. A run appears here when a report is sent on schedule, sent now or sent as a test.')));
      return;
    }
    put(listBox, h('div', { class: 'panel table-wrap' }, h('table', { class: 'table history-table' },
      h('caption', { class: 'sr-only' }, `Runs, newest first. Times in ${tz}.`),
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col', class: 'col-toggle' }, h('span', { class: 'sr-only' }, 'Details')),
        h('th', { scope: 'col' }, 'Started'), h('th', { scope: 'col' }, 'Report'), h('th', { scope: 'col' }, 'Run'), h('th', { scope: 'col' }, 'Result'))),
      shown.map(runRows))));
  }

  function runRows(run) {
    const [label, kind] = RUN_STATUS[run.status] || [run.status, 'neutral'];
    const detailsId = `run-${run.id}`;
    const isOpen = open.has(run.id);
    const toggle = h('button', { type: 'button', class: 'btn-icon disclosure', 'aria-expanded': String(isOpen), 'aria-controls': detailsId, 'aria-label': `Details of the run of “${run.name}” started ${dateTime(run.startedAt, tz)}` }, icon('chevron-right'));
    toggle.addEventListener('click', () => {
      if (open.has(run.id)) open.delete(run.id); else open.add(run.id);
      paint();
      listBox.querySelector(`[aria-controls="${CSS.escape(detailsId)}"]`)?.focus();
    });
    const sent = run.deliveries.filter(d => d.status === 'sent').length;
    const counts = run.deliveries.length > 1 ? `${sent} of ${run.deliveries.length} sent` : '';
    const took = run.finishedAt ? duration(run.finishedAt - run.startedAt) : '';
    const testTo = run.trigger === 'test' ? run.deliveries[0]?.to?.[0] : null;
    const exists = state.overview.schedules.some(s => s.id === run.scheduleId);
    const summaryRow = h('tr', { class: ['run-row', isOpen && 'is-open'] },
      h('td', { class: 'col-toggle' }, toggle),
      h('td', { class: 'nowrap num' }, dateTime(run.startedAt, tz)),
      h('td', {}, exists ? h('a', { href: `#/reports/${encodeURIComponent(run.scheduleId)}` }, run.name) : h('span', {}, run.name, h('span', { class: 'muted' }, ' (deleted)'))),
      h('td', {}, TRIGGERS[run.trigger] || run.trigger, testTo ? h('div', { class: 'muted' }, testTo) : null),
      h('td', {}, statusText(label, kind), h('div', { class: 'muted' }, [counts, took].filter(Boolean).join(' · ') || null)));
    if (!isOpen) return [summaryRow];
    return [summaryRow, h('tr', { class: 'details-row', id: detailsId }, h('td', { colspan: '5' }, details(run, exists, testTo)))];
  }

  function details(run, exists, testTo) {
    const parts = [];
    // A delivery's own error is shown on its line; the run's error only when it is about the run as a whole.
    if (run.error && run.status !== 'partial' && !run.deliveries.some(d => d.error === run.error)) {
      const err = mailError(run.error);
      parts.push(notice(run.status === 'failed' ? 'error' : 'info', h('p', {}, err.text, run.status === 'blocked' ? [' ', proOffer()] : null)));
    }
    if (run.deliveries.length) {
      const hasValues = run.deliveries.some(d => d.value != null);
      parts.push(h('table', { class: 'table deliveries' },
        h('caption', { class: 'sr-only' }, 'E-mails of this run'),
        h('thead', {}, h('tr', {}, hasValues ? h('th', { scope: 'col' }, 'Value') : null, h('th', { scope: 'col' }, 'Sent to'), h('th', { scope: 'col' }, 'Files'), h('th', { scope: 'col' }, 'Result'))),
        h('tbody', {}, run.deliveries.map(d => {
          // While the run goes on, the one delivery still pending is the one being prepared or sent.
          const [label, kind] = d.status === 'pending' && run.status === 'running' ? ['Sending', 'running'] : DELIVERY_STATUS[d.status] || [d.status, 'neutral'];
          const err = d.error ? mailError(d.error) : null;
          return h('tr', {},
            hasValues ? h('td', {}, d.value ?? '') : null,
            h('td', {}, d.to?.length ? d.to.join(', ') : h('span', { class: 'muted' }, 'Nobody')),
            h('td', {}, d.files?.length ? h('ul', { class: 'files' }, d.files.map(f => h('li', {}, h('span', { class: 'file-name' }, f.name), h('span', { class: 'muted' }, ` ${size(f.size)}`)))) : h('span', { class: 'muted' }, 'None')),
            h('td', {}, statusText(label, kind), err ? h('p', { class: 'delivery-error' }, err.text, err.mail ? [' ', h('a', { href: '#/settings/mail' }, 'Mail settings')] : null) : null,
              err?.detail ? h('p', { class: 'detail muted' }, `The server said: ${err.detail}`) : null));
        }))));
    }
    if (run.warnings?.length) {
      parts.push(h('div', { class: 'warnings' }, h('h3', {}, 'Warnings'), h('ul', {}, [...new Set(run.warnings)].map(w => h('li', {}, w)))));
    }
    if (exists && (run.status === 'failed' || run.status === 'partial')) parts.push(againButton(run, testTo));
    return h('div', { class: 'run-details' }, parts);
  }

  function againButton(run, testTo) {
    const sc = state.overview.schedules.find(s => s.id === run.scheduleId);
    const status = h('div', { class: 'again-status', 'aria-live': 'polite' });
    const btn = button(testTo ? 'Send the test again' : 'Send again…');
    btn.addEventListener('click', () => once(btn, async () => {
      const to = testTo ? await askTestAddress(sc) : null;
      if (testTo ? !to : !(await confirmSendNow(sc))) return;
      const p = progress('Sending', { slow: SLOW_SEND });
      put(status, p.el);
      try {
        const done = await sendAndFollow(sc.id, { testTo: to, signal: ctx.signal, onProgress: phase => p.set(phase === 'queued' ? 'Waiting for another report to finish' : 'Sending') });
        announce(`“${sc.name}”: ${runOutcome(done)}`);
        await load();
      } catch (e) {
        if (!isAbort(e)) put(status, notice('error', h('p', {}, e.message)));
      } finally {
        p.stop();
      }
    }));
    return h('div', { class: 'again' }, btn, status);
  }

  put(main, 
    pageHeader('History', { sub: `Up to the last 200 runs, newest first. Times are ${zoneCity(tz)} time (${tz}).` }),
    filters,
    listBox);
  await load();

  // While a run is in progress, the page follows it.
  (async () => {
    while (!ctx.signal.aborted) {
      try {
        await sleep(3000, ctx.signal);
        if (runs.some(r => r.status === 'running') || state.overview.busy) {
          await loadOverview({ signal: ctx.signal });
          await load();
        }
      } catch (e) {
        if (isAbort(e)) return;
      }
    }
  })();
}
