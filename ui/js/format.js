// How the window writes dates, sizes and durations, and the plain words for periods, run results and triggers.
const cache = new Map();

function parts(ms, tz) {
  let f = cache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    cache.set(tz, f);
  }
  return Object.fromEntries(f.formatToParts(ms).map(p => [p.type, p.value]));
}

// "Mon 21 Dec, 08:00" in the given time zone; the year only when it is not this year.
export function dateTime(ms, tz, { weekday = true } = {}) {
  const p = parts(ms, tz);
  const year = p.year === parts(Date.now(), tz).year ? '' : ` ${p.year}`;
  return `${weekday ? `${p.weekday} ` : ''}${p.day} ${p.month}${year}, ${p.hour}:${p.minute}`;
}

export function day(ms, tz) {
  const p = parts(ms, tz);
  return `${p.day} ${p.month} ${p.year}`;
}

// "Europe/Warsaw" → "Warsaw": enough to say which clock a time is on.
export const zoneCity = tz => (tz && tz.includes('/') ? tz.split('/').pop().replace(/_/g, ' ') : tz || 'UTC');

export function size(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

export function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function list(items) {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

// The server's period presets, grouped the way people choose them.
export const PERIOD_GROUPS = [
  ['Whole periods', { yesterday: 'Yesterday', prevweek: 'Previous week', prevmonth: 'Previous month', prevquarter: 'Previous quarter', prevyear: 'Previous year' }],
  ['Up to the moment it runs', { today: 'Today so far', thisweek: 'This week so far', thismonth: 'This month so far', thisyear: 'This year so far' }],
  ['Rolling', { last24h: 'Last 24 hours', last7d: 'Last 7 days', last30d: 'Last 30 days' }],
];
export const PERIOD_LABELS = Object.assign({ dashboard: 'The dashboard’s own range', custom: 'Custom range' }, ...PERIOD_GROUPS.map(g => g[1]));

export const RUN_STATUS = {
  running: ['Running', 'running'],
  ok: ['Sent', 'ok'],
  partial: ['Partly sent', 'partial'],
  failed: ['Failed', 'failed'],
  blocked: ['Not sent', 'neutral'],
  missed: ['Missed', 'neutral'],
};

export const DELIVERY_STATUS = {
  sent: ['Sent', 'ok'],
  failed: ['Failed', 'failed'],
  skipped: ['Skipped', 'neutral'],
  pending: ['Not sent', 'neutral'],
};

export const TRIGGERS = { schedule: 'On schedule', manual: 'Sent now', test: 'Test' };

// Mail errors arrive in the words of the mail library or the server; the common ones, said plainly. Each names the
// mail server, because the history shows them away from the mail settings.
const MAIL_ERRORS = [
  [/STARTTLS/, 'This mail server does not offer STARTTLS. In the mail settings, set Security to TLS (usually port 465) or, for a server inside your network, to None.'],
  [/ECONNREFUSED/, 'Nothing answered at the mail server’s address and port.'],
  [/ENOTFOUND|EAI_AGAIN|getaddrinfo/, 'The mail server’s name was not found. Check its spelling, and that the container can look it up.'],
  [/Invalid login|EAUTH|\b535\b|authentication failed|not accepted/i, 'The mail server did not accept the user name or password.'],
  [/self[- ]signed|unable to verify|certificate/i, 'The mail server’s certificate is not trusted. For your own server inside your network, allow a self-signed certificate in the mail settings.'],
  [/wrong version number|ssl3_get_record|SSL routines|ECONNRESET/i, 'The mail security setting does not match the port: port 465 uses TLS, port 587 uses STARTTLS.'],
  [/ETIMEDOUT|ESOCKET|Greeting never received|timed? ?out/i, 'The mail server did not answer in time. A firewall may be blocking the port.'],
];

// { text, detail, mail }: mail is true when the message came from the mail server. ReportShift's own messages about
// Grafana are already plain and pass through unchanged.
export function mailError(message) {
  const m = String(message || '');
  const hit = !/Grafana/.test(m) && MAIL_ERRORS.find(([re]) => re.test(m));
  return hit ? { text: hit[1], detail: m, mail: true } : { text: m, detail: null, mail: false };
}

export const looksLikeEmail = s => /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/.test(String(s || '').trim());
export const addresses = text => [...new Set(String(text || '').split(/[\s,;]+/).map(s => s.trim()).filter(Boolean))];
