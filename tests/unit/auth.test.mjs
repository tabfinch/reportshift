import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hashPassword, verifyPassword, samePassword, passwordProblem,
  createSession, checkSession, endSession, loginAllowed, loginFailed, loginSucceeded,
} from '../../src/auth.mjs';

const START = Date.UTC(2026, 11, 15, 12);
const HOUR = 36e5;
const MIN = 6e4;

test('hashPassword and verifyPassword', () => {
  const stored = hashPassword('correct horse battery');
  assert.match(stored, /^scrypt\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  assert.equal(verifyPassword('correct horse battery', stored), true);
  assert.equal(verifyPassword('correct horse batterz', stored), false);
  assert.equal(verifyPassword('', stored), false);
  assert.notEqual(hashPassword('correct horse battery'), stored); // a fresh salt each time
  assert.equal(verifyPassword('correct horse battery', hashPassword('correct horse battery')), true);
});

test('verifyPassword refuses malformed stored values without throwing', () => {
  for (const bad of [null, undefined, '', 'plain', 'scrypt', 'scrypt$', 'scrypt$abc', 'scrypt$abc$', 'bcrypt$abc$def', '$$']) {
    assert.equal(verifyPassword('x', bad), false, String(bad));
  }
});

test('samePassword compares without length leaks or exceptions', () => {
  assert.equal(samePassword('secret-value', 'secret-value'), true);
  assert.equal(samePassword('secret-value', 'secret-valuf'), false);
  assert.equal(samePassword('short', 'a much longer expected password'), false);
  assert.equal(samePassword(undefined, 'x'), false);
  assert.equal(samePassword(undefined, undefined), true);
  assert.equal(samePassword('', 'x'), false);
});

test('passwordProblem', () => {
  assert.match(passwordProblem('too short'), /at least 10/);
  assert.match(passwordProblem(''), /at least 10/);
  assert.match(passwordProblem(undefined), /at least 10/);
  assert.match(passwordProblem(12345678901234), /at least 10/);
  assert.equal(passwordProblem('ten chars!!'), null);
  assert.equal(passwordProblem('x'.repeat(10)), null);
  assert.equal(passwordProblem('x'.repeat(200)), null);
  assert.match(passwordProblem('x'.repeat(201)), /at most 200/);
});

test('sessions: create, check, end', () => {
  const a = createSession();
  const b = createSession();
  assert.notEqual(a, b);
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(checkSession(a), true);
  assert.equal(checkSession(b), true);
  endSession(a);
  assert.equal(checkSession(a), false);
  assert.equal(checkSession(b), true);
  assert.equal(checkSession('unknown'), false);
  assert.equal(checkSession(''), false);
  assert.equal(checkSession(undefined), false);
  endSession('unknown');
});

test('sessions last 12 hours from the last use', t => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const idle = createSession();
  const busy = createSession();
  t.mock.timers.setTime(START + 11 * HOUR);
  assert.equal(checkSession(busy), true); // renews the session
  t.mock.timers.setTime(START + 12 * HOUR + 1);
  assert.equal(checkSession(idle), false);
  assert.equal(checkSession(busy), true);
  t.mock.timers.setTime(START + 23 * HOUR);
  assert.equal(checkSession(busy), true);
  t.mock.timers.setTime(START + 23 * HOUR + 12 * HOUR + 1);
  assert.equal(checkSession(busy), false);
  assert.equal(checkSession(idle), false); // an expired session stays gone
});

test('ten failed sign-ins from one address lock it for 15 minutes', t => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const ip = '203.0.113.7';
  assert.equal(loginAllowed(ip), true);
  for (let i = 0; i < 9; i++) loginFailed(ip);
  assert.equal(loginAllowed(ip), true);
  loginFailed(ip);
  assert.equal(loginAllowed(ip), false);
  assert.equal(loginAllowed('203.0.113.8'), true); // other addresses are not affected
  t.mock.timers.setTime(START + 15 * MIN - 1);
  assert.equal(loginAllowed(ip), false);
  t.mock.timers.setTime(START + 15 * MIN + 1);
  assert.equal(loginAllowed(ip), true);
  loginFailed(ip); // a new window starts at one failure
  for (let i = 0; i < 8; i++) loginFailed(ip);
  assert.equal(loginAllowed(ip), true);
  loginFailed(ip);
  assert.equal(loginAllowed(ip), false);
});

test('a successful sign-in resets the failures', t => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const ip = '198.51.100.1';
  for (let i = 0; i < 9; i++) loginFailed(ip);
  loginSucceeded(ip);
  for (let i = 0; i < 9; i++) loginFailed(ip);
  assert.equal(loginAllowed(ip), true);
  loginFailed(ip);
  assert.equal(loginAllowed(ip), false);
  loginSucceeded(ip);
  assert.equal(loginAllowed(ip), true);
  loginSucceeded('never-seen');
});
