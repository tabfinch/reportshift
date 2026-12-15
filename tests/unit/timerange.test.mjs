import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTime, resolveRange, rangeExpressions, describeRange, PRESETS } from '../../src/timerange.mjs';

const U = (...a) => Date.UTC(...a);
const iso = ms => new Date(ms).toISOString();
const tz = 'Europe/Warsaw';
const NOW = U(2026, 10, 18, 10, 30); // Wednesday 18 November 2026, 11:30 in Warsaw (CET)
const at = (expr, extra = {}) => iso(resolveTime(expr, { now: NOW, tz, ...extra }));

test('plain now and relative steps', () => {
  assert.equal(at('now'), '2026-11-18T10:30:00.000Z');
  assert.equal(at('now-7d'), '2026-11-11T10:30:00.000Z');
  assert.equal(at('now-24h'), '2026-11-17T10:30:00.000Z');
  assert.equal(at('now+1h'), '2026-11-18T11:30:00.000Z');
  assert.equal(at('now-90m'), '2026-11-18T09:00:00.000Z');
  assert.equal(at('now-30s'), '2026-11-18T10:29:30.000Z');
  assert.equal(at('now-1w'), '2026-11-11T10:30:00.000Z');
  assert.equal(at('now-1d-2h'), '2026-11-17T08:30:00.000Z');
});

test('day steps keep the wall clock across a daylight-saving change, hour steps do not', () => {
  const now = U(2026, 9, 25, 23, 30); // Monday 26 October, 00:30 CET: the day before had 25 hours
  assert.equal(iso(resolveTime('now-1d', { now, tz })), '2026-10-24T22:30:00.000Z'); // 00:30 CEST on Sunday
  assert.equal(iso(resolveTime('now-24h', { now, tz })), '2026-10-24T23:30:00.000Z');
});

test('now/d is local midnight', () => {
  assert.equal(at('now/d'), '2026-11-17T23:00:00.000Z');
  assert.equal(at('now/d', { tz: 'UTC' }), '2026-11-18T00:00:00.000Z');
  assert.equal(at('now/d', { tz: 'America/New_York' }), '2026-11-18T05:00:00.000Z');
  // in summer the same midnight is two hours before UTC midnight
  assert.equal(iso(resolveTime('now/d', { now: U(2026, 6, 10, 12), tz })), '2026-07-09T22:00:00.000Z');
});

test('small units round to the minute and hour', () => {
  assert.equal(at('now/h'), '2026-11-18T10:00:00.000Z');
  assert.equal(at('now/m', { now: U(2026, 10, 18, 10, 30, 45, 123) }), '2026-11-18T10:30:00.000Z');
  assert.equal(at('now/s', { now: U(2026, 10, 18, 10, 30, 45, 123) }), '2026-11-18T10:30:45.000Z');
});

test('now-1d/d: both ends of yesterday', () => {
  const r = resolveRange({ from: 'now-1d/d', to: 'now-1d/d' }, { now: NOW, tz });
  assert.equal(iso(r.from), '2026-11-16T23:00:00.000Z');
  assert.equal(iso(r.to), '2026-11-17T22:59:59.999Z');
});

test('now-1M/M is the whole previous month in local time', () => {
  const r = resolveRange({ from: 'now-1M/M', to: 'now-1M/M' }, { now: NOW, tz });
  assert.equal(iso(r.from), '2026-09-30T22:00:00.000Z'); // 1 October 00:00 CEST
  assert.equal(iso(r.to), '2026-10-31T22:59:59.999Z'); // 31 October 23:59:59.999 CET
});

test('now-1Q/Q is the whole previous quarter', () => {
  const r = resolveRange({ from: 'now-1Q/Q', to: 'now-1Q/Q' }, { now: NOW, tz });
  assert.equal(iso(r.from), '2026-06-30T22:00:00.000Z'); // 1 July 00:00 CEST
  assert.equal(iso(r.to), '2026-09-30T21:59:59.999Z'); // 30 September 23:59:59.999 CEST
  assert.equal(at('now/Q'), '2026-09-30T22:00:00.000Z'); // current quarter starts 1 October
});

test('now-1y/y and now/y', () => {
  const r = resolveRange({ from: 'now-1y/y', to: 'now-1y/y' }, { now: NOW, tz });
  assert.equal(iso(r.from), '2024-12-31T23:00:00.000Z');
  assert.equal(iso(r.to), '2025-12-31T22:59:59.999Z');
  assert.equal(at('now/y'), '2025-12-31T23:00:00.000Z');
});

