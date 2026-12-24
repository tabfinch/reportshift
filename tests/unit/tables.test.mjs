import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, zip } from '../../src/zip.mjs';
import { toCsv, toXlsx, sheetNames, framesToTables, formatTime } from '../../src/tables.mjs';
import { readXlsx, unzip } from '../support/files.mjs';

const U = (...a) => Date.UTC(...a);
const WAW = 'Europe/Warsaw';

test('crc32 of the standard check string', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xCBF43926);
  assert.equal(crc32(Buffer.alloc(0)), 0);
});

test('zip round-trips names (UTF-8) and contents with valid CRCs', () => {
  const big = 'ReportShift '.repeat(5000);
  const out = unzip(zip([{ name: 'a.txt', data: 'hello' }, { name: 'zażółć/b.bin', data: Buffer.from(big) }, { name: 'empty', data: '' }]));
  assert.deepEqual(Object.keys(out), ['a.txt', 'zażółć/b.bin', 'empty']);
  assert.equal(out['a.txt'].toString(), 'hello');
  assert.equal(out['zażółć/b.bin'].toString(), big);
  assert.equal(out.empty.length, 0);
});

test('formatTime writes the wall clock of the report time zone', () => {
  assert.equal(formatTime(U(2026, 0, 15, 11, 5, 9), WAW), '2026-01-15 12:05:09');
  assert.equal(formatTime(U(2026, 6, 15, 11, 5, 9), WAW), '2026-07-15 13:05:09');
  assert.equal(formatTime(U(2026, 6, 15, 11, 5, 9), 'UTC'), '2026-07-15 11:05:09');
});

const table = rows => ({
  title: 'T',
  columns: [{ name: 'when', kind: 'time' }, { name: 'name', kind: 'text' }, { name: 'n', kind: 'number' }, { name: 'ok', kind: 'bool' }],
  rows,
});

test('toCsv: BOM, CRLF, header, times in the report zone, empty for null and NaN', () => {
  const csv = toCsv(table([[U(2026, 6, 15, 11, 0), 'plain', 1.5, true], [null, 'x', NaN, false], [U(2026, 0, 15, 11, 0), 'y', Infinity, null]]), { tz: WAW });
  assert.equal(csv, '﻿when,name,n,ok\r\n2026-07-15 13:00:00,plain,1.5,true\r\n,x,,false\r\n2026-01-15 12:00:00,y,,\r\n');
});

test('toCsv quotes separators, quotes, line breaks and edge spaces', () => {
  const t = { title: 'T', columns: [{ name: 'a,b', kind: 'text' }, { name: 'c', kind: 'text' }], rows: [
    ['x,y', 'say "hi"'], ['line\nbreak', 'cr\rhere'], [' lead', 'trail '], ['inner space', ''], ['semi;colon', 'ok'],
  ] };
  const lines = toCsv(t, {}).slice(1);
  assert.equal(lines, '"a,b",c\r\n"x,y","say ""hi"""\r\n"line\nbreak","cr\rhere"\r\n" lead","trail "\r\ninner space,\r\nsemi;colon,ok\r\n');
});

test('toCsv with a semicolon separator quotes semicolons, not commas', () => {
  const t = { title: 'T', columns: [{ name: 'a;b', kind: 'text' }, { name: 'c', kind: 'number' }], rows: [['x;y', 1.5], ['x,y', 2]] };
  assert.equal(toCsv(t, { separator: ';' }).slice(1), '"a;b";c\r\n"x;y";1.5\r\nx,y;2\r\n');
});

test('toCsv keeps texts that Excel would run as formulas as texts, and negative numbers as numbers', () => {
  const texts = ['=1+1', '+48 123 456', '-none', '@anna', '-', '-12.5', '-3,5', 'a=b', '=HYPERLINK("http://x.example","y")'];
  const t = { title: 't', columns: [{ name: '=sum', kind: 'text' }, { name: 'n', kind: 'number' }], rows: texts.map(s => [s, -5]) };
  assert.deepEqual(toCsv(t, { separator: ';' }).slice(1).trimEnd().split('\r\n'), ["'=sum;n", "'=1+1;-5", "'+48 123 456;-5", "'-none;-5", "'@anna;-5",
    '-;-5', '-12.5;-5', '-3,5;-5', 'a=b;-5', `"'=HYPERLINK(""http://x.example"",""y"")";-5`]);
});

test('toCsv writes objects as JSON and zero and false as values', () => {
  const t = { title: 'T', columns: [{ name: 'o', kind: 'text' }, { name: 'z', kind: 'number' }, { name: 'b', kind: 'bool' }], rows: [[{ a: 1 }, 0, false]] };
  assert.equal(toCsv(t, {}).slice(1), 'o,z,b\r\n"{""a"":1}",0,false\r\n');
});

