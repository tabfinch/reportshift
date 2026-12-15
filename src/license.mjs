// Pro licence keys sold through Polar, checked against Polar's public customer API: the only request ReportShift
// makes outside the customer's network. The check repeats once a day. If Polar cannot be reached, Pro keeps
// working for 14 days after the last successful check; a revoked or expired key turns Pro off at the next check.
import { hostname } from 'node:os';
import { PRODUCT } from './product.mjs';

const API = 'https://api.polar.sh/v1/customer-portal/license-keys';
const DAY = 864e5;
export const RECHECK_MS = DAY;
export const GRACE_MS = 14 * DAY;

async function post(fetchImpl, path, body) {
  const r = await fetchImpl(`${API}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ ...body, organization_id: PRODUCT.polar.organizationId }),
    signal: AbortSignal.timeout(15000),
  });
  const json = await r.json().catch(() => ({}));
  return { status: r.status, json };
}

// Polar's 404 for a key it knows but no longer grants, for instance once its subscription has ended; any other 404
// or 422 is a key it does not know.
function notFound(json) {
  return /no longer active/i.test(JSON.stringify(json)) ? 'revoked' : 'invalid';
}

function verdict(json, now) {
  if (json.status !== 'granted') return 'revoked';
  if (json.expires_at && Date.parse(json.expires_at) < now) return 'expired';
  if (PRODUCT.polar.benefitId && json.benefit_id !== PRODUCT.polar.benefitId) return 'invalid';
  return 'granted';
}

export function configured() {
  return !!PRODUCT.polar.organizationId;
}

// First use of a key on this installation: registers an activation when the key has an activation limit.
export async function activate(rawKey, { fetchImpl = fetch, now = Date.now() } = {}) {
  const key = String(rawKey || '').trim();
  if (!key) return { ok: false, reason: 'empty' };
  if (!configured()) return { ok: false, reason: 'not_configured' };
  let activationId = null;
  try {
    const a = await post(fetchImpl, 'activate', { key, label: `ReportShift on ${hostname()}`.slice(0, 120) });
    if (a.status === 200 || a.status === 201) activationId = a.json.id;
    else if (a.status === 404 || a.status === 422) return { ok: false, reason: notFound(a.json) };
    else if (a.status === 403 && !/does not (require|support) activation/i.test(JSON.stringify(a.json))) return { ok: false, reason: 'limit' };
    const v = await post(fetchImpl, 'validate', activationId ? { key, activation_id: activationId } : { key });
    if (v.status === 404 || v.status === 422) return { ok: false, reason: notFound(v.json) };
    if (v.status !== 200) return { ok: false, reason: 'network' };
    const status = verdict(v.json, now);
    if (status !== 'granted') return { ok: false, reason: status };
    return { ok: true, record: { key, activationId, status, checkedAt: now, okAt: now, expiresAt: v.json.expires_at || null } };
  } catch {
    return { ok: false, reason: 'network' };
  }
}

// Daily re-check. Network trouble keeps the record as it is; Polar's answer replaces it.
export async function refresh(record, { fetchImpl = fetch, now = Date.now() } = {}) {
  if (!record || !configured()) return record;
  try {
    const v = await post(fetchImpl, 'validate', record.activationId ? { key: record.key, activation_id: record.activationId } : { key: record.key });
    if (v.status === 404 || v.status === 422) return { ...record, status: notFound(v.json), checkedAt: now };
    if (v.status !== 200) return { ...record, checkedAt: now };
    const status = verdict(v.json, now);
    return { ...record, status, checkedAt: now, okAt: status === 'granted' ? now : record.okAt, expiresAt: v.json.expires_at || null };
  } catch {
    return { ...record, checkedAt: now };
  }
}

export function isPro(record, now = Date.now()) {
  if (!record || record.status !== 'granted') return false;
  if (record.expiresAt && Date.parse(record.expiresAt) < now) return false;
  return now - record.okAt < GRACE_MS;
}

export function needsRefresh(record, now = Date.now()) {
  return !!record && now - (record.checkedAt || 0) >= RECHECK_MS;
}

export function view(record, now = Date.now()) {
  if (!record) return { pro: false, key: null };
  return {
    pro: isPro(record, now),
    key: record.key.length > 8 ? `${record.key.slice(0, 4)}…${record.key.slice(-4)}` : '…',
    status: record.status,
    checkedAt: record.checkedAt,
    graceUntil: record.status === 'granted' ? record.okAt + GRACE_MS : null,
    offlineSince: record.status === 'granted' && record.checkedAt - record.okAt > RECHECK_MS ? record.okAt : null,
  };
}