test('now/w depends on the first day of the week', () => {
  // 18 November 2026 is a Wednesday
  assert.equal(at('now/w'), '2026-11-15T23:00:00.000Z'); // Monday 16 (default)
  assert.equal(at('now/w', { weekStart: 1 }), '2026-11-15T23:00:00.000Z');
  assert.equal(at('now/w', { weekStart: 6 }), '2026-11-13T23:00:00.000Z'); // Saturday 14
  assert.equal(at('now/w', { weekStart: 7 }), '2026-11-14T23:00:00.000Z'); // Sunday 15
  // when today is the first day, the week starts today
  assert.equal(iso(resolveTime('now/w', { now: U(2026, 10, 15, 12), tz, weekStart: 7 })), '2026-11-14T23:00:00.000Z');
  const prev = resolveRange({ from: 'now-1w/w', to: 'now-1w/w' }, { now: NOW, tz, weekStart: 7 });
  assert.equal(iso(prev.from), '2026-11-07T23:00:00.000Z');
  assert.equal(iso(prev.to), '2026-11-14T22:59:59.999Z');
});

test('month arithmetic clamps to the last day of the shorter month', () => {
  const jan31 = U(2027, 0, 31, 10, 0);
  assert.equal(iso(resolveTime('now+1M', { now: jan31, tz })), '2027-02-28T10:00:00.000Z');
  assert.equal(iso(resolveTime('now+1M', { now: U(2028, 0, 31, 10, 0), tz })), '2028-02-29T10:00:00.000Z');
  assert.equal(iso(resolveTime('now-1M', { now: U(2027, 2, 31, 10, 0), tz })), '2027-02-28T11:00:00.000Z'); // 12:00 CEST on the 31st is 12:00 CET on the 28th
  assert.equal(iso(resolveTime('now+1M', { now: U(2026, 11, 15, 10, 0), tz })), '2027-01-15T10:00:00.000Z');
  assert.equal(iso(resolveTime('now-1y', { now: U(2028, 1, 29, 10, 0), tz })), '2027-02-28T10:00:00.000Z');
  assert.equal(iso(resolveTime('now+1Q', { now: U(2026, 10, 30, 10, 0), tz })), '2027-02-28T10:00:00.000Z');
});

test('epoch milliseconds and ISO strings', () => {
  assert.equal(resolveTime('1700000000000', { now: NOW, tz }), 1700000000000);
  assert.equal(resolveTime(1700000000000, { now: NOW, tz }), 1700000000000);
  assert.equal(at('2026-11-01T00:00:00Z'), '2026-11-01T00:00:00.000Z');
  assert.equal(at('2026-11-01T12:00:00+01:00'), '2026-11-01T11:00:00.000Z');
  assert.equal(at('2026-11-01T00:00:00Z', { roundUp: true }), '2026-11-01T00:00:00.000Z');
});

test('bad input throws', () => {
  for (const bad of ['garbage', 'nowish', 'now-', 'now-7', 'now-7dd', 'now//d', '', null, undefined]) {
    assert.throws(() => resolveTime(bad, { now: NOW, tz }), /Not a time/, String(bad));
  }
  assert.throws(() => resolveTime('now-7x', { now: NOW, tz }), /Unknown unit "x"/);
  assert.throws(() => resolveTime('now/x', { now: NOW, tz }), /Unknown unit "x"/);
});

test('a range that ends before or when it starts throws', () => {
  assert.throws(() => resolveRange({ from: 'now', to: 'now-1h' }, { now: NOW, tz }), /ends before it starts/);
  assert.throws(() => resolveRange({ from: 'now', to: 'now' }, { now: NOW, tz }), /ends before it starts/);
  assert.throws(() => resolveRange({ from: 'now/d', to: 'now/d-1d' }, { now: NOW, tz }), /ends before it starts/);
  assert.throws(() => resolveRange({ from: 'bad', to: 'now' }, { now: NOW, tz }), /Not a time/);
});

test('today so far: from midnight to now', () => {
  const r = resolveRange({ from: 'now/d', to: 'now' }, { now: NOW, tz });
  assert.deepEqual([iso(r.from), iso(r.to)], ['2026-11-17T23:00:00.000Z', '2026-11-18T10:30:00.000Z']);
});

