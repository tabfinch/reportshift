import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reportHtml, readableOnWhite, paginate } from '../../src/report.mjs';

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

// A dashboard as capture describes it: titles and panels one under another.
function stacked(...items) {
  let y = 0;
  const out = { gridWidth: 1200, rows: [], panels: [] };
  for (const [kind, title, size] of items) {
    if (kind === 'title') { out.rows.push({ title, level: size, y, h: 22 }); y += 40; }
    else { out.panels.push({ x: 0, y, w: 1200, h: size, title, png: Buffer.from('') }); y += size + 8; }
  }
  return out;
}
const outline = layout => layout.pages.map(p => p.blocks.map(b => (b.kind === 'heading' ? `${'>'.repeat(b.level)}${b.title}` : b.items.map(i => i.title).join('+'))));

test('full tables print what the panel shows, and say when they are cut', () => {
  const table = (title, n, texts) => ({ title, columns: [{ name: 'Host', kind: 'text' }, { name: 'State', kind: 'number' }, { name: 'Seen', kind: 'time' }], rows: Array.from({ length: n }, (_, i) => [`srv-${i}`, i % 2, Date.UTC(2026, 11, 1)]), texts });
  const page = appendix => reportHtml(capture, meta, { appendix, tz: 'UTC' });
  const mapped = page([table('Servers', 2, [['srv-0', 'Down', '1 Dec'], ['srv-1', null, null]])]);
  assert.match(mapped, /<td class="s">srv-0<\/td><td class="n">Down<\/td><td class="s">1 Dec<\/td>/);
  assert.match(mapped, /<td class="s">srv-1<\/td><td class="n">1<\/td><td class="s">2026-12-01 00:00:00<\/td>/);
  assert.match(mapped, /data-title="Servers"/);
  const long = page([table('Events', 5001)]);
  assert.match(long, /data-title="Events · first 5,000 of 5,001 rows"/);
  assert.equal(long.match(/<td class="n">/g).length, 5000);
});

test('titles go on to the next page with the panel they announce, the tab\'s title with the row\'s', () => {
  const layout = paginate(stacked(['title', 'Overview', 0], ['panel', 'Requests', 600], ['title', 'Details', 0], ['title', 'Frankfurt', 1], ['panel', 'Hosts', 300], ['title', 'Dublin', 1], ['panel', 'Hosts', 300]));
  assert.deepEqual(outline(layout), [['Overview', 'Requests'], ['Details', '>Frankfurt', 'Hosts', '>Dublin', 'Hosts']]);
  const [, second] = layout.pages;
  assert.equal(second.blocks[0].top, 0);
  assert.ok(second.blocks[1].top > second.blocks[0].top && second.blocks[2].top > second.blocks[1].top);
});

test('titles with nothing between them fill pages without taking each other along', () => {
  const rows = Array.from({ length: 40 }, (_, i) => ['title', `Row ${i + 1}`, 0]);
  const layout = paginate(stacked(...rows));
  assert.equal(outline(layout).flat().length, 40);
  assert.ok(layout.pages.length > 2);
  assert.ok(layout.pages.every(p => p.blocks.at(-1).top < layout.contentH));
});

test('the contents indent what lies inside a title and drop it first when the list is too long', () => {
  const listed = html => [...html.match(/<ol>(.*?)<\/ol>/s)[1].matchAll(/<li(?: class="(l\d)")?><span>(.*?)<\/span>/g)].map(m => `${m[1] || 'l0'} ${m[2]}`);
  const short = stacked(['title', 'Overview', 0], ['panel', 'A', 100], ['title', 'Details', 0], ['title', 'Frankfurt', 1], ['panel', 'B', 100], ['title', 'Storage', 2], ['panel', 'C', 100]);
  assert.deepEqual(listed(reportHtml(short, meta)), ['l0 Overview', 'l0 Details', 'l1 Frankfurt', 'l2 Storage']);
  const tabs = n => stacked(...Array.from({ length: n }, (_, i) => [['title', `Tab ${i + 1}`, 0], ['title', `Row ${i + 1}`, 1], ['panel', `P${i}`, 100]]).flat());
  assert.deepEqual(listed(reportHtml(tabs(9), meta)), Array.from({ length: 9 }, (_, i) => `l0 Tab ${i + 1}`));
  const long = listed(reportHtml(tabs(20), meta));
  assert.equal(long.length, 16);
  assert.equal(long.at(-1), 'l0 + 5');
});
