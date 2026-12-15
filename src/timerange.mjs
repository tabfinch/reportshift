// Grafana's relative time syntax (now-7d, now-1M/M, …) resolved to absolute instants in the report's time zone.
// Reports pass the resolved instants to Grafana, so the cover, the e-mail and every panel show the same period
// even when a run splits into many PDFs over several minutes.
import { partsIn, fromParts, daysInMonth } from './tz.mjs';

export const PRESETS = {
  last24h: ['now-24h', 'now'],
  today: ['now/d', 'now'],
  yesterday: ['now-1d/d', 'now-1d/d'],
  last7d: ['now-7d', 'now'],
  thisweek: ['now/w', 'now'],
  prevweek: ['now-1w/w', 'now-1w/w'],
  last30d: ['now-30d', 'now'],
  thismonth: ['now/M', 'now'],
  prevmonth: ['now-1M/M', 'now-1M/M'],
  prevquarter: ['now-1Q/Q', 'now-1Q/Q'],
  thisyear: ['now/y', 'now'],
  prevyear: ['now-1y/y', 'now-1y/y'],
};

const UNIT = /^[smhdwMQy]$/;

function add(ms, n, unit, tz) {
  if (unit === 's') return ms + n * 1e3;
  if (unit === 'm') return ms + n * 6e4;
  if (unit === 'h') return ms + n * 36e5;
  const p = partsIn(ms, tz);
  let { year, month, day } = p;
  if (unit === 'd') day += n;
  else if (unit === 'w') day += 7 * n;
  else {
    month += unit === 'M' ? n : unit === 'Q' ? 3 * n : 0;
    year += unit === 'y' ? n : 0;
    const first = new Date(Date.UTC(year, month - 1, 1));
    year = first.getUTCFullYear();
    month = first.getUTCMonth() + 1;
    day = Math.min(day, daysInMonth(year, month)); // 31 January + 1 month is the last day of February
  }
  return fromParts({ year, month, day, hour: p.hour, minute: p.minute, second: p.second, ms: p.ms }, tz);
}

function startOf(ms, unit, tz, weekStart) {
  const p = partsIn(ms, tz);
  const f = { year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute, second: p.second };
  if (unit === 's') return fromParts(f, tz);
  f.second = 0;
  if (unit === 'm') return fromParts(f, tz);
  f.minute = 0;
  if (unit === 'h') return fromParts(f, tz);
  f.hour = 0;
  if (unit === 'w') f.day -= (p.weekday - weekStart + 7) % 7;
  if (unit === 'M' || unit === 'Q' || unit === 'y') f.day = 1;
  if (unit === 'Q') f.month = Math.floor((p.month - 1) / 3) * 3 + 1;
  if (unit === 'y') f.month = 1;
  return fromParts(f, tz);
}

// One end of a range: "now" with steps such as -7d, +1h and /M, an epoch in milliseconds, or an ISO date.
// roundUp makes /unit mean the end of that unit, as Grafana does for the "to" end.
export function resolveTime(expr, { now = Date.now(), tz = 'UTC', roundUp = false, weekStart = 1 } = {}) {
  const s = String(expr ?? '').trim();
  if (/^\d{10,}$/.test(s)) return Number(s);
  if (!s.startsWith('now')) {
    const t = Date.parse(s);
    if (Number.isNaN(t)) throw new Error(`Not a time: "${s}"`);
    return t;
  }
  let t = now;
  const steps = s.slice(3);
  const re = /([+-])(\d+)([a-zA-Z])|\/([a-zA-Z])/y;
  let pos = 0;
  while (pos < steps.length) {
    re.lastIndex = pos;
    const m = re.exec(steps);
    if (!m) throw new Error(`Not a time: "${s}"`);
    const unit = m[3] || m[4];
    if (!UNIT.test(unit)) throw new Error(`Unknown unit "${unit}" in "${s}"`);
    if (m[4]) {
      t = startOf(t, unit, tz, weekStart);
      if (roundUp) t = add(t, 1, unit, tz) - 1;
    } else {
      t = add(t, (m[1] === '-' ? -1 : 1) * Number(m[2]), unit, tz);
    }
    pos = re.lastIndex;
  }
  return t;
}

// The period a report covers: a preset, the dashboard's own saved range, or a custom pair of expressions.
export function rangeExpressions(range, dashboardTime) {
  if (!range || range.preset === 'dashboard') return dashboardTime || { from: 'now-6h', to: 'now' };
  if (range.preset === 'custom') return { from: range.from, to: range.to };
  const p = PRESETS[range.preset];
  if (!p) throw new Error(`Unknown time range "${range.preset}"`);
  return { from: p[0], to: p[1] };
}

export function resolveRange(exprs, opts = {}) {
  const from = resolveTime(exprs.from, { ...opts, roundUp: false });
  const to = resolveTime(exprs.to, { ...opts, roundUp: true });
  if (!(from < to)) throw new Error('The time range ends before it starts');
  return { from, to };
}

function isMidnight(ms, tz) {
  const p = partsIn(ms, tz);
  return p.hour === 0 && p.minute === 0 && p.second === 0 && p.ms === 0;
}

// A period as people write it: "1–30 November 2026" for whole days, with times otherwise.
export function describeRange({ from, to }, tz, locale = 'en-US') {
  const wholeDays = isMidnight(from, tz) && isMidnight(to + 1, tz);
  if (wholeDays) {
    const fmt = new Intl.DateTimeFormat(locale, { timeZone: tz, day: 'numeric', month: 'long', year: 'numeric' });
    const last = to;
    if (fmt.format(from) === fmt.format(last)) {
      return new Intl.DateTimeFormat(locale, { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(from);
    }
    return fmt.formatRange(from, last);
  }
  const fmt = new Intl.DateTimeFormat(locale, { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: locale === 'en-US' ? 'h12' : 'h23' });
  return fmt.formatRange(from, to);
}
