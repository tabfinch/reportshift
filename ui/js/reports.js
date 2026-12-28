// The Reports page: getting started on a new installation, then every report with its schedule, last run and
// actions. Sends started here are followed in their row until they end.
import { h, icon, sleep, isAbort, put } from './dom.js';
import { api } from './api.js';
import { state, loadOverview, isPro, proOffer, grafanaConnected, mailReady } from './state.js';
import { dateTime, zoneCity, RUN_STATUS, plural, mailError } from './format.js';
import { rowMenu, switchButton, statusText, notice, confirmDialog, announce, progress, pageHeader } from './ui.js';
import { askTestAddress, confirmSendNow, sendAndFollow, runOutcome, SLOW_SEND } from './sending.js';

const STARTED_KEY = 'reportshift.gettingStartedDone';
// Sends started from this page, by report id, kept across re-renders of the table.
const pending = new Map();

function gettingStarted(ov) {
  const grafana = grafanaConnected(ov);
  const steps = [
    { done: grafana, title: 'Connect Grafana', text: 'Grafana’s address and a service account token with the Viewer role.', href: '#/settings/grafana', action: 'Connect Grafana' },
    // Before mail, because the PDF is what a newcomer came to see and Preview PDF needs no mail server.
    { done: ov.schedules.length > 0, title: 'Create the first report', text: 'Choose a dashboard and press Preview PDF to see it as a report. Then say who gets it, and when.', href: '#/reports/new', action: 'Create a report', needs: grafana ? null : 'After step 1' },
    { done: mailReady(ov), title: 'Set up mail', text: 'The SMTP server that sends the reports, and the address they come from.', href: '#/settings/mail', action: 'Set up mail' },
  ];
  if (steps.every(s => s.done)) localStorage.setItem(STARTED_KEY, '1');
  // Once finished, it stays away even if every report is later deleted; the empty list explains itself then.
  if (localStorage.getItem(STARTED_KEY) && grafana && mailReady(ov)) return null;
  const next = steps.find(s => !s.done && !s.needs);
  return h('section', { class: 'panel getting-started', 'aria-labelledby': 'gs-title' },
    h('div', { class: 'panel-head' }, h('h2', { id: 'gs-title' }, 'Getting started'),
      h('p', { class: 'muted' }, `${steps.filter(s => s.done).length} of 3 done`)),
    h('ol', { class: 'steps' }, steps.map((s, i) => h('li', { class: ['step', s.done && 'step-done'] },
      h('span', { class: 'step-mark', 'aria-hidden': 'true' }, s.done ? icon('check') : String(i + 1)),
      h('div', { class: 'step-text' }, h('p', { class: 'step-title' }, s.title, s.done ? h('span', { class: 'sr-only' }, ' (done)') : null), h('p', { class: 'muted' }, s.text)),
      h('div', { class: 'step-action' }, s.done
        ? statusText('Done', 'ok')
        : s.needs ? h('span', { class: 'muted' }, s.needs)
          : h('a', { class: `btn ${s === next ? 'btn-primary' : 'btn-secondary'}`, href: s.href }, s.action))))));
}

