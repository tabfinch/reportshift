// When a schedule fires. Kept to the shapes people ask for (every day at, on weekdays, on chosen weekdays, on a
// day of the month, every hour) rather than cron syntax, so the window can say it back in plain words.
import { partsIn, fromParts, daysInMonth, isTimeZone } from './tz.mjs';

export const FREQUENCIES = ['hourly', 'daily', 'weekdays', 'weekly', 'monthly'];

function hhmm(at) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(at || ''));
  return m ? { hour: +m[1], minute: +m[2] } : null;
}

export function validateWhen(w) {
  const errors = [];
  if (!w || !FREQUENCIES.includes(w.freq)) errors.push('Choose how often the report goes out.');
  else {
    if (w.freq === 'hourly') {
      if (!(Number.isInteger(w.minute) && w.minute >= 0 && w.minute < 60)) errors.push('Choose the minute past each hour.');
    } else if (!hhmm(w.at)) errors.push('Enter the time as HH:MM, for example 08:00.');
    if (w.freq === 'weekly' && !(Array.isArray(w.days) && w.days.length && w.days.every(d => Number.isInteger(d) && d >= 1 && d <= 7))) errors.push('Pick at least one day of the week.');
    if (w.freq === 'monthly' && !(w.monthDay === 'last' || (Number.isInteger(w.monthDay) && w.monthDay >= 1 && w.monthDay <= 31))) errors.push('Pick the day of the month.');
  }
  if (!isTimeZone(w?.tz)) errors.push('Choose a time zone.');
  return errors;
}

function dayMatches(w, p) {
  if (w.freq === 'daily') return true;
  if (w.freq === 'weekdays') return p.weekday <= 5;
  if (w.freq === 'weekly') return w.days.includes(p.weekday);
  const last = daysInMonth(p.year, p.month);
  const want = w.monthDay === 'last' ? last : Math.min(w.monthDay, last); // the 31st falls on the 30th in November
  return p.day === want;
}

// The first moment strictly after `after` at which the schedule fires.
export function nextRun(w, after = Date.now()) {
  if (validateWhen(w).length) return null;
  if (w.freq === 'hourly') {
    const p = partsIn(after, w.tz);
    let t = fromParts({ year: p.year, month: p.month, day: p.day, hour: p.hour, minute: w.minute }, w.tz);
    while (t <= after) t += 36e5;
    return t;
  }
  const { hour, minute } = hhmm(w.at);
  const today = partsIn(after, w.tz);
  for (let i = 0; i < 400; i++) {
    const day = partsIn(fromParts({ year: today.year, month: today.month, day: today.day + i, hour: 12 }, w.tz), w.tz);
    if (!dayMatches(w, day)) continue;
    const t = fromParts({ year: day.year, month: day.month, day: day.day, hour, minute }, w.tz);
    if (t > after) return t;
  }
  return null;
}

export function upcoming(w, count = 3, after = Date.now()) {
  const out = [];
  let t = after;
  while (out.length < count) {
    t = nextRun(w, t);
    if (t == null) break;
    out.push(t);
  }
  return out;
}

const DAY_NAMES = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];

function ordinal(n) {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
  return n + s;
}

// "Mondays and Thursdays at 08:00", "On the last day of each month at 07:30".
export function describeWhen(w) {
  if (validateWhen(w).length) return 'Not scheduled';
  if (w.freq === 'hourly') return `Every hour at :${String(w.minute).padStart(2, '0')}`;
  const at = `at ${w.at}`;
  if (w.freq === 'daily') return `Every day ${at}`;
  if (w.freq === 'weekdays') return `Monday to Friday ${at}`;
  if (w.freq === 'weekly') {
    const names = [...w.days].sort().map(d => DAY_NAMES[d - 1]);
    const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0];
    return `${list} ${at}`;
  }
  return w.monthDay === 'last' ? `On the last day of each month ${at}` : `On the ${ordinal(w.monthDay)} of each month ${at}`;
}
