// End to end against real Grafana OSS releases. For each version: Grafana starts from its official archive with
// the fixture dashboard, ReportShift's server starts as the container would, it is set up through the same API the
// window uses, and the reports are read back from the mail a local SMTP server receives: one PDF and one workbook
// per client, a run started by the clock, a failed run's alert and the window's preview. Then come dashboards with
// repeated rows, more panels than fit in a window, their own refresh and, in Grafana 13, tabs. Last, without a licence, a
// test of the client reports. Grafana 12 is served from a sub-path, Grafana 13 over HTTPS with a certificate of its own.
//
//   node tests/e2e.mjs [version …]        default: 11.6.16 12.4.17 13.4.0
//
// The files of the last run of each version are kept in tests/out/<version>/ for a look.
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { startGrafana } from './support/grafana.mjs';
import { startSmtpSink } from './support/smtp.mjs';
import { startReportShift, freePort } from './support/reportshift.mjs';
import { pdfPages, pdfPictures, readXlsx, showsColour } from './support/files.mjs';
import { saveServers, saveTabs } from './support/layouts.mjs';
import { startTlsProxy } from './support/tls.mjs';
import { partsIn } from '../src/tz.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const VERSIONS = process.argv.slice(2).length ? process.argv.slice(2) : ['11.6.16', '12.4.17', '13.4.0'];
const TZ = 'Europe/Warsaw';
const CLIENTS = {
  'Halden & Moss': ['anna.kowalczyk@halden-moss.example'],
  'Oakline Dental': ['it@oakline-dental.example', 'practice.manager@oakline-dental.example'],
  'Brightwater Logistics': ['ops@brightwater.example'],
  'Kestrel Foods': [],
};
const LOGO = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="40" viewBox="0 0 160 40"><rect x="0" y="8" width="24" height="24" rx="4" fill="#1E5A7A"/><text x="34" y="27" font-family="Arial" font-size="17" font-weight="700" fill="#1A1F26">Northpeak</text></svg>').toString('base64')}`;

function check(cond, message) {
  if (!cond) throw new Error(`FAILED: ${message}`);
  console.log(`  ok  ${message}`);
}

const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// The Python check reads the workbook with openpyxl, as a second, independent reader; skipped when it is missing.
function openpyxlCheck(file) {
  try {
    return execFileSync('python', ['-I', '-c', 'import sys, openpyxl\nwb = openpyxl.load_workbook(sys.argv[1])\nprint("|".join(f"{ws.title}:{ws.max_row}x{ws.max_column}" for ws in wb.worksheets))', file], { encoding: 'utf8' }).trim();
  } catch (e) {
    return /No module named|not recognized|ENOENT/.test(String(e.stderr || e.message)) ? null : `error: ${String(e.stderr || e.message).trim().split('\n').at(-1)}`;
  }
}

// A dashboard from support/layouts.mjs as a PDF: every panel once and with its own picture, every title in place.
async function checkLayout(api, dash, out) {
  const t = Date.now();
  const { body: pdf, headers } = await api('POST', '/api/preview', {
    schedule: { name: dash.title, dashboard: { uid: dash.uid, title: dash.title, folder: '' }, range: { preset: 'last7d' }, vars: {}, to: '', attach: { pdf: true, data: 'none' }, when: { freq: 'daily', at: '07:00', tz: TZ } },
  });
  writeFileSync(join(out, `${dash.uid}.pdf`), pdf);
  const pages = await pdfPages(pdf);
  const warnings = decodeURIComponent(headers.get('x-report-warnings') || '');
  check(!warnings, `${dash.title}: rendered in ${Math.round((Date.now() - t) / 1000)} s, ${pages.length} pages, ${warnings || 'no warnings'}`);
  const pictures = await pdfPictures(pdf);
  const different = new Set(pictures.map(p => p.hash)).size;
  check(pictures.length === dash.pictures && different === pictures.length, `${dash.title}: ${pictures.length} panels (${dash.pictures} expected), ${different} different pictures`);
  const missing = dash.sections.filter(s => !pages[0].includes(s) || !pages.slice(1).some(p => p.includes(s)));
  check(!missing.length, `${dash.title}: ${dash.sections.length} titles in the contents and above their panels${missing.length ? `, missing: ${missing.join(', ')}` : ''}`);
  for (const title of dash.absent || []) check(!pages.join(' ').includes(title), `${dash.title}: "${title}" is not in the report, as it has nothing to show`);
  const all = pages.join(' ');
  for (const [title, ...texts] of dash.tables) check(all.includes(title) && texts.every(x => all.includes(x)), `${dash.title}: "${title}" is there in full: ${texts.join(' … ')}`);
  return pictures;
}

