// jobs.mjs reads DATA_DIR through store.mjs when it is first imported, so the data folder is set before the import.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'reportshift-jobs-'));
process.env.DATA_DIR = dir;
const store = await import('../../src/store.mjs');
const { planProblem, deliveries, testDeliveries, isPro } = await import('../../src/jobs.mjs');

before(() => { store.load(); });
after(() => { rmSync(dir, { recursive: true, force: true }); });

const sched = (id, createdAt, over = {}) => ({ id, createdAt, enabled: true, to: 'a@x.com', ...over });
const setSchedules = (...list) => store.update(s => { s.schedules = list; });
const setLicense = rec => store.update(s => { s.license = rec; });

test('the data folder is the temporary one', () => {
  assert.equal(store.DATA_DIR, dir);
});

test('Pro allows everything', () => {
  const a = sched('a', 1);
  const b = sched('b', 2, { split: { variable: 'customer' }, attach: { data: 'xlsx' } });
  setSchedules(a, b, sched('c', 3));
  assert.equal(planProblem(a, true), null);
  assert.equal(planProblem(b, true), null);
  assert.equal(planProblem(sched('c', 3), true), null);
});

test('free plan: splitting by a variable is blocked', () => {
  const s = sched('a', 1, { split: { variable: 'customer', entries: [] } });
  setSchedules(s);
  assert.match(planProblem(s, false), /separate PDF for each value/);
  // a split object without a variable is not a split
  const none = sched('a', 1, { split: { variable: '' } });
  setSchedules(none);
  assert.equal(planProblem(none, false), null);
});

test('free plan: CSV and Excel attachments are blocked, "none" and absent are not', () => {
  for (const data of ['csv', 'xlsx', 'both']) {
    const s = sched('a', 1, { attach: { data } });
    setSchedules(s);
    assert.match(planProblem(s, false), /CSV and Excel attachments need ReportShift Pro/, data);
  }
  for (const attach of [{ data: 'none' }, {}, undefined]) {
    const s = sched('a', 1, { attach });
    setSchedules(s);
    assert.equal(planProblem(s, false), null);
  }
});

test('free plan: only the oldest enabled schedule may run', () => {
  const old = sched('old', 100);
  const mid = sched('mid', 200);
  const off = sched('off', 50, { enabled: false });
  const young = sched('young', 300);
  setSchedules(young, off, mid, old); // stored order is not age order
  assert.equal(planProblem(old, false), null);
  assert.match(planProblem(mid, false), /free plan sends 1 scheduled report/);
  assert.match(planProblem(young, false), /free plan sends 1 scheduled report/);
  // a disabled older schedule does not take the free place
  assert.match(planProblem(young, false), /Pro sends as many/);
  // with only one enabled it is the one that runs, whatever else exists
  setSchedules(old, sched('mid', 200, { enabled: false }), sched('young', 300, { enabled: false }));
  assert.equal(planProblem(old, false), null);
});

test('free plan: an older schedule the free plan cannot send does not take the free place', () => {
  const split = sched('split', 10, { name: 'Per client', split: { variable: 'client' } });
  const files = sched('files', 20, { name: 'With Excel', attach: { data: 'xlsx' } });
  const weekly = sched('weekly', 30, { name: 'Weekly' });
  const daily = sched('daily', 40, { name: 'Daily' });
  setSchedules(daily, weekly, files, split);
  assert.match(planProblem(split, false), /separate PDF for each value/);
  assert.match(planProblem(files, false), /CSV and Excel attachments/);
  assert.equal(planProblem(weekly, false), null, 'the oldest schedule the free plan can send runs');
  // the blocked one names the report that goes out instead
  assert.match(planProblem(daily, false), /free plan sends 1 scheduled report, the oldest one it can send: “Weekly”/);
  // switching the older blocked ones to a plain PDF puts them back in the queue by age
  setSchedules(daily, weekly, files, sched('split', 10, { name: 'Per client', split: null }));
  assert.equal(planProblem(sched('split', 10), false), null);
  assert.match(planProblem(weekly, false), /“Per client”/);
});