test('every preset resolves to a non-empty range that ends by the end of its unit', () => {
  for (const [name, [from, to]] of Object.entries(PRESETS)) {
    const r = resolveRange(rangeExpressions({ preset: name }), { now: NOW, tz });
    assert.ok(r.from < r.to, name);
    assert.equal(r.from, resolveTime(from, { now: NOW, tz }), name);
    assert.ok(r.to <= U(2027, 0, 1), name);
  }
  assert.ok(Object.keys(PRESETS).length >= 12);
});

test('last-period presets cover whole local days', () => {
  const day = r => [iso(r.from), iso(r.to)];
  const r = name => resolveRange(rangeExpressions({ preset: name }), { now: NOW, tz });
  assert.deepEqual(day(r('yesterday')), ['2026-11-16T23:00:00.000Z', '2026-11-17T22:59:59.999Z']);
  assert.deepEqual(day(r('prevmonth')), ['2026-09-30T22:00:00.000Z', '2026-10-31T22:59:59.999Z']);
  assert.deepEqual(day(r('prevquarter')), ['2026-06-30T22:00:00.000Z', '2026-09-30T21:59:59.999Z']);
  assert.deepEqual(day(r('prevweek')), ['2026-11-08T23:00:00.000Z', '2026-11-15T22:59:59.999Z']);
  assert.deepEqual(day(r('last7d')), ['2026-11-11T10:30:00.000Z', '2026-11-18T10:30:00.000Z']);
  assert.deepEqual(day(r('thismonth')), ['2026-10-31T23:00:00.000Z', '2026-11-18T10:30:00.000Z']);
});

test('rangeExpressions', () => {
  assert.deepEqual(rangeExpressions({ preset: 'dashboard' }, { from: 'now-1h', to: 'now' }), { from: 'now-1h', to: 'now' });
  assert.deepEqual(rangeExpressions(null, null), { from: 'now-6h', to: 'now' });
  assert.deepEqual(rangeExpressions({ preset: 'dashboard' }), { from: 'now-6h', to: 'now' });
  assert.deepEqual(rangeExpressions({ preset: 'custom', from: 'now-3d', to: 'now-1d' }), { from: 'now-3d', to: 'now-1d' });
  assert.deepEqual(rangeExpressions({ preset: 'last7d' }), { from: 'now-7d', to: 'now' });
  assert.throws(() => rangeExpressions({ preset: 'nope' }), /Unknown time range "nope"/);
});

const plain = s => s.replace(/\s/g, ' '); // ICU writes a narrow no-break space before AM/PM
// Newer ICU (Node 22 on GitHub's runners) writes "1 – 31 October 2026" where Node 22.12 writes "1–31 October 2026";
// both are right, so the spaces round a range's dash are not compared.
const range = s => plain(s).replace(/ *– */g, '–');

test('describeRange for whole days', () => {
  const month = resolveRange({ from: 'now-1M/M', to: 'now-1M/M' }, { now: NOW, tz });
  assert.equal(range(describeRange(month, tz)), 'October 1–31, 2026');
  assert.equal(range(describeRange(month, tz, 'en-GB')), '1–31 October 2026');
  assert.equal(range(describeRange(month, tz, 'pl-PL')), '1–31 października 2026');
  assert.equal(range(describeRange(month, tz, 'de-DE')), '1.–31. Oktober 2026');
  const year = resolveRange({ from: 'now-1y/y', to: 'now-1y/y' }, { now: NOW, tz });
  assert.equal(range(describeRange(year, tz)), 'January 1–December 31, 2025');
});

test('describeRange for a single whole day names the weekday', () => {
  const y = resolveRange({ from: 'now-1d/d', to: 'now-1d/d' }, { now: NOW, tz });
  assert.equal(plain(describeRange(y, tz)), 'Tuesday, November 17, 2026');
});

test('describeRange with times in the report time zone', () => {
  const r = resolveRange({ from: 'now-6h', to: 'now' }, { now: NOW, tz });
  assert.equal(plain(describeRange(r, tz)), 'Nov 18, 2026, 5:30 – 11:30 AM');
  assert.equal(plain(describeRange(r, tz, 'de-DE')), '18. Nov. 2026, 05:30–11:30 Uhr');
  // same instants, other zone, other wall clock (and another date)
  assert.equal(plain(describeRange(r, 'America/New_York')), 'Nov 17, 2026, 11:30 PM – Nov 18, 2026, 5:30 AM');
});

test('a range that starts at midnight but does not end at a day boundary is described with times', () => {
  const r = { from: U(2026, 10, 17, 23), to: U(2026, 10, 18, 10, 30) };
  assert.equal(plain(describeRange(r, tz)), 'Nov 18, 2026, 12:00 – 11:30 AM');
});
