import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCT } from '../../src/product.mjs';
import { activate, refresh, isPro, needsRefresh, view, configured, GRACE_MS, RECHECK_MS } from '../../src/license.mjs';

const DAY = 864e5;
const NOW = Date.UTC(2026, 11, 15, 12);
const saved = { ...PRODUCT.polar };

before(() => { PRODUCT.polar.organizationId = 'org-1'; PRODUCT.polar.benefitId = ''; });
after(() => { Object.assign(PRODUCT.polar, saved); });

const reply = (status, json = {}) => ({ status, json: async () => json });

// A fake Polar: handlers by endpoint name; records every request.
function polar(handlers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const path = url.split('/').pop();
    const body = JSON.parse(init.body);
    calls.push({ path, body, url, init });
    const h = handlers[path];
    if (typeof h === 'function') return h(body);
    return h;
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

const granted = extra => reply(200, { status: 'granted', expires_at: null, ...extra });

test('activate with an activation limit registers an activation and validates with it', async () => {
  const f = polar({ activate: reply(200, { id: 'act-1' }), validate: granted() });
  const r = await activate('  KEY-1234567890  ', { fetchImpl: f, now: NOW });
  assert.deepEqual(r, { ok: true, record: { key: 'KEY-1234567890', activationId: 'act-1', status: 'granted', checkedAt: NOW, okAt: NOW, expiresAt: null } });
  assert.deepEqual(f.calls.map(c => c.path), ['activate', 'validate']);
  assert.equal(f.calls[0].body.key, 'KEY-1234567890');
  assert.equal(f.calls[0].body.organization_id, 'org-1');
  assert.match(f.calls[0].body.label, /^ReportShift on /);
  assert.equal(f.calls[1].body.activation_id, 'act-1');
  assert.equal(f.calls[0].url, 'https://api.polar.sh/v1/customer-portal/license-keys/activate');
  assert.equal(f.calls[0].init.method, 'POST');
});

test('activate without an activation limit validates the key alone', async () => {
  const f = polar({ activate: reply(403, { detail: 'License key does not require activation.' }), validate: granted({ expires_at: '2027-06-01T00:00:00Z' }) });
  const r = await activate('KEY', { fetchImpl: f, now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.record.activationId, null);
  assert.equal(r.record.expiresAt, '2027-06-01T00:00:00Z');
  assert.equal('activation_id' in f.calls[1].body, false);
});

test('activate: unknown key', async () => {
  for (const status of [404, 422]) {
    const f = polar({ activate: reply(status) });
    assert.deepEqual(await activate('nope', { fetchImpl: f }), { ok: false, reason: 'invalid' }, `activate ${status}`);
    assert.equal(f.calls.length, 1);
  }
  const g = polar({ activate: reply(403, { detail: 'does not support activation' }), validate: reply(404) });
  assert.deepEqual(await activate('nope', { fetchImpl: g }), { ok: false, reason: 'invalid' });
});

// Polar's real answer, 15 Dec 2026, for a key whose subscription has ended.
test('a key Polar no longer grants is revoked, not unknown', async () => {
  const ended = reply(404, { error: 'ResourceNotFound', detail: 'License key is no longer active.' });
  assert.deepEqual(await activate('KEY', { fetchImpl: polar({ activate: ended }) }), { ok: false, reason: 'revoked' });
  assert.deepEqual(await activate('KEY', { fetchImpl: polar({ activate: reply(200, { id: 'act-1' }), validate: ended }) }), { ok: false, reason: 'revoked' });
  const gone = await refresh(record(), { fetchImpl: polar({ validate: ended }), now: NOW + DAY });
  assert.equal(gone.status, 'revoked');
  assert.equal(isPro(gone, NOW + DAY), false);
});

test('activate: activation limit reached', async () => {
  const f = polar({ activate: reply(403, { detail: 'License key activation limit already reached.' }) });
  assert.deepEqual(await activate('KEY', { fetchImpl: f }), { ok: false, reason: 'limit' });
  assert.equal(f.calls.length, 1);
});

test('activate: network trouble', async () => {
  const down = async () => { throw new TypeError('fetch failed'); };
  assert.deepEqual(await activate('KEY', { fetchImpl: down }), { ok: false, reason: 'network' });
  const f = polar({ activate: reply(200, { id: 'a' }), validate: reply(503) });
  assert.deepEqual(await activate('KEY', { fetchImpl: f }), { ok: false, reason: 'network' });
  const notJson = polar({ activate: { status: 200, json: async () => { throw new SyntaxError('x'); } }, validate: granted() });
  assert.equal((await activate('KEY', { fetchImpl: notJson })).ok, true); // an unreadable body is treated as empty
});

test('activate: empty key and not configured make no request', async () => {
  const f = polar({});
  assert.deepEqual(await activate('   ', { fetchImpl: f }), { ok: false, reason: 'empty' });
  assert.deepEqual(await activate(undefined, { fetchImpl: f }), { ok: false, reason: 'empty' });
  PRODUCT.polar.organizationId = '';
  try {
    assert.equal(configured(), false);
    assert.deepEqual(await activate('KEY', { fetchImpl: f }), { ok: false, reason: 'not_configured' });
  } finally {
    PRODUCT.polar.organizationId = 'org-1';
  }
  assert.equal(f.calls.length, 0);
});

test('activate: the key must belong to the configured benefit', async () => {
  PRODUCT.polar.benefitId = 'benefit-pro';
  try {
    const wrong = polar({ activate: reply(200, { id: 'a' }), validate: granted({ benefit_id: 'benefit-other' }) });
    assert.deepEqual(await activate('KEY', { fetchImpl: wrong }), { ok: false, reason: 'invalid' });
    const missing = polar({ activate: reply(200, { id: 'a' }), validate: granted() });
    assert.deepEqual(await activate('KEY', { fetchImpl: missing }), { ok: false, reason: 'invalid' });
    const right = polar({ activate: reply(200, { id: 'a' }), validate: granted({ benefit_id: 'benefit-pro' }) });
    assert.equal((await activate('KEY', { fetchImpl: right })).ok, true);
  } finally {
    PRODUCT.polar.benefitId = '';
  }
});

test('activate: revoked and expired keys', async () => {
  const revoked = polar({ activate: reply(200, { id: 'a' }), validate: reply(200, { status: 'revoked' }) });
  assert.deepEqual(await activate('KEY', { fetchImpl: revoked, now: NOW }), { ok: false, reason: 'revoked' });
  const disabled = polar({ activate: reply(200, { id: 'a' }), validate: reply(200, { status: 'disabled' }) });
  assert.deepEqual(await activate('KEY', { fetchImpl: disabled, now: NOW }), { ok: false, reason: 'revoked' });
  const expired = polar({ activate: reply(200, { id: 'a' }), validate: granted({ expires_at: new Date(NOW - 1000).toISOString() }) });
  assert.deepEqual(await activate('KEY', { fetchImpl: expired, now: NOW }), { ok: false, reason: 'expired' });
});

const record = (over = {}) => ({ key: 'KEY-1234567890', activationId: 'act-1', status: 'granted', checkedAt: NOW, okAt: NOW, expiresAt: null, ...over });

test('refresh: a granted answer renews the record', async () => {
  const later = NOW + 2 * DAY;
  const f = polar({ validate: granted({ expires_at: '2028-01-01T00:00:00Z' }) });
  const r = await refresh(record(), { fetchImpl: f, now: later });
  assert.deepEqual(r, record({ checkedAt: later, okAt: later, expiresAt: '2028-01-01T00:00:00Z' }));
  assert.equal(f.calls[0].body.activation_id, 'act-1');
  assert.equal(isPro(r, later), true);
});

test('refresh: a revoked key turns Pro off', async () => {
  const later = NOW + DAY;
  const r = await refresh(record(), { fetchImpl: polar({ validate: reply(200, { status: 'revoked' }) }), now: later });
  assert.equal(r.status, 'revoked');
  assert.equal(r.okAt, NOW); // the last good check is kept for the record
  assert.equal(isPro(r, later), false);
  const gone = await refresh(record(), { fetchImpl: polar({ validate: reply(404) }), now: later });
  assert.equal(gone.status, 'invalid');
  assert.equal(isPro(gone, later), false);
  const expired = await refresh(record(), { fetchImpl: polar({ validate: granted({ expires_at: new Date(later - 1).toISOString() }) }), now: later });
  assert.equal(expired.status, 'expired');
  assert.equal(isPro(expired, later), false);
});

test('refresh: network failure keeps Pro for 14 days after the last success, then not', async () => {
  const down = async () => { throw new TypeError('fetch failed'); };
  const flaky = polar({ validate: reply(502) });
  for (const fetchImpl of [down, flaky]) {
    const day3 = await refresh(record(), { fetchImpl, now: NOW + 3 * DAY });
    assert.equal(day3.status, 'granted');
    assert.equal(day3.okAt, NOW);
    assert.equal(day3.checkedAt, NOW + 3 * DAY);
    assert.equal(isPro(day3, NOW + 3 * DAY), true);
    const edge = NOW + GRACE_MS;
    assert.equal(isPro(await refresh(record(), { fetchImpl, now: edge - 1 }), edge - 1), true);
    assert.equal(isPro(await refresh(record(), { fetchImpl, now: edge }), edge), false);
    assert.equal(isPro(await refresh(record(), { fetchImpl, now: edge + DAY }), edge + DAY), false);
  }
  assert.equal(GRACE_MS, 14 * DAY);
});

test('refresh: nothing to do without a record or configuration', async () => {
  const f = polar({});
  assert.equal(await refresh(null, { fetchImpl: f }), null);
  PRODUCT.polar.organizationId = '';
  try {
    const rec = record();
    assert.equal(await refresh(rec, { fetchImpl: f }), rec);
  } finally {
    PRODUCT.polar.organizationId = 'org-1';
  }
  assert.equal(f.calls.length, 0);
});

test('isPro: status and own expiry date', () => {
  assert.equal(isPro(null, NOW), false);
  assert.equal(isPro(record({ status: 'invalid' }), NOW), false);
  assert.equal(isPro(record(), NOW), true);
  assert.equal(isPro(record({ expiresAt: new Date(NOW + DAY).toISOString() }), NOW), true);
  assert.equal(isPro(record({ expiresAt: new Date(NOW - DAY).toISOString() }), NOW), false);
});

test('needsRefresh after a day', () => {
  assert.equal(needsRefresh(null, NOW), false);
  assert.equal(needsRefresh(record(), NOW + RECHECK_MS - 1), false);
  assert.equal(needsRefresh(record(), NOW + RECHECK_MS), true);
  assert.equal(needsRefresh(record({ checkedAt: undefined }), NOW), true);
});

test('view masks the key and reports the grace period', () => {
  assert.deepEqual(view(null, NOW), { pro: false, key: null });
  const v = view(record(), NOW);
  assert.equal(v.pro, true);
  assert.equal(v.key, 'KEY-…7890');
  assert.ok(!JSON.stringify(v).includes('KEY-1234567890'));
  assert.equal(v.graceUntil, NOW + GRACE_MS);
  assert.equal(v.offlineSince, null);
  assert.equal(view(record({ key: 'short' }), NOW).key, '…');
  assert.equal(view(record({ key: '12345678' }), NOW).key, '…');
  assert.equal(view(record({ key: '123456789' }), NOW).key, '1234…6789');
  // checks failing for more than a day: show since when
  const offline = view(record({ checkedAt: NOW + 3 * DAY }), NOW + 3 * DAY);
  assert.equal(offline.offlineSince, NOW);
  assert.equal(offline.pro, true);
  const revoked = view(record({ status: 'revoked' }), NOW);
  assert.equal(revoked.pro, false);
  assert.equal(revoked.graceUntil, null);
  assert.equal(revoked.offlineSince, null);
});
