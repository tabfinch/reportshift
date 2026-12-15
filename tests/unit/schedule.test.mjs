import { test } from 'node:test';
import assert from 'node:assert/strict';
import { partsIn, offsetAt, fromParts, daysInMonth, isTimeZone } from '../../src/tz.mjs';
import { nextRun, upcoming, validateWhen, describeWhen } from '../../src/when.mjs';

const U = (...a) => Date.UTC(...a);
const iso = ms => new Date(ms).toISOString();
const WAW = 'Europe/Warsaw';

test('isTimeZone accepts IANA names only', () => {
  assert.equal(isTimeZone('Europe/Warsaw'), true);
  assert.equal(isTimeZone('UTC'), true);
  assert.equal(isTimeZone('Mars/Olympus'), false);
  assert.equal(isTimeZone(''), false);
  assert.equal(isTimeZone(undefined), false);
});

test('partsIn and offsetAt follow daylight saving', () => {
  const winter = partsIn(U(2026, 0, 15, 11, 30), WAW);
  assert.deepEqual([winter.year, winter.month, winter.day, winter.hour, winter.minute, winter.weekday], [2026, 1, 15, 12, 30, 4]);
  assert.equal(offsetAt(U(2026, 0, 15), WAW), 36e5);
  assert.equal(offsetAt(U(2026, 6, 15), WAW), 72e5);
  assert.equal(offsetAt(U(2026, 6, 15), 'America/New_York'), -4 * 36e5);
  assert.equal(partsIn(U(2026, 11, 13, 23, 0), WAW).weekday, 1); // Sunday 23:00 UTC is already Monday in Warsaw
});

test('partsIn midnight is hour 0, not 24', () => {
  const p = partsIn(U(2026, 0, 14, 23, 0), WAW);
  assert.equal(p.hour, 0);
  assert.equal(p.day, 15);
});

test('fromParts overflows days, months and hours', () => {
  assert.equal(iso(fromParts({ year: 2026, month: 1, day: 32 }, 'UTC')), '2026-02-01T00:00:00.000Z');
  assert.equal(iso(fromParts({ year: 2026, month: 13, day: 1 }, 'UTC')), '2027-01-01T00:00:00.000Z');
  assert.equal(iso(fromParts({ year: 2026, month: 3, day: 0 }, 'UTC')), '2026-02-28T00:00:00.000Z');
  assert.equal(iso(fromParts({ year: 2026, month: 12, day: 31, hour: 25 }, 'UTC')), '2027-01-01T01:00:00.000Z');
  assert.equal(iso(fromParts({ year: 2026, month: 2, day: 29 }, 'UTC')), '2026-03-01T00:00:00.000Z');
  // overflow in a zone: day 32 of October in Warsaw is 1 November, 00:00 CET
  assert.equal(iso(fromParts({ year: 2026, month: 10, day: 32 }, WAW)), '2026-10-31T23:00:00.000Z');
});

