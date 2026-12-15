import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reportHtml, readableOnWhite } from '../../src/report.mjs';

const capture = { gridWidth: 1200, rows: [], panels: [{ x: 0, y: 0, w: 1200, h: 300, title: 'Tickets', png: Buffer.from('') }] };
const meta = { title: 'Month-end e-mail review', period: '1–30 November 2026', dashboard: 'Service', timeZone: 'UTC', generated: '1 December 2026', lang: 'en-US' };
const rule = (html, selector) => html.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`))?.[1] ?? null;

test('figures are proportional in text and tabular only in columns', () => {
  const html = reportHtml(capture, meta, { appendix: [{ title: 'Tickets', columns: [{ name: 'Minutes', kind: 'number' }], rows: [[12]] }] });
  // Inter widens the hyphen with tabular figures ("e - mail"), so running text must not get them
  assert.doesNotMatch(rule(html, 'body'), /tabular-nums/);
  assert.match(rule(html, '.toc .pg'), /tabular-nums/);
  assert.match(rule(html, 'table.data .n'), /tabular-nums/);
});

test('the accent prints the period only when it reads on white', () => {
  assert.equal(readableOnWhite('#2B4C6F'), true);
  assert.equal(readableOnWhite('#767676'), true); // 4.54:1
  assert.equal(readableOnWhite('#777777'), false); // 4.48:1
  assert.equal(readableOnWhite('#F2A900'), false);
  const light = reportHtml(capture, { ...meta, accent: '#F2A900' });
  assert.match(rule(light, '.cover .band'), /background:#F2A900/);
  assert.match(rule(light, '.cover .period'), /color:#1A1F26/);
  const dark = reportHtml(capture, { ...meta, accent: '#1E5A7A' });
  assert.match(rule(dark, '.cover .period'), /color:#1E5A7A/);
});
