// Grafana's API as ReportShift asks it. Real Grafana releases answer it in ../e2e.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { grafanaClient } from '../../src/grafana.mjs';
import { startTlsProxy } from '../support/tls.mjs';

const asked = [];
let answers = [];
let server, client;

before(async () => {
  server = createServer((req, res) => {
    asked.push(req.url);
    const status = answers.length > 1 ? answers.shift() : answers[0];
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  client = grafanaClient({ url: `http://127.0.0.1:${server.address().port}/grafana`, token: 'a-token' });
});
after(() => server.close());

test('a dashboard that Grafana refuses for a moment is waited for', async () => {
  asked.length = 0;
  answers = [403, 403, 200];
  await client.waitUntilAllowed('a b', { patience: 5000, every: 5 });
  assert.deepEqual(asked, Array(3).fill('/grafana/api/dashboards/uid/a%20b'));
});

test('a dashboard that stays refused ends with what to do about it', async () => {
  answers = [403];
  await assert.rejects(client.waitUntilAllowed('abc', { patience: 30, every: 5 }), /Viewer role/);
});

test('any other answer is left to the dashboard\'s page', async () => {
  for (const status of [404, 406, 500]) {
    asked.length = 0;
    answers = [status];
    await client.waitUntilAllowed('abc', { patience: 5000, every: 5 });
    assert.equal(asked.length, 1);
  }
});

// ---- Addresses that do not work, and what the person is told to change ---------------------------------------------
const ORG = { '/api/frontend/settings': { buildInfo: { version: '13.4.0', edition: 'Open Source' } }, '/api/org': { id: 1, name: 'Main Org.' }, '/api/search': [{ uid: 'a' }] };
async function startOrg() {
  const s = createServer((req, res) => {
    const found = ORG[new URL(req.url, 'http://x').pathname];
    res.writeHead(found ? 200 : 403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(found || {}));
  });
  await new Promise(resolve => s.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${s.address().port}`, close: () => s.close() };
}
const messageOf = opts => grafanaClient({ token: 'a-token', ...opts }).check().then(() => 'no error', e => e.message);

test('a certificate nobody public signed: refused with the setting to change, accepted once the person says so', async () => {
  const org = await startOrg();
  const proxy = await startTlsProxy(org.url);
  try {
    assert.match(await messageOf({ url: proxy.url }), /certificate .* not trusted \(DEPTH_ZERO_SELF_SIGNED_CERT\).*Accept a self-signed certificate/);
    const info = await grafanaClient({ url: proxy.url, token: 'a-token', allowInvalidCert: true }).check();
    assert.deepEqual([info.version, info.orgName, info.dashboards, info.admin, info.supported], ['13.4.0', 'Main Org.', 1, false, true]);
  } finally {
    proxy.close();
    org.close();
  }
});

test('http and https mixed up: the message says which one to use', async () => {
  const org = await startOrg();
  const proxy = await startTlsProxy(org.url);
  // Grafana's own HTTPS port answers plain HTTP with this text; other servers just close the connection.
  const goServer = createServer((req, res) => { res.writeHead(400); res.end('Client sent an HTTP request to an HTTPS server.\n'); });
  await new Promise(resolve => goServer.listen(0, '127.0.0.1', resolve));
  try {
    assert.match(await messageOf({ url: org.url.replace('http:', 'https:') }), /does not answer over HTTPS .*with http:\/\/ in front/);
    assert.match(await messageOf({ url: org.url.replace('http:', 'https:'), allowInvalidCert: true }), /with http:\/\/ in front/);
    assert.match(await messageOf({ url: proxy.url.replace('https:', 'http:') }), /with https:\/\/ in front/);
    assert.match(await messageOf({ url: `http://127.0.0.1:${goServer.address().port}` }), /expects HTTPS.*with https:\/\/ in front/);
  } finally {
    proxy.close();
    org.close();
    goServer.close();
  }
});

test('localhost in a container: the message says where Grafana is instead', async () => {
  const closed = createServer();
  await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
  const { port } = closed.address();
  await new Promise(resolve => closed.close(resolve));
  const outside = await messageOf({ url: `http://localhost:${port}` });
  assert.ok(/ECONNREFUSED/.test(outside) && !/container itself/.test(outside), outside);
  process.env.REPORTSHIFT_CONTAINER = '1';
  try {
    for (const host of ['localhost', '127.0.0.1']) {
      const message = await messageOf({ url: `http://${host}:${port}` });
      assert.ok(message.includes(`${host} is the container itself`) && message.includes(`http://host.docker.internal:${port}`), message);
    }
    assert.match(await messageOf({ url: 'http://grafana.invalid:3000' }), /Cannot find grafana\.invalid/);
  } finally {
    delete process.env.REPORTSHIFT_CONTAINER;
  }
});
