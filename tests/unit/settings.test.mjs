// Settings that come from the container's environment, directly or as a file, and how the window words mail errors.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'reportshift-settings-'));
process.env.DATA_DIR = dir;
const store = await import('../../src/store.mjs');
const { mailError } = await import('../../ui/js/format.js');

const NAMES = ['GRAFANA_TOKEN', 'GRAFANA_TOKEN_FILE', 'SMTP_HOST_FILE', 'SMTP_PASSWORD_FILE', 'ADMIN_PASSWORD_FILE', 'GRAFANA_ALLOW_INVALID_CERT', 'SMTP_ALLOW_INVALID_CERT'];
const secret = (name, text) => { const file = join(dir, name); writeFileSync(file, text); return file; };
before(() => { store.load(); });
afterEach(() => { for (const n of NAMES) delete process.env[n]; });
after(() => { rmSync(dir, { recursive: true, force: true }); });

test('a token from a file is used, without its line end, and the window names the variable', () => {
  process.env.GRAFANA_TOKEN_FILE = secret('token', 'glsa_from_file\n');
  assert.equal(store.effective().grafana.token, 'glsa_from_file');
  assert.equal(store.envLocked()['grafana.token'], 'GRAFANA_TOKEN_FILE');
  assert.equal(store.get().grafana.token, '', 'it is not copied into the settings file');
  secret('token', 'glsa_renewed');
  assert.equal(store.effective().grafana.token, 'glsa_renewed', 'a renewed secret is read without a restart');
  process.env.GRAFANA_TOKEN = 'glsa_direct';
  assert.equal(store.effective().grafana.token, 'glsa_direct');
  assert.equal(store.envLocked()['grafana.token'], 'GRAFANA_TOKEN');
});

test('a secret file that is missing or empty is an error, never "not set"', () => {
  process.env.ADMIN_PASSWORD_FILE = join(dir, 'nowhere');
  assert.throws(() => store.envValue('ADMIN_PASSWORD'), /ADMIN_PASSWORD_FILE names .*nowhere, which cannot be read \(ENOENT\)/);
  process.env.ADMIN_PASSWORD_FILE = secret('empty', '\n');
  assert.throws(() => store.envValue('ADMIN_PASSWORD'), /which is empty/);
  process.env.SMTP_PASSWORD_FILE = join(dir, 'nowhere');
  assert.throws(() => store.effective(), /SMTP_PASSWORD_FILE/);
});

test('only secrets can come from files', () => {
  process.env.SMTP_HOST_FILE = secret('host', 'smtp.example.com');
  assert.equal(store.effective().smtp.host, '');
});

test('certificates can be accepted from the environment, and "false" means no', () => {
  assert.equal(store.effective().grafana.allowInvalidCert, false);
  process.env.GRAFANA_ALLOW_INVALID_CERT = 'true';
  process.env.SMTP_ALLOW_INVALID_CERT = 'false';
  assert.equal(store.effective().grafana.allowInvalidCert, true);
  assert.equal(store.effective().smtp.allowInvalidCert, false);
  assert.equal(store.envLocked()['smtp.allowInvalidCert'], 'SMTP_ALLOW_INVALID_CERT');
});

test('a mail server without STARTTLS: the window says which setting to change and keeps the server\'s words', () => {
  const m = mailError('Error upgrading connection with STARTTLS: 502 Command not implemented');
  assert.match(m.text, /does not offer STARTTLS.*Security.*TLS.*None/);
  assert.equal(m.detail, 'Error upgrading connection with STARTTLS: 502 Command not implemented');
});
