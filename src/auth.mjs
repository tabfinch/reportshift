// One administrator password for the window, stored as a scrypt hash, and short-lived sessions in memory
// (a restart signs everyone out, which is acceptable for a tool used a few times a month).
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const SESSION_MS = 12 * 3600e3;
const sessions = new Map();
const attempts = new Map();

export function hashPassword(password) {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  const [kind, salt, key] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !salt || !key) return false;
  const want = Buffer.from(key, 'base64');
  const got = scryptSync(String(password), Buffer.from(salt, 'base64'), want.length, { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(want, got);
}

// For a password given in the container's environment (ADMIN_PASSWORD) rather than set in the window.
export function samePassword(given, expected) {
  const h = v => createHash('sha256').update(String(v ?? '')).digest();
  return timingSafeEqual(h(given), h(expected));
}

export function passwordProblem(password) {
  if (typeof password !== 'string' || password.length < 10) return 'Use at least 10 characters.';
  if (password.length > 200) return 'Use at most 200 characters.';
  return null;
}

export function createSession() {
  const token = randomBytes(32).toString('base64url');
  sessions.set(token, Date.now() + SESSION_MS);
  return token;
}

export function checkSession(token) {
  const until = token && sessions.get(token);
  if (!until) return false;
  if (until < Date.now()) { sessions.delete(token); return false; }
  sessions.set(token, Date.now() + SESSION_MS);
  return true;
}

export function endSession(token) {
  sessions.delete(token);
}

// Ten wrong passwords from one address lock it out for 15 minutes.
export function loginAllowed(ip) {
  const a = attempts.get(ip);
  if (!a) return true;
  if (Date.now() - a.first > 15 * 60e3) { attempts.delete(ip); return true; }
  return a.count < 10;
}

export function loginFailed(ip) {
  const a = attempts.get(ip);
  if (!a || Date.now() - a.first > 15 * 60e3) attempts.set(ip, { first: Date.now(), count: 1 });
  else a.count++;
}

export function loginSucceeded(ip) {
  attempts.delete(ip);
}