function lastRunCell(sc, ov) {
  const tz = sc.when.tz;
  const running = ov.busy === `send:${sc.id}` || ov.busy === `schedule:${sc.id}`;
  if (pending.has(sc.id)) return pending.get(sc.id).el;
  if (running) return h('div', { class: 'progress' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', {}, 'Sending now'));
  if (!sc.lastRun) return h('span', { class: 'muted' }, 'Not sent yet');
  const [label, kind] = RUN_STATUS[sc.lastRun.status] || [sc.lastRun.status, 'neutral'];
  // A test went only to the person testing, so it is never shown as if the recipients got it.
  const test = sc.lastRun.trigger === 'test';
  const failed = (sc.lastRun.status === 'failed' || sc.lastRun.status === 'partial') && sc.lastRun.message;
  return h('div', {},
    h('div', {}, statusText(test ? `Test: ${label.toLowerCase()}` : label, kind)),
    failed ? h('p', { class: 'row-error' }, mailError(sc.lastRun.message).text) : null,
    h('div', { class: 'muted' }, dateTime(sc.lastRun.at, tz), ' · ', h('a', { href: `#/history?report=${encodeURIComponent(sc.id)}` }, 'History')));
}

function whenCell(sc) {
  if (!sc.enabled) return h('div', {}, h('div', { class: 'muted' }, sc.describe), h('div', { class: 'muted' }, 'Off, not sent on schedule'));
  // No next run for a report the free plan does not send: the hour would pass and nothing would arrive.
  return h('div', {}, h('div', {}, sc.describe),
    h('div', { class: 'muted' }, sc.planProblem ? 'No next run on the free plan' : sc.nextRunAt ? `Next ${dateTime(sc.nextRunAt, sc.when.tz)}, ${zoneCity(sc.when.tz)} time` : 'Not scheduled'));
}

export async function renderReports(main, ctx) {
  const ov = await loadOverview({ signal: ctx.signal });
  const flash = ctx.takeFlash();
  const tbody = h('tbody');
  const listBox = h('div');
  // The header's button is for a list that has reports; an empty list offers its own.
  const newBtn = h('a', { class: 'btn btn-primary', href: '#/reports/new' }, 'New report');
  const table = h('div', { class: 'panel table-wrap' }, h('table', { class: 'table reports-table' },
    h('caption', { class: 'sr-only' }, 'Reports'),
    h('thead', {}, h('tr', {},
      h('th', { scope: 'col' }, 'Report'), h('th', { scope: 'col' }, 'When'), h('th', { scope: 'col' }, 'Last run'),
      h('th', { scope: 'col', class: 'col-switch' }, 'On'), h('th', { scope: 'col', class: 'col-actions' }, h('span', { class: 'sr-only' }, 'Actions')))),
    tbody));

  function renderList() {
    const o = state.overview;
    newBtn.hidden = !o.schedules.length;
    if (!o.schedules.length) {
      put(listBox, gettingStarted(o) ? '' : h('section', { class: 'panel empty' },
        h('h2', {}, 'No reports yet'),
        h('p', {}, 'A report e-mails a Grafana dashboard as a PDF to the people you choose, on a schedule such as every Monday at 08:00.'),
        h('a', { class: 'btn btn-primary', href: '#/reports/new' }, 'Create a report')));
      return;
    }
    put(tbody, ...o.schedules.map(sc => row(sc, o)));
    if (!tbody.isConnected) put(listBox, table);
  }

  function row(sc, o) {
    const dashboard = [sc.dashboard?.folder, sc.dashboard?.title].filter(Boolean).join(' / ');
    const problem = sc.planProblem
      ? h('p', { class: 'row-problem' }, statusText('Not sent on the free plan.', 'partial'), ' ', sc.planProblem, ' ', proOffer())
      : null;
    return h('tr', { 'data-id': sc.id },
      h('td', { class: 'col-report' },
        h('a', { class: 'row-title', href: `#/reports/${encodeURIComponent(sc.id)}` }, sc.name),
        h('div', { class: 'muted' }, dashboard, sc.split?.variable ? ` · one PDF per ${sc.split.variable}` : ''),
        problem),
      h('td', {}, whenCell(sc)),
      h('td', { class: 'col-last' }, lastRunCell(sc, o)),
      h('td', { class: 'col-switch' }, switchButton({
        checked: sc.enabled,
        label: `Send “${sc.name}” on schedule`,
        onChange: async on => {
          try {
            await api('POST', `schedules/${encodeURIComponent(sc.id)}/enabled`, { enabled: on });
            announce(on ? `“${sc.name}” is on.` : `“${sc.name}” is off and will not be sent on schedule.`);
          } catch (e) {
            announce(e.message);
            throw e;
          } finally {
            await loadOverview();
            renderList();
            tbody.querySelector(`tr[data-id="${CSS.escape(sc.id)}"] [role=switch]`)?.focus();
          }
        },
      })),
      h('td', { class: 'col-actions' }, rowMenu({
        label: `Actions for “${sc.name}”`,
        items: [
          { label: 'Edit', onSelect: () => { location.hash = `#/reports/${encodeURIComponent(sc.id)}`; } },
          { label: 'Send now…', onSelect: async () => { if (await confirmSendNow(sc)) follow(sc, null); } },
          { label: 'Send test to me…', onSelect: async () => { const to = await askTestAddress(sc); if (to) follow(sc, to); } },
          { label: 'Duplicate', onSelect: () => { location.hash = `#/reports/new?from=${encodeURIComponent(sc.id)}`; } },
          { label: 'Delete…', danger: true, onSelect: () => remove(sc) },
        ],
      })));
  }

  async function follow(sc, testTo) {
    if (pending.has(sc.id)) return;
    const p = progress(testTo ? 'Sending test' : 'Sending', { slow: SLOW_SEND });
    pending.set(sc.id, p);
    renderList();
    announce(testTo ? `Sending a test of “${sc.name}” to ${testTo}.` : `Sending “${sc.name}”.`);
    let outcome;
    try {
      const run = await sendAndFollow(sc.id, {
        testTo, signal: ctx.signal,
        onProgress: phase => p.set(phase === 'queued' ? 'Waiting for another report to finish' : testTo ? 'Sending test' : 'Sending'),
      });
      outcome = `“${sc.name}”: ${runOutcome(run)}`;
    } catch (e) {
      if (isAbort(e)) return;
      outcome = `“${sc.name}” was not sent. ${e.message}`;
    } finally {
      p.stop();
      pending.delete(sc.id);
    }
    await loadOverview();
    renderList();
    announce(outcome);
  }

  async function remove(sc) {
    const ok = await confirmDialog({
      title: `Delete “${sc.name}”?`,
      text: ['The report and its schedule are deleted. Its past runs stay in the history.'],
      confirm: 'Delete report',
      danger: true,
    });
    if (!ok) return;
    try {
      await api('DELETE', `schedules/${encodeURIComponent(sc.id)}`);
      announce(`Deleted “${sc.name}”.`);
    } catch (e) {
      announce(e.message);
    }
    await loadOverview();
    renderList();
    main.querySelector('h1')?.focus();
  }

  put(main, 
    pageHeader('Reports', { actions: newBtn }),
    flash ? notice(flash.kind || 'ok', h('p', { role: 'status' }, flash.text || flash)) : null,
    gettingStarted(ov),
    listBox,
    !isPro() && ov.schedules.length ? h('p', { class: 'muted page-foot' }, `Free plan: ${plural(ov.product.freeSchedules, 'scheduled report')}, PDF only. `, h('a', { href: '#/settings/licence' }, 'About Pro')) : null,
  );
  renderList();

  // A run started by the clock or another window: refresh until the queue is idle again.
  (async () => {
    while (!ctx.signal.aborted && state.overview.busy) {
      try {
        await sleep(3000, ctx.signal);
        await loadOverview({ signal: ctx.signal });
        renderList();
      } catch (e) {
        if (isAbort(e)) return;
      }
    }
  })();
}
