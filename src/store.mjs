// Settings, schedules and run history in two JSON files in the data folder (a Docker volume at /data). Writes are
// synchronous and atomic (temporary file, then rename): the files are small and a crash never leaves half a file.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { defaultTimeZone } from './tz.mjs';

export const DATA_DIR = resolve(process.env.DATA_DIR || (process.env.REPORTSHIFT_CONTAINER ? '/data' : './data'));
const FILE = join(DATA_DIR, 'reportshift.json');
const HISTORY = join(DATA_DIR, 'history.json');
const HISTORY_MAX = 500;

function defaults() {
  return {
    version: 1,
    admin: { passwordHash: null },
    grafana: { url: '', token: '', orgId: null, version: null, allowInvalidCert: false },
    smtp: { host: '', port: 587, security: 'starttls', user: '', password: '', fromName: 'Reports', fromAddress: '', allowInvalidCert: false },
    branding: { company: '', accent: '#2B4C6F', footer: '', logo: null },
    defaults: { tz: defaultTimeZone(), lang: 'en-US', weekStart: 1, csvSeparator: ',', alertsTo: '' },
    license: null,
    schedules: [],
  };
}

let state = null;
let history = [];

function writeAtomic(file, text) {
  const tmp = file + '.tmp';
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
  try { chmodSync(file, 0o600); } catch { /* not supported on every file system */ }
}

export function load() {
  mkdirSync(DATA_DIR, { recursive: true });
  const base = defaults();
  if (existsSync(FILE)) {
    const saved = JSON.parse(readFileSync(FILE, 'utf8'));
    state = { ...base, ...saved };
    for (const k of ['admin', 'grafana', 'smtp', 'branding', 'defaults']) state[k] = { ...base[k], ...(saved[k] || {}) };
  } else {
    state = base;
  }
  history = existsSync(HISTORY) ? JSON.parse(readFileSync(HISTORY, 'utf8')) : [];
  return state;
}

export function get() {
  return state;
}

export function update(fn) {
  const out = fn(state);
  writeAtomic(FILE, JSON.stringify(state, null, 2));
  return out;
}

export function newId() {
  return randomUUID().slice(0, 8);
}

export function addHistory(entry) {
  history.unshift(entry);
  if (history.length > HISTORY_MAX) history.length = HISTORY_MAX;
  writeAtomic(HISTORY, JSON.stringify(history));
}

export function updateHistory(id, patch) {
  const e = history.find(h => h.id === id);
  if (e) { Object.assign(e, patch); writeAtomic(HISTORY, JSON.stringify(history)); }
  return e;
}

export function getHistory(scheduleId) {
  return scheduleId ? history.filter(h => h.scheduleId === scheduleId) : history;
}

// Values given in the container's environment win over the window and are shown there as locked.
const ENV = {
  'grafana.url': 'GRAFANA_URL',
  'grafana.token': 'GRAFANA_TOKEN',
  'grafana.allowInvalidCert': 'GRAFANA_ALLOW_INVALID_CERT',
  'smtp.host': 'SMTP_HOST',
  'smtp.port': 'SMTP_PORT',
  'smtp.security': 'SMTP_SECURITY',
  'smtp.user': 'SMTP_USER',
  'smtp.password': 'SMTP_PASSWORD',
  'smtp.fromAddress': 'SMTP_FROM',
  'smtp.allowInvalidCert': 'SMTP_ALLOW_INVALID_CERT',
  'license.key': 'REPORTSHIFT_LICENSE_KEY',
};

// A secret can also come in a file, as Docker and Kubernetes hand them over: GRAFANA_TOKEN_FILE names the file that
// holds what GRAFANA_TOKEN would. Read each time, so a renewed secret needs no restart.
const FROM_FILES = new Set(['GRAFANA_TOKEN', 'SMTP_PASSWORD', 'ADMIN_PASSWORD', 'REPORTSHIFT_LICENSE_KEY']);

function fromEnv(name) {
  if (process.env[name]) return { value: process.env[name], from: name };
  const file = FROM_FILES.has(name) && process.env[`${name}_FILE`];
  if (!file) return null;
  let value;
  try { value = readFileSync(file, 'utf8').trim(); } catch (e) { throw new Error(`${name}_FILE names ${file}, which cannot be read (${e.code}).`); }
  // Never taken for "not set": without its password file, the window would let anybody choose the password.
  if (!value) throw new Error(`${name}_FILE names ${file}, which is empty.`);
  return { value, from: `${name}_FILE` };
}

export const envValue = name => fromEnv(name)?.value;

export function envLocked() {
  return Object.fromEntries(Object.entries(ENV).map(([k, name]) => [k, fromEnv(name)?.from]).filter(([, from]) => from));
}

export function effective() {
  const s = structuredClone(state);
  for (const [path, name] of Object.entries(ENV)) {
    if (path.startsWith('license.')) continue;
    const v = envValue(name);
    if (!v) continue;
    const [group, key] = path.split('.');
    s[group][key] = key === 'port' ? Number(v) : key === 'allowInvalidCert' ? /^(1|true|yes)$/i.test(v) : v;
  }
  return s;
}

export function logoPath() {
  const l = state.branding.logo;
  return l ? join(DATA_DIR, l.file) : null;
}

const LOGO_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/svg+xml': 'svg', 'image/webp': 'webp' };

export function saveLogo(dataUrl) {
  const old = state.branding.logo;
  if (old) { try { unlinkSync(join(DATA_DIR, old.file)); } catch { /* already gone */ } }
  if (!dataUrl) { update(s => { s.branding.logo = null; }); return null; }
  const m = /^data:(image\/(?:png|jpeg|svg\+xml|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) throw new Error('The logo must be a PNG, JPEG, WebP or SVG image.');
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > 1024 * 1024) throw new Error('The logo must be smaller than 1 MB.');
  const file = `logo.${LOGO_TYPES[m[1]]}`;
  writeFileSync(join(DATA_DIR, file), bytes);
  return update(s => { s.branding.logo = { file, type: m[1] }; return s.branding.logo; });
}

export function logoDataUrl() {
  const l = state.branding.logo;
  if (!l) return null;
  try { return `data:${l.type};base64,${readFileSync(join(DATA_DIR, l.file)).toString('base64')}`; } catch { return null; }
}
