// ReportShift's web server: the settings window and its JSON API, on one port (8686 by default).
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as store from './store.mjs';
import * as auth from './auth.mjs';
import * as license from './license.mjs';
import * as jobs from './jobs.mjs';
import { grafanaClient } from './grafana.mjs';
import { launchBrowser, inspectDashboard } from './render.mjs';
import { verifySmtp, sendMail, smtpProblem, parseAddresses, badAddresses } from './mail.mjs';
import { validateWhen, describeWhen, upcoming, nextRun } from './when.mjs';
import { PRESETS, rangeExpressions, resolveRange, describeRange } from './timerange.mjs';
import { isTimeZone, listTimeZones } from './tz.mjs';
import { LANGUAGES } from './i18n.mjs';
import { PRODUCT } from './product.mjs';

const UI = join(dirname(fileURLToPath(import.meta.url)), '..', 'ui');
const FONTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'inter');
const PORT = Number(process.env.PORT || 8686);
const COOKIE = 'rs_session';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.png': 'image/png', '.ico': 'image/x-icon' };

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const SECURITY_HEADERS = {
  // The window's PDF preview is a blob: frame; nothing else may be framed, inlined or loaded from elsewhere.
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-src blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...extra });
  res.end(data);
}

function readBody(req, limit = 3 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { reject(new HttpError(413, 'The request is too large.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!size) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, 'The request is not valid JSON.')); }
    });
    req.on('error', reject);
  });
}

function cookieOf(req) {
  const m = /(?:^|;\s*)rs_session=([^;]+)/.exec(req.headers.cookie || '');
  return m ? m[1] : null;
}

