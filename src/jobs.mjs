// Runs schedules: resolves the period, renders one PDF per recipient group (one group, or one per value of the
// split variable), adds the table files, mails them and records the run. One job at a time keeps memory use
// predictable next to the customer's Grafana.
import * as store from './store.mjs';
import { launchBrowser, captureDashboard } from './render.mjs';
import { reportHtml, printPdf, renderWidth } from './report.mjs';
import { toCsv, toXlsx, framesToTables } from './tables.mjs';
import { rangeExpressions, resolveRange, describeRange } from './timerange.mjs';
import { nextRun } from './when.mjs';
import { grafanaClient } from './grafana.mjs';
import { sendMail, composeMessage, parseAddresses, smtpProblem } from './mail.mjs';
import * as license from './license.mjs';
import { PRODUCT } from './product.mjs';

const MISSED_WINDOW_MS = 6 * 3600e3;

export function isPro() {
  return license.isPro(store.get().license);
}

const splits = schedule => !!(schedule.split && schedule.split.variable);
const hasData = schedule => !!(schedule.attach && schedule.attach.data && schedule.attach.data !== 'none');

// The free plan runs one schedule, PDF only, without splitting by a variable. With more schedules, the oldest
// active one that the free plan can send keeps running: a report blocked for its split or its files must not
// hold the only place, or nothing would go out at all.
export function planProblem(schedule, pro = isPro()) {
  if (pro) return null;
  if (splits(schedule)) return 'Sending a separate PDF for each value of a variable needs ReportShift Pro.';
  if (hasData(schedule)) return 'CSV and Excel attachments need ReportShift Pro.';
  const sendable = store.get().schedules.filter(s => s.enabled && !splits(s) && !hasData(s)).sort((a, b) => a.createdAt - b.createdAt);
  if (sendable.findIndex(s => s.id === schedule.id) >= PRODUCT.free.schedules) {
    return `The free plan sends ${PRODUCT.free.schedules} scheduled report, the oldest one it can send: “${sendable[0].name}”. ReportShift Pro sends as many as you need.`;
  }
  return null;
}

const slug = s => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'report';

function ymd(ms, tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
}

function grafanaSettings() {
  const g = store.effective().grafana;
  if (!g.url || !g.token) throw new Error('Connect ReportShift to Grafana first (Settings → Grafana).');
  return { url: g.url.replace(/\/+$/, ''), token: g.token, orgId: g.orgId || null, allowInvalidCert: !!g.allowInvalidCert };
}

// Who gets what: one delivery, or one per value of the split variable.
export function deliveries(schedule) {
  const base = parseAddresses(schedule.to);
  if (!schedule.split || !schedule.split.variable) return [{ value: null, text: null, to: base }];
  return (schedule.split.entries || []).filter(e => e.enabled !== false).map(e => ({
    value: e.value, text: e.text || e.value,
    to: parseAddresses(e.to).length ? parseAddresses(e.to) : schedule.split.fallback === 'main' ? base : [],
  }));
}

function filtersFor(capture, vars, splitVar) {
  return capture.variables
    .filter(v => v.hide !== 2 && v.type !== 'constant' && v.name !== splitVar && v.type !== 'adhoc' && v.type !== 'groupby')
    .filter(v => v.name in vars || v.text.length)
    .map(v => ({ label: v.label || v.name, text: v.text.join(', ').replace(/\$__all|^All$/g, 'All') }))
    .filter(f => f.text);
}