// A picture that arrives three seconds after it is asked for, as map tiles and logos from the internet may.
const LATE = { colour: [212, 20, 90], svg: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40"><rect width="200" height="40" fill="rgb(212,20,90)"/></svg>' };
async function startLatePicture() {
  const server = createServer((req, res) => setTimeout(() => { res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); res.end(LATE.svg); }, 3000));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/logo.svg`, close: () => server.close() };
}

async function runVersion(version) {
  const t0 = Date.now();
  console.log(`\nGrafana ${version}`);
  const out = join(HERE, 'out', version);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const grafana = await startGrafana(version, { port: await freePort(), subPath: version.startsWith('12.') ? '/grafana' : '' });
  const sink = await startSmtpSink();
  const late = await startLatePicture();
  const tls = version.startsWith('13.') ? await startTlsProxy(grafana.url) : null;
  const now = Date.now();
  const rs = await startReportShift({
    // Pro as a licence check would leave it; the plan rules themselves are covered by the unit tests.
    seed: { license: { key: 'E2E-TEST-KEY-0000', activationId: null, status: 'granted', checkedAt: now, okAt: now, expiresAt: null } },
  });
  const { api } = rs;
  try {
    console.log(`  Grafana up in ${Math.round((Date.now() - t0) / 1000)} s`);
    check((await api('GET', '/api/session')).setup === true, 'a new installation asks for the first password');
    await api('POST', '/api/setup', { password: 'correct horse battery' });
    check((await api('GET', '/api/session')).authenticated === true, 'setting the password signs the window in');
    const anon = await fetch(`${rs.base}/api/overview`);
    check(anon.status === 401, 'the API refuses requests without a session');
    const noHeader = await fetch(`${rs.base}/api/schedules`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    check(noHeader.status === 403, 'changes without the window\'s header are refused');

    if (tls) {
      const refused = await api('POST', '/api/grafana/test', { url: tls.url, token: grafana.token, save: true }).then(() => 'accepted', e => e.data?.error || e.message);
      check(/certificate .* is not trusted/.test(refused), `a certificate of Grafana's own is refused first: "${refused.slice(0, 90)}…"`);
    }
    const info = await api('POST', '/api/grafana/test', { url: tls?.url || grafana.url, token: grafana.token, allowInvalidCert: !!tls, save: true });
    check(info.version === version && info.supported && !info.admin, `the token reaches Grafana ${info.version} as a Viewer, ${info.dashboards} dashboard(s)`);
    await api('PUT', '/api/settings/mail', { host: '127.0.0.1', port: sink.port, security: 'none', fromName: 'Northpeak reports', fromAddress: 'reports@northpeak.example' });
    await api('POST', '/api/settings/mail/test', { to: 'ops@northpeak.example' });
    check((await sink.waitFor(m => m.to.includes('ops@northpeak.example') && /test message/.test(m.subject), 1, 15000)).length === 1, 'the mail test reaches the SMTP server');
    await api('PUT', '/api/settings/branding', { company: 'Northpeak Managed IT', accent: '#1E5A7A', logo: LOGO });
    await api('PUT', '/api/settings/defaults', { tz: TZ, lang: 'en-GB', alertsTo: 'ops@northpeak.example', weekStart: 1 });

    const list = await api('GET', '/api/dashboards?q=client');
    const dash = list.find(d => d.uid === 'client-service');
    check(dash && dash.folder === 'Client reporting', 'the dashboard list shows the fixture in its folder');
    const t1 = Date.now();
    const detail = await api('GET', '/api/dashboards/client-service');
    const client = detail.variables.find(v => v.name === 'client');
    check(client && client.options.map(o => o.value).join('|') === Object.keys(CLIENTS).join('|'), `the dashboard's variables are read (${Date.now() - t1} ms)`);
    const period = await api('POST', '/api/period', { range: { preset: 'prevmonth' }, tz: TZ, lang: 'en-GB' });
    check(period.text && !period.error, `previous month reads "${period.text}"`);

    const monthly = await api('POST', '/api/schedules', {
      name: 'Monthly service report',
      dashboard: { uid: dash.uid, title: dash.title, folder: dash.folder, time: detail.time },
      range: { preset: 'prevmonth' },
      vars: { region: ['$__all'] },
      split: { variable: 'client', fallback: 'skip', entries: Object.entries(CLIENTS).map(([value, to]) => ({ value, to: to.join(', ') })) },
      cc: '',
      attach: { pdf: true, data: 'xlsx' },
      when: { freq: 'monthly', monthDay: 1, at: '07:00', tz: TZ },
    });
    check(monthly.describe === 'On the 1st of each month at 07:00' && monthly.upcoming.length === 3, `the schedule reads "${monthly.describe}"`);

    // A second report due at the start of a minute at least 30 seconds away, for the clock to send.
    const fire = partsIn(Date.now() + 90000, TZ);
    const at = `${String(fire.hour).padStart(2, '0')}:${String(fire.minute).padStart(2, '0')}`;
    const daily = await api('POST', '/api/schedules', {
      name: 'Daily board summary', dashboard: { uid: dash.uid, title: dash.title, folder: dash.folder }, range: { preset: 'yesterday' },
      vars: { client: ['Halden & Moss'] }, to: 'board@northpeak.example', attach: { pdf: true, data: 'none' },
      when: { freq: 'daily', at, tz: TZ },
    });
    check(daily.nextRunAt > Date.now(), `a daily report is due at ${at}`);

    const t2 = Date.now();
    const run = await api('POST', `/api/schedules/${monthly.id}/send`, { wait: true });
    check(run.status === 'ok', `the monthly run finished "${run.status}"${run.error ? `: ${run.error}` : ''} in ${Math.round((Date.now() - t2) / 1000)} s`);
    const history = await api('GET', `/api/history?schedule=${monthly.id}`);
    const entry = history.find(h => h.id === run.historyId);
    check(entry.deliveries.map(d => d.status).join(',') === 'sent,sent,sent,skipped', 'three clients were sent their report, the one without recipients skipped');

    for (const [value, to] of Object.entries(CLIENTS).filter(([, a]) => a.length)) {
      const [msg] = await sink.waitFor(m => to.every(a => m.to.includes(a)) && m.subject.includes(value), 1, 10000);
      check(msg.to.length === to.length, `${value}: sent to ${to.join(', ')} only`);
      check(msg.subject === `Monthly service report · ${value} · ${period.text}`, `${value}: subject "${msg.subject}"`);
      const pdf = msg.attachments.find(a => a.filename.endsWith('.pdf'));
      const xlsx = msg.attachments.find(a => a.filename.endsWith('.xlsx'));
      check(pdf && pdf.filename.startsWith(`monthly-service-report_${slug(value)}_`) && xlsx, `${value}: PDF and workbook attached (${pdf?.filename}, ${xlsx?.filename})`);
      writeFileSync(join(out, pdf.filename), pdf.content);
      writeFileSync(join(out, xlsx.filename), xlsx.content);
      const pages = await pdfPages(pdf.content);
      const all = pages.join('\n');
      // Newer ICU puts thin spaces round the period's dash, which the PDF's text does not keep as they are.
      const bare = s => s.replace(/\s+/g, '');
      check(pages[0].includes('Monthly service report') && bare(pages[0]).includes(bare(period.text)) && pages[0].includes(`Prepared for ${value}`), `${value}: the cover names the report, the period and the client`);
      check(pages[0].includes('Regions') && pages[0].includes('Capacity'), `${value}: the contents list the dashboard's rows, the collapsed one included`);
      check(pages.every((p, i) => p.includes(`Page ${i + 1} of ${pages.length}`)), `${value}: ${pages.length} pages, all numbered`);
      check(!all.includes('Made with ReportShift'), `${value}: no "Made with ReportShift" with Pro`);
      // The ticket table shows a few of its 36 rows in the panel: the PDF carries all of them as text at the end.
      const appendix = pages.findIndex(p => p.includes('SD-4401'));
      check(appendix > 0 && /Table data \d+/.test(pages[0]) && pages[0].includes(`Table data ${appendix + 1}`) && pages[appendix].includes('Table data'), `${value}: the contents point to the table data on page ${appendix + 1}, which opens with that heading`);
      check(all.includes('SD-4436') && pages.slice(appendix + 1).some(p => p.includes('Tickets closed (continued)')), `${value}: all 36 tickets are in the PDF, the table continued on a second page`);
      // Two incident summaries end in an ellipsis in the panel; the hosts table fits whole (its panel is 8 rows high).
      check(all.includes('Incidents this period') && !all.includes('Busiest hosts'), `${value}: a table with cut-off text is repeated in full, one that fits is not`);
      check(!/Halden|Oakline|Brightwater|Kestrel/.test(all.replaceAll(value, '')), `${value}: no other client's name anywhere in the PDF`);
      const book = readXlsx(xlsx.content);
      const incidents = book.sheets.find(s => s.name === 'Incidents this period');
      const hosts = book.sheets.find(s => s.name === 'Busiest hosts');
      const tickets = book.sheets.find(s => s.name === 'Tickets closed');
      check(incidents && hosts && tickets?.rows.length === 37, `${value}: the workbook has a sheet per table (${book.sheets.map(s => s.name).join(', ')})`);
      check(incidents.rows[0].join('|') === 'Opened|Client|Service|Severity|Minutes to resolve|Summary' && incidents.rows.length === 6, `${value}: the incidents sheet has its header and 5 rows`);
      check(incidents.rows.slice(1).every(r => r[1] === value), `${value}: the incidents rows are this client's`);
      check(typeof incidents.rows[1][4] === 'number', `${value}: numbers stay numbers in the workbook`);
      const second = openpyxlCheck(join(out, xlsx.filename));
      if (second === null) console.log('  --  openpyxl is not installed: the workbook was read only by our own reader');
      else check(!second.startsWith('error') && second.includes('Incidents this period:6x6'), `${value}: openpyxl opens the workbook (${second})`);
    }
    check(!sink.messages.some(m => m.subject.includes('Kestrel Foods')), 'nothing was sent for the client without recipients');

    const preview = await api('POST', '/api/preview', {
      schedule: { ...monthly, to: '', split: { ...monthly.split } }, value: 'Oakline Dental',
    });
    const previewPages = await pdfPages(preview.body);
    writeFileSync(join(out, 'preview-oakline.pdf'), preview.body);
    check(previewPages[0].includes('Prepared for Oakline Dental'), 'the preview renders the chosen client');

    // Reported on at once: for up to a minute Grafana 11 refuses to open a new dashboard, and the report waits for it.
    const servers = await saveServers(grafana, { picture: late.url });
    const pictures = await checkLayout(api, servers, out);
    check(showsColour(pictures[0], LATE.colour), 'Servers by region: the report waited for a picture that came three seconds late');
    const copies = pictures.slice(2, 2 + servers.colours.length);
    check(copies.every((p, i) => servers.colours.every((rgb, k) => showsColour(p, rgb) === (i === k))), 'Servers by region: each copy of a repeated panel shows its own region');
    if (Number(version.split('.')[0]) >= 13) await checkLayout(api, await saveTabs(grafana), out);

    const broken = await api('POST', '/api/schedules', {
      name: 'Old capacity report', dashboard: { uid: 'deleted-dashboard', title: 'Capacity (old)', folder: '' }, range: { preset: 'last7d' },
      to: 'board@northpeak.example', attach: { pdf: true, data: 'none' }, when: { freq: 'weekdays', at: '06:00', tz: TZ }, enabled: false,
    });
    const failed = await api('POST', `/api/schedules/${broken.id}/send`, { wait: true });
    check(failed.status === 'failed' && /deleted/.test(failed.error), `a report on a missing dashboard fails with "${failed.error}"`);
    check((await sink.waitFor(m => m.to.includes('ops@northpeak.example') && m.subject.includes('Old capacity report'), 1, 10000)).length === 1, 'the failure is mailed to the alert address');

    const [board] = await sink.waitFor(m => m.to.includes('board@northpeak.example') && m.subject.startsWith('Daily board summary'), 1, 240000);
    const boardPdf = board.attachments.find(a => a.filename.endsWith('.pdf'));
    writeFileSync(join(out, boardPdf.filename), boardPdf.content);
    const boardPages = await pdfPages(boardPdf.content);
    check(board.attachments.length === 1 && boardPages[0].includes('Daily board summary') && boardPages[0].includes('Client: Halden & Moss'), `the clock sent the daily report at ${new Date(board.receivedAt).toISOString().slice(11, 19)} UTC with its filter on the cover`);
    const after = (await api('GET', '/api/overview')).schedules.find(s => s.id === daily.id);
    check(after.lastRun?.status === 'ok' && after.nextRunAt - Date.now() > 22 * 3600e3, 'the clock recorded the run and moved the next one to tomorrow');

    // The free plan: a report that needs Pro is not sent to its recipients, and a test shows it whole to the person
    // testing, for the first three of its four clients.
    await api('DELETE', '/api/license');
    const split = await api('POST', '/api/schedules', {
      name: 'Client reports', dashboard: { uid: dash.uid, title: dash.title, folder: dash.folder }, range: { preset: 'prevmonth' }, vars: { region: ['$__all'] },
      to: 'accounts@northpeak.example', split: { variable: 'client', fallback: 'main', entries: Object.keys(CLIENTS).map(value => ({ value, to: '' })) },
      attach: { pdf: true, data: 'xlsx' }, when: { freq: 'weekly', days: [1], at: '08:00', tz: TZ },
    });
    const blocked = await api('POST', `/api/schedules/${split.id}/send`, { wait: true });
    check(/needs ReportShift Pro/.test(split.planProblem) && blocked.status === 'blocked', 'without Pro, client reports do not go to their recipients');
    const tried = await api('POST', `/api/schedules/${split.id}/send`, { wait: true, testTo: 'admin@northpeak.example' });
    const mine = await sink.waitFor(m => m.to.includes('admin@northpeak.example'), 3, 10000);
    check(tried.status === 'ok' && mine.length === 3 && mine.every((m, i) => m.to.length === 1 && m.subject.startsWith('[Test] Client reports') && m.subject.includes(Object.keys(CLIENTS)[i])), `a test on the free plan sends the first three clients to the person testing (${mine.length} e-mails)`);
    check(mine.every(m => m.attachments.map(a => a.filename.split('.').at(-1)).sort().join() === 'pdf,xlsx'), 'each of them with its PDF and its workbook');
    check((await pdfPages(mine[0].attachments.find(a => a.filename.endsWith('.pdf')).content)).every(p => p.includes('Made with ReportShift')), 'and with the free plan\'s line in the footer');
    check(!sink.messages.some(m => m.to.includes('accounts@northpeak.example')), 'and nothing reached the recipients');
    console.log(`  Grafana ${version}: passed in ${Math.round((Date.now() - t0) / 1000)} s`);
  } catch (e) {
    console.log(`\n--- ReportShift output ---\n${rs.output().slice(-3000)}`);
    throw e;
  } finally {
    await rs.stop();
    await sink.close();
    late.close();
    tls?.close();
    await grafana.stop();
  }
}

let failures = 0;
for (const v of VERSIONS) {
  try { await runVersion(v); } catch (e) { failures++; console.error(`\nGrafana ${v}: ${e.message}`); }
}
console.log(failures ? `\n${failures} of ${VERSIONS.length} version(s) failed` : `\nAll ${VERSIONS.length} version(s) passed`);
process.exit(failures ? 1 : 0);