function sessionCookie(req, token, maxAge = 12 * 3600) {
  const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

function adminHash() {
  return store.get().admin.passwordHash;
}

// ---- Views of the stored data, without secrets ------------------------------------------------------------------
function settingsView() {
  const s = store.effective();
  return {
    grafana: { url: s.grafana.url, hasToken: !!s.grafana.token, orgId: s.grafana.orgId, version: s.grafana.version, allowInvalidCert: !!s.grafana.allowInvalidCert },
    smtp: { ...s.smtp, password: undefined, hasPassword: !!s.smtp.password },
    branding: { company: s.branding.company, accent: s.branding.accent, footer: s.branding.footer, hasLogo: !!s.branding.logo },
    defaults: s.defaults,
    locked: store.envLocked(),
  };
}

function scheduleView(sc) {
  return {
    ...sc,
    describe: describeWhen(sc.when),
    upcoming: sc.enabled ? upcoming(sc.when, 3) : [],
    planProblem: jobs.planProblem(sc),
    // The window's list tells a test from a real send.
    lastRun: sc.lastRun && { ...sc.lastRun, trigger: sc.lastRun.trigger || store.getHistory(sc.id).find(e => e.id === sc.lastRun.historyId)?.trigger || null },
  };
}

function cleanSchedule(input, existing) {
  const errors = [];
  const out = {
    id: existing?.id || store.newId(),
    createdAt: existing?.createdAt || Date.now(),
    updatedAt: Date.now(),
    enabled: input.enabled !== false,
    name: String(input.name || '').trim().slice(0, 120),
    dashboard: input.dashboard && input.dashboard.uid ? {
      uid: String(input.dashboard.uid), title: String(input.dashboard.title || ''), folder: String(input.dashboard.folder || ''),
      time: input.dashboard.time && input.dashboard.time.from ? { from: String(input.dashboard.time.from), to: String(input.dashboard.time.to) } : null,
    } : null,
    range: { preset: String(input.range?.preset || 'last7d'), from: String(input.range?.from || ''), to: String(input.range?.to || '') },
    vars: {},
    split: null,
    to: String(input.to || ''),
    cc: String(input.cc || ''),
    subject: String(input.subject || '').slice(0, 300),
    message: String(input.message || '').slice(0, 5000),
    attach: { pdf: input.attach?.pdf !== false, data: ['none', 'csv', 'xlsx'].includes(input.attach?.data) ? input.attach.data : 'none' },
    layout: {
      paper: input.layout?.paper === 'Letter' ? 'Letter' : 'A4',
      orientation: input.layout?.orientation === 'portrait' ? 'portrait' : 'landscape',
      cover: input.layout?.cover !== false,
      expandRows: input.layout?.expandRows !== false,
      appendix: input.layout?.appendix !== false,
    },
    lang: LANGUAGES[input.lang] ? input.lang : null,
    when: {
      freq: input.when?.freq, at: input.when?.at, minute: input.when?.minute != null ? Number(input.when.minute) : undefined,
      days: Array.isArray(input.when?.days) ? input.when.days.map(Number) : undefined,
      monthDay: input.when?.monthDay === 'last' ? 'last' : input.when?.monthDay != null ? Number(input.when.monthDay) : undefined,
      tz: input.when?.tz,
    },
    lastRun: existing?.lastRun || null,
  };
  for (const [k, v] of Object.entries(input.vars || {})) out.vars[String(k)] = (Array.isArray(v) ? v : [v]).map(String);
  if (input.split && input.split.variable) {
    out.split = {
      variable: String(input.split.variable),
      fallback: input.split.fallback === 'main' ? 'main' : 'skip',
      entries: (input.split.entries || []).map(e => ({ value: String(e.value), text: String(e.text || e.value), to: String(e.to || ''), enabled: e.enabled !== false })),
    };
  }
  if (!out.name) errors.push('Give the report a name.');
  if (!out.dashboard) errors.push('Choose a dashboard.');
  if (out.range.preset !== 'custom' && out.range.preset !== 'dashboard' && !PRESETS[out.range.preset]) errors.push('Choose the period.');
  if (out.range.preset === 'custom') {
    try { resolveRange(rangeExpressions(out.range), { tz: isTimeZone(out.when.tz) ? out.when.tz : 'UTC' }); } catch (e) { errors.push(`Period: ${e.message}`); }
  }
  errors.push(...validateWhen(out.when));
  const main = parseAddresses(out.to);
  const bad = badAddresses([...main, ...parseAddresses(out.cc), ...(out.split?.entries || []).flatMap(e => parseAddresses(e.to))]);
  if (bad.length) errors.push(`Check these addresses: ${bad.join(', ')}`);
  if (!out.split && !main.length) errors.push('Add at least one recipient.');
  if (out.split && !out.split.entries.some(e => e.enabled && (parseAddresses(e.to).length || (out.split.fallback === 'main' && main.length)))) errors.push('Add recipients for at least one value.');
  if (!out.attach.pdf && out.attach.data === 'none') errors.push('Attach the PDF, the table data, or both.');
  if (errors.length) throw new HttpError(400, errors.join('\n'));
  out.nextRunAt = out.enabled ? nextRun(out.when, Date.now()) : null;
  return out;
}

// ---- Routes -----------------------------------------------------------------------------------------------------
const routes = [];
const route = (method, pattern, handler, { open = false } = {}) => routes.push({ method, pattern: new RegExp(`^${pattern}$`), handler, open });

route('GET', '/api/session', async req => ({
  setup: !adminHash() && !store.envValue('ADMIN_PASSWORD'),
  authenticated: auth.checkSession(cookieOf(req)),
  version: PRODUCT.version,
}), { open: true });

route('POST', '/api/setup', async (req, res, body) => {
  if (adminHash() || store.envValue('ADMIN_PASSWORD')) throw new HttpError(409, 'The password is already set.');
  const problem = auth.passwordProblem(body.password);
  if (problem) throw new HttpError(400, problem);
  store.update(s => { s.admin.passwordHash = auth.hashPassword(body.password); });
  return { ok: true, cookie: auth.createSession() };
}, { open: true });

route('POST', '/api/login', async (req, res, body) => {
  const ip = req.socket.remoteAddress || '';
  if (!auth.loginAllowed(ip)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
  const fromEnv = store.envValue('ADMIN_PASSWORD');
  const ok = fromEnv
    ? auth.samePassword(body.password, fromEnv)
    : auth.verifyPassword(body.password || '', adminHash());
  if (!ok) { auth.loginFailed(ip); throw new HttpError(401, 'That password is not right.'); }
  auth.loginSucceeded(ip);
  return { ok: true, cookie: auth.createSession() };
}, { open: true });

route('POST', '/api/logout', async req => { auth.endSession(cookieOf(req)); return { ok: true, cookie: '' }; });

route('GET', '/api/overview', async () => {
  const st = store.get();
  return {
    product: { name: PRODUCT.name, version: PRODUCT.version, site: PRODUCT.site, buyUrl: PRODUCT.buyUrl, guide: PRODUCT.guide, support: PRODUCT.support, freeSchedules: PRODUCT.free.schedules, freeTestValues: PRODUCT.free.testValues, licensing: license.configured() },
    settings: settingsView(),
    license: license.view(st.license),
    schedules: st.schedules.map(scheduleView),
    busy: jobs.busy(),
    presets: Object.keys(PRESETS),
    languages: LANGUAGES,
    timeZones: listTimeZones(),
  };
});

route('POST', '/api/grafana/test', async (req, res, body) => {
  const s = store.effective().grafana;
  const locked = store.envLocked();
  const url = locked['grafana.url'] ? s.url : body.url ?? s.url;
  const token = locked['grafana.token'] ? s.token : body.token || s.token;
  const allowInvalidCert = locked['grafana.allowInvalidCert'] || body.allowInvalidCert === undefined ? !!s.allowInvalidCert : !!body.allowInvalidCert;
  const info = await grafanaClient({ url, token, allowInvalidCert }).check();
  if (body.save) {
    store.update(st => {
      if (!locked['grafana.url']) st.grafana.url = String(url).trim().replace(/\/+$/, '');
      if (!locked['grafana.token'] && body.token) st.grafana.token = String(body.token).trim();
      if (!locked['grafana.allowInvalidCert']) st.grafana.allowInvalidCert = allowInvalidCert;
      st.grafana.orgId = info.orgId;
      st.grafana.version = info.version;
    });
  }
  return info;
});

route('GET', '/api/dashboards', async req => {
  const q = new URL(req.url, 'http://x').searchParams.get('q') || '';
  const g = store.effective().grafana;
  return grafanaClient(g).search(q);
});

route('GET', '/api/dashboards/([^/]+)', async (req, res, body, m) => {
  const g = store.effective().grafana;
  const uid = decodeURIComponent(m[1]);
  const found = await grafanaClient(g).find(uid);
  if (!found) throw new HttpError(404, 'Grafana has no such dashboard, or the token cannot see it.');
  const browser = await launchBrowser();
  try {
    const info = await inspectDashboard(browser, { url: g.url, token: g.token, orgId: g.orgId, allowInvalidCert: g.allowInvalidCert }, uid);
    return { ...info, folder: found.folder };
  } finally {
    await browser.close();
  }
});

route('PUT', '/api/settings/mail', async (req, res, body) => {
  const locked = store.envLocked();
  store.update(s => {
    for (const k of ['host', 'port', 'security', 'user', 'password', 'fromName', 'fromAddress', 'allowInvalidCert']) {
      if (locked[`smtp.${k}`] || body[k] === undefined) continue;
      if (k === 'password' && body.password === '') continue; // empty means "keep the saved one"
      s.smtp[k] = k === 'port' ? Number(body[k]) : k === 'allowInvalidCert' ? !!body[k] : String(body[k]).trim();
    }
    if (body.clearPassword) s.smtp.password = '';
  });
  return settingsView();
});

route('POST', '/api/settings/mail/test', async (req, res, body) => {
  const smtp = store.effective().smtp;
  const problem = smtpProblem(smtp);
  if (problem) throw new HttpError(400, problem);
  const to = parseAddresses(body.to);
  if (!to.length || badAddresses(to).length) throw new HttpError(400, 'Enter the address to send the test to.');
  await verifySmtp(smtp);
  await sendMail(smtp, { to, subject: 'ReportShift test message', text: 'ReportShift can send mail through this server.\n' });
  return { ok: true };
});

route('PUT', '/api/settings/branding', async (req, res, body) => {
  if (body.logo !== undefined) store.saveLogo(body.logo);
  store.update(s => {
    if (body.company !== undefined) s.branding.company = String(body.company).trim().slice(0, 120);
    if (body.footer !== undefined) s.branding.footer = String(body.footer).trim().slice(0, 200);
    if (body.accent !== undefined) {
      if (!/^#[0-9a-f]{6}$/i.test(body.accent)) throw new HttpError(400, 'The colour must look like #2B4C6F.');
      s.branding.accent = body.accent;
    }
  });
  return settingsView();
});

route('GET', '/api/settings/branding/logo', async (req, res) => {
  const url = store.logoDataUrl();
  if (!url) throw new HttpError(404, 'No logo.');
  const [, type, data] = /^data:([^;]+);base64,(.*)$/.exec(url);
  send(res, 200, Buffer.from(data, 'base64'), type, type === 'image/svg+xml' ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" } : {});
});

route('PUT', '/api/settings/defaults', async (req, res, body) => {
  store.update(s => {
    if (body.tz !== undefined) { if (!isTimeZone(body.tz)) throw new HttpError(400, 'Unknown time zone.'); s.defaults.tz = body.tz; }
    if (body.lang !== undefined) { if (!LANGUAGES[body.lang]) throw new HttpError(400, 'Unknown language.'); s.defaults.lang = body.lang; }
    if (body.weekStart !== undefined) s.defaults.weekStart = [1, 6, 7].includes(Number(body.weekStart)) ? Number(body.weekStart) : 1;
    if (body.csvSeparator !== undefined) s.defaults.csvSeparator = body.csvSeparator === ';' ? ';' : ',';
    if (body.alertsTo !== undefined) {
      const list = parseAddresses(body.alertsTo);
      if (badAddresses(list).length) throw new HttpError(400, 'Check the alert address.');
      s.defaults.alertsTo = list.join(', ');
    }
  });
  return settingsView();
});

route('POST', '/api/when', async (req, res, body) => {
  const errors = validateWhen(body.when);
  return { errors, describe: errors.length ? null : describeWhen(body.when), upcoming: errors.length ? [] : upcoming(body.when, 3) };
});

route('POST', '/api/period', async (req, res, body) => {
  const tz = isTimeZone(body.tz) ? body.tz : store.get().defaults.tz;
  try {
    const range = resolveRange(rangeExpressions(body.range, body.dashboardTime), { tz, weekStart: store.get().defaults.weekStart });
    return { range, text: describeRange(range, tz, body.lang || store.get().defaults.lang) };
  } catch (e) {
    return { error: e.message };
  }
});

route('POST', '/api/schedules', async (req, res, body) => {
  const sc = cleanSchedule(body);
  store.update(s => { s.schedules.push(sc); });
  return scheduleView(sc);
});

route('PUT', '/api/schedules/([^/]+)', async (req, res, body, m) => {
  const existing = store.get().schedules.find(s => s.id === m[1]);
  if (!existing) throw new HttpError(404, 'This report no longer exists.');
  const sc = cleanSchedule(body, existing);
  store.update(s => { s.schedules = s.schedules.map(x => (x.id === sc.id ? sc : x)); });
  return scheduleView(sc);
});

route('POST', '/api/schedules/([^/]+)/enabled', async (req, res, body, m) => {
  const sc = store.update(s => {
    const x = s.schedules.find(y => y.id === m[1]);
    if (!x) throw new HttpError(404, 'This report no longer exists.');
    x.enabled = !!body.enabled;
    x.nextRunAt = x.enabled ? nextRun(x.when, Date.now()) : null;
    return x;
  });
  return scheduleView(sc);
});

route('DELETE', '/api/schedules/([^/]+)', async (req, res, body, m) => {
  store.update(s => { s.schedules = s.schedules.filter(x => x.id !== m[1]); });
  return { ok: true };
});

route('POST', '/api/schedules/([^/]+)/send', async (req, res, body, m) => {
  const sc = store.get().schedules.find(s => s.id === m[1]);
  if (!sc) throw new HttpError(404, 'This report no longer exists.');
  const testTo = body.testTo ? parseAddresses(body.testTo)[0] : null;
  if (body.testTo && (!testTo || badAddresses([testTo]).length)) throw new HttpError(400, 'Enter the address for the test.');
  // Someone is watching a manual send or a test: it fails at once instead of retrying for minutes like a scheduled run.
  const job = jobs.enqueue(`send:${sc.id}`, () => jobs.runSchedule(sc.id, { trigger: testTo ? 'test' : 'manual', testTo, retryDelays: [] }));
  if (body.wait) return job;
  job.catch(() => {});
  return { queued: true };
});

// The PDF a schedule would send now, for one value of the split variable.
route('POST', '/api/preview', async (req, res, body) => {
  const draft = cleanSchedule({ ...body.schedule, to: body.schedule?.to || 'preview@example.invalid', split: body.schedule?.split?.variable ? { ...body.schedule.split, entries: (body.schedule.split.entries || []).map(e => ({ ...e, to: e.to || 'preview@example.invalid' })) } : null });
  const list = jobs.deliveries(draft);
  const d = (body.value != null && list.find(x => x.value === body.value)) || list[0] || { value: null, text: null };
  const { tz, lang, range } = jobs.scheduleContext(draft);
  const built = await jobs.enqueue('preview', async () => {
    const browser = await launchBrowser();
    try {
      return await jobs.buildFiles(browser, { ...draft, attach: { pdf: true, data: 'none' } }, d, { range, tz, lang, pro: jobs.isPro() });
    } finally {
      await browser.close();
    }
  });
  const pdf = built.files[0];
  send(res, 200, pdf.content, 'application/pdf', { 'Content-Disposition': `inline; filename="${pdf.filename}"`, 'X-Report-Warnings': encodeURIComponent(built.warnings.join(' | ')) });
});

route('GET', '/api/history', async req => {
  const id = new URL(req.url, 'http://x').searchParams.get('schedule');
  return store.getHistory(id).slice(0, 200);
});

route('POST', '/api/license', async (req, res, body) => {
  const r = await license.activate(body.key);
  if (!r.ok) {
    const why = {
      empty: 'Paste your licence key.', invalid: 'Polar does not know this key. Check it in your Polar receipt.',
      revoked: 'This key is no longer active.', expired: 'This key has expired.', limit: 'This key is already used on as many installations as it allows.',
      network: 'Polar could not be reached. Check that the container can open https://api.polar.sh and try again.',
      not_configured: 'Licence keys are not on sale yet.',
    }[r.reason] || 'The key was not accepted.';
    throw new HttpError(400, why);
  }
  store.update(s => { s.license = r.record; });
  return license.view(r.record);
});

route('DELETE', '/api/license', async () => {
  store.update(s => { s.license = null; });
  return license.view(null);
});

// ---- Server -----------------------------------------------------------------------------------------------------
function serveStatic(req, res) {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  // The window uses the same Inter files as the PDF.
  const font = /^\/fonts\/(inter-(?:latin|polish)-\d{3}\.woff)$/.exec(path);
  if (font) return send(res, 200, readFileSync(join(FONTS, font[1])), 'font/woff', { 'Cache-Control': 'max-age=86400' });
  if (path === '/' || !extname(path)) path = '/index.html';
  const file = normalize(join(UI, path));
  if (!file.startsWith(UI) || !existsSync(file)) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  send(res, 200, readFileSync(file), TYPES[extname(file)] || 'application/octet-stream', { 'Cache-Control': 'no-cache' });
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/healthz') return send(res, 200, 'ok', 'text/plain; charset=utf-8');
    if (!url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain; charset=utf-8');
      return serveStatic(req, res);
    }
    try {
      const r = routes.find(x => x.method === req.method && x.pattern.test(url.pathname));
      if (!r) throw new HttpError(404, 'Not found.');
      // Changes need the window's own header: a page on another site cannot add it without the browser asking first.
      if (req.method !== 'GET' && req.headers['x-reportshift'] !== '1') throw new HttpError(403, 'Missing request header.');
      if (!r.open && !auth.checkSession(cookieOf(req))) throw new HttpError(401, 'Sign in again.');
      const body = req.method === 'GET' ? {} : await readBody(req);
      const result = await r.handler(req, res, body, url.pathname.match(r.pattern));
      if (res.headersSent) return;
      if (result && 'cookie' in result) {
        const { cookie, ...rest } = result;
        return send(res, 200, rest, undefined, { 'Set-Cookie': cookie ? sessionCookie(req, cookie) : sessionCookie(req, '', 0) });
      }
      send(res, 200, result ?? { ok: true });
    } catch (e) {
      const status = e.status || (e.name === 'GrafanaError' || e.constructor?.name === 'GrafanaError' ? 502 : 500);
      if (status >= 500 && status !== 502) console.error(e);
      if (!res.headersSent) send(res, status, { error: e.message || 'Something went wrong.' });
    }
  });
}

export async function start({ port = PORT, host = process.env.HOST || '0.0.0.0', clock = true } = {}) {
  store.load();
  store.effective(); // a secret's file that cannot be read stops the start with its name, not each report later
  store.envValue('ADMIN_PASSWORD');
  const key = store.envValue('REPORTSHIFT_LICENSE_KEY');
  if (key && store.get().license?.key !== key) {
    const r = await license.activate(key);
    if (r.ok) store.update(s => { s.license = r.record; });
    else console.warn(`REPORTSHIFT_LICENSE_KEY was not accepted (${r.reason}).`);
  }
  const server = createServer();
  await new Promise(resolve => server.listen(port, host, resolve));
  if (clock) jobs.startClock();
  console.log(`ReportShift ${PRODUCT.version} is listening on http://${host === '0.0.0.0' ? 'localhost' : host}:${server.address().port}`);
  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  start().catch(e => { console.error(e.message); process.exit(1); });
}