// Renders one delivery's files. Used by runs and by the window's preview.
export async function buildFiles(browser, schedule, delivery, { range, tz, lang, pro, now = Date.now() }) {
  const st = store.effective();
  const grafana = grafanaSettings();
  const layout = { paper: schedule.layout?.paper || 'A4', orientation: schedule.layout?.orientation || 'landscape', cover: schedule.layout?.cover !== false };
  const vars = { ...(schedule.vars || {}) };
  if (delivery.value != null) vars[schedule.split.variable] = delivery.value;
  const wantData = hasData(schedule); // whether the plan lets them out is decided before (planProblem)
  const capture = await captureDashboard(browser, grafana, schedule.dashboard.uid, {
    from: range.from, to: range.to, tz, vars, width: renderWidth(layout.paper, layout.orientation),
    expandRows: schedule.layout?.expandRows !== false, withData: true, locale: lang,
  });
  const period = describeRange(range, tz, lang);
  const title = schedule.name || capture.title;
  const base = [slug(title), delivery.value != null ? slug(delivery.text) : null, ymd(range.from, tz)].filter(Boolean).join('_');
  const tables = capture.tables.flatMap(framesToTables);
  const clipped = capture.tables.filter(t => t.clipped).flatMap(framesToTables);
  const files = [];
  if (schedule.attach?.pdf !== false) {
    const meta = {
      title, dashboard: capture.title, folder: schedule.dashboard.folder || '', period, timeZone: tz,
      generated: new Intl.DateTimeFormat(lang, { timeZone: tz, dateStyle: 'long', timeStyle: 'short' }).format(now),
      preparedFor: delivery.text, filters: filtersFor(capture, vars, schedule.split?.variable),
      company: st.branding.company, logo: store.logoDataUrl(), accent: st.branding.accent, footer: st.branding.footer,
      lang, madeWith: !pro,
    };
    const html = reportHtml(capture, meta, { ...layout, appendix: schedule.layout?.appendix === false ? [] : clipped, tz });
    files.push({ filename: `${base}.pdf`, content: await printPdf(browser, html, lang), contentType: 'application/pdf' });
  }
  if (wantData && tables.length) {
    if (schedule.attach.data === 'xlsx') {
      files.push({ filename: `${base}.xlsx`, content: toXlsx(tables, { tz, title: `${title} · ${period}` }), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    } else {
      const used = new Set();
      for (const t of tables) {
        let name = `${base}_${slug(t.title)}`;
        for (let n = 2; used.has(name); n++) name = `${base}_${slug(t.title)}-${n}`;
        used.add(name);
        files.push({ filename: `${name}.csv`, content: Buffer.from(toCsv(t, { tz, separator: st.defaults.csvSeparator || ',' }), 'utf8'), contentType: 'text/csv; charset=utf-8' });
      }
    }
  }
  return { files, period, title, capture, warnings: capture.warnings };
}

export function scheduleContext(schedule, now = Date.now()) {
  const st = store.get();
  const tz = schedule.when?.tz || st.defaults.tz;
  const lang = schedule.lang || st.defaults.lang;
  const exprs = rangeExpressions(schedule.range, schedule.dashboard?.time);
  const range = resolveRange(exprs, { now, tz, weekStart: st.defaults.weekStart });
  return { tz, lang, range };
}

// ---- Queue ----------------------------------------------------------------------------------------------------
let chain = Promise.resolve();
let running = null;

export function enqueue(label, fn) {
  const job = chain.then(async () => { running = label; try { return await fn(); } finally { running = null; } });
  chain = job.catch(() => {});
  return job;
}

export function busy() {
  return running;
}

async function withRetry(fn, delays) {
  let last;
  for (let i = 0; i <= delays.length; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      if (e.permanent || i === delays.length) break;
      await new Promise(r => setTimeout(r, delays[i]));
    }
  }
  throw last;
}

// What a test covers. Pro's features can be seen before they are bought: on the free plan a test of any report goes
// out as Pro would send it, table files included, for the first few values of a split.
export function testDeliveries(schedule, pro = isPro()) {
  const list = deliveries(schedule);
  return pro || !splits(schedule) ? list : list.filter(d => d.to.length).slice(0, PRODUCT.free.testValues);
}

// One run of a schedule. testTo sends everything to that address instead of the real recipients.
export async function runSchedule(scheduleId, { trigger = 'schedule', testTo = null, retryDelays = [60e3, 180e3] } = {}) {
  const schedule = store.get().schedules.find(s => s.id === scheduleId);
  if (!schedule) throw new Error('This report no longer exists.');
  const started = Date.now();
  const entry = { id: store.newId(), scheduleId, name: schedule.name, trigger, startedAt: started, finishedAt: null, status: 'running', deliveries: [], warnings: [], error: null };
  store.addHistory(entry);
  const finish = (status, error) => {
    store.updateHistory(entry.id, { status, error: error || null, finishedAt: Date.now(), deliveries: entry.deliveries, warnings: entry.warnings });
    store.update(s => {
      const sc = s.schedules.find(x => x.id === scheduleId);
      if (sc) sc.lastRun = { at: started, status, message: error || null, historyId: entry.id };
    });
    return { status, error, historyId: entry.id };
  };
  const pro = isPro();
  const problem = testTo ? null : planProblem(schedule, pro);
  if (problem) {
    const result = finish('blocked', problem);
    if (trigger === 'schedule') await alert(schedule, problem);
    return result;
  }
  const st = store.effective();
  const mailProblem = smtpProblem(st.smtp);
  if (mailProblem) return finish('failed', `Mail is not set up: ${mailProblem}`);
  let browser;
  try {
    const grafana = grafanaSettings();
    const client = grafanaClient(grafana);
    if (!(await client.find(schedule.dashboard.uid))) throw Object.assign(new Error('The dashboard was deleted, or the token can no longer see it.'), { permanent: true });
    const { tz, lang, range } = scheduleContext(schedule, started);
    const list = testTo ? testDeliveries(schedule, pro) : deliveries(schedule);
    if (!list.length) throw new Error('No recipients: add an address for at least one value.');
    browser = await launchBrowser();
    for (const d of list) {
      const to = testTo ? [testTo] : d.to;
      const rec = { value: d.text, to, files: [], status: 'pending', error: null };
      entry.deliveries.push(rec);
      if (!to.length) { rec.status = 'skipped'; rec.error = 'No recipients for this value.'; continue; }
      try {
        const built = await withRetry(() => buildFiles(browser, schedule, d, { range, tz, lang, pro, now: started }), retryDelays.slice(0, 1));
        entry.warnings.push(...built.warnings);
        rec.files = built.files.map(f => ({ name: f.filename, size: f.content.length }));
        const msg = composeMessage({
          lang, report: built.title, period: built.period, value: d.text, dashboard: built.capture.title,
          subject: schedule.subject, message: schedule.message, files: built.files, accent: st.branding.accent, madeWith: !pro,
        });
        await withRetry(() => sendMail(st.smtp, {
          to, cc: testTo ? [] : parseAddresses(schedule.cc), subject: testTo ? `[Test] ${msg.subject}` : msg.subject, text: msg.text, html: msg.html,
          attachments: built.files.map(f => ({ filename: f.filename, content: f.content, contentType: f.contentType })),
        }), retryDelays);
        rec.status = 'sent';
      } catch (e) {
        rec.status = 'failed';
        rec.error = e.message;
      }
    }
    const failed = entry.deliveries.filter(d => d.status === 'failed');
    const sent = entry.deliveries.filter(d => d.status === 'sent');
    const result = failed.length === 0 ? finish('ok') : finish(sent.length ? 'partial' : 'failed', failed[0].error);
    if (result.status !== 'ok' && !testTo) await alert(schedule, result.error);
    return result;
  } catch (e) {
    const result = finish('failed', e.message);
    if (!testTo) await alert(schedule, e.message);
    return result;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

async function alert(schedule, error) {
  const st = store.effective();
  const to = parseAddresses(st.defaults.alertsTo);
  if (!to.length || smtpProblem(st.smtp)) return;
  try {
    await sendMail(st.smtp, {
      to, subject: `ReportShift: "${schedule.name}" was not sent`,
      text: `The scheduled report "${schedule.name}" was not sent.\n\nReason: ${error}\n\nOpen ReportShift to see the run history and send it again.\n`,
    });
  } catch { /* the failure itself is already in the history */ }
}

// ---- Clock ----------------------------------------------------------------------------------------------------
// Every 20 seconds: runs what is due. A run missed by more than six hours (the server was off) is recorded as
// missed rather than sent late.
export function tick(now = Date.now()) {
  const due = [];
  store.update(s => {
    for (const sc of s.schedules) {
      if (!sc.enabled) continue;
      if (!sc.nextRunAt) { sc.nextRunAt = nextRun(sc.when, now); continue; }
      if (sc.nextRunAt > now) continue;
      if (now - sc.nextRunAt > MISSED_WINDOW_MS) {
        store.addHistory({ id: store.newId(), scheduleId: sc.id, name: sc.name, trigger: 'schedule', startedAt: sc.nextRunAt, finishedAt: now, status: 'missed', deliveries: [], warnings: [], error: 'ReportShift was not running at the scheduled time.' });
      } else {
        due.push(sc.id);
      }
      sc.nextRunAt = nextRun(sc.when, now);
    }
  });
  for (const id of due) enqueue(`schedule:${id}`, () => runSchedule(id, { trigger: 'schedule' })).catch(() => {});
  return due;
}

export async function refreshLicense(now = Date.now()) {
  const rec = store.get().license;
  if (!license.needsRefresh(rec, now)) return;
  const next = await license.refresh(rec, { now });
  store.update(s => { s.license = next; });
  await licenceAlert(next, now);
}

// Pro depends on the daily check with Polar. When the check keeps failing, the alert address hears about it while
// Pro still works (at most once a day, as often as the check runs), rather than when reports stop.
async function licenceAlert(rec, now) {
  if (!rec || rec.status !== 'granted' || now - rec.okAt < 3 * 864e5) return;
  const st = store.effective();
  const to = parseAddresses(st.defaults.alertsTo);
  if (!to.length || smtpProblem(st.smtp)) return;
  const day = ms => new Date(ms).toISOString().slice(0, 10);
  try {
    await sendMail(st.smtp, {
      to, subject: 'ReportShift could not check its licence key',
      text: `ReportShift has not been able to check its Pro licence key with Polar since ${day(rec.okAt)}. Pro keeps working until ${day(rec.okAt + license.GRACE_MS)}; after that, reports that need Pro stop.\n\n`
        + 'The container must be able to open https://api.polar.sh. Behind a proxy, set HTTPS_PROXY (and NO_PROXY for Grafana and the mail server) in its environment.\n',
    });
  } catch { /* tried again with tomorrow's check */ }
}

let timer = null;
export function startClock() {
  if (timer) return;
  const run = () => { try { tick(); } catch (e) { console.error('scheduler:', e.message); } refreshLicense().catch(() => {}); };
  run();
  timer = setInterval(run, 20000);
  timer.unref?.();
}