test('sheetNames: at most 31 characters, no forbidden characters, unique ignoring case', () => {
  const names = sheetNames(['CPU [load]: 1/2?', 'cpu  load 1 2', 'A'.repeat(40), 'A'.repeat(40), '', null, 'a', 'A', 'x'.repeat(31), 'X'.repeat(31)]);
  assert.equal(names[0], 'CPU load 1 2');
  assert.equal(names[1], 'cpu load 1 2 2');
  assert.equal(names[2], 'A'.repeat(31));
  assert.equal(names[3], 'A'.repeat(29) + ' 2');
  assert.equal(names[4], 'Table');
  assert.equal(names[5], 'Table 2');
  assert.equal(names[6], 'a');
  assert.equal(names[7], 'A 2');
  assert.equal(names[9].length, 31);
  for (const n of names) {
    assert.ok(n.length >= 1 && n.length <= 31, n);
    assert.ok(!/[[\]:*?/\\]/.test(n), n);
  }
  assert.equal(new Set(names.map(n => n.toLowerCase())).size, names.length);
});

test('toXlsx: sheets, header, numbers, booleans, text', () => {
  const t1 = table([[U(2026, 6, 15, 11, 0), 'alpha', 42.5, true], [null, 'beta', NaN, false]]);
  t1.title = 'First';
  const t2 = { title: 'First', columns: [{ name: 'only', kind: 'text' }], rows: [['z']] };
  const { files, sheets } = readXlsx(toXlsx([t1, t2], { tz: WAW, title: 'Weekly' }));
  assert.deepEqual(sheets.map(s => s.name), ['First', 'First 2']);
  assert.deepEqual(sheets[0].rows[0], ['when', 'name', 'n', 'ok']);
  assert.equal(sheets[0].rows[1][1], 'alpha');
  assert.equal(sheets[0].rows[1][2], 42.5);
  assert.deepEqual(sheets[0].rows[2], ['beta', 0]); // null and NaN write no cell at all
  assert.deepEqual(sheets[1].rows, [['only'], ['z']]);
  const x = files['xl/worksheets/sheet1.xml'].toString();
  assert.doesNotMatch(x, /r="A3"|r="C3"/);
  assert.match(x, /<c r="D2" t="b"><v>1<\/v><\/c>/);
  assert.match(x, /<c r="D3" t="b"><v>0<\/v><\/c>/);
  assert.match(x, /<c r="C2"><v>42.5<\/v><\/c>/);
  assert.match(x, /<dimension ref="A1:D3"\/>/);
  assert.match(x, /<autoFilter ref="A1:D3"\/>/);
  assert.match(files['docProps/core.xml'].toString(), /<dc:title>Weekly<\/dc:title>/);
  assert.match(files['[Content_Types].xml'].toString(), /sheet2\.xml/);
});

test('toXlsx: a time cell is the Excel serial of the wall clock in the given zone', () => {
  const serial = (ms, tz) => readXlsx(toXlsx([{ title: 'T', columns: [{ name: 't', kind: 'time' }], rows: [[ms]] }], { tz })).sheets[0].rows[1][0];
  const SERIAL_1970 = 25569;
  // 2026-07-15 13:00:00 wall clock (CEST) is 2026-07-15T11:00Z
  const wall = (y, m, d, h, min = 0) => Date.UTC(y, m - 1, d, h, min) / 864e5 + SERIAL_1970;
  assert.equal(serial(U(2026, 6, 15, 11, 0), WAW), wall(2026, 7, 15, 13));
  assert.equal(serial(U(2026, 0, 15, 11, 0), WAW), wall(2026, 1, 15, 12));
  assert.equal(serial(U(2026, 6, 15, 11, 0), 'UTC'), wall(2026, 7, 15, 11));
  assert.equal(serial(U(2026, 6, 15, 11, 0), 'America/New_York'), wall(2026, 7, 15, 7));
  assert.equal(serial(0, 'UTC'), SERIAL_1970);
  // the serial for 2026-01-01 00:00 is the well-known 46023
  assert.equal(serial(U(2026, 0, 1), 'UTC'), 46023);
  // and the CSV shows the same wall clock
  assert.equal(formatTime(U(2026, 6, 15, 11, 0), 'America/New_York'), '2026-07-15 07:00:00');
});

test('toXlsx: XML special characters survive, control characters are dropped', () => {
  const t = { title: 'A&B <x>', columns: [{ name: 'h<1>&"q"', kind: 'text' }], rows: [['<b>&amp; "q" \'s\''], ['a\u0000b\u0007c\u001fd\u000be￾￿'], ['tab\there\nnewline'], ['  padded  '], ['zażółć 日本語 😀']] };
  const { sheets, files } = readXlsx(toXlsx([t], {}));
  assert.deepEqual(sheets[0].rows.map(r => r[0]), ['h<1>&"q"', '<b>&amp; "q" \'s\'', 'abcde', '  padded  ', 'zażółć 日本語 😀']);
  // readXlsx's patterns do not span lines, so a line break inside a cell is checked in the raw XML
  assert.ok(files['xl/worksheets/sheet1.xml'].toString().includes('>tab\there\nnewline<'));
  assert.match(files['xl/worksheets/sheet1.xml'].toString(), /xml:space="preserve">  padded  </);
  assert.match(files['xl/workbook.xml'].toString(), /<sheet name="A&amp;B &lt;x&gt;"/);
});

