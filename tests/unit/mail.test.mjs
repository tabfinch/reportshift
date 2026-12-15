import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAddresses, badAddresses, smtpProblem, composeMessage } from '../../src/mail.mjs';
import { fill, strings, LANGUAGES } from '../../src/i18n.mjs';
import { PRODUCT } from '../../src/product.mjs';

test('parseAddresses splits on commas, semicolons and whitespace and removes duplicates', () => {
  assert.deepEqual(parseAddresses('a@x.com, b@x.com;c@x.com\n d@x.com  a@x.com'), ['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com']);
  assert.deepEqual(parseAddresses(''), []);
  assert.deepEqual(parseAddresses(null), []);
  assert.deepEqual(parseAddresses(' ,; '), []);
});

test('badAddresses', () => {
  assert.deepEqual(badAddresses(['ok@example.com', 'first.last+tag@sub.example.co.uk']), []);
  assert.deepEqual(badAddresses(['plain', 'no@dot', '@x.com', 'a@', 'a b@x.com', 'Name <a@x.com>', 'a@x.com>', '"q"@x.com']), ['plain', 'no@dot', '@x.com', 'a@', 'a b@x.com', 'Name <a@x.com>', 'a@x.com>', '"q"@x.com']);
});

test('smtpProblem', () => {
  const ok = { host: 'smtp.example.com', port: 587, fromAddress: 'reports@example.com' };
  assert.equal(smtpProblem(ok), null);
  assert.equal(smtpProblem({ ...ok, port: '465' }), null);
  assert.match(smtpProblem({ ...ok, host: '' }), /SMTP server/);
  for (const port of [0, -1, 65536, 'abc', '', undefined]) assert.match(smtpProblem({ ...ok, port }), /port/, String(port));
  assert.equal(smtpProblem({ ...ok, port: 65535 }), null);
  assert.match(smtpProblem({ ...ok, fromAddress: 'nobody' }), /sent from/);
  assert.match(smtpProblem({ ...ok, fromAddress: undefined }), /sent from/);
});

const files = [{ filename: 'report_2026-11-01.pdf', content: Buffer.alloc(2048) }, { filename: 'tiny.csv', content: Buffer.from('a') }];
const base = { lang: 'en-US', report: 'Sales', period: 'October 1 – 31, 2026', dashboard: 'Sales overview', files };

test('default subject, without and with a split value', () => {
  assert.equal(composeMessage(base).subject, 'Sales · October 1 – 31, 2026');
  assert.equal(composeMessage({ ...base, value: 'Acme' }).subject, 'Sales · Acme · October 1 – 31, 2026');
  assert.equal(composeMessage({ ...base, value: '' }).subject, 'Sales · October 1 – 31, 2026');
});

test('custom subject and message take the placeholders', () => {
  const m = composeMessage({
    ...base, value: 'Acme', subject: '{report} for {value} ({period}) from {dashboard}',
    message: 'Hi {value},\n\nHere is {report}.\nUnknown stays {nope}.',
  });
  assert.equal(m.subject, 'Sales for Acme (October 1 – 31, 2026) from Sales overview');
  assert.ok(m.text.startsWith('Hi Acme,\n\nHere is Sales.\nUnknown stays {nope}.\n\nFiles:\n'));
  assert.match(m.html, /<p style="margin:0 0 14px">Hi Acme,<\/p>/);
  assert.match(m.html, /Here is Sales\.<br>Unknown stays \{nope\}\./);
});

test('a custom subject with an empty value does not leave stray separators', () => {
  assert.equal(composeMessage({ ...base, subject: '{report} · {value} · {period}' }).subject, 'Sales · October 1 – 31, 2026');
});

