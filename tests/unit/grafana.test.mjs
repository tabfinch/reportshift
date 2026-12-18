// Grafana's API as ReportShift asks it. Real Grafana releases answer it in ../e2e.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { grafanaClient } from '../../src/grafana.mjs';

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