test('toXlsx: values of the wrong kind are written as text, objects as JSON', () => {
  const t = { title: 'T', columns: [{ name: 'n', kind: 'number' }, { name: 'b', kind: 'bool' }, { name: 'tm', kind: 'time' }, { name: 'o', kind: 'text' }], rows: [['12', 'yes', 'last week', { a: [1] }]] };
  assert.deepEqual(readXlsx(toXlsx([t], {})).sheets[0].rows[1], ['12', 'yes', 'last week', '{"a":[1]}']);
});

test('toXlsx: an empty table and many columns', () => {
  const empty = readXlsx(toXlsx([{ title: 'Empty', columns: [{ name: 'a', kind: 'text' }], rows: [] }], {}));
  assert.deepEqual(empty.sheets[0].rows, [['a']]);
  const cols = Array.from({ length: 30 }, (_, i) => ({ name: `c${i}`, kind: 'number' }));
  const wide = readXlsx(toXlsx([{ title: 'W', columns: cols, rows: [cols.map((_, i) => i)] }], {}));
  assert.match(wide.files['xl/worksheets/sheet1.xml'].toString(), /<c r="AA2"><v>26<\/v><\/c>/);
  assert.match(wide.files['xl/worksheets/sheet1.xml'].toString(), /<dimension ref="A1:AD2"\/>/);
});

test('framesToTables: hidden columns left out, one table per frame, titles', () => {
  const fields = [
    { name: 'time', type: 'time', values: [1, 2] },
    { name: 'secret', type: 'string', hidden: true, values: ['a', 'b'] },
    { name: 'v', type: 'number', values: [10, null] },
    { name: 'up', type: 'boolean', values: [true, false] },
    { name: 'host', type: 'string', values: ['x'] },
  ];
  const one = framesToTables({ title: 'CPU', frames: [{ name: 'A', fields }] });
  assert.equal(one.length, 1);
  assert.equal(one[0].title, 'CPU');
  assert.deepEqual(one[0].columns, [{ name: 'time', kind: 'time' }, { name: 'v', kind: 'number' }, { name: 'up', kind: 'bool' }, { name: 'host', kind: 'text' }]);
  assert.deepEqual(one[0].rows, [[1, 10, true, 'x'], [2, null, false, null]]);
  assert.deepEqual(one[0].texts, [[null, null, null, null], [null, null, null, null]]);
  const shown = framesToTables({ title: 'Servers', frames: [{ fields: [{ name: 'host', type: 'string', hidden: true, values: ['a'], texts: ['a'] }, { name: 'State', type: 'number', values: [0, 1], texts: ['Down', 'Up'] }] }] });
  assert.deepEqual([shown[0].rows, shown[0].texts], [[[0], [1]], [['Down'], ['Up']]]);

  const many = framesToTables({ title: 'CPU', frames: [{ name: 'A', fields }, { fields: [] }, { fields: [{ name: 'q', type: 'number', values: [1] }] }, { name: 'D', fields: [{ name: 'q', type: 'number', values: [] }] }] });
  assert.deepEqual(many.map(t => t.title), ['CPU (A)', 'CPU (2)', 'CPU (D)']); // unnamed frames are numbered among the non-empty ones
  assert.deepEqual(many[2].rows, []);
  assert.deepEqual(framesToTables({ title: 'none' }), []);
});

const python = spawnSync('python', ['-I', '-c', 'import openpyxl'], { encoding: 'utf8' });

test('openpyxl opens a generated workbook', t => {
  if (python.status !== 0) return t.skip('python with openpyxl is not available');
  const dir = mkdtempSync(join(tmpdir(), 'rs-xlsx-'));
  try {
    const file = join(dir, 'book.xlsx');
    writeFileSync(file, toXlsx([
      { title: 'Load: [a]', columns: [{ name: 'when', kind: 'time' }, { name: 'host', kind: 'text' }, { name: 'n', kind: 'number' }, { name: 'ok', kind: 'bool' }], rows: [[U(2026, 6, 15, 11, 0), 'a<b>&c', 2.5, true]] },
      { title: 'Second', columns: [{ name: 'x', kind: 'text' }], rows: [] },
    ], { tz: WAW, title: 'Check' }));
    const code = `
import sys, json, openpyxl
wb = openpyxl.load_workbook(sys.argv[1])
ws = wb.worksheets[0]
print(json.dumps({'sheets': wb.sheetnames, 'rows': [[str(c.value) for c in r] for r in ws.iter_rows()], 'fmt': ws['A2'].number_format, 'filter': ws.auto_filter.ref, 'freeze': ws.freeze_panes}))`;
    const r = spawnSync('python', ['-I', '-c', code, file], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual(out.sheets, ['Load a', 'Second']);
    assert.deepEqual(out.rows, [['when', 'host', 'n', 'ok'], ['2026-07-15 13:00:00', 'a<b>&c', '2.5', 'True']]);
    assert.equal(out.fmt, 'yyyy-mm-dd hh:mm:ss');
    assert.equal(out.filter, 'A1:D2');
    assert.equal(out.freeze, 'A2');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