test('free plan: a schedule that is not saved yet is not blocked by the others', () => {
  // the window validates a draft before it is stored; with one schedule saved the draft would be second
  setSchedules(sched('a', 1));
  assert.equal(planProblem(sched('draft', 2), false), null);
});

test('isPro reads the licence record from the store, and the default of planProblem follows it', () => {
  const second = sched('b', 2);
  setSchedules(sched('a', 1), second);
  setLicense(null);
  assert.equal(isPro(), false);
  assert.match(planProblem(second), /free plan/);
  const now = Date.now();
  setLicense({ key: 'KEY-1234567890', activationId: null, status: 'granted', checkedAt: now, okAt: now, expiresAt: null });
  assert.equal(isPro(), true);
  assert.equal(planProblem(second), null);
  setLicense({ key: 'KEY-1234567890', activationId: null, status: 'revoked', checkedAt: now, okAt: now, expiresAt: null });
  assert.equal(isPro(), false);
  assert.match(planProblem(second), /free plan/);
  setLicense(null);
});

test('deliveries without a split is one delivery to the main recipients', () => {
  assert.deepEqual(deliveries({ to: 'a@x.com, b@x.com' }), [{ value: null, text: null, to: ['a@x.com', 'b@x.com'] }]);
  assert.deepEqual(deliveries({ to: 'a@x.com', split: { variable: '' } }), [{ value: null, text: null, to: ['a@x.com'] }]);
  assert.deepEqual(deliveries({ to: '' }), [{ value: null, text: null, to: [] }]);
});

test('deliveries with a split: one per enabled entry', () => {
  const s = {
    to: 'boss@x.com',
    split: {
      variable: 'customer',
      fallback: 'skip',
      entries: [
        { value: 'acme', text: 'Acme Ltd', to: 'acme@x.com; acme2@x.com', enabled: true },
        { value: 'globex', to: 'globex@x.com' },
        { value: 'off', text: 'Off', to: 'off@x.com', enabled: false },
      ],
    },
  };
  assert.deepEqual(deliveries(s), [
    { value: 'acme', text: 'Acme Ltd', to: ['acme@x.com', 'acme2@x.com'] },
    { value: 'globex', text: 'globex', to: ['globex@x.com'] }, // text falls back to the value
  ]);
  assert.deepEqual(deliveries({ ...s, split: { variable: 'customer', entries: undefined } }), []);
});

test('deliveries: an entry without recipients goes to the main ones with fallback main, otherwise nowhere', () => {
  const entries = [{ value: 'a', to: '' }, { value: 'b', to: '   ' }, { value: 'c', to: 'c@x.com' }];
  const main = deliveries({ to: 'boss@x.com, cfo@x.com', split: { variable: 'v', fallback: 'main', entries } });
  assert.deepEqual(main.map(d => d.to), [['boss@x.com', 'cfo@x.com'], ['boss@x.com', 'cfo@x.com'], ['c@x.com']]);
  const skip = deliveries({ to: 'boss@x.com', split: { variable: 'v', fallback: 'skip', entries } });
  assert.deepEqual(skip.map(d => d.to), [[], [], ['c@x.com']]);
  const unset = deliveries({ to: 'boss@x.com', split: { variable: 'v', entries } });
  assert.deepEqual(unset.map(d => d.to), [[], [], ['c@x.com']]);
});

test('free plan: a test covers the first three values that somebody gets, with Pro all of them', () => {
  const entries = ['a', 'b', 'c', 'd', 'e'].map(value => ({ value, to: value === 'b' ? '' : `${value}@x.com` }));
  const split = { to: '', split: { variable: 'client', fallback: 'skip', entries }, attach: { data: 'xlsx' } };
  assert.deepEqual(testDeliveries(split, false).map(d => d.value), ['a', 'c', 'd']);
  assert.equal(testDeliveries(split, true).length, 5);
  // with the main recipients as the fallback, every value has somebody
  assert.deepEqual(testDeliveries({ ...split, to: 'boss@x.com', split: { ...split.split, fallback: 'main' } }, false).map(d => d.value), ['a', 'b', 'c']);
  assert.deepEqual(testDeliveries({ to: 'a@x.com' }, false), [{ value: null, text: null, to: ['a@x.com'] }]);
});