test('default body, file list and signature', () => {
  const m = composeMessage(base);
  assert.ok(m.text.startsWith('Hello,\n\nAttached is Sales for October 1 – 31, 2026.\n\nFiles:\n'));
  assert.ok(m.text.includes('- report_2026-11-01.pdf (2 KB)\n'));
  assert.ok(m.text.includes('- tiny.csv (1 KB)\n')); // never 0 KB
  assert.ok(m.text.includes('\n\n-- \nThis report was sent automatically.\n'));
  assert.match(m.html, /<li>report_2026-11-01\.pdf \(2 KB\)<\/li><li>tiny\.csv \(1 KB\)<\/li>/);
});

test('the "Made with ReportShift" line only when madeWith is true', () => {
  const off = composeMessage(base);
  assert.ok(!off.text.includes('Made with ReportShift'));
  assert.ok(!off.html.includes('Made with ReportShift'));
  assert.ok(!off.html.includes(PRODUCT.site));
  const on = composeMessage({ ...base, madeWith: true });
  assert.ok(on.text.endsWith(`This report was sent automatically.\nMade with ReportShift: ${PRODUCT.site}\n`));
  assert.ok(on.html.includes('Made with ReportShift: <a href="' + PRODUCT.site + '"'));
});

test('the message follows the report language', () => {
  const pl = composeMessage({ ...base, lang: 'pl-PL', madeWith: true });
  assert.ok(pl.text.startsWith('Dzień dobry,\n\nw załączniku przesyłamy Sales za okres October 1 – 31, 2026.'));
  assert.ok(pl.text.includes('Pliki:'));
  assert.ok(pl.text.includes('Wykonano w ReportShift'));
  assert.ok(composeMessage({ ...base, lang: 'xx-XX' }).text.startsWith('Hello,'));
});

test('HTML is escaped, plain text is not', () => {
  const m = composeMessage({
    ...base, report: '<b>R&D</b>', message: 'Dear <i>"team"</i> & co',
    files: [{ filename: '<x>&"y".pdf', content: Buffer.alloc(10) }],
  });
  assert.ok(!m.html.includes('<b>R&D</b>'));
  assert.ok(!m.html.includes('<i>'));
  assert.ok(m.html.includes('Dear &lt;i&gt;&quot;team&quot;&lt;/i&gt; &amp; co'));
  assert.ok(m.html.includes('&lt;x&gt;&amp;&quot;y&quot;.pdf'));
  assert.ok(m.text.includes('Dear <i>"team"</i> & co'));
  assert.equal(m.subject, '<b>R&D</b> · October 1 – 31, 2026');
});

test('the accent colour is used only when it is a plain hex colour', () => {
  assert.match(composeMessage({ ...base, accent: '#C0FFEE' }).html, /background:#C0FFEE/);
  assert.match(composeMessage({ ...base, accent: 'red;"><script>' }).html, /background:#2B4C6F/);
  assert.match(composeMessage(base).html, /background:#2B4C6F/);
  assert.ok(!composeMessage({ ...base, accent: 'red;"><script>' }).html.includes('<script>'));
});

test('paragraphs and line breaks of a custom message', () => {
  const m = composeMessage({ ...base, message: 'one\ntwo\n\n\nthree' });
  assert.equal(m.html.match(/<p style="margin:0 0 14px">/g).length, 2);
  assert.match(m.html, />one<br>two<\/p>/);
});

test('fill replaces known words and leaves the rest', () => {
  assert.equal(fill('{a} and {b} and {c} and {a}', { a: 1, b: 'two' }), '1 and two and {c} and 1');
  assert.equal(fill('no braces', { a: 1 }), 'no braces');
  assert.equal(fill('{a}', { a: 0 }), '0');
  assert.equal(fill('{a b} {}', { a: 1 }), '{a b} {}');
});

test('every language has every word the English texts have', () => {
  const en = Object.keys(strings('en-US'));
  for (const lang of Object.keys(LANGUAGES)) assert.deepEqual(Object.keys(strings(lang)).sort(), en.slice().sort(), lang);
  assert.equal(strings('xx'), strings('en-US'));
  assert.equal(fill(strings('pl-PL').page, { n: 2, total: 5 }), 'Strona 2 z 5');
});
