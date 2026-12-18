// The address of a dashboard's page. What happens on the page is tested against real Grafana releases in ../e2e.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardUrl } from '../../src/render.mjs';

test('the dashboard\'s address keeps the sub-path Grafana is served from', () => {
  assert.equal(new URL(dashboardUrl({ url: 'http://grafana:3000' }, 'abc')).pathname, '/d/abc');
  for (const url of ['https://example.com/grafana', 'https://example.com/grafana/']) assert.equal(dashboardUrl({ url }, 'abc').split('?')[0], 'https://example.com/grafana/d/abc');
  assert.equal(new URL(dashboardUrl({ url: 'http://grafana:3000/' }, 'a b/c')).pathname, '/d/a%20b%2Fc');
});

test('the dashboard\'s address carries the period, the time zone and every value of a variable', () => {
  const p = new URL(dashboardUrl({ url: 'http://grafana:3000', orgId: 2 }, 'abc', { from: 1, to: 2, tz: 'Europe/Warsaw', vars: { client: 'Halden & Moss', region: ['Dublin', 'Virginia'] } })).searchParams;
  assert.deepEqual([p.get('orgId'), p.get('from'), p.get('to'), p.get('timezone'), p.get('theme')], ['2', '1', '2', 'Europe/Warsaw', 'light']);
  assert.deepEqual([p.getAll('var-client'), p.getAll('var-region'), p.has('kiosk')], [['Halden & Moss'], ['Dublin', 'Virginia'], true]);
});
