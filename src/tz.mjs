// Wall-clock arithmetic in IANA time zones with Intl alone. A report set for 08:00 Europe/Warsaw must go out at
// 08:00 local time on both sides of a daylight-saving change, and "previous month" must start at local midnight.
const formatters = new Map();
const WEEKDAY = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

function formatter(tz) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', weekday: 'short',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formatters.set(tz, f);
  }
  return f;
}

export function isTimeZone(tz) {
  if (typeof tz !== 'string' || !tz) return false;
  try { formatter(tz); return true; } catch { return false; }
}

export function defaultTimeZone() {
  const env = process.env.TZ;
  if (env && isTimeZone(env)) return env;
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

// Calendar fields of an instant as a wall clock in tz shows them; weekday is ISO (Monday 1 … Sunday 7).
export function partsIn(ms, tz) {
  const o = {};
  for (const p of formatter(tz).formatToParts(new Date(ms))) o[p.type] = p.value;
  return {
    year: +o.year, month: +o.month, day: +o.day, hour: +o.hour % 24, minute: +o.minute, second: +o.second,
    ms: ((ms % 1000) + 1000) % 1000, weekday: WEEKDAY[o.weekday],
  };
}

// How far the wall clock in tz is ahead of UTC at an instant, in milliseconds.
export function offsetAt(ms, tz) {
  const p = partsIn(ms, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, p.ms) - ms;
}

// The instant at which a wall clock in tz shows the given fields. Fields may overflow (day 32 is the 1st of the
// next month). A time skipped by a daylight-saving jump resolves to the moment after the jump (02:30 on a
// spring-forward night is 03:30), a time that happens twice to its first occurrence.
export function fromParts({ year, month, day, hour = 0, minute = 0, second = 0, ms = 0 }, tz) {
  const wall = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const before = offsetAt(wall - 432e5, tz);
  const after = offsetAt(wall + 432e5, tz);
  const fits = [...new Set([before, after])].map(o => wall - o).filter(t => offsetAt(t, tz) === wall - t);
  return fits.length ? Math.min(...fits) : wall - before;
}

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function listTimeZones() {
  try { return Intl.supportedValuesOf('timeZone'); } catch { return ['UTC']; }
}