test('fromParts around daylight-saving changes', () => {
  // 2027-03-28: 02:00 jumps to 03:00 in Warsaw, so 02:30 does not exist and resolves to 03:30 CEST
  assert.equal(iso(fromParts({ year: 2027, month: 3, day: 28, hour: 2, minute: 30 }, WAW)), '2027-03-28T01:30:00.000Z');
  // 2026-10-25: 03:00 falls back to 02:00, 02:30 happens twice and resolves to the first one (CEST)
  assert.equal(iso(fromParts({ year: 2026, month: 10, day: 25, hour: 2, minute: 30 }, WAW)), '2026-10-25T00:30:00.000Z');
  // New York: 2027-03-14 02:30 does not exist, resolves to 03:30 EDT = 07:30 UTC
  assert.equal(iso(fromParts({ year: 2027, month: 3, day: 14, hour: 2, minute: 30 }, 'America/New_York')), '2027-03-14T07:30:00.000Z');
  assert.equal(iso(fromParts({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, 'America/New_York')), '2026-11-01T05:30:00.000Z');
});

test('fromParts is the inverse of partsIn on ordinary instants', () => {
  for (const tz of [WAW, 'America/New_York', 'Asia/Kolkata', 'UTC']) {
    const ms = U(2026, 7, 9, 13, 45, 12, 345);
    const p = partsIn(ms, tz);
    assert.equal(fromParts(p, tz), ms, tz);
  }
});

test('daysInMonth', () => {
  assert.equal(daysInMonth(2026, 2), 28);
  assert.equal(daysInMonth(2028, 2), 29);
  assert.equal(daysInMonth(2026, 11), 30);
  assert.equal(daysInMonth(2026, 12), 31);
});

test('daily 08:00 in Warsaw is 07:00 UTC in winter and 06:00 UTC in summer, across both changes', () => {
  const w = { freq: 'daily', at: '08:00', tz: WAW };
  assert.deepEqual(upcoming(w, 4, U(2026, 9, 23, 12)).map(iso), [
    '2026-10-24T06:00:00.000Z', // CEST
    '2026-10-25T07:00:00.000Z', // CET, the night the clocks went back
    '2026-10-26T07:00:00.000Z',
    '2026-10-27T07:00:00.000Z',
  ]);
  assert.deepEqual(upcoming(w, 4, U(2027, 2, 26, 12)).map(iso), [
    '2027-03-27T07:00:00.000Z', // CET
    '2027-03-28T06:00:00.000Z', // CEST, the day the clocks went forward
    '2027-03-29T06:00:00.000Z',
    '2027-03-30T06:00:00.000Z',
  ]);
});

test('a 02:30 run on the spring-forward night fires after the jump, and once', () => {
  const w = { freq: 'daily', at: '02:30', tz: WAW };
  assert.deepEqual(upcoming(w, 3, U(2027, 2, 27, 12)).map(iso), [
    '2027-03-28T01:30:00.000Z', // 03:30 CEST
    '2027-03-29T00:30:00.000Z', // 02:30 CEST
    '2027-03-30T00:30:00.000Z',
  ]);
});

test('a 02:30 run on the fall-back night fires once', () => {
  const w = { freq: 'daily', at: '02:30', tz: WAW };
  assert.deepEqual(upcoming(w, 3, U(2026, 9, 24, 12)).map(iso), [
    '2026-10-25T00:30:00.000Z',
    '2026-10-26T01:30:00.000Z',
    '2026-10-27T01:30:00.000Z',
  ]);
});

test('daily in New York across both changes', () => {
  const w = { freq: 'daily', at: '08:00', tz: 'America/New_York' };
  assert.deepEqual(upcoming(w, 3, U(2027, 2, 12, 20)).map(iso), [
    '2027-03-13T13:00:00.000Z', // EST
    '2027-03-14T12:00:00.000Z', // EDT
    '2027-03-15T12:00:00.000Z',
  ]);
  assert.deepEqual(upcoming(w, 3, U(2026, 9, 31, 20)).map(iso), [
    '2026-11-01T13:00:00.000Z', // the clocks went back at 02:00, so already EST
    '2026-11-02T13:00:00.000Z',
    '2026-11-03T13:00:00.000Z',
  ]);
  // the zone's own spring-forward gap
  assert.equal(iso(nextRun({ freq: 'daily', at: '02:30', tz: 'America/New_York' }, U(2027, 2, 13, 12))), '2027-03-14T07:30:00.000Z');
});

test('nextRun is strictly after the given instant', () => {
  const w = { freq: 'daily', at: '08:00', tz: 'UTC' };
  assert.equal(iso(nextRun(w, U(2026, 11, 15, 7, 59, 59, 999))), '2026-12-15T08:00:00.000Z');
  assert.equal(iso(nextRun(w, U(2026, 11, 15, 8, 0, 0, 0))), '2026-12-16T08:00:00.000Z');
});

test('hourly', () => {
  const w = { freq: 'hourly', minute: 15, tz: WAW };
  assert.deepEqual(upcoming(w, 3, U(2026, 11, 15, 12, 20)).map(iso), ['2026-12-15T13:15:00.000Z', '2026-12-15T14:15:00.000Z', '2026-12-15T15:15:00.000Z']);
  assert.equal(iso(nextRun(w, U(2026, 11, 15, 12, 10))), '2026-12-15T12:15:00.000Z');
  assert.equal(iso(nextRun({ freq: 'hourly', minute: 0, tz: 'UTC' }, U(2026, 11, 15, 12))), '2026-12-15T13:00:00.000Z');
  // one run per hour through the spring-forward night: 00:30, 01:30 UTC, then 02:30 UTC ...
  assert.deepEqual(upcoming({ freq: 'hourly', minute: 30, tz: WAW }, 3, U(2027, 2, 28, 0, 0)).map(iso), ['2027-03-28T00:30:00.000Z', '2027-03-28T01:30:00.000Z', '2027-03-28T02:30:00.000Z']);
});

test('weekdays skip Saturday and Sunday', () => {
  const w = { freq: 'weekdays', at: '09:00', tz: 'UTC' };
  // Friday 2026-12-04, then Monday
  assert.deepEqual(upcoming(w, 3, U(2026, 11, 4, 12)).map(iso), ['2026-12-07T09:00:00.000Z', '2026-12-08T09:00:00.000Z', '2026-12-09T09:00:00.000Z']);
  assert.equal(iso(nextRun(w, U(2026, 11, 4, 8))), '2026-12-04T09:00:00.000Z');
});

test('weekly on several days', () => {
  const w = { freq: 'weekly', days: [4, 1], at: '09:00', tz: 'UTC' }; // Thursday and Monday, unsorted
  assert.deepEqual(upcoming(w, 4, U(2026, 11, 15, 12)).map(iso), [
    '2026-12-17T09:00:00.000Z', '2026-12-21T09:00:00.000Z', '2026-12-24T09:00:00.000Z', '2026-12-28T09:00:00.000Z',
  ]);
  const sunday = { freq: 'weekly', days: [7], at: '23:30', tz: WAW };
  assert.equal(iso(nextRun(sunday, U(2026, 11, 15, 12))), '2026-12-20T22:30:00.000Z');
});

test('monthly on a day number, the 31st falls on the last day of shorter months', () => {
  const w = { freq: 'monthly', monthDay: 31, at: '09:00', tz: 'UTC' };
  assert.deepEqual(upcoming(w, 4, U(2026, 9, 31, 10)).map(iso), [
    '2026-11-30T09:00:00.000Z', '2026-12-31T09:00:00.000Z', '2027-01-31T09:00:00.000Z', '2027-02-28T09:00:00.000Z',
  ]);
  assert.equal(iso(nextRun(w, U(2028, 0, 31, 10))), '2028-02-29T09:00:00.000Z'); // leap year
  const first = { freq: 'monthly', monthDay: 1, at: '06:00', tz: WAW };
  assert.deepEqual(upcoming(first, 2, U(2026, 9, 1, 12)).map(iso), ['2026-11-01T05:00:00.000Z', '2026-12-01T05:00:00.000Z']);
});

test('monthly on the last day', () => {
  const w = { freq: 'monthly', monthDay: 'last', at: '07:30', tz: 'UTC' };
  assert.deepEqual(upcoming(w, 4, U(2027, 0, 15)).map(iso), [
    '2027-01-31T07:30:00.000Z', '2027-02-28T07:30:00.000Z', '2027-03-31T07:30:00.000Z', '2027-04-30T07:30:00.000Z',
  ]);
});

test('upcoming returns nothing for an invalid schedule', () => {
  assert.deepEqual(upcoming({ freq: 'daily', at: 'x', tz: 'UTC' }, 3, 0), []);
  assert.equal(nextRun(null), null);
});

test('validateWhen', () => {
  assert.deepEqual(validateWhen({ freq: 'daily', at: '08:00', tz: 'UTC' }), []);
  assert.deepEqual(validateWhen({ freq: 'hourly', minute: 0, tz: 'UTC' }), []);
  assert.deepEqual(validateWhen({ freq: 'weekly', days: [1, 7], at: '00:00', tz: 'UTC' }), []);
  assert.deepEqual(validateWhen({ freq: 'monthly', monthDay: 'last', at: '23:59', tz: 'UTC' }), []);
  assert.equal(validateWhen(null).length, 2);
  assert.equal(validateWhen({ freq: 'yearly', tz: 'UTC' }).length, 1);
  assert.match(validateWhen({ freq: 'daily', at: '24:00', tz: 'UTC' })[0], /HH:MM/);
  assert.match(validateWhen({ freq: 'daily', at: '8:60', tz: 'UTC' })[0], /HH:MM/);
  assert.match(validateWhen({ freq: 'daily', tz: 'UTC' })[0], /HH:MM/);
  assert.match(validateWhen({ freq: 'hourly', minute: 60, tz: 'UTC' })[0], /minute/);
  assert.match(validateWhen({ freq: 'hourly', minute: '5', tz: 'UTC' })[0], /minute/);
  assert.match(validateWhen({ freq: 'weekly', days: [], at: '08:00', tz: 'UTC' })[0], /day of the week/);
  assert.match(validateWhen({ freq: 'weekly', days: [0], at: '08:00', tz: 'UTC' })[0], /day of the week/);
  assert.match(validateWhen({ freq: 'weekly', days: [8], at: '08:00', tz: 'UTC' })[0], /day of the week/);
  assert.match(validateWhen({ freq: 'monthly', monthDay: 32, at: '08:00', tz: 'UTC' })[0], /day of the month/);
  assert.match(validateWhen({ freq: 'monthly', monthDay: 0, at: '08:00', tz: 'UTC' })[0], /day of the month/);
  assert.match(validateWhen({ freq: 'daily', at: '08:00', tz: 'Nowhere/Land' })[0], /time zone/);
  assert.match(validateWhen({ freq: 'daily', at: '08:00' })[0], /time zone/);
});

test('describeWhen', () => {
  const tz = 'UTC';
  assert.equal(describeWhen({ freq: 'hourly', minute: 5, tz }), 'Every hour at :05');
  assert.equal(describeWhen({ freq: 'daily', at: '08:00', tz }), 'Every day at 08:00');
  assert.equal(describeWhen({ freq: 'weekdays', at: '08:00', tz }), 'Monday to Friday at 08:00');
  assert.equal(describeWhen({ freq: 'weekly', days: [1], at: '08:00', tz }), 'Mondays at 08:00');
  assert.equal(describeWhen({ freq: 'weekly', days: [4, 1], at: '08:00', tz }), 'Mondays and Thursdays at 08:00');
  assert.equal(describeWhen({ freq: 'weekly', days: [5, 1, 3], at: '08:00', tz }), 'Mondays, Wednesdays and Fridays at 08:00');
  assert.equal(describeWhen({ freq: 'monthly', monthDay: 'last', at: '07:30', tz }), 'On the last day of each month at 07:30');
  for (const [n, s] of [[1, '1st'], [2, '2nd'], [3, '3rd'], [4, '4th'], [11, '11th'], [12, '12th'], [13, '13th'], [21, '21st'], [22, '22nd'], [23, '23rd'], [31, '31st']]) {
    assert.equal(describeWhen({ freq: 'monthly', monthDay: n, at: '08:00', tz }), `On the ${s} of each month at 08:00`);
  }
  assert.equal(describeWhen({ freq: 'daily', at: 'nope', tz }), 'Not scheduled');
});
